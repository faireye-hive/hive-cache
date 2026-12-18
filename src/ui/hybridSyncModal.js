import { getReputationCacheStats, clearReputationCache, refreshConfirmedReputations } from '../api/reputationService.js';
import { syncBlockchainRpcFromNetwork, syncBlockchainFromNetwork, getVisiblePostSnapshot } from '../api/dataLoader.js';
import { allPosts, getReputationSyncMode, setReputationSyncMode } from '../config.js';
import { showNotification } from './notifications.js';
import { refreshPostsDisplay } from './domHelpers.js';

const AUTHOR_BATCH = 100;
const RPC_POSTS = 20;
const number = new Intl.NumberFormat('en-US');
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const icons = {
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
  database: '<ellipse cx="12" cy="5" rx="7" ry="3"/><path d="M5 5v14c0 1.7 3.1 3 7 3s7-1.3 7-3V5M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  refresh: '<path d="M20 6v5h-5M4 18v-5h5M5 9a8 8 0 0 1 13-4l2 3M4 16l2 3a8 8 0 0 0 13-4"/>',
};
function icon(name) {
  return `<svg class="cache-center__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${icons[name]}</svg>`;
}
const byId = id => document.getElementById(id);
let postsBusy = false;
let reputationRun;
let opener;

function count(value) {
  return typeof value === 'number' && Number.isFinite(value) ? number.format(value) : '—';
}

function status(id, text, state = 'neutral') {
  const element = byId(id);
  element.hidden = !text;
  element.dataset.state = state;
  element.textContent = text || '';
}

function applyControls() {
  for (const id of ['syncRpcBtn', 'syncBlockchainBtn', 'btnModalSyncRpc', 'btnModalSyncHafsql']) {
    const button = byId(id);
    if (!button) continue;
    button.disabled = postsBusy || !globalThis.indexedDB;
  }
  for (const id of ['btnSyncRepRpc', 'btnSyncRepHafsql', 'btnClearRepCache']) {
    const button = byId(id);
    button.disabled = !!reputationRun;
  }
  byId('btnCancelRepSync').hidden = !reputationRun;
}

function renderReputationStats() {
  const stats = getReputationCacheStats();
  byId('repCacheStatsText').textContent = `${count(stats.memoryCount)} in memory · ${count(stats.storageCount)} saved in this browser`;
  byId('cacheReputationRetention').textContent = `Lookup cache: ${stats.ttlDays} days`;
}

function readSnapshot() {
  const snapshot = getVisiblePostSnapshot();
  byId('cacheSnapshotState').textContent = snapshot
    ? (snapshot.source === 'hafsql' ? 'HAFSQL · IndexedDB' : 'Hive RPC · IndexedDB')
    : 'Bundled snapshot';
  byId('cacheSnapshotSize').textContent = count(allPosts.length);
  byId('cacheSnapshotTime').textContent = snapshot ? date.format(snapshot.expiresAt) : '—';
}

async function runPostsSync(source) {
  if (postsBusy || !globalThis.indexedDB) return;
  postsBusy = true;
  applyControls();
  const progress = source === 'hafsql' ? 'Reading the last seven days from HAFSQL…' : 'Reading recent posts from Hive RPC…';
  status('postsSyncStatus', progress, 'working');
  if (!byId('hybridSyncModal').open) showNotification(progress, 'info');
  try {
    const result = source === 'hafsql'
      ? await syncBlockchainFromNetwork(168, { notify: false })
      : await syncBlockchainRpcFromNetwork(RPC_POSTS, { notify: false });
    const notes = result.partial || result.limited ? ' The provider or cache limit returned a partial batch.' : '';
    const reload = result.viewUpdated ? '' : ' Use Reload to update this view.';
    const message = `${count(result.fetched)} received · ${count(result.rows.length)} in this browser’s temporary cache.${notes}${reload}`;
    const tone = notes || reload ? 'warning' : 'success';
    status('postsSyncStatus', message, tone);
    if (!byId('hybridSyncModal').open) showNotification(message, tone);
  } catch (error) {
    const message = `${error.message} The previous browser cache was kept.`;
    status('postsSyncStatus', message, 'error');
    if (!byId('hybridSyncModal').open) showNotification(message, 'error');
  } finally {
    postsBusy = false;
    if (byId('hybridSyncModal').open) readSnapshot();
    applyControls();
  }
}

