import { env, envInt } from '@/lib/env';
import { MIN_AUTH_SECRET_LENGTH } from '@/lib/auth/policy';
import type { Grant } from '@/lib/auth/accounts';

export type AuthMode = 'NONE' | 'STATIC_PASSWORD' | 'OIDC' | 'ACCOUNT';

export interface OidcConfig {
	issuer: string;
	clientId: string;
	clientSecret: string;
	scopes: string;
	allowedEmails: string[] | null;
	redirectUrl: string | null;
	groupClaim: string;
	adminGroups: string[];
	groupGrants: Record<string, Grant[]>;
}

export interface AuthConfig {
	mode: AuthMode;
	secret: string | null;
	sessionTtlSeconds: number;
	staticPassword: string | null;
	oidc: OidcConfig | null;
}

export interface ExternalURLInfo {
	url: string | null;
}

const VALID_MODES: AuthMode[] = ['NONE', 'STATIC_PASSWORD', 'OIDC', 'ACCOUNT'];

function readMode(): AuthMode {
	const raw = env('MONGONAUT_AUTH_MODE', 'ACCOUNT').trim().toUpperCase();
	if (!raw) return 'ACCOUNT';
	if ((VALID_MODES as string[]).includes(raw)) {
		return raw as AuthMode;
	}
	console.warn(`[auth] unknown MONGONAUT_AUTH_MODE "${raw}", falling back to ACCOUNT`);
	return 'ACCOUNT';
}

function parseGrantArray(grants: unknown): Grant[] {
	if (!Array.isArray(grants)) return [];
	const validGrants: Grant[] = [];
	for (const rawGrant of grants) {
		if (!rawGrant || typeof rawGrant !== 'object' || Array.isArray(rawGrant)) {
			console.error('[auth] MONGONAUT_OIDC_GROUP_GRANTS: each grant entry must be an object');
			throw new Error('Invalid MONGONAUT_OIDC_GROUP_GRANTS: each grant entry must be an object');
		}
		const g = rawGrant as Record<string, unknown>;

		if (typeof g.database !== 'string' || !g.database.trim()) {
			console.error('[auth] MONGONAUT_OIDC_GROUP_GRANTS: database must be a non-empty string');
			throw new Error('Invalid MONGONAUT_OIDC_GROUP_GRANTS: database must be a non-empty string');
		}

		if (g.collection !== undefined && typeof g.collection !== 'string') {
			console.error(`[auth] MONGONAUT_OIDC_GROUP_GRANTS: collection must be a string if specified`);
			throw new Error(
				'Invalid MONGONAUT_OIDC_GROUP_GRANTS: collection must be a string if specified',
			);
		}

		if (g.access !== undefined && g.access !== 'read' && g.access !== 'readWrite') {
			console.error(
				'[auth] MONGONAUT_OIDC_GROUP_GRANTS: access must be "read" or "readWrite" if specified',
			);
			throw new Error(
				'Invalid MONGONAUT_OIDC_GROUP_GRANTS: access must be "read" or "readWrite" if specified',
			);
		}

		const database = g.database.trim();
		const collection = typeof g.collection === 'string' ? g.collection.trim() : '';
		const access = g.access === 'readWrite' ? 'readWrite' : 'read';
		validGrants.push({ database, collection: collection || '*', access });
	}
	return validGrants;
}

function parseGroupGrants(raw: string): Record<string, Grant[]> {
	if (!raw) return Object.create(null);
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			console.error(
				'[auth] MONGONAUT_OIDC_GROUP_GRANTS must be a JSON object mapping group names to grant arrays',
			);
			throw new Error('Invalid MONGONAUT_OIDC_GROUP_GRANTS: must be a JSON object');
		}
		const result: Record<string, Grant[]> = Object.create(null);
		for (const [group, grants] of Object.entries(parsed)) {
			if (!Array.isArray(grants)) {
				console.error(
					`[auth] MONGONAUT_OIDC_GROUP_GRANTS: grants for group "${group}" must be an array`,
				);
				throw new Error(
					`Invalid MONGONAUT_OIDC_GROUP_GRANTS: grants for group "${group}" must be an array`,
				);
			}
			result[group] = parseGrantArray(grants);
		}
		return result;
	} catch (err) {
		console.error('[auth] Failed to parse MONGONAUT_OIDC_GROUP_GRANTS:', err);
		throw err;
	}
}

