import type { NextRequest } from 'next/server';
import { envInt } from '@/lib/env';

interface Bucket {
	failures: number;
	firstFailureAt: number;
	lockedUntil: number | null;
	failuresByAccount: Map<string, number>;
}

interface RateLimitConfig {
	maxAttempts: number;
	windowMs: number;
	lockoutMs: number;
	globalMaxAttempts: number;
	globalWindowMs: number;
	trustedProxyHops: number;
}

let cachedConfig: RateLimitConfig | null = null;

function getConfig(): RateLimitConfig {
	if (cachedConfig) return cachedConfig;
	const windowSeconds = envInt('MONGONAUT_LOGIN_WINDOW_SECONDS', 15 * 60, { min: 1 });
	const lockoutSeconds = envInt('MONGONAUT_LOGIN_LOCKOUT_SECONDS', 15 * 60, { min: 1 });
	cachedConfig = {
		maxAttempts: envInt('MONGONAUT_LOGIN_MAX_ATTEMPTS', 5, { min: 1 }),
		windowMs: windowSeconds * 1000,
		lockoutMs: lockoutSeconds * 1000,
		globalMaxAttempts: envInt('MONGONAUT_LOGIN_GLOBAL_MAX_ATTEMPTS', 50, { min: 1 }),
		globalWindowMs: envInt('MONGONAUT_LOGIN_GLOBAL_WINDOW_SECONDS', 5 * 60, { min: 1 }) * 1000,
		trustedProxyHops: envInt('MONGONAUT_TRUSTED_PROXY_HOPS', 0, { min: 0, max: 10 }),
	};
	return cachedConfig;
}

const buckets = new Map<string, Bucket>();
const GLOBAL_KEY = '__global__';

let lastCleanup = 0;
function maybeCleanup(now: number) {
	if (now - lastCleanup < 60_000) return;
	lastCleanup = now;
	const cfg = getConfig();
	const idleLimit = Math.max(cfg.windowMs, cfg.lockoutMs, cfg.globalWindowMs);
	for (const [key, bucket] of buckets) {
		const expired =
			now - bucket.firstFailureAt > idleLimit && (!bucket.lockedUntil || bucket.lockedUntil <= now);
		if (expired) buckets.delete(key);
	}
}

export interface RateLimitDecision {
	allowed: boolean;
	retryAfterSeconds: number;
	remainingAttempts: number;
}

function evaluate(
	bucket: Bucket | undefined,
	now: number,
	maxAttempts: number,
	windowMs: number,
): RateLimitDecision {
	if (!bucket) return { allowed: true, retryAfterSeconds: 0, remainingAttempts: maxAttempts };
	if (bucket.lockedUntil && bucket.lockedUntil > now) {
		return {
			allowed: false,
			retryAfterSeconds: Math.ceil((bucket.lockedUntil - now) / 1000),
			remainingAttempts: 0,
		};
	}
	if (now - bucket.firstFailureAt > windowMs) {
		return { allowed: true, retryAfterSeconds: 0, remainingAttempts: maxAttempts };
	}
	return {
		allowed: true,
		retryAfterSeconds: 0,
		remainingAttempts: Math.max(0, maxAttempts - bucket.failures),
	};
}

export function checkLoginRateLimit(clientKey: string): RateLimitDecision {
	const cfg = getConfig();
	const now = Date.now();
	maybeCleanup(now);
	const perIp = evaluate(buckets.get(clientKey), now, cfg.maxAttempts, cfg.windowMs);
	if (!perIp.allowed) return perIp;
	const global = evaluate(buckets.get(GLOBAL_KEY), now, cfg.globalMaxAttempts, cfg.globalWindowMs);
	if (!global.allowed) return global;
	return {
		allowed: true,
		retryAfterSeconds: 0,
		remainingAttempts: Math.min(perIp.remainingAttempts, global.remainingAttempts),
	};
}

