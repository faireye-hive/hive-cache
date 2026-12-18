import { currentUser } from '../config.js';
import { isKeychainInstalled, broadcastBlacklistUser, broadcastFollowBlacklist, getOnchainBlacklistHistory } from '../blockchain/hiveKeychain.js';
import { normalizeHiveAccount } from '../api/hafStatsService.js';
import {
  getPersonalBlacklist, getFollowedBlacklists, getShouldIncludeFollowed, setShouldIncludeFollowed,
  getBlacklistObserver, syncOnchainBlacklist, getOnchainBlacklistedCount, subscribeToBlacklistUpdates,
} from '../api/onchainBlacklistService.js';
import { showNotification } from './notifications.js';
import { escapeHTML } from '../utils/helpers.js';
import { getProxiedImageUrl } from '../utils/imageProxy.js';
import { refreshPostsDisplay } from './domHelpers.js';

const get = id => document.getElementById(id);
const tabs = [
  ['tabBlacklistBroadcast', 'blacklistBroadcastContent'],
  ['tabBlacklistPersonal', 'blacklistHistoryContent'],
  ['tabBlacklistFollowed', 'blacklistFollowedContent'],
];
let signing = false;
let loadingLists = false;

const signer = () => currentUser?.loginMethod === 'keychain' ? normalizeHiveAccount(currentUser.username) : null;
const keychainReady = () => isKeychainInstalled() && typeof window.hive_keychain?.requestCustomJson === 'function';
const canEditObservedList = () => Boolean(signer() && keychainReady() && signer() === normalizeHiveAccount(getBlacklistObserver()));

function status(id, message = '', tone = 'info') {
  const element = get(id);
  if (!element) return;
  element.textContent = message;
  element.dataset.tone = tone;
  element.hidden = !message;
}

function authFeedback() {
  const auth = get('blacklistAuthWarning');
  const submit = get('submitBlacklistBroadcast');
  const follow = get('btnFollowNewBlacklist');
  const ready = keychainReady();
  const username = signer();
  auth.dataset.tone = ready && username ? 'ready' : 'warning';
  auth.textContent = !ready ? 'Hive Keychain is unavailable. You can still read public lists.'
    : !username ? 'Read-only session. Sign in with Hive Keychain to change a list.'
    : `Signing account: @${username}`;
  submit.disabled = !ready || signing;
  follow.disabled = !ready || signing;
  submit.textContent = !ready ? 'Keychain required' : !username ? 'Sign in with Keychain' : 'Review in Keychain';
  follow.textContent = !ready ? 'Keychain required' : !username ? 'Sign in with Keychain' : 'Review follow in Keychain';
  const followAuthority = get('blacklistFollowAuthority');
  if (followAuthority) followAuthority.textContent = ready && username
    ? `Following a list publishes a transaction as @${username}.`
    : 'Following and unfollowing on Hive require a signed-in Keychain account.';
}

function closeModal() {
  if (!signing) get('onchainBlacklistModal').classList.add('hidden');
}

function openLogin() {
  closeModal();
  get('loginModal')?.classList.remove('hidden');
}

function setSigning(busy) {
  signing = busy;
  const modal = get('onchainBlacklistModal');
  if (busy) modal.setAttribute('aria-busy', 'true');
  else modal.removeAttribute('aria-busy');
  for (const button of modal.querySelectorAll('.close-modal, .btn-close-blacklist')) button.disabled = busy;
  for (const control of modal.querySelectorAll('#blacklistBroadcastForm :is(input, textarea, select), #followBlacklistForm input')) control.disabled = busy;
  authFeedback();
}

function switchTab(index, focus = false) {
  tabs.forEach(([tabId, panelId], i) => {
    const tab = get(tabId);
    const active = i === index;
    tab.setAttribute('aria-selected', String(active));
    tab.classList.toggle('active', active);
    tab.tabIndex = active ? 0 : -1;
    get(panelId).hidden = !active;
    if (active && focus) tab.focus();
  });
  if (index === 1) renderPersonalBlacklist();
  if (index === 2) renderFollowedBlacklists();
}

function refreshVisibleLists() {
  renderPersonalBlacklist();
  renderFollowedBlacklists();
  refreshPostsDisplay();
  updateHeaderBlacklistBadge();
}

