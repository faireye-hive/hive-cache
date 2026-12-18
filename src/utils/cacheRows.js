// Shared by the browser and server so both can read cache exports consistently.
export function parseCacheRow(line) {
  try {
    return JSON.parse(line);
  } catch {}

  // Older snapshots were written by PostgreSQL COPY TEXT, which doubles
  // every backslash of otherwise-valid JSON. Only retry if plain JSON fails.
  const unescapedCopyText = line.replaceAll('\\\\', '\\');
  if (unescapedCopyText !== line) {
    try {
      return JSON.parse(unescapedCopyText);
    } catch {}
  }

  // Preserve support for older exports with other invalid backslash escapes.
  const repaired = line.replace(/\\([^"\\\/bfnrtu])/g, '$1');
  if (repaired !== line) {
    try {
      return JSON.parse(repaired);
    } catch {}
  }

  return null;
}

export function cachePostKey(post) {
  if (
    typeof post?.author !== 'string' || !post.author.trim() ||
    typeof post?.permlink !== 'string' || !post.permlink.trim()
  ) {
    return null;
  }
  return `${post.author}/${post.permlink}`;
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
export function mergeRecentPostCache(existing, incoming, now = Date.now(), { allowEmpty = false } = {}) {
  const cutoff = now - POST_CACHE_RETENTION_HOURS * 60 * 60 * 1000;
  const recent = time => Number.isFinite(time) && time >= cutoff && time <= now;
  const retainedHistory = new Map(
    [...existing].filter(([, row]) => recent(timestamp(row.created))),
  );

  const usable = incoming
    .filter(cachePostKey)
    .map(row => ({ row, time: timestamp(row.created) }))
    .filter(({ time }) => Number.isFinite(time) && time <= now);
  if (!usable.length && !(allowEmpty && incoming.length === 0)) {
    throw new Error('No valid post timestamps were received; the existing cache was kept.');
  }
  const retainedIncoming = usable.filter(({ time }) => recent(time)).map(({ row }) => row);
  return {
    ...mergePostCache(retainedHistory, retainedIncoming),
    retainedFetchedCount: retainedIncoming.length,
    prunedCacheRows: existing.size - retainedHistory.size,
  };
}
