import assert from 'node:assert/strict';
import test from 'node:test';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
globalThis.document = { querySelectorAll: () => [] };

const { getCachedReputation, refreshConfirmedReputations, clearReputationCache } =
  await import('../src/api/reputationService.js');

test('explicit Hive RPC refresh reports only confirmed scores and leaves existing scores on a partial response', async t => {
  clearReputationCache();
  let partial = false;
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/reputations') writes++;
    const rows = JSON.parse(options.body);
    const result = rows.map(({ id, params }) => {
      if (partial && params.account === 'mock-beta') {
        return { id, result: { name: params.account, reputation: null } };
      }
      return { id, result: { name: params.account, reputation: partial ? 61 : 47 } };
    });
    return Response.json(result);
  });
  const accounts = ['mock-alpha', 'mock-beta', 'mock-alpha', 'not a Hive account'];
  assert.deepEqual(await refreshConfirmedReputations(accounts, { source: 'rpc' }), {
    resolved: 2, total: 2, cancelled: false, persisted: true,
  });
  partial = true;
  assert.deepEqual(await refreshConfirmedReputations(accounts, { source: 'rpc' }), {
    resolved: 1, total: 2, cancelled: false, persisted: true,
  });
  assert.equal(getCachedReputation('mock-beta'), 47);
  assert.equal(getCachedReputation('mock-alpha'), 61);
  assert.equal(writes, 0);
});

test('explicit HAFSQL refresh does not substitute fabricated scores for errors or empty bodies', async t => {
  clearReputationCache();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/mock-alpha')) return Response.json({ reputation: 72 });
    if (url.endsWith('/mock-beta')) return new Response('temporarily unavailable', { status: 503 });
    return new Response('');
  });
  const result = await refreshConfirmedReputations(['mock-alpha', 'mock-beta', 'mock-gamma'], { source: 'hafsql' });
  assert.equal(result.resolved, 1);
  assert.equal(result.total, 3);
  assert.equal(getCachedReputation('mock-alpha'), 72);
  assert.equal(getCachedReputation('mock-beta'), null);
  assert.equal(getCachedReputation('mock-gamma'), null);
});

test('an already stopped reputation refresh does not issue requests', async t => {
  const controller = new AbortController();
  controller.abort();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const result = await refreshConfirmedReputations(['mock-alpha'], { signal: controller.signal });
  assert.equal(result.cancelled, true);
  assert.equal(result.resolved, 0);
  assert.equal(fetch.mock.callCount(), 0);
});
