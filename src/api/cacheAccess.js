// The server decides whether this browser can update the host's shared cache.
// Keep operator tokens out of browser code, configuration and storage.
let cacheWritesAllowed = false;

export function canWriteServerCache() {
  return cacheWritesAllowed;
}

const syncButtonIds = ['syncBlockchainBtn', 'syncRpcBtn', 'btnModalSyncRpc', 'btnModalSyncHafsql'];

export async function initServerCacheAccess() {
  const buttons = syncButtonIds.map(id => document.getElementById(id)).filter(Boolean);
  for (const button of buttons) button.disabled = true;

  let reason;
  try {
    const response = await fetch('/api/health', {
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error('Dashboard API unavailable');
    const result = await response.json();
    cacheWritesAllowed = result.cacheWritesAllowed === true;
    if (!cacheWritesAllowed) reason = 'Shared cache is read-only on this connection.';
  } catch {
    cacheWritesAllowed = false;
    reason = 'Dashboard API unavailable. Existing cached data can still be reviewed.';
  }

  for (const button of buttons) {
    button.disabled = !cacheWritesAllowed;
    if (reason) button.title = reason;
  }

  if (reason) {
    const status = document.getElementById('postsSyncStatus');
    if (status) {
      status.textContent = reason;
      status.style.display = 'block';
      status.setAttribute('role', 'status');
    }
    const label = document.getElementById('hybridSyncBtn');
    if (label) label.title = reason + ' Open for local reputation tools.';
  }
}