function authorSample() {
  const seen = new Set();
  for (const post of allPosts) {
    const account = typeof post?.author === 'string' ? post.author.trim().toLowerCase() : '';
    if (/^[a-z][a-z0-9.-]{2,15}$/.test(account)) seen.add(account);
    if (seen.size >= AUTHOR_BATCH) break;
  }
  return [...seen];
}

async function runReputationRefresh(source) {
  if (reputationRun) return;
  const authors = authorSample();
  if (!authors.length) {
    status('cacheReputationStatus', 'No authors in the current view. Load a post snapshot first.', 'warning');
    return;
  }

  const provider = source === 'hafsql' ? 'HAFSQL' : 'Hive RPC';
  const controller = new AbortController();
  const progress = byId('repProgressBarContainer');
  const progressControl = byId('repProgressBar');
  reputationRun = controller;
  byId('cacheClearConfirm').hidden = true;
  byId('btnClearRepCache').setAttribute('aria-expanded', 'false');
  applyControls();
  progress.hidden = false;
  progressControl.value = 0;
  progressControl.max = authors.length;
  byId('repProgressLabel').textContent = `0 of ${count(authors.length)} checked`;
  status('cacheReputationStatus', `Checking ${count(authors.length)} authors through ${provider}…`, 'working');

  try {
    const result = await refreshConfirmedReputations(authors, {
      source,
      signal: controller.signal,
      onProgress: ({ processed, total }) => {
        progressControl.value = processed;
        byId('repProgressLabel').textContent = `${count(processed)} of ${count(total)} checked`;
      },
    });
    renderReputationStats();
    if (result.resolved > 0) refreshPostsDisplay();
    const saved = !result.persisted ? ' Browser storage is unavailable; confirmed scores are in memory only.' : '';
    if (result.cancelled) {
      status('cacheReputationStatus', `Refresh stopped. ${count(result.resolved)} of ${count(result.total)} scores confirmed.${saved}`, 'warning');
    } else if (result.resolved === 0) {
      status('cacheReputationStatus', `No scores confirmed by ${provider}. Existing scores were kept. Try the other provider or retry.`, 'error');
    } else {
      status('cacheReputationStatus', `${count(result.resolved)} of ${count(result.total)} scores confirmed by ${provider}.${saved}`, result.resolved === result.total && result.persisted ? 'success' : 'warning');
    }
  } catch {
    status('cacheReputationStatus', 'Could not finish the reputation refresh. Try the other provider or retry.', 'error');
  } finally {
    progress.hidden = true;
    reputationRun = undefined;
    applyControls();
  }
}

