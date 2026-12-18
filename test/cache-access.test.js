import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canWriteServerCache, initServerCacheAccess } from '../src/api/cacheAccess.js';

test('shared cache controls follow the API capability without touching local tools', async t => {
  const buttonIds = ['syncBlockchainBtn', 'syncRpcBtn', 'btnModalSyncRpc', 'btnModalSyncHafsql'];
  const buttons = Object.fromEntries(buttonIds.map(id => [id, { disabled: false, title: '' }]));
  const status = { textContent: '', style: {}, setAttribute() {} };
  const modal = { disabled: false, title: '' };
  const elements = { ...buttons, postsSyncStatus: status, hybridSyncBtn: modal };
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
    assert.match(status.textContent, /read-only/);

    globalThis.fetch.mock.mockImplementation(async () => (
      new Response(JSON.stringify({ status: 'ok', cacheWritesAllowed: true }))
    ));
    await initServerCacheAccess();
    assert.equal(canWriteServerCache(), true);
    assert.ok(buttonIds.every(id => !buttons[id].disabled));
  } finally {
    delete globalThis.document;
  }
});
