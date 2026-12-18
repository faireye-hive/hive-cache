import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadPostCache, mergeRecentPostCache, replacePostCache } from './postCacheStore.js';
import { fetchRecentHivePosts, normalizeRpcPost } from './postRpc.js';
import { parseCacheRow } from './src/utils/cacheRows.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const { Pool } = pg;

export const DB_CONFIG = {
  host: process.env.PGHOST || 'hafsql-sql.mahdiyari.info',
  port: parseInt(process.env.PGPORT || '5432', 10),
  database: process.env.PGDATABASE || 'haf_block_log',
  user: process.env.PGUSER || 'hafsql_public',
  password: process.env.PGPASSWORD || 'hafsql_public',
  connectionTimeoutMillis: 8000,
  statement_timeout: 12000,
  idleTimeoutMillis: 30000,
  max: 5,
};

let pool = null;

function getPool() {
  if (!pool) {
    pool = new Pool(DB_CONFIG);
    pool.on('error', (err) => {
      console.error('[HAFSQL] Unexpected pool error:', err.message);
    });
  }
  return pool;
}

export let syncStatus = {
  isSyncing: false,
  lastSyncTime: null,
  lastPostCount: 0,
  lastError: null,
  lastDurationMs: 0,
};

const HAFSQL_BATCH_HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;

async function* readHafsqlPosts(client, startTime, hours, limit, deadline = Infinity) {
  const first = startTime - hours * HOUR_MS;
  let remaining = limit;
  for (let end = startTime; end > first && remaining !== 0;) {
    const start = Math.max(first, end - HAFSQL_BATCH_HOURS * HOUR_MS);
    const params = [new Date(start).toISOString(), new Date(end).toISOString()];
    if (remaining !== null) params.push(remaining);

    if (Date.now() >= deadline) throw new Error('HAFSQL snapshot request timed out');
    const { rows } = await client.query({ text: `
      SELECT id, title, body, author, permlink, parent_author, parent_permlink, created,
             last_edited, cashout_time, remaining_till_cashout, tags, category,
             json_metadata, root_author, root_permlink, pending_payout_value, author_rewards,
             total_payout_value, curator_payout_value, beneficiary_payout_value,
             total_rshares, net_rshares, total_vote_weight, beneficiaries, max_accepted_payout,
             percent_hbd, allow_votes, allow_curation_rewards, deleted
      FROM hafsql.comments
      WHERE created >= $1 AND created < $2
        AND author NOT IN ('ai-summaries', 'kgakakillerg', 'taskmaster4450le', 'ben.haase', 'conscript', 'hivebuzz', 'pizzatoken', 'pizzabot', 'redditposh')
      ORDER BY created DESC
      ${remaining !== null ? 'LIMIT $3' : ''}
    `, values: params, ...(Number.isFinite(deadline) ? { query_timeout: Math.min(12000, Math.max(1, deadline - Date.now())) } : {}) });

    for (const row of rows) {
      const interval = row.remaining_till_cashout;
      if (interval && typeof interval === 'object') {
        row.remaining_till_cashout = `${interval.days || 0} days ${interval.hours || 0} hours`;
      }
      if (typeof row.pending_payout_value === 'number') {
        row.pending_payout_value = `${row.pending_payout_value.toFixed(3)} HBD`;
      }
      yield row;
    }

    if (remaining !== null) remaining -= rows.length;
    end = start;
  }
}

// Read-only snapshot for browsers. This code never opens a cache file for writing.
export async function readHafsqlBrowserSnapshot() {
  const now = Date.now();
  const limit = 12_000;
  const byteLimit = 18 * 1024 * 1024;
  const client = await getPool().connect();
  const rows = [];
  let bytes = 0;
  let limited = false;
  let failed;
  try {
    for await (const row of readHafsqlPosts(client, now, 168, limit + 1, now + 34_000)) {
      const size = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1;
      if (rows.length >= limit || bytes + size > byteLimit) {
        limited = true;
        break;
      }
      rows.push(row);
      bytes += size;
    }
    if (limited && !rows.length) throw new Error('HAFSQL data exceeds the browser response budget');
    return { source: 'hafsql', rows, limited, from: new Date(now - 168 * HOUR_MS).toISOString() };
  } catch (error) {
    failed = error;
    throw error;
  } finally {
    client.release(failed);
  }
}

