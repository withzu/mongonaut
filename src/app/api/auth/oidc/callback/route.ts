import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getAuthConfig, getPublicBaseURL } from '@/lib/auth/config';
import { exchangeCodeForTokens, isEmailAllowed, verifyIdToken } from '@/lib/auth/oidc';
import {
	buildSessionCookieAttributes,
	createSessionToken,
	isSecureRequest,
	OIDC_FLOW_COOKIE,
	OIDC_FLOW_TOKEN_TYPE,
	SESSION_COOKIE,
	verifyPayload,
} from '@/lib/auth/session';
import { safeInternalPath } from '@/lib/auth/redirect';
import { audit } from '@/lib/mongo/audit';
import { COOKIE_PATH, withBasePath } from '@/lib/base-path';

export const runtime = 'nodejs';

interface OidcFlowState {
	typ: typeof OIDC_FLOW_TOKEN_TYPE;
	state: string;
	nonce: string;
	codeVerifier: string;
	redirectUri: string;
	next: string;
	exp: number;
}

function loginErrorRedirect(req: NextRequest, code: string): NextResponse {
	const url = new URL(withBasePath('/login'), getPublicBaseURL(req.url));
	url.searchParams.set('error', code);
	const res = NextResponse.redirect(url);
	res.cookies.set(OIDC_FLOW_COOKIE, '', { path: COOKIE_PATH, maxAge: 0 });
	return res;
}

export async function GET(req: NextRequest) {
	const cfg = getAuthConfig();
	if (cfg.mode !== 'OIDC' || !cfg.oidc || !cfg.secret) {
		return loginErrorRedirect(req, 'oidc_disabled');
	}

	const url = new URL(req.url);
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const providerError = url.searchParams.get('error');

	if (providerError) {
		console.error(
			'[auth] OIDC provider returned error:',
			JSON.stringify(providerError.slice(0, 200)),
		);
		return loginErrorRedirect(req, 'provider_error');
	}
	if (!code || !state) {
		return loginErrorRedirect(req, 'invalid_callback');
	}

	const flowToken = req.cookies.get(OIDC_FLOW_COOKIE)?.value;
	const flow = await verifyPayload<OidcFlowState>(cfg.secret, flowToken || '');
	if (!flow || flow.typ !== OIDC_FLOW_TOKEN_TYPE) {
		return loginErrorRedirect(req, 'state_missing');
	}
	if (typeof flow.exp !== 'number' || flow.exp * 1000 < Date.now()) {
		return loginErrorRedirect(req, 'state_expired');
	}
	if (flow.state !== state) {
		return loginErrorRedirect(req, 'state_mismatch');
	}

	let tokens;
	try {
		tokens = await exchangeCodeForTokens(cfg.oidc, code, flow.redirectUri, flow.codeVerifier);
	} catch (err) {
		console.error('[auth] OIDC token exchange failed:', err);
		return loginErrorRedirect(req, 'token_exchange_failed');
	}

	let claims;
	try {
		claims = await verifyIdToken(cfg.oidc, tokens.id_token, flow.nonce);
	} catch (err) {
		console.error('[auth] OIDC id_token verification failed:', err);
		return loginErrorRedirect(req, 'token_verification_failed');
	}

	if (!isEmailAllowed(cfg.oidc, claims.email, claims.email_verified)) {
		audit({
			action: 'auth.login',
			actor: `oidc:${claims.email ?? claims.sub}`,
			outcome: 'denied',
			detail: 'email not allowed',
		});
		return loginErrorRedirect(req, 'email_not_allowed');
	}

	const subject = claims.sub;
	const rawGroups = claims[cfg.oidc.groupClaim];
	const allGroups: string[] = Array.isArray(rawGroups)
		? rawGroups.map(g => (typeof g === 'string' ? g.trim() : '')).filter(Boolean)
		: typeof rawGroups === 'string' && rawGroups.trim().length > 0
			? [rawGroups.trim()]
			: [];

	// To avoid exceeding cookie limits, only persist groups that are explicitly mapped
	let groups: string[] = [];
	const hasMapping =
		(cfg.oidc.adminGroups.length || 0) > 0 || Object.keys(cfg.oidc.groupGrants).length > 0;

	if (hasMapping) {
		groups = allGroups.filter(
			g =>
				cfg.oidc!.adminGroups.includes(g) ||
				Object.prototype.hasOwnProperty.call(cfg.oidc!.groupGrants, g),
		);
	}

	const { token } = await createSessionToken(cfg, 'OIDC', subject, cfg.sessionTtlSeconds, {
		email: claims.email,
		name: claims.name || claims.preferred_username,
		groups,
	});

	audit({
		action: 'auth.login',
		actor: `oidc:${claims.email ?? claims.sub}`,
		outcome: 'success',
	});

	const target = new URL(withBasePath(safeInternalPath(flow.next)), getPublicBaseURL(req.url));

	const res = NextResponse.redirect(target);
	res.cookies.set(SESSION_COOKIE, token, {
		...buildSessionCookieAttributes({
			ttlSeconds: cfg.sessionTtlSeconds,
			secure: isSecureRequest(req.url),
		}),
	});
	res.cookies.set(OIDC_FLOW_COOKIE, '', { path: COOKIE_PATH, maxAge: 0 });
	return res;
}
