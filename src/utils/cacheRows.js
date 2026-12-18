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