export function initOnchainBlacklistModal() {
  const modal = get('onchainBlacklistModal');
  if (!modal) return;
  const form = get('blacklistBroadcastForm');
  for (const field of form.querySelectorAll('input, select, textarea')) {
    field.addEventListener('input', updateLiveJsonPreview);
    field.addEventListener('change', updateLiveJsonPreview);
  }
  for (const id of ['blacklistBroadcastForm', 'followBlacklistForm']) {
    const signingForm = get(id);
    // Let a read-only visitor open sign-in, even before entering a target.
    for (const button of signingForm.querySelectorAll('button[type="submit"]')) {
      button.addEventListener('click', event => {
        if (!signer() && keychainReady()) {
          event.preventDefault();
          openLogin();
        }
      });
    }
  }
  form.addEventListener('submit', handleBlacklistSubmit);
  get('blacklistObserverForm').addEventListener('submit', handleReadLists);
  get('followBlacklistForm').addEventListener('submit', handleFollow);
  get('blacklistHistorySearch').addEventListener('input', renderPersonalBlacklist);

  const toggle = get('toggleIncludeFollowed');
  toggle.checked = getShouldIncludeFollowed();
  toggle.addEventListener('change', event => {
    setShouldIncludeFollowed(event.target.checked);
    refreshPostsDisplay();
    updateHeaderBlacklistBadge();
    status('blacklistFollowStatus', 'Workspace filter updated. Nothing was published.');
  });

  tabs.forEach(([tabId], index) => {
    const tab = get(tabId);
    tab.addEventListener('click', () => switchTab(index));
    tab.addEventListener('keydown', event => {
      const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : null;
      if (offset === null && !['Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = offset !== null ? (index + tabs.length + offset) % tabs.length : event.key === 'Home' ? 0 : tabs.length - 1;
      switchTab(next, true);
    });
  });

  for (const button of modal.querySelectorAll('.close-modal, .btn-close-blacklist')) button.addEventListener('click', closeModal);
  modal.addEventListener('click', event => { if (event.target === modal) closeModal(); });
  subscribeToBlacklistUpdates(() => {
    updateHeaderBlacklistBadge();
    updateModalBadges();
  });
  updateHeaderBlacklistBadge();
  updateModalBadges();
}

export function updateModalBadges() {
  const personalCount = getPersonalBlacklist().length;
  const followedCount = getFollowedBlacklists().length;
  for (const id of ['historyAccountsCount', 'personalAccountsCount']) {
    if (get(id)) get(id).textContent = String(personalCount);
  }
  if (get('followedListsCountBadge')) get('followedListsCountBadge').textContent = String(followedCount);
}

export function updateHeaderBlacklistBadge() {
  const badge = get('headerBlacklistCountBadge');
  if (badge) badge.textContent = String(getOnchainBlacklistedCount());
}

function draft() {
  const reasonChoice = get('blacklistReason').value;
  return {
    targetUser: normalizeHiveAccount(get('blacklistTargetUser').value),
    reason: reasonChoice === 'Other' ? get('blacklistCustomReason').value.trim() : reasonChoice,
    protocol: get('blacklistProtocol').value,
    severity: get('blacklistSeverity').value,
    notes: get('blacklistNotes').value.trim(),
  };
}

export function updateLiveJsonPreview() {
  const preview = get('blacklistJsonPreview');
  if (!preview) return;
  const custom = get('blacklistReason').value === 'Other';
  get('blacklistCustomReasonField').hidden = !custom;
  get('blacklistCustomReason').required = custom;
  const { targetUser, reason, protocol, severity, notes } = draft();
  const username = signer();
  get('blacklistNotesScope').textContent = protocol === 'follow'
    ? 'With the standard protocol, notes are saved only in this browser.'
    : 'Notes and severity become public in the moderation record. Do not include private information.';
  const operations = [];
  const template = (id, payload) => ({
    operation: 'custom_json', required_auths: [], required_posting_auths: username ? [username] : [],
    id, json: JSON.stringify(payload),
  });
  if (protocol !== 'hive_moderation') {
    operations.push(template('follow', ['follow', {
      follower: username || '(your account)', following: targetUser || '(target account)',
      what: ['blacklist'], blacklist_description: reason || '(reason)',
    }]));
  }
  if (protocol !== 'follow') {
    operations.push(template('hive_moderation', {
      app: 'hive-moderation-dashboard/1.0', action: 'blacklist',
      account: targetUser || '(target account)', reason: reason || '(reason)',
      blacklist_description: reason || '(reason)', severity, notes,
      moderator: username || '(your account)', timestamp: '(set when signed)',
    }));
  }
  preview.textContent = JSON.stringify(operations.length === 1 ? operations[0] : operations, null, 2);
}

export function openOnchainBlacklistModal(targetAccount = '', options = {}) {
  const modal = get('onchainBlacklistModal');
  if (!modal || signing) return;
  const form = get('blacklistBroadcastForm');
  form.reset();
  for (const detail of form.querySelectorAll('details')) detail.open = false;
  get('blacklistTargetUser').value = normalizeHiveAccount(targetAccount) || '';
  if (options.reason) {
    const reason = get('blacklistReason');
    if ([...reason.options].some(option => option.value === options.reason)) reason.value = options.reason;
    else {
      reason.value = 'Other';
      get('blacklistCustomReason').value = String(options.reason).slice(0, 140);
    }
  }
  if (options.severity && ['low', 'medium', 'high'].includes(options.severity)) get('blacklistSeverity').value = options.severity;
  if (options.notes) {
    get('blacklistNotes').value = String(options.notes).slice(0, 500);
    form.querySelector('details').open = true;
  }
  get('blacklistObserverInput').value = getBlacklistObserver();
  get('blacklistHistorySearch').value = '';
  get('followBlacklistForm').reset();
  for (const id of ['blacklistActionStatus', 'blacklistReadStatus', 'blacklistFollowStatus']) status(id);
  authFeedback();
  updateLiveJsonPreview();
  updateModalBadges();
  switchTab(0);
  modal.classList.remove('hidden');
}

async function handleReadLists(event) {
  event.preventDefault();
  if (loadingLists) return;
  const observer = normalizeHiveAccount(get('blacklistObserverInput').value || getBlacklistObserver());
  if (!observer) {
    status('blacklistReadStatus', 'Enter a valid Hive account to load its public list.', 'error');
    return;
  }
  loadingLists = true;
  const button = get('btnSyncFromBridgeApi');
  button.disabled = true;
  button.textContent = 'Loading from Hive…';
  status('blacklistReadStatus', `Reading @${observer}’s public lists…`);
  try {
    const result = await syncOnchainBlacklist(observer, true);
    refreshVisibleLists();
    status('blacklistReadStatus', `Loaded ${result.personalCount} entries for @${observer}. Followed-list counts reflect what Hive returned.`, 'ready');
  } catch (error) {
    status('blacklistReadStatus', `Could not refresh this list. Previous entries are unchanged. ${error.message || error}`, 'error');
  } finally {
    loadingLists = false;
    button.disabled = false;
    button.textContent = 'Refresh from Hive';
  }
}

async function handleBlacklistSubmit(event) {
  event.preventDefault();
  if (signing || !keychainReady()) return;
  if (!signer()) { openLogin(); return; }
  const payload = draft();
  if (!payload.targetUser || !payload.reason || payload.targetUser === signer() || payload.reason.length > 140 || payload.notes.length > 500) {
    status('blacklistActionStatus', 'Enter a valid account other than your own and a short public reason.', 'error');
    return;
  }
  const { targetUser, protocol } = payload;
  if (!['follow', 'both', 'hive_moderation'].includes(protocol)) return;
  try {
    setSigning(true);
    get('submitBlacklistBroadcast').textContent = 'Waiting for Keychain…';
    status('blacklistActionStatus', protocol === 'both'
      ? `Review two separate Keychain approvals for @${targetUser}.`
      : `Review the transaction for @${targetUser} in Keychain.`);
    await broadcastBlacklistUser({ ...payload, action: 'blacklist' });
    const message = protocol === 'hive_moderation'
      ? `Keychain reported a moderation record for @${targetUser}. Your standard blacklist was not changed.`
      : `Keychain reported @${targetUser} added to your public blacklist.`;
    get('blacklistTargetUser').value = '';
    updateLiveJsonPreview();
    status('blacklistActionStatus', message, 'ready');
    refreshVisibleLists();
    showNotification(message, 'success');
  } catch (error) {
    const partial = protocol === 'both' ? ' One operation may already have been broadcast; check your list before retrying.' : '';
    status('blacklistActionStatus', `Keychain did not confirm the complete action.${partial} ${error.message || error}`, 'error');
  } finally {
    setSigning(false);
  }
}

async function handleFollow(event) {
  event.preventDefault();
  if (signing || !keychainReady()) return;
  if (!signer()) { openLogin(); return; }
  const target = normalizeHiveAccount(get('newFollowBlacklistAccount').value);
  if (!target || target === signer()) {
    status('blacklistFollowStatus', 'Enter the Hive account of another list owner.', 'error');
    return;
  }
  if (canEditObservedList() && getFollowedBlacklists().some(list => normalizeHiveAccount(list?.name) === target)) {
    status('blacklistFollowStatus', `You already follow @${target}’s list.`);
    return;
  }
  await changeFollow(target, 'follow_blacklist');
}

async function changeFollow(target, action) {
  if (signing || !signer() || !keychainReady()) return;
  const isFollow = action === 'follow_blacklist';
  const owner = signer();
  const viewMatches = normalizeHiveAccount(getBlacklistObserver()) === owner;
  try {
    setSigning(true);
    get('btnFollowNewBlacklist').textContent = 'Waiting for Keychain…';
    status('blacklistFollowStatus', `Review the ${isFollow ? 'follow' : 'unfollow'} for @${target} in Keychain.`);
    await broadcastFollowBlacklist({ targetListAccount: target, action });
  } catch (error) {
    status('blacklistFollowStatus', `Keychain did not confirm this change. ${error.message || error}`, 'error');
    return;
  } finally {
    setSigning(false);
  }

  if (isFollow) get('newFollowBlacklistAccount').value = '';
  const reported = `Keychain reported the ${isFollow ? 'follow' : 'unfollow'} for @${target}.`;
  status('blacklistFollowStatus', reported + (viewMatches ? '' : ` This panel is showing another account; load @${owner} to see your lists.`), 'ready');
  if (viewMatches && normalizeHiveAccount(getBlacklistObserver()) === owner && !loadingLists) {
    loadingLists = true;
    const refresh = get('btnSyncFromBridgeApi');
    refresh.disabled = true;
    try {
      await syncOnchainBlacklist(owner, true);
      refreshVisibleLists();
    } catch (error) {
      status('blacklistFollowStatus', `${reported} The list could not be refreshed yet: ${error.message || error}`, 'warning');
    } finally {
      refresh.disabled = false;
      loadingLists = false;
    }
  }
}

function listAvatar(name) {
  const src = getProxiedImageUrl(`https://images.hive.blog/u/${encodeURIComponent(name)}/avatar/small`, 96, 96);
  return src ? `<img class="bl-user-avatar" src="${escapeHTML(src)}" alt="" width="42" height="42" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '';
}

function profileLink(service, name) {
  const url = new URL(`/@${encodeURIComponent(name)}`, service === 'HiveBlocks' ? 'https://hiveblocks.com' : 'https://peakd.com');
  return `<a class="btn-action action-card-link" href="${escapeHTML(url.href)}" target="_blank" rel="noopener noreferrer">${service} <span aria-hidden="true">↗</span></a>`;
}

function subjectCard({ name, detail, notes, badge, actions }) {
  return `<article class="action-list-card">
    ${listAvatar(name)}
    <div class="action-list-card-copy">
      <h4>@${escapeHTML(name)}</h4><span class="action-card-badge">${escapeHTML(badge)}</span>
      ${detail ? `<p>${escapeHTML(detail)}</p>` : ''}
      ${notes ? `<small>${escapeHTML(notes)}</small>` : ''}
    </div>
    <div class="action-card-controls">${actions}</div>
  </article>`;
}

export function renderPersonalBlacklist() {
  const container = get('onchainBlacklistHistoryList');
  if (!container) return;
  const observer = normalizeHiveAccount(getBlacklistObserver());
  const query = get('blacklistHistorySearch').value.toLowerCase().trim();
  const entries = new Map();
  for (const item of getPersonalBlacklist()) {
    const name = normalizeHiveAccount(typeof item === 'string' ? item : item?.name);
    if (name) entries.set(name, { name, detail: String(item?.blacklist_description || 'Listed on Hive'), badge: 'On-chain list' });
  }
  const history = getOnchainBlacklistHistory();
  for (const item of Array.isArray(history) ? history : []) {
    const name = normalizeHiveAccount(item?.account);
    if (!name || !observer || normalizeHiveAccount(item.moderator) !== observer) continue;
    const activeListEntry = entries.has(name);
    entries.set(name, {
      name, detail: String(item.reason || entries.get(name)?.detail || 'Reported by Keychain'),
      notes: item.notes ? `Saved here: ${item.notes}` : '',
      badge: activeListEntry ? 'On-chain list' : item.protocol === 'hive_moderation' ? 'Moderation record' : 'Local broadcast record',
    });
  }
  const accounts = [...entries.values()].filter(entry => !query || entry.name.includes(query) || entry.detail.toLowerCase().includes(query));
  updateModalBadges();
  const canEdit = canEditObservedList();
  container.innerHTML = accounts.length
    ? accounts.map(entry => subjectCard({ ...entry, actions:
      `${profileLink('PeakD', entry.name)}${profileLink('HiveBlocks', entry.name)}
      ${canEdit && entry.badge !== 'Moderation record' ? `<button type="button" class="btn-action action-secondary-danger unblacklist-btn" data-account="${escapeHTML(entry.name)}">Remove</button>` : ''}`,
    })).join('')
    : `<div class="action-empty"><i class="fas fa-user-shield" aria-hidden="true"></i>
       <strong>${query ? 'No matching entries' : 'No entries loaded'}</strong>
       <p>${query ? 'Try a different account or reason.' : 'Refresh from Hive to load the selected account’s public list.'}</p></div>`;

  for (const button of container.querySelectorAll('.unblacklist-btn')) {
    button.addEventListener('click', async () => {
      const account = normalizeHiveAccount(button.dataset.account);
      if (!account || signing || !canEditObservedList() ||
          !confirm(`Review removal of @${account} from your public blacklist in Hive Keychain?`)) return;
      try {
        setSigning(true);
        button.disabled = true;
        status('blacklistReadStatus', `Review removal of @${account} in Keychain.`);
        await broadcastBlacklistUser({ targetUser: account, action: 'unblacklist', protocol: 'follow' });
        refreshVisibleLists();
        status('blacklistReadStatus', `Keychain reported @${account} removed from your active list. The original transaction remains public.`, 'ready');
      } catch (error) {
        status('blacklistReadStatus', `Keychain did not confirm removal. ${error.message || error}`, 'error');
        button.disabled = false;
      } finally {
        setSigning(false);
      }
    });
  }
}

export function renderFollowedBlacklists() {
  const container = get('followedBlacklistsContainer');
  if (!container) return;
  const followed = getFollowedBlacklists().flatMap(list => normalizeHiveAccount(list?.name) ? [list] : []);
  updateModalBadges();
  if (!followed.length) {
    container.innerHTML = `<div class="action-empty"><i class="fas fa-layer-group" aria-hidden="true"></i><strong>No followed lists loaded</strong>
      <p>Enter a list owner or fill in a suggested account. Nothing is signed automatically.</p>
      <div class="action-suggestions">
        <button type="button" class="btn-action quick-follow-btn" data-account="themarkymark">@themarkymark</button>
        <button type="button" class="btn-action quick-follow-btn" data-account="faireye">@faireye</button>
        <button type="button" class="btn-action quick-follow-btn" data-account="hive.blog">@hive.blog</button>
      </div></div>`;
    for (const button of container.querySelectorAll('.quick-follow-btn')) {
      button.addEventListener('click', () => {
        const input = get('newFollowBlacklistAccount');
        input.value = button.dataset.account;
        input.focus();
      });
    }
    return;
  }

  const canEdit = canEditObservedList();
  container.innerHTML = followed.map(list => {
    const name = normalizeHiveAccount(list.name);
    const count = Number(list.count ?? list.accounts?.length);
    return subjectCard({
      name, detail: list.blacklist_description || list.muted_list_description || 'Public moderation list',
      badge: Number.isSafeInteger(count) && count > 0 ? `${count} loaded entries` : 'Followed list',
      actions: `${profileLink('PeakD', name)}
        ${canEdit ? `<button type="button" class="btn-action action-secondary-danger unfollow-list-btn" data-account="${escapeHTML(name)}">Unfollow</button>` : ''}`,
    });
  }).join('');
  for (const button of container.querySelectorAll('.unfollow-list-btn')) {
    button.addEventListener('click', async () => {
      const target = normalizeHiveAccount(button.dataset.account);
      if (!target || signing || !canEditObservedList() ||
          !confirm(`Review unfollowing @${target}’s list in Hive Keychain?`)) return;
      await changeFollow(target, 'unfollow_blacklist');
    });
  }
}
