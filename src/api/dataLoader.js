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

export async function loadPosts({ notify = true, preserveOnFailure = false } = {}) {
  const loadingElement = document.getElementById("loadingPosts");
  loadingElement.classList.remove("hidden");

  try {
    const response = await fetch("./data.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

    const data = await readCachedPosts(response);
    console.log(`Loaded ${data.length} cached posts and comments`);

    setAllPosts(data);
    precalculateAuthorStats();
    seedReputationCacheFromPosts(data);
    updateAppFilterDropdown();
    updateDomainFilterDropdown();
    updatePostsDisplay();
    updateSystemStatus();

    document.getElementById("cacheCount").textContent = allPosts.length;
    document.getElementById("lastUpdate").textContent = "Now";
    if (document.getElementById('stats-section')?.classList.contains('active')) {
      updateCachedStatistics();
    }
    refreshBlacklistRanking();
    return true;
  } catch (error) {
    console.error("Erro ao carregar posts:", error);
    if (notify) showNotification("Failed to load posts. Check data.json and your connection.", "error");
    if (preserveOnFailure && allPosts.length) return false;

    const container = document.getElementById("postsContainer");
    container.innerHTML = `
            <div class="error-message">
                <i class="fas fa-exclamation-triangle"></i>
                <h3>Failed to Process Data (NDJSON)</h3>
                <p>Check that data.json exists and uses the NDJSON format (one JSON object per line).</p>
                <button type="button" class="btn-primary retry-load-btn">
                    <i class="fas fa-sync-alt"></i> Tentar novamente
                </button>
            </div>
        `;
    container.querySelector(".retry-load-btn")?.addEventListener("click", () => window.location.reload());
    return false;
  } finally {
    loadingElement.classList.add("hidden");
  }
}

// Funções showCacheStats e clearCache
export async function showCacheStats() {
  try {
    const res = await fetch('/api/blockchain-status');
    const data = await res.json();
    const count = allPosts.length;
    const sizeMB = data.file?.sizeMB || '0';
    const lastSync = data.sync?.lastSyncTime ? new Date(data.sync.lastSyncTime).toLocaleTimeString('en-US') : 'N/A';
    showNotification(
      `Hive cache: ${count} posts (${sizeMB} MB). Last server sync: ${lastSync}`,
      "info"
    );
  } catch (e) {
    showNotification(`Posts in memory: ${allPosts.length}`, "info");
  }
}

async function refreshServerCache(path, source, notify) {
  if (notify) showNotification(`Downloading from ${source}…`, "info");
  try {
    const response = await fetch(path, { method: 'POST' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
      const error = new Error(result.error || `Unexpected response from the sync server (HTTP ${response.status}).`);
      error.status = response.status;
      throw error;
    }
    const viewUpdated = await loadPosts({ notify: false, preserveOnFailure: true });
    if (viewUpdated) {
      loadRankingByPosts();
      loadRankingByPayout();
      updateFlaggedCount();
    }
    if (notify) {
      if (!viewUpdated) showNotification('Server cache updated. Use Reload to refresh this view.', "warning");
      else if (result.partial) showNotification(`Partial ${source} sync: ${result.newPostsCount} of ${result.requestedCount} requested.`, "warning");
      else showNotification(`Cache updated from ${source}.`, "success");
    }
    return { ...result, viewUpdated };
  } catch (error) {
    console.error(`${source} sync error:`, error);
    if (notify) showNotification(`Sync failed: ${error.message}`, "error");
    throw error;
  }
}

export function syncBlockchainFromNetwork(hours = 168, { notify = true } = {}) {
  return refreshServerCache(`/api/sync-blockchain?hours=${encodeURIComponent(hours)}`, 'HAFSQL', notify);
}

export function syncBlockchainRpcFromNetwork(limit = 20, { notify = true } = {}) {
  return refreshServerCache(`/api/sync-rpc?limit=${encodeURIComponent(limit)}`, 'Hive RPC', notify);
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
