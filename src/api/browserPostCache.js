import { cachePostKey, mergeRecentPostCache } from '../utils/cacheRows.js';

export const BROWSER_CACHE_TTL_MS = 60 * 60 * 1000;
const DB = 'hive-cache-post-snapshots';
const STORE = 'temporary';
const KEY = 'current';
const MAX_ROWS = 12_000;
const MAX_BYTES = 18 * 1024 * 1024;

function openCache() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('IndexedDB is unavailable in this browser.'));
    const request = globalThis.indexedDB.open(DB, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      if (blocked) return request.result.close();
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('IndexedDB is blocked by another tab.'));
    };
  });
}

async function updateStore(apply) {
  const db = await openCache();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const request = store.get(KEY);
      let result;
      let failure;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Browser cache transaction failed.'));
      request.onsuccess = () => {
        try {
          result = apply(store, request.result);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

function isFresh(snapshot, now) {
  return Array.isArray(snapshot?.rows) && Number.isFinite(snapshot.expiresAt) && snapshot.expiresAt > now;
}

export function getBrowserPostSnapshot(now = Date.now()) {
  return updateStore((store, snapshot) => {
    if (isFresh(snapshot, now)) return snapshot;
    if (snapshot) store.delete(KEY);
    return null;
  });
}

export function clearBrowserPostSnapshot() {
  return updateStore(store => { store.delete(KEY); });
}

export function makeBrowserSnapshot({ source, fallbackRows = [], incoming, now = Date.now() }) {
  if (!['rpc', 'hafsql'].includes(source) || !Array.isArray(incoming)) {
    throw new Error('The provider returned an invalid post snapshot.');
  }
  if (source === 'rpc' && incoming.length === 0) {
    throw new Error('No recent posts were returned by Hive RPC.');
  }
  const history = new Map(fallbackRows.filter(cachePostKey).map(row => [cachePostKey(row), row]));
  const merged = mergeRecentPostCache(history, incoming, now, { allowEmpty: source === 'hafsql' });
  const encoder = new TextEncoder();
  const rows = [];
  let bytes = 0;
  for (const row of merged.rows) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (rows.length >= MAX_ROWS || bytes + size > MAX_BYTES) break;
    rows.push(row);
    bytes += size;
  }
  if (!rows.length && merged.rows.length) throw new Error('The provider data exceeds the browser cache budget.');
  return {
    source, rows, fetched: incoming.length, added: merged.added, savedAt: now,
    expiresAt: now + BROWSER_CACHE_TTL_MS, limited: rows.length < merged.rows.length,
  };
}

export function saveBrowserPostSnapshot({ source, fallbackRows, incoming, now = Date.now() }) {
  // One transaction keeps simultaneous tabs from overwriting the other's merge.
  return updateStore((store, previous) => {
    const snapshot = makeBrowserSnapshot({
      source, fallbackRows: isFresh(previous, now) ? previous.rows : fallbackRows, incoming, now,
    });
    store.put(snapshot, KEY);
    return snapshot;
  });
}
