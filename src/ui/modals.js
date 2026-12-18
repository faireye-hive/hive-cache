import { moderationSettings, flaggedPosts, setCurrentPage } from '../config.js';
import { saveSettings } from '../core/settings.js';
import { unmuteUser } from '../moderation/muting.js';
import { toggleFlagPost } from '../moderation/flagging.js';
import { searchPosts } from '../moderation/filtering.js';
import { refreshPostsDisplay, selectDomainFilter } from './domHelpers.js';
import { escapeHTML, copyTextToClipboard, renderPublicationTime, formatPendingPayout } from '../utils/helpers.js';
import { extractPostUrls, extractPostDomains } from '../utils/linkExtractor.js';
import { showNotification } from './notifications.js';
import { openOnchainBlacklistModal } from './onchainBlacklistModal.js';
import { renderAuthorReputationHtml, handleManualReputationRefresh } from '../api/reputationService.js';
import { accountLinkHtml } from './accountInvestigation.js';
import { openDownvoteModal } from './downvoteModal.js';
import { createSafeImagePreviewHtml } from '../utils/imageProxy.js';
import { isAccountOnchainBlacklisted } from '../api/onchainBlacklistService.js';

export function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

function openModal(modal) {
  modal.classList.remove('hidden');
  const body = modal.querySelector('.modal-body');
  if (body) body.scrollTop = 0;
}

export function openSettingsModal() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;

  for (const id of ['autoFlagSpam', 'autoFlagPlagiarism', 'notifyHighPayout']) {
    document.getElementById(id).checked = Boolean(moderationSettings[id]);
  }
  document.getElementById('payoutAlertThreshold').value = moderationSettings.payoutAlertThreshold ?? 100;
  document.getElementById('themeSelect').value = moderationSettings.theme ?? 'light';
  document.getElementById('postsPerPageSetting').value = moderationSettings.postsPerPage ?? 25;
  openModal(modal);
}

function renderPostTags(tags) {
  const labels = (Array.isArray(tags) ? tags : String(tags ?? '').split(/[,\s]+/))
    .filter((tag) => typeof tag === 'string' && tag.trim())
    .map((tag) => tag.trim());
  if (!labels.length) return '<span class="ui-dialog-help">No tags</span>';
  return labels.map((tag) => `<span class="ui-dialog-tag">${escapeHTML(tag)}</span>`).join('');
}

function showPostsSection() {
  document.querySelector('.nav-menu [data-section="posts"]')?.click();
}

