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

export function normalizeRpcPost(p) {
  let meta = {};
  try {
    const parsed = typeof p.json_metadata === 'string' ? JSON.parse(p.json_metadata) : p.json_metadata;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed;
  } catch (e) {
    meta = {};
  }

  const pendingVal = p.pending_payout_value ?? (typeof p.payout === 'number' ? `${p.payout.toFixed(3)} HBD` : '0.000 HBD');

  let parsedRep = null;
  if (typeof p.author_reputation === 'number' && !isNaN(p.author_reputation)) {
    parsedRep = Math.round(p.author_reputation);
  } else if (p.author_reputation) {
    const floatRep = parseFloat(p.author_reputation);
    if (!isNaN(floatRep)) parsedRep = Math.round(floatRep);
  }

  return {
    id: p.post_id || p.id,
    title: p.title || '',
    body: p.body || '',
    author: p.author,
    author_reputation: parsedRep,
    permlink: p.permlink,
    parent_author: p.parent_author || '',
    parent_permlink: p.parent_permlink || '',
    created: p.created,
    last_edited: p.updated || p.last_edited || p.created,
    cashout_time: p.cashout_time || '',
    remaining_till_cashout: '7 days',
    tags: Array.isArray(meta.tags) ? meta.tags : (p.category ? [p.category] : []),
    category: p.category || (Array.isArray(meta.tags) ? meta.tags[0] : ''),
    json_metadata: typeof p.json_metadata === 'object' ? JSON.stringify(p.json_metadata) : (p.json_metadata || '{}'),
    root_author: p.root_author || p.author,
    root_permlink: p.root_permlink || p.permlink,
    pending_payout_value: pendingVal,
    author_rewards: p.author_rewards || '0.000 HBD',
    total_payout_value: p.total_payout_value || '0.000 HBD',
    curator_payout_value: p.curator_payout_value || '0.000 HBD',
    beneficiary_payout_value: '0.000 HBD',
    total_rshares: p.net_rshares || 0,
    net_rshares: p.net_rshares || 0,
    total_vote_weight: 0,
    beneficiaries: p.beneficiaries || [],
    max_accepted_payout: p.max_accepted_payout || '1000000.000 HBD',
    percent_hbd: p.percent_hbd ?? 10000,
    allow_votes: p.allow_votes ?? true,
    allow_curation_rewards: p.allow_curation_rewards ?? true,
    deleted: false,
  };
}
