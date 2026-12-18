import { currentUser } from '../config.js';
import { isKeychainInstalled, broadcastDownvote, broadcastBulkDownvotes, MAX_BULK_DOWNVOTES } from '../blockchain/hiveKeychain.js';
import { normalizeHiveAccount } from '../api/hafStatsService.js';
import { showNotification } from './notifications.js';
import { formatPendingPayout, parseHiveDate } from '../utils/helpers.js';

const get = id => document.getElementById(id);
const startWeight = 25;
let activeRequest;
let submitting = false;
const confirmedVotes = new Set();

export function canDownvotePost(post) {
  if (!post) return false;
  const cashout = parseHiveDate(post.cashout_time).getTime();
  return Boolean(normalizeHiveAccount(post.author) && typeof post.permlink === 'string' && post.permlink &&
    post.deleted !== true && post.allow_votes !== false && (!cashout || cashout > Date.now()));
}

const voteKey = (voter, post) => `${voter}/${normalizeHiveAccount(post.author)}/${post.permlink}`;
const postTitle = post => post.title || (post.parent_author ? 'Comment' : 'Untitled post');

function authState() {
  if (!isKeychainInstalled()) return 'unavailable';
  if (currentUser?.loginMethod !== 'keychain' || !normalizeHiveAccount(currentUser.username)) return 'sign-in';
  const method = activeRequest?.bulk ? 'requestBroadcast' : 'requestVote';
  return typeof window.hive_keychain?.[method] === 'function' ? 'ready' : 'unsupported';
}

function setStatus(message = '', tone = 'info') {
  const el = get('downvoteActionStatus');
  el.hidden = !message;
  el.textContent = message;
  el.dataset.tone = tone;
}

export function initDownvoteModal() {
  const modal = get('downvoteModal');
  const slider = get('downvoteWeightSlider');
  if (!modal || !slider) return;
  slider.addEventListener('input', updateWeight);
  for (const button of modal.querySelectorAll('.btn-weight-preset')) {
    button.addEventListener('click', () => {
      slider.value = Math.abs(Number(button.dataset.weight));
      updateWeight();
    });
  }
  get('downvoteBulkPosts').addEventListener('change', updateSelection);
  get('submitDownvoteBroadcast').addEventListener('click', handleDownvoteSubmit);
  for (const button of modal.querySelectorAll('.close-modal, .btn-close-downvote')) {
    button.addEventListener('click', closeDownvoteModal);
  }
  modal.addEventListener('click', event => {
    if (event.target === modal) closeDownvoteModal();
  });
}

function updateWeight() {
  const slider = get('downvoteWeightSlider');
  get('downvoteWeightDisplay').textContent = `−${slider.value}%`;
  for (const button of get('downvoteModal').querySelectorAll('.btn-weight-preset')) {
    button.setAttribute('aria-pressed', String(Math.abs(Number(button.dataset.weight)) === Number(slider.value)));
  }
  if (!submitting) updateSelection();
}

export function openDownvoteModal(post) {
  if (!canDownvotePost(post)) {
    showNotification('This item is no longer open for downvotes.', 'warning');
    return;
  }
  openDownvote([post], false);
}

export function openBulkDownvoteModal(posts) {
  const uniquePosts = new Map();
  for (const post of posts) {
    if (!canDownvotePost(post)) continue;
    const key = voteKey(currentUser?.username, post);
    if (!confirmedVotes.has(key)) uniquePosts.set(key, post);
  }
  if (!uniquePosts.size) {
    showNotification('There are no remaining posts open for downvotes in this selection.', 'info');
    return;
  }
  openDownvote([...uniquePosts.values()], true);
}

function openDownvote(posts, bulk) {
  if (submitting) return;
  activeRequest = { posts, bulk };
  const first = posts[0];
  get('downvoteModalTitle').textContent = bulk ? 'Review bulk downvote' : 'Review downvote';
  get('downvoteSingleTarget').hidden = bulk;
  get('downvoteBulkTarget').hidden = !bulk;
  get('downvoteBulkPosts').replaceChildren();

  if (bulk) {
    get('downvoteBulkAuthor').textContent = posts.every(p => p.author === first.author)
      ? `Choose content by @${first.author}` : 'Choose content to downvote';
    const rows = document.createDocumentFragment();
    posts.forEach((post, index) => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = String(index);
      const title = document.createElement('span');
      title.textContent = postTitle(post);
      const payout = document.createElement('strong');
      payout.textContent = formatPendingPayout(post.pending_payout_value, 3);
      label.append(checkbox, title, payout);
      rows.append(label);
    });
    get('downvoteBulkPosts').append(rows);
  } else {
    get('downvotePostAuthor').textContent = `@${first.author}`;
    get('downvotePostTitle').textContent = postTitle(first);
    get('downvotePostPayout').textContent = formatPendingPayout(first.pending_payout_value);
  }

  setStatus();
  get('downvoteWeightSlider').value = String(startWeight);
  updateWeight();
  get('downvoteModal').classList.remove('hidden');
}