export function showPostDetail(post) {
  const modal = document.getElementById('postDetailModal');
  const body = document.getElementById('postDetailBody');
  const actions = document.getElementById('postDetailActions');
  if (!modal || !body || !actions || !post) return;

  const isComment = Boolean(post.parent_author);
  const title = String(post.title ?? '').trim();
  const rawBody = String(post.body ?? '');
  document.getElementById('postDetailTitle').textContent = title || (isComment ? 'Comment details' : 'Post details');
  document.getElementById('postDetailKind').textContent = isComment ? 'Cached Hive comment' : 'Cached Hive post';

  const authorRep = renderAuthorReputationHtml(post.author, post.author_reputation);
  const preview = createSafeImagePreviewHtml(post, { width: 640, height: 0, className: 'detail-preview-image' });
  const isBlacklisted = isAccountOnchainBlacklisted(post.author);
  const domains = extractPostDomains(post, false);
  const linkCount = extractPostUrls(post).length;

  body.innerHTML = `
    ${isBlacklisted ? `<div class="ui-dialog-status" data-state="no-extension">
      <i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
      <span><strong>On-chain blacklist:</strong> @${escapeHTML(post.author)} appears on a Hive blacklist.</span>
    </div>` : ''}
    <dl class="ui-post-facts">
      <div><dt>Author</dt><dd>${accountLinkHtml(post.author)} ${authorRep}</dd></div>
      <div><dt>Published locally</dt><dd>${renderPublicationTime(post.created)}</dd></div>
      <div><dt>Pending payout</dt><dd>${formatPendingPayout(post.pending_payout_value)}</dd></div>
      <div><dt>Category</dt><dd>${escapeHTML(post.category || '—')}</dd></div>
    </dl>
    ${preview ? `<div class="ui-post-preview">${preview}</div>` : ''}
    <section class="ui-post-section" aria-labelledby="detailBodyHeading">
      <div class="ui-post-section-heading">
        <div>
          <h3 id="detailBodyHeading">Content</h3>
          <p class="ui-dialog-help">Original text, as stored in the cache.</p>
        </div>
        <button type="button" class="ui-dialog-btn" id="btnCopyDetailBody" ${rawBody ? '' : 'disabled'}>
          <i class="fas fa-copy" aria-hidden="true"></i><span>Copy text</span>
        </button>
      </div>
      <div class="ui-post-text">${escapeHTML(rawBody) || 'No content'}</div>
    </section>
    <section class="ui-post-section" aria-labelledby="detailTagsHeading">
      <h3 id="detailTagsHeading">Tags</h3>
      <div class="ui-post-chip-row">${renderPostTags(post.tags)}</div>
    </section>
    ${domains.length ? `<section class="ui-post-section" aria-labelledby="detailDomainsHeading">
      <h3 id="detailDomainsHeading">Links and domains</h3>
      <p class="ui-dialog-help">${linkCount} ${linkCount === 1 ? 'link' : 'links'} across ${domains.length} ${domains.length === 1 ? 'domain' : 'domains'}. Select a domain to filter the queue.</p>
      <div class="ui-post-chip-row">${domains.map((domain) => `
        <button type="button" class="ui-dialog-btn ui-domain-chip badge-domain-clickable" data-domain="${escapeHTML(domain)}">
          <i class="fas fa-filter" aria-hidden="true"></i> ${escapeHTML(domain)}
        </button>`).join('')}</div>
    </section>` : ''}
    <details class="ui-post-section ui-payout-detail">
      <summary>Payout breakdown</summary>
      <dl class="ui-post-facts">
        <div><dt>Total payout</dt><dd>${formatPendingPayout(post.total_payout_value)}</dd></div>
        <div><dt>Curator payout</dt><dd>${formatPendingPayout(post.curator_payout_value)}</dd></div>
        <div><dt>Beneficiary payout</dt><dd>${formatPendingPayout(post.beneficiary_payout_value)}</dd></div>
        <div><dt>Author rewards</dt><dd>${post.author_rewards == null ? '—' : `${escapeHTML(post.author_rewards)} HIVE`}</dd></div>
      </dl>
    </details>
  `;
  actions.innerHTML = `
    <button type="button" class="ui-dialog-btn ui-dialog-quiet view-author-btn">
      <i class="fas fa-user" aria-hidden="true"></i> Author posts
    </button>
    <button type="button" class="ui-dialog-btn ui-dialog-primary toggle-flag-btn">
      <i class="fas fa-flag" aria-hidden="true"></i> ${Object.hasOwn(flaggedPosts, post.id) ? 'Remove flag' : 'Flag locally'}
    </button>
    <button type="button" class="ui-dialog-btn blacklist-onchain-detail-btn">
      <i class="fas fa-shield-halved" aria-hidden="true"></i> On-chain list
    </button>
    <button type="button" class="ui-dialog-btn ui-dialog-danger downvote-detail-btn">
      <i class="fas fa-arrow-down" aria-hidden="true"></i> Downvote
    </button>
  `;

  const copy = body.querySelector('#btnCopyDetailBody');
  copy.addEventListener('click', async () => {
    if (!(await copyTextToClipboard(rawBody))) {
      showNotification('Could not copy the content automatically.', 'error');
      return;
    }
    const icon = copy.querySelector('i');
    const label = copy.querySelector('span');
    icon.className = 'fas fa-check';
    label.textContent = 'Copied';
    setTimeout(() => {
      icon.className = 'fas fa-copy';
      label.textContent = 'Copy text';
    }, 1700);
    showNotification('Content copied.', 'success');
  });

  body.querySelectorAll('.badge-domain-clickable').forEach((button) => {
    button.addEventListener('click', () => {
      closeModal('postDetailModal');
      selectDomainFilter(button.dataset.domain);
      showPostsSection();
    });
  });
  const refreshReputation = body.querySelector('.btn-refresh-rep');
  refreshReputation?.addEventListener('click', (event) => {
    event.stopPropagation();
    handleManualReputationRefresh(post.author, refreshReputation);
  });

  actions.querySelector('.downvote-detail-btn').addEventListener('click', () => {
    closeModal('postDetailModal');
    openDownvoteModal(post);
  });
  actions.querySelector('.toggle-flag-btn').addEventListener('click', () => {
    toggleFlagPost(post.id);
    closeModal('postDetailModal');
  });
  actions.querySelector('.blacklist-onchain-detail-btn').addEventListener('click', () => {
    closeModal('postDetailModal');
    openOnchainBlacklistModal(post.author, { reason: 'Post moderation', notes: `Post: "${title || post.id}"` });
  });
  actions.querySelector('.view-author-btn').addEventListener('click', () => {
    closeModal('postDetailModal');
    viewAuthorPosts(post.author);
  });

  openModal(modal);
}