function readOidc(): OidcConfig | null {
	const issuer = env('MONGONAUT_OIDC_ISSUER', '').trim().replace(/\/$/, '');
	const clientId = env('MONGONAUT_OIDC_CLIENT_ID', '').trim();
	const clientSecret = env('MONGONAUT_OIDC_CLIENT_SECRET', '').trim();
	if (!issuer || !clientId || !clientSecret) {
		return null;
	}
	const scopes = env('MONGONAUT_OIDC_SCOPES', 'openid profile email').trim();
	const allowedRaw = env('MONGONAUT_OIDC_ALLOWED_EMAILS', '').trim();
	const allowedEmails = allowedRaw
		? allowedRaw
				.split(',')
				.map(e => e.trim().toLowerCase())
				.filter(Boolean)
		: null;
	const redirectUrl = env('MONGONAUT_OIDC_REDIRECT_URL', '').trim() || null;
	const groupClaim = env('MONGONAUT_OIDC_GROUP_CLAIM', 'groups').trim() || 'groups';
	const adminRaw = env('MONGONAUT_OIDC_ADMIN_GROUPS', '').trim();
	const adminGroups = adminRaw
		? adminRaw
				.split(',')
				.map(g => g.trim())
				.filter(Boolean)
		: [];
	const grantsRaw = env('MONGONAUT_OIDC_GROUP_GRANTS', '').trim();
	const groupGrants = parseGroupGrants(grantsRaw);
	return {
		issuer,
		clientId,
		clientSecret,
		scopes,
		allowedEmails,
		redirectUrl,
		groupClaim,
		adminGroups,
		groupGrants,
	};
}

let cached: AuthConfig | null = null;

export function resetAuthConfigCache(): void {
	cached = null;
}

export function getAuthConfig(): AuthConfig {
	if (cached) return cached;
	const mode = readMode();
	const rawSecret = env('MONGONAUT_AUTH_SECRET', '').trim();
	const secret = rawSecret.length >= MIN_AUTH_SECRET_LENGTH ? rawSecret : null;
	const sessionTtlSeconds = envInt('MONGONAUT_SESSION_TTL', 60 * 60 * 24, {
		min: 60,
		max: 60 * 60 * 24 * 365,
	});
	const staticPassword = env('MONGONAUT_AUTH_PASSWORD', '').trim() || null;
	const oidc = mode === 'OIDC' ? readOidc() : null;

	if (mode !== 'NONE' && rawSecret && !secret) {
		console.error(
			`[auth] MONGONAUT_AUTH_SECRET is only ${rawSecret.length} characters long, at least ${MIN_AUTH_SECRET_LENGTH} are required. Auth is disabled until it is replaced, generate one with: openssl rand -hex 32`,
		);
	}
	if (mode !== 'NONE' && !rawSecret) {
		console.error(
			'[auth] MONGONAUT_AUTH_SECRET must be set when MONGONAUT_AUTH_MODE is not NONE. Auth is disabled until configured.',
		);
	}
	if (mode === 'STATIC_PASSWORD' && !staticPassword) {
		console.error(
			'[auth] MONGONAUT_AUTH_PASSWORD must be set when MONGONAUT_AUTH_MODE=STATIC_PASSWORD.',
		);
	}
	if (mode === 'OIDC' && !oidc) {
		console.error(
			'[auth] MONGONAUT_OIDC_ISSUER, MONGONAUT_OIDC_CLIENT_ID and MONGONAUT_OIDC_CLIENT_SECRET must all be set when MONGONAUT_AUTH_MODE=OIDC.',
		);
	}

	cached = { mode, secret, sessionTtlSeconds, staticPassword, oidc };
	return cached;
}

export function isAuthEnabled(): boolean {
	const cfg = getAuthConfig();
	return cfg.mode !== 'NONE' && !!cfg.secret;
}

export interface PublicAuthInfo {
	mode: AuthMode;
	enabled: boolean;
	misconfigured: boolean;
}

export function getPublicAuthInfo(): PublicAuthInfo {
	const cfg = getAuthConfig();
	const enabled = isAuthEnabled();
	const misconfigured =
		cfg.mode !== 'NONE' &&
		(!cfg.secret ||
			(cfg.mode === 'STATIC_PASSWORD' && !cfg.staticPassword) ||
			(cfg.mode === 'OIDC' && !cfg.oidc));
	return { mode: cfg.mode, enabled, misconfigured };
}

let cachedExternalURL: ExternalURLInfo | null = null;

function readExternalURL(): string | null {
	const externalURL = env('MONGONAUT_EXTERNAL_URL', '').trim();
	if (!externalURL) return null;
	try {
		new URL(externalURL);
	} catch {
		console.error(`[auth] MONGONAUT_EXTERNAL_URL "${externalURL}" is not a valid URL, ignoring it`);
		return null;
	}
	return externalURL;
}

export function getExternalURLInfo(): ExternalURLInfo {
	if (!cachedExternalURL) cachedExternalURL = { url: readExternalURL() };
	return cachedExternalURL;
}

export function getPublicBaseURL(reqUrl: string): string {
	return getExternalURLInfo().url || reqUrl;
}