function bumpBucket(
	key: string,
	account: string,
	now: number,
	maxAttempts: number,
	windowMs: number,
	lockoutMs: number,
): Bucket {
	let bucket = buckets.get(key);
	const expired =
		!bucket ||
		(bucket.lockedUntil && bucket.lockedUntil <= now) ||
		now - bucket.firstFailureAt > windowMs;
	if (expired) {
		bucket = { failures: 0, firstFailureAt: now, lockedUntil: null, failuresByAccount: new Map() };
	}
	bucket!.failures += 1;
	bucket!.failuresByAccount.set(account, (bucket!.failuresByAccount.get(account) ?? 0) + 1);
	if (bucket!.failures >= maxAttempts) {
		bucket!.lockedUntil = now + lockoutMs;
	}
	buckets.set(key, bucket!);
	return bucket!;
}

function removeFailures(key: string, account: string, count: number, maxAttempts: number) {
	const bucket = buckets.get(key);
	const counted = bucket?.failuresByAccount.get(account) ?? 0;
	const removed = Math.min(count, counted);
	if (!bucket || removed === 0) return;
	if (removed === counted) bucket.failuresByAccount.delete(account);
	else bucket.failuresByAccount.set(account, counted - removed);
	bucket.failures -= removed;
	if (bucket.failures < maxAttempts) bucket.lockedUntil = null;
	if (bucket.failures <= 0) buckets.delete(key);
}

function undoBump(key: string, account: string, bucket: Bucket, maxAttempts: number) {
	if (buckets.get(key) === bucket) removeFailures(key, account, 1, maxAttempts);
}

function accountKey(account: string): string {
	return account.trim().toLowerCase().slice(0, 320);
}

function globalAccountKey(clientKey: string, account: string): string {
	return `${clientKey} ${accountKey(account)}`;
}

export type LoginAttempt =
	{ allowed: true; release: () => void } | { allowed: false; retryAfterSeconds: number };

export function beginLoginAttempt(clientKey: string, account: string): LoginAttempt {
	const decision = checkLoginRateLimit(clientKey);
	if (!decision.allowed) return { allowed: false, retryAfterSeconds: decision.retryAfterSeconds };

	const cfg = getConfig();
	const { client, global } = countFailure(clientKey, account);
	let released = false;
	return {
		allowed: true,
		release: () => {
			if (released) return;
			released = true;
			undoBump(clientKey, accountKey(account), client, cfg.maxAttempts);
			undoBump(GLOBAL_KEY, globalAccountKey(clientKey, account), global, cfg.globalMaxAttempts);
		},
	};
}

function countFailure(clientKey: string, account: string): { client: Bucket; global: Bucket } {
	const cfg = getConfig();
	const now = Date.now();
	return {
		client: bumpBucket(
			clientKey,
			accountKey(account),
			now,
			cfg.maxAttempts,
			cfg.windowMs,
			cfg.lockoutMs,
		),
		global: bumpBucket(
			GLOBAL_KEY,
			globalAccountKey(clientKey, account),
			now,
			cfg.globalMaxAttempts,
			cfg.globalWindowMs,
			cfg.globalWindowMs,
		),
	};
}

export function recordLoginFailure(clientKey: string, account: string): void {
	countFailure(clientKey, account);
}

export function recordLoginSuccess(clientKey: string, account: string): void {
	const cfg = getConfig();
	removeFailures(clientKey, accountKey(account), Infinity, cfg.maxAttempts);
	removeFailures(GLOBAL_KEY, globalAccountKey(clientKey, account), Infinity, cfg.globalMaxAttempts);
}

export function getClientKey(req: NextRequest): string {
	const hops = getConfig().trustedProxyHops;
	if (hops <= 0) return 'ip:direct';

	const forwarded = req.headers.get('x-forwarded-for');
	if (forwarded) {
		const chain = forwarded
			.split(',')
			.map(entry => entry.trim())
			.filter(Boolean);
		const index = chain.length - hops;
		const candidate = chain[index >= 0 ? index : 0];
		if (candidate) return `ip:${candidate}`;
	}

	const realIp = req.headers.get('x-real-ip');
	if (realIp?.trim()) return `ip:${realIp.trim()}`;
	return 'ip:unknown';
}

export function retryAfterHeaders(decision: RateLimitDecision): Record<string, string> {
	return decision.retryAfterSeconds > 0
		? { 'Retry-After': String(decision.retryAfterSeconds) }
		: {};
}
