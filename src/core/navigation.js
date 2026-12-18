import { loadRankingByPosts, loadRankingByPayout, loadStatistics } from '../utils/statsCalculators.js';
import { loadFlaggedPosts } from '../moderation/filtering.js';
import { renderBlacklistRanking } from '../moderation/blacklistRanking.js';

const sectionLoaders = {
  'ranking-posts': loadRankingByPosts,
  'ranking-payout': loadRankingByPayout,
  moderation: renderBlacklistRanking,
  flagged: loadFlaggedPosts,
  stats: loadStatistics,
};

export function initNavigation() {
  const navItems = document.querySelectorAll('.nav-menu button[data-section]');
  const sections = document.querySelectorAll('.content-section');
  const quickFilters = document.getElementById('quickFilters');

  function showSection(item, { focusHeading = false } = {}) {
    const sectionId = item.dataset.section;
    const section = document.getElementById(`${sectionId}-section`);
    if (!section) return;

    navItems.forEach((nav) => {
      if (nav === item) nav.setAttribute('aria-current', 'page');
      else nav.removeAttribute('aria-current');
    });
    sections.forEach((panel) => panel.classList.toggle('active', panel === section));

    // Quick filters target the posts list, never a hidden results panel.
    if (quickFilters) quickFilters.hidden = sectionId !== 'posts';

    if (focusHeading) {
      const heading = section.querySelector('h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: 'nearest' });
      }
    }

    sectionLoaders[sectionId]?.();
  }

  navItems.forEach((item) => {
    item.addEventListener('click', (event) => {
      showSection(item, { focusHeading: event.isTrusted });
    });
  });

  // The global search should never apply its filter to an invisible queue.
  const postsTab = [...navItems].find((item) => item.dataset.section === 'posts');
  function revealSearchResults() {
    if (postsTab && postsTab.getAttribute('aria-current') !== 'page') showSection(postsTab);
  }
  document.getElementById('searchInput')?.addEventListener('input', revealSearchResults);
  document.getElementById('searchFilter')?.addEventListener('change', revealSearchResults);

  quickFilters?.addEventListener('click', (event) => {
    const selected = event.target.closest('.filter-btn');
    if (!selected) return;
    quickFilters.querySelectorAll('.filter-btn').forEach((button) => {
      button.setAttribute('aria-pressed', String(button === selected));
    });
  });

  const toolsMenu = document.getElementById('cacheActionsMenu');
  const toolsToggle = toolsMenu?.querySelector('summary');
  if (toolsMenu && toolsToggle) {
    toolsMenu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !toolsMenu.open) return;
      event.preventDefault();
      toolsMenu.open = false;
      toolsToggle.focus();
    });

    document.addEventListener('click', (event) => {
      if (toolsMenu.open && !toolsMenu.contains(event.target)) toolsMenu.open = false;
    });

    toolsMenu.addEventListener('click', (event) => {
      const action = event.target.closest('button');
      if (!action) return;
      toolsMenu.open = false;
      // Modal actions may already have placed focus; don't take it from them.
      if (document.activeElement === action || document.activeElement === document.body) toolsToggle.focus();
    });
  }
}
