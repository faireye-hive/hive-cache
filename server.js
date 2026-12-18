import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveServerHost, securityHeaders } from './serverSecurity.js';
import { readHafsqlBrowserSnapshot } from './blockchainSync.js';
import { createHafsqlPreview } from './hafsqlPreview.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const host = resolveServerHost();
const port = process.env.PORT || 3000;
const retired = ['/api/sync-blockchain', '/api/sync', '/api/sync-rpc', '/api/sync-blockchain-rpc', '/api/sync-reputations'];

export function createApp({ readHafsql = readHafsqlBrowserSnapshot } = {}) {
  const app = express();
  const preview = createHafsqlPreview(readHafsql);

  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set(securityHeaders); next(); });

  app.get('/api/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'ok', cacheWritesAllowed: false, hafsqlPreview: true });
  });

  app.head('/api/hafsql/posts', (_req, res) => res.set('Allow', 'GET').sendStatus(405));
  app.get('/api/hafsql/posts', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const result = await preview();
      res.json({ ...result, success: true });
    } catch (error) {
      if (error.code === 'COOLDOWN') {
        res.set('Retry-After', String(error.retryAfter));
        return res.status(503).json({ success: false, error: 'HAFSQL is temporarily unavailable. Try again shortly.' });
      }
      console.warn('[HAFSQL read]', error.code || 'READ_FAILED', error.message);
      res.status(502).json({ success: false, error: 'Could not read HAFSQL. Your browser cache was not changed.' });
    }
  });
  app.all('/api/hafsql/posts', (_req, res) => res.set('Allow', 'GET').sendStatus(405));

  const noServerWrites = (_req, res) => {
    res.status(410).json({ success: false, error: 'Server cache writes were removed. Update the browser cache from the dashboard.' });
  };
  app.all(retired, noServerWrites);
  app.post('/api/reputations', noServerWrites);

  // Read-only seeds for visitors with no local browser snapshot.
  app.get('/data.json', (_req, res) => res.type('text/plain').sendFile(path.join(root, 'data.json')));
  app.get('/blacklist.json', (_req, res) => res.sendFile(path.join(root, 'blacklist.json')));
  app.get(['/reputations.json', '/api/reputations'], (_req, res) => res.sendFile(path.join(root, 'reputations.json')));
  app.get('/api/blockchain-status', async (_req, res) => {
    const stat = await fs.promises.stat(path.join(root, 'data.json')).catch(() => null);
    res.json({
      status: 'ok',
      sync: { isSyncing: false, lastSyncTime: null },
      file: stat ? { sizeBytes: stat.size, sizeMB: (stat.size / 1024 / 1024).toFixed(2), modifiedAt: stat.mtime.toISOString() } : null,
    });
  });
  app.use('/api', (_req, res) => res.status(404).json({ success: false, error: 'Unknown API endpoint.' }));

  const dist = path.join(root, 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    app.get('*', (_req, res) => res.status(503).type('text/plain').send('Frontend is not built. Run npm run dev or npm run build.'));
  }
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status === 404 ? 404 : 500;
    return res.status(status).json({ success: false, error: status === 404 ? 'Snapshot not found.' : 'Unexpected server error.' });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createApp().listen(port, host, () => console.log(`Hive Moderation Dashboard listening on ${host}:${port}`));
}
