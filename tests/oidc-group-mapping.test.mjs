import test from 'node:test';
import assert from 'node:assert/strict';

test('OIDC group mapping configuration', async () => {
	const { resetAuthConfigCache, getAuthConfig } = await import('@/lib/auth/config');
	// Set up environment
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'a'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';
		process.env.MONGONAUT_OIDC_GROUP_CLAIM = 'roles';
		process.env.MONGONAUT_OIDC_ADMIN_GROUPS = 'superadmins, platform-engineers ';
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			devs: [{ database: 'myapp', collection: '*', access: 'readWrite' }],
			analysts: [
				{ database: 'analytics', collection: 'metrics', access: 'read' },
				{ database: 'invalid_empty_db', collection: '' }, // should default collection to '*' and access to 'read'
			],
		});

		const cfg = getAuthConfig();

		assert.equal(cfg.mode, 'OIDC');
		assert.ok(cfg.oidc);
		assert.equal(cfg.oidc.groupClaim, 'roles');
		assert.deepEqual(cfg.oidc.adminGroups, ['superadmins', 'platform-engineers']);
		assert.deepEqual(cfg.oidc.groupGrants.devs, [
			{ database: 'myapp', collection: '*', access: 'readWrite' },
		]);
		assert.deepEqual(cfg.oidc.groupGrants.analysts, [
			{ database: 'analytics', collection: 'metrics', access: 'read' },
			{ database: 'invalid_empty_db', collection: '*', access: 'read' },
		]);
	} finally {
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC group mapping rejects invalid or malformed configurations', async () => {
	const { resetAuthConfigCache, getAuthConfig } = await import('@/lib/auth/config');
	const originalEnv = { ...process.env };
	try {
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'a'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';

		// 1. Invalid JSON
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = '{invalid_json}';
		assert.throws(() => getAuthConfig(), /Unexpected token|JSON/);

		// 2. Non-object value (e.g. array)
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify(['not', 'an', 'object']);
		assert.throws(() => getAuthConfig(), /must be a JSON object/);

		// 3. Grants value is not an array
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			devs: 'not an array',
		});
		assert.throws(() => getAuthConfig(), /must be an array/);

		// 4. Non-string collection type is rejected
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			devs: [{ database: 'analytics', collection: ['reports'], access: 'readWrite' }],
		});
		assert.throws(() => getAuthConfig(), /collection must be a string/);

		// 5. Non-object grant entry is rejected
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			devs: ['not-an-object'],
		});
		assert.throws(() => getAuthConfig(), /each grant entry must be an object/);

		// 6. Missing or empty database is rejected
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			devs: [{ collection: 'reports', access: 'read' }],
		});
		assert.throws(() => getAuthConfig(), /database must be a non-empty string/);

		// 7. Invalid access level is rejected
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			devs: [{ database: 'analytics', access: 'superAdmin' }],
		});
		assert.throws(() => getAuthConfig(), /access must be "read" or "readWrite"/);
	} finally {
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC rejects sessions when OIDC configuration is missing', async () => {
	const { resetAuthConfigCache, getAuthConfig } = await import('@/lib/auth/config');
	const sessionMod = await import('@/lib/auth/session');
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'a'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';

		const validCfg = getAuthConfig();
		const { token } = await sessionMod.createSessionToken(validCfg, 'OIDC', 'user-1', 3600);
		globalThis.__testCookieValue = token;

		// Verify readSessionToken succeeds when config is present
		const validSession = await sessionMod.readSessionToken(validCfg, token);
		assert.ok(validSession);

		// Now simulate restart with missing OIDC credentials
		resetAuthConfigCache();
		delete process.env.MONGONAUT_OIDC_ISSUER;
		delete process.env.MONGONAUT_OIDC_CLIENT_ID;
		delete process.env.MONGONAUT_OIDC_CLIENT_SECRET;

		const strippedCfg = getAuthConfig();
		// Both readSessionToken AND getAccessContext must reject the token
		const unreadSession = await sessionMod.readSessionToken(strippedCfg, token);
		assert.equal(unreadSession, null);

		const serverMod = await import('@/lib/auth/server?' + Date.now());
		const ctx = await serverMod.getAccessContext();
		assert.equal(ctx.authenticated, false);
	} finally {
		globalThis.__testCookieValue = undefined;
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC session binding changes when MONGONAUT_OIDC_GROUP_CLAIM changes', async () => {
	const { resetAuthConfigCache, getAuthConfig } = await import('@/lib/auth/config');
	const sessionMod = await import('@/lib/auth/session');
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'a'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';
		process.env.MONGONAUT_OIDC_ADMIN_GROUPS = 'admins';
		process.env.MONGONAUT_OIDC_GROUP_CLAIM = 'groups';

		const cfg1 = getAuthConfig();
		const { token } = await sessionMod.createSessionToken(cfg1, 'OIDC', 'user-1', 3600, {
			groups: ['admins'],
		});

		// Valid with cfg1
		const payload1 = await sessionMod.readSessionToken(cfg1, token);
		assert.ok(payload1);

		// Now change the group claim to 'roles'
		resetAuthConfigCache();
		process.env.MONGONAUT_OIDC_GROUP_CLAIM = 'roles';
		const cfg2 = getAuthConfig();

		// Should reject the token because binding signature changed
		const payload2 = await sessionMod.readSessionToken(cfg2, token);
		assert.equal(payload2, null);
	} finally {
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC group mapping handles prototype pollution safely', async () => {
	const { resetAuthConfigCache, getAuthConfig } = await import('@/lib/auth/config');
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'a'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = '{"__proto__": [{"database": "test", "access": "read"}]}';

		const cfg = getAuthConfig();
		assert.ok(cfg.oidc);
		// Should not pollute prototype
		assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'database'), false);
		// Should be prototype-free and not crash on toString
		const serverMod = await import('@/lib/auth/server?' + Date.now());
		const ctx = {
			mode: 'OIDC',
			authenticated: true,
			account: null,
			oidcGroups: ['toString', 'valueOf'],
		};
		assert.doesNotThrow(() => {
			serverMod.accessAllowed(ctx, { database: 'test', collection: 'users', write: false });
		});
	} finally {
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC session token persists groups claim', async () => {
	const secret = 'b'.repeat(32);
	const sessionMod = await import('@/lib/auth/session');

	const mockCfg = {
		mode: 'OIDC',
		secret,
		sessionTtlSeconds: 3600,
		staticPassword: null,
		oidc: {
			issuer: 'https://auth.example.com',
			clientId: 'test-client',
			clientSecret: 'test-secret',
			scopes: 'openid email',
			allowedEmails: null,
			redirectUrl: null,
			groupClaim: 'groups',
			adminGroups: ['admin'],
			groupGrants: {},
		},
	};

	const { token, payload } = await sessionMod.createSessionToken(
		mockCfg,
		'OIDC',
		'user-sub-123',
		3600,
		{
			email: 'user@example.com',
			name: 'Test User',
			groups: ['engineering', 'designers'],
		},
	);

	assert.ok(token);
	assert.deepEqual(payload.groups, ['engineering', 'designers']);

	const verified = await sessionMod.readSessionToken(mockCfg, token);
	assert.ok(verified);
	assert.equal(verified.sub, 'user-sub-123');
	assert.equal(verified.mode, 'OIDC');
	assert.deepEqual(verified.groups, ['engineering', 'designers']);
});

