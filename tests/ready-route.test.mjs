import test from 'node:test';
import assert from 'node:assert/strict';

const INTERNAL_ERROR = 'Could not connect to MongoDB: getaddrinfo EAI_AGAIN mongo.internal';

async function callReady(connection) {
	const originalMode = process.env.MONGONAUT_AUTH_MODE;
	process.env.MONGONAUT_AUTH_MODE = 'NONE';
	const { resetAuthConfigCache } = await import('@/lib/auth/config');
	resetAuthConfigCache();
	globalThis.mongonautController = { ensureConnection: async () => connection };
	try {
		const { GET } = await import('@/app/api/ready/route');
		const response = await GET();
		return { status: response.status, body: await response.json() };
	} finally {
		delete globalThis.mongonautController;
		if (originalMode === undefined) delete process.env.MONGONAUT_AUTH_MODE;
		else process.env.MONGONAUT_AUTH_MODE = originalMode;
		resetAuthConfigCache();
	}
}

test('readiness does not expose connection error details', async () => {
	const { status, body } = await callReady({ success: false, error: INTERNAL_ERROR });
	assert.equal(status, 503);
	assert.equal(body.status, 'unavailable');
	assert.equal(body.mongo, 'unreachable');
	assert.deepEqual(Object.keys(body).sort(), ['auth', 'mongo', 'status', 'version']);
	assert.ok(!JSON.stringify(body).includes('mongo.internal'));
});

test('readiness reports ready when MongoDB is connected', async () => {
	const { status, body } = await callReady({ success: true, data: undefined });
	assert.equal(status, 200);
	assert.equal(body.status, 'ready');
	assert.equal(body.mongo, 'connected');
});
