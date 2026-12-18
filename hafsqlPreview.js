// Coalesce public requests to the fixed, bounded SQL lookup. Nothing is stored
// on disk; the short in-memory response is only to protect the upstream service.
export function createHafsqlPreview(read, { now = Date.now, ttlMs = 45000, cooldownMs = 10000 } = {}) {
  let pending;
  let last;
  let retryAt = 0;
  return async function preview() {
    if (last?.expiresAt > now()) return last.snapshot;
    if (pending) return pending;
    if (retryAt > now()) {
      throw Object.assign(new Error('HAFSQL is temporarily unavailable.'), {
        code: 'COOLDOWN', retryAfter: Math.max(1, Math.ceil((retryAt - now()) / 1000)),
      });
    }
    last = undefined;
    pending = Promise.resolve().then(read).then(snapshot => {
      const entry = { snapshot, expiresAt: now() + ttlMs };
      last = entry;
      setTimeout(() => { if (last === entry) last = undefined; }, ttlMs).unref?.();
      return snapshot;
    }).catch(error => {
      retryAt = now() + cooldownMs;
      throw error;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