// Download one day at a time and replace the cache only after all batches finish.
export async function syncHiveBlockchainData({ hours = 168, limit = null } = {}) {
  if (syncStatus.isSyncing) {
    throw new Error('A sincronização já está em andamento. Aguarde.');
  }

  syncStatus.isSyncing = true;
  syncStatus.lastError = null;
  const startTime = Date.now();
  const dataPath = path.join(__dirname, 'data.json');
  let client;
  let rowCount = 0;

  try {
    client = await getPool().connect();
    console.log(`[HAFSQL] Starting sync from Hive blockchain for last ${hours} hours...`);

    async function* countedRows() {
      for await (const row of readHafsqlPosts(client, startTime, hours, limit)) {
        rowCount++;
        yield row;
      }
    }

    await replacePostCache(dataPath, countedRows());

    const duration = Date.now() - startTime;
    syncStatus.lastSyncTime = new Date().toISOString();
    syncStatus.lastPostCount = rowCount;
    syncStatus.lastDurationMs = duration;
    console.log(`[HAFSQL] Successfully synced ${rowCount} posts in ${duration}ms!`);

    return {
      success: true,
      count: rowCount,
      durationMs: duration,
      timestamp: syncStatus.lastSyncTime,
      source: 'hafsql'
    };
  } catch (error) {
    console.error('[HAFSQL] Error during blockchain sync:', error);
    syncStatus.lastError = error.message;
    throw error;
  } finally {
    client?.release();
    syncStatus.isSyncing = false;
  }
}

const HIVE_RPC_NODES = [
  'https://api.hive.blog',
  'https://api.openhive.network',
  'https://api.deathwing.me',
  'https://rpc.mahdiyari.info',
];

/**
 * Sincroniza os posts mais recentes diretamente dos nós RPC da Hive Blockchain (SEM HAFSQL).
 * Sistema híbrido: atualiza e mescla no cache local (data.json).
 * IMPORTANTE: Os nós RPC da Hive impõem limite estrito de [1:20] posts por requisição.
 * Para buscar quantidades maiores (ex: 40 ou 60), faz paginação em lotes de 20.
 * @param {number} limit - Quantidade total de posts desejada (padrão: 20)
 */
export async function syncHiveRpcData({ limit = 20 } = {}) {
  if (syncStatus.isSyncing) {
    throw new Error('Uma sincronização já está em andamento. Aguarde.');
  }

  syncStatus.isSyncing = true;
  syncStatus.lastError = null;
  const startTime = Date.now();

  try {
    const totalWanted = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 60);
    console.log(`[HIVE-RPC] Sincronizando até ${totalWanted} posts via RPC direto (lotes seguros de máx 20 por requisição)...`);

    const { posts: rawPosts, node: usedNode } = await fetchRecentHivePosts(HIVE_RPC_NODES, totalWanted);

    if (rawPosts.length === 0) {
      throw new Error('Não foi possível obter dados dos nós RPC da Hive.');
    }

    // Normaliza posts para o formato esperado pelo dashboard
    const normalizedNewPosts = rawPosts.map(normalizeRpcPost);

    const dataPath = path.join(__dirname, 'data.json');
    const { rows: existing, skipped } = await loadPostCache(dataPath);
    if (skipped) console.warn(`[HIVE-RPC] ${skipped} linha(s) ilegível(is) foram ignoradas no cache anterior.`);
    const { rows: allMerged, added, retainedFetchedCount, prunedCacheRows } =
      mergeRecentPostCache(existing, normalizedNewPosts);
    await replacePostCache(dataPath, allMerged);

    const duration = Date.now() - startTime;
    syncStatus.lastSyncTime = new Date().toISOString();
    syncStatus.lastPostCount = allMerged.length;
    syncStatus.lastDurationMs = duration;

    console.log(`[HIVE-RPC] Sincronização RPC direta concluída via ${usedNode}: ${normalizedNewPosts.length} recebidos (${added} adicionados), ${allMerged.length} total.`);

    return {
      success: true,
      newPostsCount: normalizedNewPosts.length,
      addedPostsCount: added,
      retainedFetchedCount,
      prunedCacheRows,
      requestedCount: totalWanted,
      partial: normalizedNewPosts.length < totalWanted,
      skippedCacheRows: skipped,
      totalCount: allMerged.length,
      durationMs: duration,
      timestamp: syncStatus.lastSyncTime,
      source: 'rpc_direct',
      node: usedNode,
    };
  } catch (error) {
    console.error('[HIVE-RPC] Erro na sincronização via RPC:', error);
    syncStatus.lastError = error.message;
    throw error;
  } finally {
    syncStatus.isSyncing = false;
  }
}

const REPUTATIONS_FILE = path.join(__dirname, 'reputations.json');
const REPUTATIONS_TEMP = path.join(__dirname, 'reputations.json.tmp');

/**
 * Lê o arquivo de backup reputations.json
 */