test('OIDC access authorization with group mapping', async () => {
	const { resetAuthConfigCache } = await import('@/lib/auth/config');
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'c'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';
		process.env.MONGONAUT_OIDC_GROUP_CLAIM = 'groups';
		process.env.MONGONAUT_OIDC_ADMIN_GROUPS = 'admin,ops';
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			engineering: [{ database: 'production', collection: '*', access: 'readWrite' }],
			support: [
				{ database: 'production', collection: 'tickets', access: 'readWrite' },
				{ database: 'production', collection: 'users', access: 'read' },
			],
		});

		const serverMod = await import('@/lib/auth/server?' + Date.now());

		// 1. Admin user has full access
		const adminCtx = {
			mode: 'OIDC',
			authenticated: true,
			account: null,
			oidcGroups: ['admin', 'employee'],
		};
		assert.equal(
			serverMod.accessAllowed(adminCtx, { database: 'production', collection: 'users', write: true }),
			true,
		);
		assert.equal(
			serverMod.accessAllowed(adminCtx, { database: 'billing', collection: 'invoices', write: true }),
			true,
		);
		assert.equal(serverMod.canAdministerInstance(adminCtx), true);

		// 2. Engineering group has readWrite on production.*
		const engCtx = {
			mode: 'OIDC',
			authenticated: true,
			account: null,
			oidcGroups: ['engineering'],
		};
		assert.equal(
			serverMod.accessAllowed(engCtx, { database: 'production', collection: 'users', write: true }),
			true,
		);
		assert.equal(
			serverMod.accessAllowed(engCtx, { database: 'production', collection: 'users', write: false }),
			true,
		);
		assert.equal(
			serverMod.accessAllowed(engCtx, { database: 'billing', collection: 'invoices', write: false }),
			false,
		);
		assert.equal(serverMod.canAdministerInstance(engCtx), false);

		// 3. Support group has readWrite on production.tickets, read on production.users
		const supportCtx = {
			mode: 'OIDC',
			authenticated: true,
			account: null,
			oidcGroups: ['support'],
		};
		assert.equal(
			serverMod.accessAllowed(supportCtx, {
				database: 'production',
				collection: 'tickets',
				write: true,
			}),
			true,
		);
		assert.equal(
			serverMod.accessAllowed(supportCtx, {
				database: 'production',
				collection: 'users',
				write: false,
			}),
			true,
		);
		assert.equal(
			serverMod.accessAllowed(supportCtx, {
				database: 'production',
				collection: 'users',
				write: true,
			}),
			false,
		);
		assert.equal(
			serverMod.accessAllowed(supportCtx, {
				database: 'production',
				collection: 'salaries',
				write: false,
			}),
			false,
		);
		assert.equal(serverMod.canAdministerInstance(supportCtx), false);

		// 4. User without matching groups is denied
		const unmappedCtx = {
			mode: 'OIDC',
			authenticated: true,
			account: null,
			oidcGroups: ['marketing'],
		};
		assert.equal(
			serverMod.accessAllowed(unmappedCtx, {
				database: 'production',
				collection: 'tickets',
				write: false,
			}),
			false,
		);
		assert.equal(serverMod.canAdministerInstance(unmappedCtx), false);
	} finally {
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC backwards compatibility when no group mapping is configured', async () => {
	const { resetAuthConfigCache } = await import('@/lib/auth/config');
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'd'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';
		delete process.env.MONGONAUT_OIDC_ADMIN_GROUPS;
		delete process.env.MONGONAUT_OIDC_GROUP_GRANTS;

		const serverMod = await import('@/lib/auth/server?' + Date.now());

		const ctx = {
			mode: 'OIDC',
			authenticated: true,
			account: null,
			oidcGroups: ['any-group'],
		};

		// Should retain legacy behavior: all authenticated OIDC users have full access
		assert.equal(
			serverMod.accessAllowed(ctx, { database: 'production', collection: 'users', write: true }),
			true,
		);
		assert.equal(serverMod.canAdministerInstance(ctx), true);
	} finally {
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});