function markup() {
  const dialog = document.createElement('dialog');
  dialog.id = 'hybridSyncModal';
  dialog.className = 'cache-center';
  dialog.setAttribute('aria-labelledby', 'cacheDialogTitle');
  dialog.innerHTML = `
    <header class="cache-center__header">
      <div class="cache-center__heading">
        <span class="cache-center__eyebrow">${icon('layers')} Workspace operations</span>
        <h2 id="cacheDialogTitle">Cache center</h2>
        <p>Manage temporary posts and reputation scores in this browser.</p>
      </div>
      <button type="button" id="closeHybridSyncModal" class="cache-center__button cache-center__close" aria-label="Close cache center" autofocus>${icon('close')}</button>
    </header>
    <div class="cache-center__body">
      <section class="cache-center__panel" id="cachePostsPanel" aria-labelledby="cachePostsTitle">
        <div class="cache-center__section-head">
          <div><div class="cache-center__eyebrow">01 / This browser</div><h3 id="cachePostsTitle">Post snapshot</h3></div>
          <span class="cache-center__badge" data-state="local">Browser only</span>
        </div>
        <p class="cache-center__access" id="cacheAccessMessage" role="status">New posts and comments expire from IndexedDB after one hour. Refreshing does not write to the server or Hive.</p>
        <dl class="cache-center__stats">
          <div><dt>Snapshot status</dt><dd id="cacheSnapshotState">Checking…</dd></div>
          <div><dt>Visible records</dt><dd id="cacheSnapshotSize">—</dd></div>
          <div><dt>Browser cache expires</dt><dd id="cacheSnapshotTime">—</dd></div>
        </dl>
        <div class="cache-center__sources">
          <div class="cache-center__source">
            <span class="cache-center__source-label">${icon('bolt')} Hive RPC</span>
            <p>Fetch up to 20 recent posts. Keep existing items from the last seven days.</p>
            <button type="button" class="cache-center__button cache-center__primary" id="btnModalSyncRpc" disabled>Sync latest posts</button>
          </div>
          <div class="cache-center__source">
            <span class="cache-center__source-label">${icon('database')} HAFSQL</span>
            <p>Read up to seven days of posts and comments via the dashboard API.</p>
            <button type="button" class="cache-center__button" id="btnModalSyncHafsql" disabled>Read past 7 days</button>
          </div>
        </div>
        <p class="cache-center__message" id="postsSyncStatus" role="status" hidden></p>
      </section>
      <section class="cache-center__panel" id="cacheReputationPanel" aria-labelledby="cacheReputationTitle">
        <div class="cache-center__section-head">
          <div><div class="cache-center__eyebrow">02 / This browser</div><h3 id="cacheReputationTitle" tabindex="-1">Author reputation</h3></div>
          <span class="cache-center__badge" data-state="local">Local scores</span>
        </div>
        <p id="repCacheStatsText" class="cache-center__reputation-count">Checking saved scores…</p>
        <p class="cache-center__text">Refresh up to ${AUTHOR_BATCH} authors from this snapshot. Unavailable scores do not replace existing ones.</p>
        <div class="cache-center__action-row">
          <button type="button" class="cache-center__button" id="btnSyncRepRpc">Refresh via Hive RPC</button>
          <button type="button" class="cache-center__button" id="btnSyncRepHafsql">Refresh via HAFSQL</button>
          <button type="button" class="cache-center__button" id="btnCancelRepSync" hidden>Stop refresh</button>
        </div>
        <div class="cache-center__progress" id="repProgressBarContainer" hidden>
          <label id="repProgressLabel" for="repProgressBar">Checking scores…</label>
          <progress id="repProgressBar" value="0" max="100"></progress>
        </div>
        <p class="cache-center__message" id="cacheReputationStatus" role="status" hidden></p>

        <details class="cache-center__settings">
          <summary>Lookup preferences <span id="cacheReputationRetention"></span></summary>
          <fieldset>
            <legend>Preferred source for individual lookups</legend>
            <label><input type="radio" name="repSyncModeRadio" value="hybrid_rpc" id="modeRadioRpc"> Hive RPC</label>
            <label><input type="radio" name="repSyncModeRadio" value="hafsql" id="modeRadioHafsql"> HAFSQL</label>
          </fieldset>
          <button type="button" class="cache-center__button cache-center__weak" id="btnClearRepCache" aria-expanded="false" aria-controls="cacheClearConfirm">Clear browser scores…</button>
          <div class="cache-center__confirm" id="cacheClearConfirm" hidden>
            <p>Clear scores saved in this browser? The server cache and moderation flags are not affected.</p>
            <div class="cache-center__action-row">
              <button type="button" class="cache-center__button cache-center__danger" id="cacheConfirmClear">Clear scores</button>
              <button type="button" class="cache-center__button" id="cacheCancelClear">Keep scores</button>
            </div>
          </div>
        </details>
      </section>
    </div>
    <footer class="cache-center__footer">
      <button type="button" class="cache-center__button cache-center__weak" id="cacheRecheckBtn">${icon('refresh')} Refresh cache info</button>
      <button type="button" class="cache-center__button cache-center__primary" id="btnDoneHybridSync">Done</button>
    </footer>`;
  return dialog;
}

