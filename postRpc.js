import { cachePostKey } from './src/utils/cacheRows.js';

const BRIDGE = 'bridge.get_ranked_posts';
const CONDENSER = 'condenser_api.get_discussions_by_created';
const RPC_BATCH_SIZE = 20;
const BRIDGE_MAX_PAGES = 4;

async function requestRows(node, method, params, signal) {
  const response = await fetch(node, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  if (json?.error || !Array.isArray(json?.result)) throw new Error('Resposta inválida do nó Hive RPC');
  return json.result.filter(post => cachePostKey(post));
}

export async function fetchRecentHivePosts(nodes, wanted, signal = AbortSignal.timeout(30000)) {
  let best = { posts: [], node: '', method: '' };
  function consider(posts, node, method) {
    if (posts.length > best.posts.length) best = { posts, node, method };
  }

  for (const node of nodes) {
    if (signal.aborted) break;
    const unique = new Map();
    const seenCursors = new Set();
    let cursor;
    for (let page = 0; page < BRIDGE_MAX_PAGES && unique.size < wanted && !signal.aborted; page++) {
      const limit = Math.min(RPC_BATCH_SIZE, wanted - unique.size + (cursor ? 1 : 0));
      const params = { sort: 'created', observer: 'hive.blog', limit };
      if (cursor) Object.assign(params, { start_author: cursor.author, start_permlink: cursor.permlink });
      let posts;
      try {
        posts = await requestRows(node, BRIDGE, params, signal);
      } catch (error) {
        console.warn(`[HIVE-RPC] Falha ao consultar nó ${node}:`, error.message);
        break;
      }
      const before = unique.size;
      for (const post of posts) {
        const key = cachePostKey(post);
        if (!unique.has(key)) unique.set(key, post);
        if (unique.size === wanted) break;
      }
      if (unique.size === before) break;
      cursor = posts.at(-1);
      const key = cachePostKey(cursor);
      if (seenCursors.has(key)) break;
      seenCursors.add(key);
    }
    consider([...unique.values()], node, BRIDGE);
    if (best.posts.length === wanted) return best;
  }

  const fallbackLimit = Math.min(RPC_BATCH_SIZE, wanted);
  if (best.posts.length < fallbackLimit) {
    for (const node of nodes) {
      if (signal.aborted) break;
      try {
        const rows = await requestRows(node, CONDENSER, [{ limit: fallbackLimit, tag: '' }], signal);
        const unique = [...new Map(rows.map(row => [cachePostKey(row), row])).values()].slice(0, fallbackLimit);
        consider(unique, node, CONDENSER);
        if (best.posts.length === fallbackLimit) break;
      } catch (error) {
        console.warn(`[HIVE-RPC] Falha no método alternativo em ${node}:`, error.message);
      }
    }
  }
  return best;
}
