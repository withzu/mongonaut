import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getAuthConfig } from '@/lib/auth/config';
import {
	buildSessionCookieAttributes,
	createSessionToken,
	isSecureRequest,
	SESSION_COOKIE,
} from '@/lib/auth/session';
import {
	beginLoginAttempt,
	checkLoginRateLimit,
	getClientKey,
	recordLoginSuccess,
	retryAfterHeaders,
} from '@/lib/auth/rate-limit';
import {
	dummyVerify,
	findAccountByEmail,
	verifyPassword,
	verifyRecovery,
	type AccountDoc,
} from '@/lib/auth/accounts';
import { safeInternalPath } from '@/lib/auth/redirect';
import { CROSS_SITE_ERROR, isSameOriginRequest } from '@/lib/auth/origin';
import { audit } from '@/lib/mongo/audit';

export const runtime = 'nodejs';

const STATIC_ACCOUNT = 'static-user';

function timingSafeEqualStrings(a: string, b: string): boolean {
	const enc = new TextEncoder();
	const aBytes = enc.encode(a);
	const bBytes = enc.encode(b);
	if (aBytes.length !== bBytes.length) return false;
	let diff = 0;
	for (let i = 0; i < aBytes.length; i++) diff |= aBytes[i] ^ bBytes[i];
	return diff === 0;
}

interface Credentials {
	email?: string;
	password: string;
}

async function readCredentials(req: NextRequest): Promise<Credentials> {
	const ct = req.headers.get('content-type') || '';
	if (ct.includes('application/json')) {
		const body = (await req.json().catch(() => null)) as {
			email?: unknown;
			password?: unknown;
		} | null;
		return {
			email: typeof body?.email === 'string' ? body.email : undefined,
			password: typeof body?.password === 'string' ? body.password : '',
		};
	}
	const form = await req.formData();
	const email = form.get('email');
	const password = form.get('password');
	return {
		email: typeof email === 'string' ? email : undefined,
		password: typeof password === 'string' ? password : '',
	};
}

function tooManyAttempts(retryAfterSeconds: number) {
	return NextResponse.json(
		{ ok: false, error: 'Too many attempts. Please try again later.' },
		{
			status: 429,
			headers: retryAfterHeaders({ allowed: false, retryAfterSeconds, remainingAttempts: 0 }),
		},
	);
}

// The failure itself is already counted by beginLoginAttempt.
function failureResponse(clientKey: string, message: string) {
	const after = checkLoginRateLimit(clientKey);
	if (!after.allowed) return tooManyAttempts(after.retryAfterSeconds);
	return NextResponse.json({ ok: false, error: message }, { status: 401 });
}

function successResponse(req: NextRequest, token: string, next: string, ttlSeconds: number) {
	const res = NextResponse.json({ ok: true, redirect: next });
	res.cookies.set(SESSION_COOKIE, token, {
		...buildSessionCookieAttributes({ ttlSeconds, secure: isSecureRequest(req.url) }),
	});
	return res;
}

export async function POST(req: NextRequest) {
	if (!isSameOriginRequest(req)) {
		return NextResponse.json({ ok: false, error: CROSS_SITE_ERROR }, { status: 403 });
	}
	const cfg = getAuthConfig();

	if (cfg.mode !== 'STATIC_PASSWORD' && cfg.mode !== 'ACCOUNT') {
		return NextResponse.json(
			{ ok: false, error: 'Password login is not enabled' },
			{ status: 400 },
		);
	}
	if (!cfg.secret) {
		return NextResponse.json(
			{ ok: false, error: 'Authentication is not properly configured' },
			{ status: 500 },
		);
	}

	const clientKey = getClientKey(req);
	const creds = await readCredentials(req);
	const next = safeInternalPath(new URL(req.url).searchParams.get('next'));

	if (cfg.mode === 'STATIC_PASSWORD') {
		if (!cfg.staticPassword) {
			return NextResponse.json(
				{ ok: false, error: 'Authentication is not properly configured' },
				{ status: 500 },
			);
		}
		const attempt = beginLoginAttempt(clientKey, STATIC_ACCOUNT);
		if (!attempt.allowed) return tooManyAttempts(attempt.retryAfterSeconds);
		if (!creds.password || !timingSafeEqualStrings(creds.password, cfg.staticPassword)) {
			audit({ action: 'auth.login', actor: 'static-password', outcome: 'denied' });
			return failureResponse(clientKey, 'Invalid password');
		}
		recordLoginSuccess(clientKey, STATIC_ACCOUNT);
		audit({ action: 'auth.login', actor: 'static-password', outcome: 'success' });
		const { token } = await createSessionToken(
			cfg,
			'STATIC_PASSWORD',
			'static-user',
			cfg.sessionTtlSeconds,
		);
		return successResponse(req, token, next, cfg.sessionTtlSeconds);
	}

	const attempt = beginLoginAttempt(clientKey, creds.email ?? '');
	if (!attempt.allowed) return tooManyAttempts(attempt.retryAfterSeconds);

	let account: AccountDoc | null = null;
	let valid = false;
	let recovery = false;
	try {
		account = creds.email ? await findAccountByEmail(creds.email) : null;
		if (account && !account.disabled) {
			valid = await verifyPassword(account.passwordHash, creds.password);
			if (!valid) recovery = await verifyRecovery(account, creds.password);
		} else {
			await dummyVerify(creds.password);
		}
	} catch (error) {
		attempt.release();
		throw error;
	}

	if (!account || account.disabled || (!valid && !recovery)) {
		audit({
			action: 'auth.login',
			actor: `account:${creds.email ?? 'unknown'}`,
			outcome: 'denied',
			detail: account?.disabled ? 'account disabled' : 'invalid credentials',
		});
		return failureResponse(clientKey, 'Invalid email or password');
	}

	recordLoginSuccess(clientKey, account.email);
	audit({
		action: 'auth.login',
		actor: `account:${account.email}`,
		outcome: 'success',
		detail: recovery ? 'recovery password' : undefined,
	});
	const { token } = await createSessionToken(
		cfg,
		'ACCOUNT',
		account._id.toString(),
		cfg.sessionTtlSeconds,
		{ email: account.email, name: account.name, ver: account.tokenVersion, recovery },
	);
	return successResponse(req, token, next, cfg.sessionTtlSeconds);
}
