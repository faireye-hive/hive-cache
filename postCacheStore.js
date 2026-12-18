import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { cachePostKey, parseCacheRow } from './src/utils/cacheRows.js';

async function* cachedLines(dataPath) {
  let pending = '';
  for await (const text of fs.createReadStream(dataPath, { encoding: 'utf8' })) {
    const lines = (pending + text).split('\n');
    pending = lines.pop();
    yield* lines;
  }
  if (pending) yield pending;
}

export async function loadPostCache(dataPath) {
  const rows = new Map();
  let skipped = 0;
  try {
    for await (const line of cachedLines(dataPath)) {
      if (!line.trim()) continue;
      const row = parseCacheRow(line);
      const key = cachePostKey(row);
      if (key) rows.set(key, row);
      else skipped++;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (skipped && !rows.size) {
    throw new Error('O cache existente está ilegível; o arquivo original foi preservado.');
  }
  return { rows, skipped };
}

export async function replacePostCache(dataPath, rows) {
  const temporary = `${dataPath}.${randomUUID()}.tmp`;
  async function* serializedRows() {
    for await (const row of rows) yield JSON.stringify(row) + '\n';
  }
  try {
    // Pipeline observes errors and propagates backpressure; only publish a
    // complete file in one rename, with a staging name private to this write.
    await pipeline(serializedRows(), fs.createWriteStream(temporary, { flags: 'wx' }));
    await fs.promises.rename(temporary, dataPath);
  } finally {
    await fs.promises.rm(temporary, { force: true }).catch(error => {
      console.warn('[CACHE] Temporary-file cleanup failed:', error.message);
    });
  }
}

export { mergePostCache, mergeRecentPostCache, POST_CACHE_RETENTION_HOURS } from './src/utils/cacheRows.js';