function setClearConfirmation(show) {
  byId('cacheClearConfirm').hidden = !show;
  byId('btnClearRepCache').setAttribute('aria-expanded', String(show));
  if (show) byId('cacheCancelClear').focus();
  else byId('btnClearRepCache').focus();
}

export function initHybridSyncModal() {
  if (byId('hybridSyncModal')) return;
  const dialog = markup();
  document.body.append(dialog);
  applyControls();
  byId('hybridSyncBtn')?.addEventListener('click', openHybridSyncModal);
  byId('syncRpcBtn')?.addEventListener('click', () => { void runPostsSync('rpc'); });
  byId('syncBlockchainBtn')?.addEventListener('click', () => { void runPostsSync('hafsql'); });
  byId('btnModalSyncRpc').addEventListener('click', () => { void runPostsSync('rpc'); });
  byId('btnModalSyncHafsql').addEventListener('click', () => { void runPostsSync('hafsql'); });
  byId('btnSyncRepRpc').addEventListener('click', () => { void runReputationRefresh('rpc'); });
  byId('btnSyncRepHafsql').addEventListener('click', () => { void runReputationRefresh('hafsql'); });
  byId('btnCancelRepSync').addEventListener('click', () => reputationRun?.abort());
  byId('closeHybridSyncModal').addEventListener('click', () => dialog.close());
  byId('btnDoneHybridSync').addEventListener('click', () => dialog.close());
  function restoreFocus() {
    const menu = opener?.closest('details');
    const target = menu && !menu.open ? menu.querySelector('summary')
      : opener?.isConnected && opener !== document.body ? opener
      : document.querySelector('#cacheActionsMenu summary');
    target?.focus({ preventScroll: true });
  }
  dialog.addEventListener('close', restoreFocus);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dialog.close();
    restoreFocus();
  });
  byId('cacheRecheckBtn').addEventListener('click', readSnapshot);
  byId('btnClearRepCache').addEventListener('click', () => setClearConfirmation(true));
  byId('cacheCancelClear').addEventListener('click', () => setClearConfirmation(false));
  byId('cacheConfirmClear').addEventListener('click', () => {
    const cleared = clearReputationCache();
    renderReputationStats();
    refreshPostsDisplay();
    setClearConfirmation(false);
    status('cacheReputationStatus', cleared
      ? 'Scores saved in this browser were cleared.'
      : 'In-memory scores cleared, but browser storage could not be cleared.', cleared ? 'success' : 'warning');
  });
  for (const id of ['modeRadioRpc', 'modeRadioHafsql']) {
    const radio = byId(id);
    radio.addEventListener('change', () => {
      if (radio.checked) {
        try {
          setReputationSyncMode(radio.value);
          status('cacheReputationStatus', 'Lookup preference saved in this browser.', 'success');
        } catch {
          status('cacheReputationStatus', 'Lookup preference changed for this page, but could not be saved.', 'warning');
        }
      }
    });
  }
}

export function openHybridSyncModal(event) {
  initHybridSyncModal();
  const dialog = byId('hybridSyncModal');
  if (dialog.open) return;
  opener = event?.currentTarget || document.activeElement;
  byId('cacheClearConfirm').hidden = true;
  byId('btnClearRepCache').setAttribute('aria-expanded', 'false');
  const mode = getReputationSyncMode();
  byId('modeRadioRpc').checked = mode !== 'hafsql';
  byId('modeRadioHafsql').checked = mode === 'hafsql';
  renderReputationStats();
  dialog.showModal();
  dialog.querySelector('.cache-center__body').scrollTop = 0;
  readSnapshot();
}
