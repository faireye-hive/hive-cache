import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { boundedInteger, CACHE_LIMITS, createCacheWritePolicy, resolveServerHost, securityHeaders, validateReputationUpdates } from './serverSecurity.js';
import { syncHiveBlockchainData, syncHiveRpcData, syncStatus, loadReputationsBackup, saveReputationsBackup, syncMissingReputations } from './blockchainSync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = resolveServerHost();
const cacheWritesAllowed = createCacheWritePolicy({ bindHost: HOST, adminToken: process.env.HIVE_CACHE_ADMIN_TOKEN });
const parseCacheWrite = express.json({ limit: '128kb' });
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.set(securityHeaders);
  next();
});

function requireCacheWrite(req, res, next) {
  if (!cacheWritesAllowed(req)) {
    return res.status(403).json({ success: false, error: 'Cache writes require a trusted local session or the server admin token.' });
  }
  next();
}

function postOnly(_req, res) {
  return res.set('Allow', 'POST').status(405).json({ success: false, error: 'Use POST for this operation.' });
}

function upstreamFailure(res, label, error) {
  console.error(`[${label}]`, error);
  return res.status(502).json({ success: false, error: 'Could not complete the cache operation. Check the server logs.' });
}

// Per-request capability; don't let a cache reuse a local response remotely.
app.get('/api/health', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ status: 'ok', cacheWritesAllowed: cacheWritesAllowed(req) });
});

// API endpoint to get current sync status
app.get('/api/blockchain-status', (req, res) => {
  const dataPath = path.join(__dirname, 'data.json');
  let fileStats = null;
  if (fs.existsSync(dataPath)) {
    const stat = fs.statSync(dataPath);
    fileStats = {
      sizeBytes: stat.size,
      sizeMB: (stat.size / (1024 * 1024)).toFixed(2),
      modifiedAt: stat.mtime.toISOString(),
    };
  }

  res.json({
    status: 'ok',
    sync: {
      isSyncing: syncStatus.isSyncing,
      lastSyncTime: syncStatus.lastSyncTime,
      lastPostCount: syncStatus.lastPostCount,
      lastDurationMs: syncStatus.lastDurationMs,
      lastError: syncStatus.lastError ? 'The last synchronization failed.' : null,
    },
    file: fileStats,
  });
});

// State-changing actions are POST only, authenticated before reading a JSON body.
const hafsqlSyncPaths = ['/api/sync-blockchain', '/api/sync'];
app.post(hafsqlSyncPaths, requireCacheWrite, parseCacheWrite, async (req, res) => {
  const hours = boundedInteger(req.query.hours ?? req.body?.hours ?? 168, CACHE_LIMITS.hafsqlHours);
  const limit = boundedInteger(req.query.limit ?? req.body?.limit ?? CACHE_LIMITS.hafsqlPosts, CACHE_LIMITS.hafsqlPosts);
  if (hours === null || limit === null) {
    return res.status(400).json({ success: false, error: `Use 1-${CACHE_LIMITS.hafsqlHours} hours and a limit of 1-${CACHE_LIMITS.hafsqlPosts} posts.` });
  }

  try {
    return res.json(await syncHiveBlockchainData({ hours, limit }));
  } catch (error) {
    return upstreamFailure(res, 'HAFSQL-SYNC', error);
  }
});
app.all(hafsqlSyncPaths, postOnly);

const rpcSyncPaths = ['/api/sync-rpc', '/api/sync-blockchain-rpc'];
app.post(rpcSyncPaths, requireCacheWrite, parseCacheWrite, async (req, res) => {
  const limit = boundedInteger(req.query.limit ?? req.body?.limit ?? 20, CACHE_LIMITS.rpcPosts);
  if (limit === null) {
    return res.status(400).json({ success: false, error: `Use a limit of 1-${CACHE_LIMITS.rpcPosts} posts.` });
  }

  try {
    return res.json(await syncHiveRpcData({ limit }));
  } catch (error) {
    return upstreamFailure(res, 'RPC-SYNC', error);
  }
});
app.all(rpcSyncPaths, postOnly);

// Explicit route for data.json with correct mime type
app.get('/data.json', (req, res) => {
  const dataPath = path.join(__dirname, 'data.json');
  if (fs.existsSync(dataPath)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.sendFile(dataPath);
  } else {
    res.status(404).send('data.json not found');
  }
});

