import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canWriteServerCache, initServerCacheAccess, subscribeServerCacheAccess } from '../src/api/cacheAccess.js';

test('shared cache controls follow the API capability without touching local tools', async t => {
  const buttonIds = ['syncBlockchainBtn', 'syncRpcBtn', 'btnModalSyncRpc', 'btnModalSyncHafsql'];
  const buttons = Object.fromEntries(buttonIds.map(id => [id, { disabled: false, title: '' }]));
  const modal = { disabled: false, title: '' };
  const localReputation = { disabled: false };
  const elements = { ...buttons, hybridSyncBtn: modal, btnSyncRepRpc: localReputation };
  const states = [];
  const unsubscribe = subscribeServerCacheAccess(state => states.push(state));
  t.mock.method(globalThis, 'fetch', async path => {
    assert.equal(path, '/api/health');
    return new Response(JSON.stringify({ status: 'ok', cacheWritesAllowed: false }));
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { getElementById: id => elements[id] },
  });
  try {
    await initServerCacheAccess();
    assert.equal(canWriteServerCache(), false);
    assert.ok(buttonIds.every(id => buttons[id].disabled));
    assert.equal(modal.disabled, false);
    assert.equal(localReputation.disabled, false);
    assert.equal(states.at(-1), 'readonly');
    assert.match(buttons.syncRpcBtn.title, /read-only/);

    globalThis.fetch.mock.mockImplementation(async () => (
      new Response(JSON.stringify({ status: 'ok', cacheWritesAllowed: true }))
    ));
    await initServerCacheAccess();
    assert.equal(canWriteServerCache(), true);
    assert.ok(buttonIds.every(id => !buttons[id].disabled));
    assert.equal(states.at(-1), 'writable');

    globalThis.fetch.mock.mockImplementation(async () => new Response('Offline', { status: 503 }));
    await initServerCacheAccess();
    assert.equal(canWriteServerCache(), false);
    assert.ok(buttonIds.every(id => buttons[id].disabled));
    assert.equal(localReputation.disabled, false);
    assert.equal(states.at(-1), 'unavailable');
  } finally {
    unsubscribe();
    delete globalThis.document;
  }
});