test('OIDC requireAnyAccess and getAccessContext with session cookie', async () => {
	const { resetAuthConfigCache, getAuthConfig } = await import('@/lib/auth/config');
	const sessionMod = await import('@/lib/auth/session');
	const originalEnv = { ...process.env };
	try {
		resetAuthConfigCache();
		process.env.MONGONAUT_AUTH_MODE = 'OIDC';
		process.env.MONGONAUT_AUTH_SECRET = 'e'.repeat(32);
		process.env.MONGONAUT_OIDC_ISSUER = 'https://auth.example.com';
		process.env.MONGONAUT_OIDC_CLIENT_ID = 'test-client';
		process.env.MONGONAUT_OIDC_CLIENT_SECRET = 'test-secret';
		process.env.MONGONAUT_OIDC_GROUP_CLAIM = 'groups';
		process.env.MONGONAUT_OIDC_ADMIN_GROUPS = 'admins';
		process.env.MONGONAUT_OIDC_GROUP_GRANTS = JSON.stringify({
			engineers: [{ database: 'app', collection: '*', access: 'read' }],
		});

		const cfg = getAuthConfig();
		const serverMod = await import('@/lib/auth/server?' + Date.now());

		// 1. Session with mapped group ('engineers')
		const { token: engToken } = await sessionMod.createSessionToken(
			cfg,
			'OIDC',
			'user-1',
			3600,
			{ email: 'eng@example.com', groups: ['engineers'] },
		);
		globalThis.__testCookieValue = engToken;
		const engAccess = await serverMod.requireAnyAccess();
		assert.equal(engAccess.allowed, true);
		assert.equal(engAccess.ctx.mode, 'OIDC');
		assert.deepEqual(engAccess.ctx.oidcGroups, ['engineers']);

		// 2. Session with admin group ('admins')
		const { token: adminToken } = await sessionMod.createSessionToken(
			cfg,
			'OIDC',
			'user-2',
			3600,
			{ email: 'admin@example.com', groups: ['admins'] },
		);
		globalThis.__testCookieValue = adminToken;
		const adminAccess = await serverMod.requireAnyAccess();
		assert.equal(adminAccess.allowed, true);
		assert.equal(adminAccess.ctx.mode, 'OIDC');
		assert.deepEqual(adminAccess.ctx.oidcGroups, ['admins']);

		// 3. Session with unmapped group ('viewers')
		const { token: unmappedToken } = await sessionMod.createSessionToken(
			cfg,
			'OIDC',
			'user-3',
			3600,
			{ email: 'viewer@example.com', groups: ['viewers'] },
		);
		globalThis.__testCookieValue = unmappedToken;
		const unmappedAccess = await serverMod.requireAnyAccess();
		assert.equal(unmappedAccess.allowed, false);

		// 4. Session with no groups
		const { token: emptyToken } = await sessionMod.createSessionToken(
			cfg,
			'OIDC',
			'user-4',
			3600,
			{ email: 'empty@example.com', groups: [] },
		);
		globalThis.__testCookieValue = emptyToken;
		const emptyAccess = await serverMod.requireAnyAccess();
		assert.equal(emptyAccess.allowed, false);
	} finally {
		globalThis.__testCookieValue = undefined;
		process.env = originalEnv;
		resetAuthConfigCache();
	}
});
