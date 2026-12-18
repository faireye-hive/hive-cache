// src/moderation/filtering.js

import { allPosts, setCurrentPage, flaggedPosts, flaggedCurrentPage, flaggedPostsPerPage, setFlaggedCurrentPage } from '../config.js';
import { updatePostsDisplay, createPostCard, updateFlaggedCount } from '../ui/domHelpers.js';
import { escapeHTML, normalizeTags, renderPublicationTime, parseHiveDate, extractPostApp, normalizeAppName } from '../utils/helpers.js';
import { showNotification } from '../ui/notifications.js';
import { toggleFlagPost } from './flagging.js';

let quickFilter = "all";

export function searchPosts() {
  setCurrentPage(1);
  updatePostsDisplay();
}

export function applyFilter(filterType) {
  quickFilter = filterType;
  searchPosts();
}

export function getRecentPostMatches() {
  const now = Date.now();
  const searchTerm = document.getElementById("searchInput").value.toLowerCase().trim();
  const searchField = document.getElementById("searchFilter").value;
  let posts = allPosts;

  switch (quickFilter) {
    case "last-hour":
    case "last-6h": {
      const hours = quickFilter === "last-hour" ? 1 : 6;
      const cutoff = now - hours * 3600000;
      posts = posts.filter(post => parseHiveDate(post.created).getTime() > cutoff);
      break;
    }
    case "high-payout":
      posts = posts.filter(post => parseFloat(post.pending_payout_value || 0) > 100);
      break;
    case "flagged":
      posts = posts.filter(post => Object.hasOwn(flaggedPosts, post.id));
      break;
    case "deleted":
      posts = posts.filter(post => post.deleted === true);
      break;
  }

  if (!searchTerm) return posts;
  const contains = value => String(value ?? "").toLowerCase().includes(searchTerm);

  return posts.filter(post => {
    switch (searchField) {
      case "author": return contains(post.author);
      case "title": return contains(post.title);
      case "content": return contains(post.body);
      case "tags": return contains(normalizeTags(post.tags));
      case "app": return contains(extractPostApp(post));
      default:
        return contains(post.author) || contains(post.title) || contains(post.body) ||
          contains(normalizeTags(post.tags)) || contains(extractPostApp(post));
    }
  });
}

