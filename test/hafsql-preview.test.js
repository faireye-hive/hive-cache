import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from '../server.js';
import { createHafsqlPreview } from '../hafsqlPreview.js';

test('anonymous Express HAFSQL reads do not touch cache seed files', async t => {
  let calls = 0;
  const row = { author: 'garden', permlink: 'tulips', created: new Date().toISOString() };
  const app = createApp({ readHafsql: async () => { calls++; return { source: 'hafsql', rows: [row] }; } });
  const files = ['../data.json', '../reputations.json'].map(name => new URL(name, import.meta.url));
  const before = await Promise.all(files.map(file => readFile(file)));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const make = (url, method = 'GET') => fetch(base + url, { method });
  const responses = await Promise.all([make('/api/hafsql/posts'), make('/api/hafsql/posts')]);
  for (const r of responses) {
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await r.json()).rows, [row]);
  }
  assert.equal(calls, 1);
  assert.equal((await make('/api/hafsql/posts', 'POST')).status, 405);
  assert.equal((await make('/api/hafsql/posts', 'HEAD')).status, 405);
  for (const route of ['/api/sync-blockchain', '/api/sync-rpc', '/api/reputations', '/api/sync-reputations']) {
    assert.equal((await make(route, 'POST')).status, 410);
  }
  assert.equal(calls, 1);
  assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before);
});

test('an upstream failure imposes a temporary cooldown, then permits retry', async () => {
  let now = 0;
  let attempts = 0;
  const read = createHafsqlPreview(async () => {
    if (++attempts === 1) throw new Error('Fixture offline');
    return { rows: [] };
  }, { now: () => now });
  await assert.rejects(read(), /Fixture offline/);
  await assert.rejects(read(), { code: 'COOLDOWN' });
  assert.equal(attempts, 1);
  now += 10000;
  assert.deepEqual(await read(), { rows: [] });
});
