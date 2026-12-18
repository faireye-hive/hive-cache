import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parseCacheRow } from '../src/utils/cacheRows.js';
import { loadPostCache, mergePostCache, mergeRecentPostCache, replacePostCache } from '../postCacheStore.js';
import { fetchRecentHivePosts } from '../postRpc.js';

function post(n, overrides = {}) {
  return {
    author: 'test-author',
    permlink: `post-${n}`,
    title: `Post ${n}`,
    body: 'A line\nthen a "quoted phrase" and a backslash: \\.',
    created: '2026-12-17T12:00:00',
    ...overrides,
  };
}

function copyText(row) {
  return JSON.stringify(row).replaceAll('\\', '\\\\');
}

async function withCache(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'hive-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'data.json') };
}

test('decodes legacy COPY quotes and newlines, without rewriting valid JSON', () => {
  const row = post(1);
  assert.throws(() => JSON.parse(copyText(row)), SyntaxError);
  assert.deepEqual(parseCacheRow(copyText(row)), row);
  assert.deepEqual(parseCacheRow(JSON.stringify(row)), row);
  assert.equal(parseCacheRow('broken record'), null);
});

test('RPC merge retains valid history after a malformed entry and stabilizes flag IDs', async t => {
  const { file } = await withCache(t);
  const initial = [copyText(post(1, { id: 42 })), 'invalid', JSON.stringify(post(2, { id: 43 })), copyText(post(3, { id: 44 }))];
  await writeFile(file, initial.join('\n'));
  const { rows, skipped } = await loadPostCache(file);
  assert.deepEqual([...rows.values()].map(x => x.id), [42, 43, 44]);
  assert.equal(skipped, 1);

  const incoming = [post(1, { title: 'New revision', id: 9 }), post(4)];
  const merged = mergePostCache(rows, incoming);
  assert.equal(merged.added, 1);
  await replacePostCache(file, merged.rows);

  const reloaded = await loadPostCache(file);
  assert.equal(reloaded.skipped, 0);
  assert.equal(reloaded.rows.size, 4);
  assert.equal(reloaded.rows.get('test-author/post-1').id, 42);
  assert.equal(reloaded.rows.get('test-author/post-1').title, 'New revision');
  assert.equal(reloaded.rows.get('test-author/post-4').id, '@test-author/post-4');
});