export function initFlaggedQueue() {
  const clear = document.getElementById("clearFlagsBtn");
  const confirmPanel = document.getElementById("flagClearConfirm");
  const cancel = document.getElementById("cancelClearFlags");
  clear.addEventListener("click", () => {
    const opening = confirmPanel.hidden;
    confirmPanel.hidden = !opening;
    clear.setAttribute("aria-expanded", String(opening));
    if (opening) cancel.focus();
  });
  cancel.addEventListener("click", () => {
    confirmPanel.hidden = true;
    clear.setAttribute("aria-expanded", "false");
    clear.focus();
  });
  document.getElementById("confirmClearFlags").addEventListener("click", () => {
    const ids = Object.keys(flaggedPosts);
    if (!ids.length) return;
    try {
      localStorage.removeItem("flaggedPosts");
    } catch {
      showNotification("Could not clear the flags in browser storage.", "error");
      return;
    }
    ids.forEach(id => { delete flaggedPosts[id]; });
    confirmPanel.hidden = true;
    clear.setAttribute("aria-expanded", "false");
    updateFlaggedCount();
    updatePostsDisplay();
    loadFlaggedPosts({ focus: true });
    showNotification("Local flags cleared.", "success");
  });
  document.getElementById("exportFlagsBtn").addEventListener("click", () => {
    const file = new Blob([JSON.stringify(flaggedPosts, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `hive-cache-flags-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

function createQueueButton(label, action, className = "btn-action") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

export function loadFlaggedPosts({ focus = false } = {}) {
  const container = document.getElementById("flaggedContainer");
  const summary = document.getElementById("flaggedResultsSummary");
  const paginationTop = document.getElementById("flaggedPaginationTop");
  const paginationBottom = document.getElementById("flaggedPagination");
  const postsById = new Map(allPosts.filter(post => post.id != null).map(post => [String(post.id), post]));
  const entries = Object.entries(flaggedPosts).sort(([, a], [, b]) =>
    parseHiveDate(b?.timestamp) - parseHiveDate(a?.timestamp));
  const unavailable = entries.filter(([id]) => !postsById.has(id)).length;

  document.getElementById("clearFlagsBtn").disabled = !entries.length;
  document.getElementById("exportFlagsBtn").disabled = !entries.length;
  summary.textContent = `${entries.length.toLocaleString()} ${entries.length === 1 ? "flag" : "flags"}${unavailable ? ` · ${unavailable} no longer in cache` : ""}`;
  container.replaceChildren();
  paginationTop.replaceChildren();
  paginationBottom.replaceChildren();

  const totalPages = Math.ceil(entries.length / flaggedPostsPerPage);
  setFlaggedCurrentPage(Math.max(1, Math.min(flaggedCurrentPage, totalPages)));
  if (!entries.length) {
    container.innerHTML = '<div class="queue-empty"><i class="far fa-flag" aria-hidden="true"></i><h3>No flagged posts</h3><p>Flag a post from Recent Posts to add it to this queue.</p></div>';
    container.querySelector(".queue-empty").append(createQueueButton("Go to Recent Posts", () => {
      document.querySelector('.nav-menu button[data-section="posts"]')?.click();
      const heading = document.querySelector("#posts-section h2");
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    }));
  } else {
    const offset = (flaggedCurrentPage - 1) * flaggedPostsPerPage;
    entries.slice(offset, offset + flaggedPostsPerPage).forEach(([id, flag]) => {
      const post = postsById.get(id);
      const card = post ? createPostCard(post, "list", { showFlag: false }) : document.createElement("article");
      if (!post) {
        card.className = "queue-unavailable";
        card.innerHTML = '<h3>Post no longer in cache</h3><p>The local flag is still available for export or removal.</p>';
      }

      const evidence = document.createElement("div");
      evidence.className = "queue-flag-evidence";
      evidence.innerHTML = `
        <div class="queue-flag-context">
          <span class="queue-evidence-label"><i class="fas fa-flag" aria-hidden="true"></i> Local flag</span>
          <strong>${escapeHTML(flag?.reason || "Manual review")}</strong>
          <small>Marked by ${escapeHTML(flag?.flaggedBy || "Unknown")} · ${renderPublicationTime(flag?.timestamp)}</small>
        </div>`;
      evidence.append(createQueueButton("Remove flag", () => {
        toggleFlagPost(id);
        loadFlaggedPosts({ focus: true });
      }, "btn-action clear-flag-btn"));
      card.append(evidence);
      container.append(card);
    });
  }

  for (const nav of [paginationTop, paginationBottom]) {
    if (totalPages <= 1) continue;
    const previous = createQueueButton("‹", () => {
      setFlaggedCurrentPage(flaggedCurrentPage - 1);
      loadFlaggedPosts({ focus: true });
    }, "btn-pagination");
    previous.setAttribute("aria-label", "Previous flagged page");
    previous.disabled = flaggedCurrentPage <= 1;
    const next = createQueueButton("›", () => {
      setFlaggedCurrentPage(flaggedCurrentPage + 1);
      loadFlaggedPosts({ focus: true });
    }, "btn-pagination");
    next.setAttribute("aria-label", "Next flagged page");
    next.disabled = flaggedCurrentPage >= totalPages;
    const info = document.createElement("span");
    info.textContent = `Page ${flaggedCurrentPage} of ${totalPages}`;
    nav.append(previous, info, next);
  }

  if (focus) { summary.tabIndex = -1; summary.focus({ preventScroll: true }); }
}

export function initAdvancedSearch() {
  const form = document.getElementById("advancedSearchForm");
  const error = document.getElementById("advancedSearchError");
  form.addEventListener("submit", performAdvancedSearch);
  form.addEventListener("input", () => {
    error.hidden = true;
    document.getElementById("searchDateTo").removeAttribute("aria-invalid");
  });
  form.addEventListener("reset", () => {
    error.hidden = true;
    document.getElementById("searchDateTo").removeAttribute("aria-invalid");
    document.getElementById("advancedSearchStatus").textContent = "";
    document.getElementById("advancedSearchEntries").innerHTML =
      '<div class="queue-empty"><i class="fas fa-search" aria-hidden="true"></i><h3>Filters reset</h3><p>Run another search whenever you’re ready.</p></div>';
  });
}

function hasOrderedFragments(value, fragments) {
  let start = 0;
  for (const fragment of fragments) {
    const position = value.indexOf(fragment, start);
    if (position === -1) return false;
    start = position + fragment.length;
  }
  return true;
}

export function performAdvancedSearch(event) {
  event?.preventDefault();
  const form = document.getElementById("advancedSearchForm");
  if (!form.reportValidity()) return;

  const read = id => document.getElementById(id).value.trim().toLowerCase();
  const author = read("searchAuthor").replace(/^@/, "");
  const title = read("searchTitle");
  const tags = read("searchTags").split(",").map(tag => tag.trim().replace(/^#/, "")).filter(Boolean);
  const app = read("searchApp");
  const fragments = read("searchContent").split("*").filter(Boolean);
  const dateFrom = document.getElementById("searchDateFrom").value;
  const dateTo = document.getElementById("searchDateTo").value;
  const start = dateFrom ? new Date(dateFrom).getTime() : null;
  const end = dateTo ? new Date(dateTo).getTime() + 59999 : null;
  const minPayout = Number(read("searchMinPayout")) || 0;
  if (start !== null && end !== null && start > end) {
    const error = document.getElementById("advancedSearchError");
    const dateInput = document.getElementById("searchDateTo");
    error.textContent = "Choose an end date at or after the start date.";
    error.hidden = false;
    dateInput.setAttribute("aria-invalid", "true");
    dateInput.focus();
    return;
  }

  const lower = value => String(value ?? "").toLowerCase();
  const results = allPosts.filter(post => {
    if (author && !lower(post.author).includes(author)) return false;
    if (title && !lower(post.title).includes(title)) return false;
    if (app) {
      const rawApp = extractPostApp(post);
      if (!normalizeAppName(rawApp).includes(app) && !rawApp.toLowerCase().includes(app)) return false;
    }
    if (tags.length) {
      const postTags = normalizeTags(post.tags).split(/[,\s]+/).map(tag => tag.replace(/^#/, ""));
      if (!tags.some(tag => postTags.includes(tag))) return false;
    }
    if (fragments.length && !hasOrderedFragments(lower(post.body), fragments)) return false;
    if (start !== null || end !== null) {
      const t = parseHiveDate(post.created).getTime();
      if (t === 0 || (start !== null && t < start) || (end !== null && t > end)) return false;
    }
    return minPayout === 0 || Number.parseFloat(post.pending_payout_value || 0) >= minPayout;
  });
  displaySearchResults(results);
}

export function displaySearchResults(results) {
  const container = document.getElementById("advancedSearchEntries");
  const summary = document.getElementById("advancedSearchStatus");
  container.replaceChildren();
  if (!results.length) {
    summary.textContent = "0 matches";
    container.innerHTML = '<div class="queue-empty"><i class="fas fa-search" aria-hidden="true"></i><h3>No matching posts</h3><p>Remove a field or broaden the date range and run the search again.</p></div>';
    return;
  }

  const cards = document.createElement("div");
  cards.className = "queue-search-matches";
  const more = createQueueButton("Show more matches", () => appendPage(true));
  more.classList.add("queue-show-more");
  container.append(cards, more);
  const pageSize = 24;
  let shown = 0;

  function appendPage(focus = false) {
    const newCards = results.slice(shown, shown + pageSize).map(post => {
      const card = createPostCard(post, "list");
      card.classList.add("search-result-item");
      card.querySelector(".view-post")?.classList.add("view-result-btn");
      return card;
    });
    cards.append(...newCards);
    shown += newCards.length;
    summary.textContent = `${results.length.toLocaleString()} ${results.length === 1 ? "match" : "matches"}${shown < results.length ? ` · showing ${shown.toLocaleString()}` : ""}`;
    more.hidden = shown >= results.length;
    more.textContent = `Show ${Math.min(pageSize, results.length - shown)} more`;
    if (focus) newCards[0]?.querySelector(".view-post")?.focus();
  }
  appendPage();
}