function renderHiddenUsers() {
  const users = [...new Set(moderationSettings.mutedUsers)].sort((a, b) => a.localeCompare(b));
  const list = document.getElementById('mutedUsersList');
  const summary = document.getElementById('mutedUsersSummary');
  list.replaceChildren();
  summary.textContent = users.length
    ? `${users.length} hidden ${users.length === 1 ? 'account' : 'accounts'}`
    : '';

  if (!users.length) {
    const empty = document.createElement('li');
    empty.className = 'ui-muted-empty';
    empty.innerHTML = '<i class="fas fa-user-check" aria-hidden="true"></i><div><strong>No hidden users</strong><p>Accounts you hide from a post card will appear here.</p></div>';
    list.append(empty);
    return;
  }

  users.forEach((username, index) => {
    const row = document.createElement('li');
    row.className = 'ui-muted-row';
    const name = document.createElement('span');
    name.className = 'ui-muted-username';
    const initial = document.createElement('span');
    initial.className = 'ui-muted-initial';
    initial.setAttribute('aria-hidden', 'true');
    initial.textContent = username.slice(0, 2).toUpperCase();
    const handle = document.createElement('strong');
    handle.textContent = `@${username}`;
    name.append(initial, handle);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-dialog-btn unmute-btn';
    button.setAttribute('aria-label', `Show posts from @${username}`);
    button.textContent = 'Show user';
    button.addEventListener('click', () => {
      unmuteUser(username);
      renderHiddenUsers();
      const remaining = list.querySelectorAll('.unmute-btn');
      (remaining[Math.min(index, remaining.length - 1)] || document.getElementById('closeMutedUsersBtn')).focus();
    });
    row.append(name, button);
    list.append(row);
  });
}

export function openMutedUsersManager() {
  const modal = document.getElementById('mutedUsersModal');
  if (!modal) return;
  renderHiddenUsers();
  openModal(modal);
}

export function initModalListeners() {
  for (const id of ['settingsBtn', 'settingsToolbarBtn']) {
    document.getElementById(id)?.addEventListener('click', openSettingsModal);
  }
  document.getElementById('workspaceSettingsForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const threshold = document.getElementById('payoutAlertThreshold').valueAsNumber;
    const nextSize = Number(document.getElementById('postsPerPageSetting').value);
    const sizeChanged = nextSize !== moderationSettings.postsPerPage;
    for (const id of ['autoFlagSpam', 'autoFlagPlagiarism', 'notifyHighPayout']) {
      moderationSettings[id] = document.getElementById(id).checked;
    }
    moderationSettings.payoutAlertThreshold = Number.isFinite(threshold) && threshold >= 0 ? threshold : 100;
    moderationSettings.theme = document.getElementById('themeSelect').value;
    moderationSettings.postsPerPage = nextSize;
    if (sizeChanged) setCurrentPage(1);
    saveSettings();
    if (sizeChanged) refreshPostsDisplay();
    closeModal('settingsModal');
  });

  for (const modal of document.querySelectorAll('.modal:not(#downvoteModal)')) {
    for (const button of modal.querySelectorAll('.close-modal')) {
      button.addEventListener('click', () => closeModal(modal.id));
    }
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal(modal.id);
    });
  }
}

export function viewAuthorPosts(author) {
  document.getElementById('searchInput').value = author;
  document.getElementById('searchFilter').value = 'author';
  searchPosts();
  showPostsSection();
}

export function moderateAuthor(author) {
  openOnchainBlacklistModal(author, { reason: 'Direct moderation', notes: `Moderation started for @${author}` });
}