// Explicit route for blacklist.json
app.get('/blacklist.json', (req, res) => {
  const blacklistPath = path.join(__dirname, 'blacklist.json');
  if (fs.existsSync(blacklistPath)) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.sendFile(blacklistPath);
  } else {
    res.json([]);
  }
});

// Explicit routes for reputations.json backup
app.get(['/reputations.json', '/api/reputations'], (req, res) => {
  const data = loadReputationsBackup();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.json(data);
});

// Only trusted operators can merge reputations into the server's shared cache.
app.post('/api/reputations', requireCacheWrite, parseCacheWrite, (req, res) => {
  const newReps = req.body?.reputations;
  if (!validateReputationUpdates(newReps)) {
    return res.status(400).json({ success: false, error: 'Provide a bounded object with Hive account names and integer reputation scores.' });
  }
  try {
    const updated = saveReputationsBackup(newReps);
    return res.json({ success: true, count: updated.count, lastUpdated: updated.lastUpdated });
  } catch (error) {
    return upstreamFailure(res, 'REPUTATION-BACKUP', error);
  }
});
app.all('/api/reputations', (_req, res) => res.set('Allow', 'GET, HEAD, POST').status(405).json({ success: false, error: 'Use GET or POST for this route.' }));

// Share one in-flight reputation refresh between manual requests and the scheduler.
let pendingReputationSync;
function syncReputationsOnce({ limit }) {
  if (!pendingReputationSync) {
    pendingReputationSync = syncMissingReputations({ limit }).finally(() => {
      pendingReputationSync = undefined;
    });
  }
  return pendingReputationSync;
}

app.post('/api/sync-reputations', requireCacheWrite, parseCacheWrite, async (req, res) => {
  const limit = boundedInteger(req.body?.limit ?? req.query.limit ?? 100, CACHE_LIMITS.reputationSync);
  if (limit === null) {
    return res.status(400).json({ success: false, error: `Use a limit of 1-${CACHE_LIMITS.reputationSync} accounts.` });
  }
  try {
    return res.json(await syncReputationsOnce({ limit }));
  } catch (error) {
    return upstreamFailure(res, 'REPUTATION-SYNC', error);
  }
});
app.all('/api/sync-reputations', postOnly);
app.use('/api', (_req, res) => res.status(404).json({ success: false, error: 'Unknown API endpoint.' }));

// Keep parser errors JSON and avoid reflecting the rejected request or stack.
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = [400, 413, 415].includes(err.status) ? err.status : 500;
  if (status === 500) console.error('[CACHE-API]', err);
  return res.status(status).json({
    success: false, error: status === 413 ? 'Request body is too large.'
      : status === 415 ? 'Unsupported request body type.'
        : status === 400 ? 'Invalid JSON request.' : 'Unexpected server error.',
  });
});

// Serve only the optimized Vite build. Source files and project data stay private.
const distPath = path.join(__dirname, 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath, { index: false }));
  app.get('*', (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
} else {
  app.get('*', (req, res) => {
    res.status(503).type('text/plain').send('Frontend is not built. Run npm run dev or npm run build.');
  });
}

app.listen(PORT, HOST, () => {
  console.log(`Hive Moderation Dashboard server running on http://${HOST}:${PORT}`);

  if (process.env.HIVE_CACHE_AUTO_SYNC === 'false') return;

  // Auto-enrich reputations backup on startup (non-blocking)
  setTimeout(async () => {
    try {
      console.log('[AUTO-REP] Initializing background reputation sync for missing authors...');
      const res = await syncReputationsOnce({ limit: 150 });
      console.log(`[AUTO-REP] Resolved ${res.newlyFetched || 0} reputations, total cached: ${res.totalCached || 0}`);
    } catch (e) {
      console.warn('[AUTO-REP] Non-critical reputation prefetch notice:', e.message);
    }
  }, 3000);

  // Schedule auto-sync every 60 minutes
  setInterval(async () => {
    try {
      console.log('[AUTO-SYNC] Running periodic sync from Hive blockchain...');
      await syncHiveBlockchainData();
      await syncReputationsOnce({ limit: 100 });
    } catch (err) {
      console.error('[AUTO-SYNC] Periodic sync error:', err.message);
    }
  }, 60 * 60 * 1000);
});

