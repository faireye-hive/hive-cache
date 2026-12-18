// src/api/dataLoader.js

import { setAllPosts, allPosts } from '../config.js';
export { allPosts };
import { updatePostsDisplay, updateFlaggedCount, updateAppFilterDropdown, updateDomainFilterDropdown } from '../ui/domHelpers.js';
import { showNotification } from '../ui/notifications.js';
import { loadRankingByPosts, loadRankingByPayout, precalculateAuthorStats, updateCachedStatistics } from '../utils/statsCalculators.js';
import { updateSystemStatus } from '../ui/domHelpers.js';
import { seedReputationCacheFromPosts } from './reputationService.js';
import { refreshBlacklistRanking } from '../moderation/blacklistRanking.js';
import { parseCacheRow } from '../utils/cacheRows.js';
import { fetchRecentHivePosts, normalizeRpcPost } from '../../postRpc.js';
import { getBrowserPostSnapshot, saveBrowserPostSnapshot } from './browserPostCache.js';


const BLACKLIST_FILE_PATH = './blacklist.json';

export let AUTHOR_BLACKLIST = new Set();

export async function loadInitialData() {
  await loadPosts();
  await loadBlacklist();
  loadRankingByPosts();
  loadRankingByPayout();
  updateFlaggedCount();
}

async function readCachedPosts(response) {
  const posts = [];
  let pending = "";
  let lineNumber = 0;

  function append(line) {
    lineNumber++;
    if (!line.trim()) return;
    const post = parseCacheRow(line);
    if (post && typeof post.author === "string") {
      posts.push(post);
    } else {
      console.warn(`Skipped invalid cache entry on line ${lineNumber}`);
    }
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (pending + value).split("\n");
      pending = lines.pop();
      lines.forEach(append);
    }
    if (pending) append(pending);
    return posts;
  } finally {
    reader.releaseLock();
  }
}

let visibleSnapshot = null;
let expirationTimer;
let loadGeneration = 0;
let pendingSync;

export function getVisiblePostSnapshot() { return visibleSnapshot; }

function presentPosts(data, snapshot = null) {
  visibleSnapshot = snapshot;
  clearTimeout(expirationTimer);
  if (snapshot) {
    expirationTimer = setTimeout(() => { void loadPosts(); }, Math.max(0, snapshot.expiresAt - Date.now()));
  }
  setAllPosts(data);
  precalculateAuthorStats();
  seedReputationCacheFromPosts(data);
  updateAppFilterDropdown();
  updateDomainFilterDropdown();
  updatePostsDisplay();
  updateSystemStatus();

  document.getElementById('cacheCount').textContent = allPosts.length;
  document.getElementById('lastUpdate').textContent = snapshot
    ? new Date(snapshot.savedAt).toLocaleTimeString()
    : 'Bundled snapshot';
  if (document.getElementById('stats-section')?.classList.contains('active')) updateCachedStatistics();
  refreshBlacklistRanking();
}

export async function loadPosts({ notify = true, preserveOnFailure = false } = {}) {
  const generation = ++loadGeneration;
  const loadingElement = document.getElementById('loadingPosts');
  loadingElement.classList.remove('hidden');
  try {
    const snapshot = await getBrowserPostSnapshot().catch(() => null);
    if (generation !== loadGeneration) return true;
    if (snapshot) {
      presentPosts(snapshot.rows, snapshot);
      return true;
    }
    if (visibleSnapshot && visibleSnapshot.expiresAt <= Date.now()) {
      visibleSnapshot = null;
      setAllPosts([]);
    }
    const response = await fetch('./data.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const rows = await readCachedPosts(response);
    if (generation !== loadGeneration) return true;
    presentPosts(rows);
    return true;
  } catch (error) {
    if (generation !== loadGeneration) return true;
    console.warn('Could not load cached posts:', error.message);
    if (notify) showNotification('Could not load saved posts. Use Reload to try again.', 'error');
    if (preserveOnFailure && allPosts.length) return false;
    document.getElementById('postsContainer').textContent = 'No cached posts could be loaded. Use Reload to try again.';
    return false;
  } finally {
    if (generation === loadGeneration) loadingElement.classList.add('hidden');
  }
}

export async function showCacheStats() {
  const snapshot = visibleSnapshot;
  showNotification(snapshot
    ? `${allPosts.length.toLocaleString()} posts in IndexedDB. Expires at ${new Date(snapshot.expiresAt).toLocaleTimeString()}.`
    : `${allPosts.length.toLocaleString()} posts from the bundled snapshot. No browser snapshot is loaded.`, 'info');
}

const RPC_NODES = ['https://api.hive.blog', 'https://api.openhive.network', 'https://api.deathwing.me', 'https://rpc.mahdiyari.info'];

async function readHafsql() {
  const response = await fetch('/api/hafsql/posts', {
    cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(45000),
  });
  if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('HAFSQL requires the dashboard’s Express server; static hosting supports direct Hive RPC only.');
  }
  const payload = await response.json();
  if (!response.ok || payload.success !== true || !Array.isArray(payload.rows)) {
    throw new Error(response.status === 503 ? 'HAFSQL is temporarily unavailable. Try again shortly.' : 'HAFSQL could not be read.');
  }
  return { incoming: payload.rows, limited: payload.limited === true };
}

