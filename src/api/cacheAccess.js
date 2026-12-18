// The server decides whether this browser can update the host's shared cache.
// Keep operator tokens out of browser code, configuration and storage.
let access = 'checking';
let pendingCheck;
const listeners = new Set();
const syncButtonIds = ['syncBlockchainBtn', 'syncRpcBtn', 'btnModalSyncRpc', 'btnModalSyncHafsql'];

export function canWriteServerCache() {
  return access === 'writable';
}

export function subscribeServerCacheAccess(listener) {
  listeners.add(listener);
  listener(access);
  return () => listeners.delete(listener);
}

const descriptions = {
  checking: 'Checking access to the shared cache.',
  writable: '',
  readonly: 'Shared cache is read-only on this connection.',
  unavailable: 'Dashboard API unavailable. Existing cached data can still be reviewed.',
};

function applyAccess(status) {
  access = status;
  for (const id of syncButtonIds) {
    const button = document.getElementById(id);
    if (!button) continue;
    button.disabled = !canWriteServerCache();
    button.title = descriptions[status] || button.dataset?.cacheActionTitle || '';
  }
  for (const listener of listeners) listener(status);
}

export function initServerCacheAccess() {
  if (pendingCheck) return pendingCheck;
  applyAccess('checking');

  pendingCheck = (async () => {
    try {
      const response = await fetch('/api/health', {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) throw new Error('Dashboard API unavailable');
      const result = await response.json();
      applyAccess(result.cacheWritesAllowed === true ? 'writable' : 'readonly');
    } catch {
      applyAccess('unavailable');
    } finally {
      pendingCheck = null;
    }
  })();
  return pendingCheck;
}
