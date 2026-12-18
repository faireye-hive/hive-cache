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

export const POST_CACHE_RETENTION_HOURS = 168;

function timestamp(value) {
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4})-(\d\d)-(\d\d)[T ]\d\d:\d\d:\d\d(?:\.\d+)?(Z|[+-]\d\d:\d\d)?$/i.exec(value.trim());
  if (!match) return NaN;
  const [, year, month, day, zone] = match;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > (days[month - 1] || 0)) return NaN;

  // Hive timestamps without a zone are UTC, not the process's local time.
  return Date.parse(value.trim().replace(' ', 'T') + (zone ? '' : 'Z'));
}

export function mergePostCache(existing, incoming) {
  const merged = new Map(existing);
  let added = 0;
  for (const row of incoming) {
    const key = cachePostKey(row);
    if (!key) continue;
    const previous = merged.get(key);
    if (!previous) added++;
    // Local moderation flags are keyed by this ID, not by author/permlink.
    merged.set(key, { ...row, id: previous?.id ?? row.id ?? `@${key}` });
  }
  const rows = [...merged.values()].sort((a, b) => (timestamp(b.created) || 0) - (timestamp(a.created) || 0));
  return { rows, added };
}

// Keep the inclusive 168-hour UTC window without letting a bad incoming
// timestamp replace an older revision of the same post that is still recent.
export function mergeRecentPostCache(existing, incoming, now = Date.now()) {
  const cutoff = now - POST_CACHE_RETENTION_HOURS * 60 * 60 * 1000;
  const recent = time => Number.isFinite(time) && time >= cutoff && time <= now;
  const retainedHistory = new Map(
    [...existing].filter(([, row]) => recent(timestamp(row.created))),
  );

  const usable = incoming
    .filter(cachePostKey)
    .map(row => ({ row, time: timestamp(row.created) }))
    .filter(({ time }) => Number.isFinite(time) && time <= now);
  if (!usable.length) {
    throw new Error('Os nós Hive RPC não retornaram posts com data válida; o cache original foi preservado.');
  }
  const retainedIncoming = usable.filter(({ time }) => recent(time)).map(({ row }) => row);
  return {
    ...mergePostCache(retainedHistory, retainedIncoming),
    retainedFetchedCount: retainedIncoming.length,
    prunedCacheRows: existing.size - retainedHistory.size,
  };
}