function refreshBrowserCache(source, query, notify) {
  if (pendingSync) return Promise.reject(new Error('A browser refresh is already running.'));
  pendingSync = Promise.resolve().then(async () => {
    try {
      if (!globalThis.indexedDB) throw new Error('IndexedDB is unavailable in this browser.');
      const { incoming, limited, partial } = await query();
      const snapshot = await saveBrowserPostSnapshot({ source, fallbackRows: allPosts, incoming });
      ++loadGeneration;
      document.getElementById('loadingPosts')?.classList.add('hidden');
      let viewUpdated = true;
      try {
        presentPosts(snapshot.rows, snapshot);
        loadRankingByPosts();
        loadRankingByPayout();
      } catch (renderError) {
        viewUpdated = false;
        console.warn('Posts were saved, but the view did not refresh:', renderError.message);
      }
      if (notify) showNotification(
        viewUpdated ? `${snapshot.rows.length.toLocaleString()} posts in this browser’s temporary cache.` : 'Posts saved in IndexedDB. Use Reload to update this view.',
        viewUpdated && !limited && !partial && !snapshot.limited ? 'success' : 'warning',
      );
      return { ...snapshot, limited: limited || snapshot.limited, partial, viewUpdated };
    } catch (error) {
      if (notify) showNotification(`Refresh failed: ${error.message}`, 'error');
      throw error;
    }
  }).finally(() => { pendingSync = undefined; });
  return pendingSync;
}

export function syncBlockchainFromNetwork(_hours = 168, { notify = true } = {}) {
  return refreshBrowserCache('hafsql', readHafsql, notify);
}

export function syncBlockchainRpcFromNetwork(limit = 20, { notify = true } = {}) {
  const requested = Number.isSafeInteger(limit) ? Math.min(60, Math.max(1, limit)) : 20;
  return refreshBrowserCache('rpc', async () => {
    const { posts } = await fetchRecentHivePosts(RPC_NODES, requested);
    if (!posts.length) throw new Error('Hive RPC did not return posts. Recheck the connection and try again.');
    return { incoming: posts.map(normalizeRpcPost), partial: posts.length < requested };
  }, notify);
}

export async function clearCache() {
  return new Promise((resolve) => {
    const keys = ["flaggedPosts", "mutedUsers", "moderationSettings"];

    keys.forEach((k) => localStorage.removeItem(k));

    // Recarrega as configurações para limpar os objetos exportados
    // Idealmente você teria uma função `resetSettings`
    window.location.reload(); // Recarregar é a forma mais fácil de redefinir o estado global neste caso

    resolve(true);
  });
}




export async function loadBlacklist() {
    try {
        // 1. Fazer a requisição HTTP GET para o arquivo JSON
        const response = await fetch(BLACKLIST_FILE_PATH);

        // Verifica se a requisição foi bem-sucedida (código 200)
        if (!response.ok) {
            throw new Error(`Network error or file not found. Status: ${response.status}`);
        }

        // 2. Converte a resposta para um Array JavaScript
        const authorsArray = await response.json();

        // 3. Cria o Set para buscas O(1)
        const tempBlacklist = new Set(authorsArray);

        // 4. ATUALIZAÇÃO SÍNCRONA
        AUTHOR_BLACKLIST = tempBlacklist;
        
        // Retorna o Set para confirmação, se necessário
        return AUTHOR_BLACKLIST;

    } catch (error) {
        console.error(`[RISK CORE] ❌ ERRO ao carregar a lista negra no frontend: ${error.message}`);
        // Em caso de falha, AUTHOR_BLACKLIST permanece um Set vazio, evitando quebrar a aplicação.
        return new Set();
    }
}