function selectedPosts() {
  if (!activeRequest) return [];
  if (!activeRequest.bulk) return activeRequest.posts;
  return [...get('downvoteBulkPosts').querySelectorAll('input:checked')]
    .map(input => activeRequest.posts[Number(input.value)])
    .filter(Boolean);
}

function updateSelection() {
  if (!activeRequest) return;
  const count = selectedPosts().length;
  if (activeRequest.bulk) {
    get('downvoteBulkCount').textContent = `${count} of ${activeRequest.posts.length} selected · Choose up to ${MAX_BULK_DOWNVOTES} per transaction`;
  }

  const auth = authState();
  const warning = get('downvoteAuthWarning');
  warning.dataset.tone = auth === 'ready' ? 'ready' : 'warning';
  warning.textContent = auth === 'ready' ? `Signing account: @${currentUser.username}`
    : auth === 'sign-in' ? 'Read-only session. Sign in with Hive Keychain before voting.'
    : auth === 'unsupported' ? 'This version of Hive Keychain does not support this vote. Update the extension and reopen this dialog.'
    : 'Hive Keychain was not detected. Enable it and reopen the dialog.';

  const submit = get('submitDownvoteBroadcast');
  const percent = get('downvoteWeightSlider').value;
  submit.disabled = submitting || auth === 'unavailable' || auth === 'unsupported'
    || (auth === 'ready' && (count === 0 || count > MAX_BULK_DOWNVOTES));
  if (submitting) submit.textContent = 'Waiting for Keychain…';
  else if (auth === 'sign-in') submit.textContent = 'Sign in with Keychain';
  else if (auth !== 'ready') submit.textContent = 'Keychain required';
  else if (count > MAX_BULK_DOWNVOTES) submit.textContent = 'Too many items selected';
  else if (!count) submit.textContent = 'Select content to continue';
  else submit.textContent = `Review ${count === 1 ? 'downvote' : count + ' downvotes'} (−${percent}%)`;
}

function closeDownvoteModal() {
  if (submitting) return;
  get('downvoteModal').classList.add('hidden');
  activeRequest = undefined;
}

function setBusy(busy) {
  submitting = busy;
  const modal = get('downvoteModal');
  if (busy) modal.setAttribute('aria-busy', 'true');
  else modal.removeAttribute('aria-busy');
  get('downvoteBulkTarget').disabled = busy;
  get('downvoteWeightControls').disabled = busy;
  for (const button of modal.querySelectorAll('.close-modal, .btn-close-downvote')) button.disabled = busy;
  updateSelection();
}

async function handleDownvoteSubmit() {
  if (!activeRequest || submitting) return;
  const auth = authState();
  if (auth === 'sign-in') {
    closeDownvoteModal();
    get('loginModal')?.classList.remove('hidden');
    return;
  }
  if (auth !== 'ready') {
    updateSelection();
    return;
  }

  const { bulk } = activeRequest;
  const posts = selectedPosts();
  const voter = currentUser.username;
  const percent = Number(get('downvoteWeightSlider').value);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100 ||
      !posts.length || posts.length > MAX_BULK_DOWNVOTES) return;
  if (posts.some(post => !canDownvotePost(post) || (bulk && confirmedVotes.has(voteKey(voter, post))))) {
    setStatus('Some selected items are no longer available. Close and reopen this dialog to refresh the selection.', 'error');
    return;
  }

  let confirmed = false;
  try {
    setStatus('Review this vote in Hive Keychain. This dialog will wait for its response.');
    setBusy(true);

    if (bulk) await broadcastBulkDownvotes(posts, -percent * 100);
    else await broadcastDownvote({ author: posts[0].author, permlink: posts[0].permlink, weight: -percent * 100 });

    for (const post of posts) {
      confirmedVotes.add(voteKey(voter, post));
      if (post.id == null) continue;
      for (const card of document.querySelectorAll(`[data-post-id="${CSS.escape(String(post.id))}"]`)) {
        card.classList.add('post-downvoted');
        const button = card.querySelector('.downvote-post-btn');
        if (button) {
          button.classList.add('active-downvote');
          button.title = `Downvoted (−${percent}%)`;
        }
      }
    }
    confirmed = true;
    showNotification(`Keychain reported ${posts.length === 1 ? 'a downvote' : posts.length + ' downvotes'} broadcast at −${percent}%.`, 'success');
  } catch (error) {
    setStatus(`Keychain did not confirm the vote. ${error.message || error}`, 'error');
  } finally {
    setBusy(false);
    if (confirmed) closeDownvoteModal();
  }
}