export function loadReputationsBackup() {
  try {
    if (fs.existsSync(REPUTATIONS_FILE)) {
      const raw = fs.readFileSync(REPUTATIONS_FILE, 'utf8');
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        if (data.reputations && typeof data.reputations === 'object') {
          return data;
        }
        return {
          version: 1,
          lastUpdated: new Date().toISOString(),
          count: Object.keys(data).length,
          reputations: data,
        };
      }
    }
  } catch (err) {
    console.warn('[REPUTATION-BACKUP] Erro ao carregar reputations.json:', err.message);
  }
  return {
    version: 1,
    lastUpdated: new Date().toISOString(),
    count: 0,
    reputations: {},
  };
}

/**
 * Salva e mescla pontuações de reputação no arquivo de backup reputations.json
 * @param {Record<string, number>} newScores
 */
export function saveReputationsBackup(newScores) {
  if (!newScores || typeof newScores !== 'object') return null;

  const current = loadReputationsBackup();
  const reps = { ...current.reputations };
  let modified = false;

  for (const [author, score] of Object.entries(newScores)) {
    if (!author) continue;
    const cleanAuthor = String(author).trim().toLowerCase().replace(/^@/, '');
    const numScore = parseInt(score, 10);
    if (!isNaN(numScore)) {
      if (reps[cleanAuthor] !== numScore) {
        reps[cleanAuthor] = numScore;
        modified = true;
      }
    }
  }

  if (modified || !fs.existsSync(REPUTATIONS_FILE)) {
    const output = {
      version: 1,
      lastUpdated: new Date().toISOString(),
      count: Object.keys(reps).length,
      reputations: reps,
    };
    fs.writeFileSync(REPUTATIONS_TEMP, JSON.stringify(output, null, 2), 'utf8');
    fs.renameSync(REPUTATIONS_TEMP, REPUTATIONS_FILE);
    return output;
  }

  return current;
}

/**
 * Sincroniza reputações ausentes dos autores do data.json diretamente na blockchain
 * e persiste no arquivo reputations.json
 * @param {number} limit - Máximo de autores a sincronizar nesta rodada (padrão 100)
 */
export async function syncMissingReputations({ limit = 100 } = {}) {
  const currentBackup = loadReputationsBackup();
  const knownReps = currentBackup.reputations || {};

  // Lê autores únicos de data.json
  const dataPath = path.join(__dirname, 'data.json');
  if (!fs.existsSync(dataPath)) {
    return { success: false, error: 'data.json não encontrado' };
  }

  const readline = (await import('readline')).default;
  const rl = readline.createInterface({
    input: fs.createReadStream(dataPath),
    crlfDelay: Infinity,
  });

  const authorCounts = new Map();
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const p = parseCacheRow(line);
      if (typeof p?.author === 'string') {
        const a = p.author.toLowerCase().trim().replace(/^@/, '');
        authorCounts.set(a, (authorCounts.get(a) || 0) + 1);
      }
    } catch (e) {}
  }

  // Ordena autores pelos que mais postam primeiro
  const sortedMissing = [...authorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map((entry) => entry[0])
    .filter((author) => knownReps[author] === undefined);

  const toFetch = sortedMissing.slice(0, Math.min(limit, 200));
  if (toFetch.length === 0) {
    return {
      success: true,
      message: 'Todos os autores já estão com reputação em cache no backup!',
      totalCached: Object.keys(knownReps).length,
      newlyFetched: 0,
    };
  }

  const newlyFetched = {};
  const node = HIVE_RPC_NODES[0] || 'https://api.hive.blog';

  for (let i = 0; i < toFetch.length; i += 20) {
    const chunk = toFetch.slice(i, i + 20);
    const body = chunk.map((author, idx) => ({
      jsonrpc: '2.0',
      method: 'bridge.get_profile',
      params: { account: author },
      id: idx + 1,
    }));

    try {
      const res = await fetch(node, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (Array.isArray(json)) {
        json.forEach((item) => {
          if (item?.result?.name && item.result.reputation !== undefined) {
            const authorName = item.result.name.toLowerCase();
            const rep = Math.round(item.result.reputation);
            newlyFetched[authorName] = rep;
          }
        });
      }
    } catch (err) {
      console.warn('[REPUTATION-BACKUP] Erro no lote de reputações:', err.message);
    }
  }

  const updatedBackup = saveReputationsBackup(newlyFetched);

  return {
    success: true,
    newlyFetched: Object.keys(newlyFetched).length,
    totalCached: updatedBackup.count,
    remainingMissing: sortedMissing.length - Object.keys(newlyFetched).length,
  };
}

