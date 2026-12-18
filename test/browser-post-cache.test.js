import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBrowserSnapshot, BROWSER_CACHE_TTL_MS } from '../src/api/browserPostCache.js';

const now = Date.parse('2026-12-17T18:00:00Z');
const row = (permlink, hours, id) => ({
  author: 'garden', permlink, created: new Date(now - hours * 3600000).toISOString(), id,
});

test('local refresh merges identities, drops old posts and has an hour lifetime', () => {
  const saved = makeBrowserSnapshot({
    source: 'rpc', now,
    fallbackRows: [row('recent', 5, 44), row('expired', 169, 45), row('cutoff', 168, 46)],
    incoming: [row('recent', 4, 99), row('new', 1, 50)],
  });
  assert.deepEqual(saved.rows.map(r => [r.permlink, r.id]), [['new', 50], ['recent', 44], ['cutoff', 46]]);
  assert.equal(saved.expiresAt - saved.savedAt, BROWSER_CACHE_TTL_MS);
  assert.equal(saved.added, 1);
});

test('an empty HAFSQL result keeps recent existing rows, while malformed rows fail', () => {
  const options = { source: 'hafsql', now, fallbackRows: [row('recent', 1, 4)], incoming: [] };
  assert.deepEqual(makeBrowserSnapshot(options).rows, options.fallbackRows);
  assert.throws(() => makeBrowserSnapshot({ ...options, incoming: [null] }), /valid post timestamps/);
  assert.throws(() => makeBrowserSnapshot({ ...options, source: 'rpc' }), /No recent posts/);
});