test('failed publish leaves original cache intact and removes its staging file', async t => {
  const { dir, file } = await withCache(t);
  const original = JSON.stringify(post(1));
  await writeFile(file, original);
  async function* incomplete() {
    yield post(2);
    throw new Error('fixture sync failed');
  }
  await assert.rejects(replacePostCache(file, incomplete()), /fixture sync failed/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.deepEqual(await readdir(dir), ['data.json']);
});

test('completely unreadable cache is not silently replaced by fetched posts', async t => {
  const { file } = await withCache(t);
  await writeFile(file, 'corrupt\n');
  await assert.rejects(loadPostCache(file), /arquivo original foi preservado/);
  assert.equal(await readFile(file, 'utf8'), 'corrupt\n');
});

test('merges UTC RPC times with offset-bearing HAFSQL rows and puts invalid dates last', () => {
  const rows = [
    post(1, { created: '2026-12-17T09:01:00-03:00' }),
    post(2, { created: '2026-12-17T12:02:00' }),
    post(3, { created: 'invalid' }),
  ];
  assert.deepEqual(mergePostCache(new Map(), rows).rows.map(row => row.permlink), ['post-2', 'post-1', 'post-3']);
});

test('RPC retention keeps the inclusive seven-day UTC window and excludes invalid or future dates', async t => {
  const { file } = await withCache(t);
  const now = Date.parse('2026-12-17T12:00:00Z');
  const history = [
    post(1, { id: 41, created: '2026-12-10T12:00:00' }), // exact cutoff, Hive UTC
    post(2, { created: '2026-12-10T11:59:59.999Z' }), // one ms too old
    post(3, { id: 43, created: '2026-12-17T08:59:59-03:00' }),
    post(4, { created: 'unparseable' }),
    post(5, { created: '2026-12-17T12:00:00.001Z' }),
  ];
  await replacePostCache(file, history);
  const { rows } = await loadPostCache(file);
  const incoming = [
    post(3, { created: 'invalid', title: 'bad revision' }),
    post(6, { created: '2026-12-17T12:00:00Z' }),
    post(7, { created: '2026-12-10T08:59:59-03:00' }),
  ];
  const merged = mergeRecentPostCache(rows, incoming, now);
  assert.equal(merged.prunedCacheRows, 3);
  assert.equal(merged.retainedFetchedCount, 1);
  assert.equal(merged.added, 1);
  assert.deepEqual(merged.rows.map(row => row.permlink), ['post-6', 'post-3', 'post-1']);
  assert.equal(merged.rows[1].id, 43);
  assert.equal(merged.rows[1].title, 'Post 3');
  assert.equal(merged.rows[2].id, 41);
  await replacePostCache(file, merged.rows);
  assert.equal((await loadPostCache(file)).rows.size, 3);
});

test('a fetch with no usable timestamps does not expire the saved cache', async t => {
  const { file } = await withCache(t);
  const original = JSON.stringify(post(1, { created: '2026-01-01T01:00:00Z' })) + '\n';
  await writeFile(file, original);
  const { rows } = await loadPostCache(file);
  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.throws(() => mergeRecentPostCache(rows, [
    post(2, { created: null }),
    post(3, { created: '2026-11-31T12:00:00Z' }), // JS Date would normalize this
    post(4, { created: '2026-12-17T12:00:01Z' }),
  ], now), /cache original foi preservado/);
  assert.equal(await readFile(file, 'utf8'), original);
});

for (const includesCursor of [true, false]) {
  test(`follows RPC pagination when the cursor is ${includesCursor ? 'included' : 'not returned'}`, async t => {
    const calls = [];
    const rows = Array.from({ length: 60 }, (_, i) => post(i));
    t.mock.method(globalThis, 'fetch', async (_node, options) => {
      const { params } = JSON.parse(options.body);
      calls.push(params);
      const index = rows.findIndex(row => row.permlink === params.start_permlink);
      const start = index === -1 ? 0 : index + (includesCursor ? 0 : 1);
      return Response.json({ result: rows.slice(start, start + params.limit) });
    });
    const actual = await fetchRecentHivePosts(['https://fixture.invalid'], 60);
    assert.deepEqual(actual.posts, rows);
    assert.ok(calls.length <= 4);
    assert.ok(calls.every(call => call.limit <= 20));
  });
}

test('stops on a repeated RPC page and finds another node instead of counting duplicates', async t => {
  const calls = [];
  const rows = Array.from({ length: 35 }, (_, i) => post(i));
  t.mock.method(globalThis, 'fetch', async (node, options) => {
    const { params } = JSON.parse(options.body);
    calls.push(node);
    if (node.endsWith('repeated.invalid')) return Response.json({ result: rows.slice(0, 20) });
    const index = rows.findIndex(row => row.permlink === params.start_permlink);
    return Response.json({ result: rows.slice(Math.max(index, 0), Math.max(index, 0) + params.limit) });
  });
  const actual = await fetchRecentHivePosts(['https://repeated.invalid', 'https://healthy.invalid'], 35);
  assert.equal(calls.filter(node => node.endsWith('repeated.invalid')).length, 2);
  assert.equal(actual.node, 'https://healthy.invalid');
  assert.deepEqual(actual.posts, rows);
});

test('ignores malformed RPC rows and preserves the best partial page across failover', async t => {
  const rows = [post(1), post(2)];
  t.mock.method(globalThis, 'fetch', async (node, options) => {
    const { method, params } = JSON.parse(options.body);
    if (node.endsWith('partial.invalid') && method === 'bridge.get_ranked_posts' && !params.start_author) {
      return Response.json({ result: [null, rows[0], { author: 'test-author' }, rows[1], rows[0]] });
    }
    return new Response(null, { status: 503 });
  });
  const actual = await fetchRecentHivePosts(['https://partial.invalid', 'https://failed.invalid'], 20);
  assert.equal(actual.node, 'https://partial.invalid');
  assert.deepEqual(actual.posts, rows);
});

test('falls back to condenser when bridge is unavailable on every node', async t => {
  const rows = [post(1), post(2)];
  t.mock.method(globalThis, 'fetch', async (_node, options) => {
    const { method } = JSON.parse(options.body);
    return Response.json(method.startsWith('bridge.') ? { error: { message: 'unavailable' } } : { result: rows });
  });
  const actual = await fetchRecentHivePosts(['https://backup.invalid'], 25);
  assert.equal(actual.method, 'condenser_api.get_discussions_by_created');
  assert.deepEqual(actual.posts, rows);
});
