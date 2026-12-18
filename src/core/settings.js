import { moderationSettings, setModerationSettings, postsPerPage, setPostsPerPage } from '../config.js';
import { showNotification } from '../ui/notifications.js';

const pageSizes = [10, 25, 50, 100];
let deviceColorScheme;

function readPreference(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

export function loadSettings() {
  const stored = readPreference('moderationSettings', {});
  const saved = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const mutedUsers = saved.mutedUsers ?? readPreference('mutedUsers', []);
  const threshold = Number(saved.payoutAlertThreshold ?? 100);
  const pageSize = Number(saved.postsPerPage ?? 25);
  setModerationSettings({
    autoFlagSpam: typeof saved.autoFlagSpam === 'boolean' ? saved.autoFlagSpam : true,
    autoFlagPlagiarism: typeof saved.autoFlagPlagiarism === 'boolean' ? saved.autoFlagPlagiarism : true,
    notifyHighPayout: typeof saved.notifyHighPayout === 'boolean' ? saved.notifyHighPayout : true,
    payoutAlertThreshold: Number.isFinite(threshold) && threshold >= 0 ? threshold : 100,
    theme: ['light', 'dark', 'auto'].includes(saved.theme) ? saved.theme : 'light',
    postsPerPage: pageSizes.includes(pageSize) ? pageSize : 25,
    mutedUsers: Array.isArray(mutedUsers) ? mutedUsers.filter((name) => typeof name === 'string' && name.trim()) : [],
  });
  return moderationSettings;
}

export function saveSettings() {
  localStorage.setItem('moderationSettings', JSON.stringify(moderationSettings));
  showNotification('Settings saved.', 'success');
  applySettings();
}

export function saveMutedUsers() {
  localStorage.setItem('mutedUsers', JSON.stringify(moderationSettings.mutedUsers));
}

function applyTheme() {
  const isDark = moderationSettings.theme === 'dark'
    || (moderationSettings.theme === 'auto' && Boolean(deviceColorScheme?.matches));
  document.body.classList.toggle('theme-light', !isDark);
  document.body.classList.toggle('theme-dark', isDark);
}

export function applySettings() {
  if (!deviceColorScheme && typeof window.matchMedia === 'function') {
    deviceColorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    deviceColorScheme.addEventListener('change', () => {
      if (moderationSettings.theme === 'auto') applyTheme();
    });
  }
  applyTheme();
  setPostsPerPage(moderationSettings.postsPerPage);

  for (const id of ['postsPerPage', 'postsPerPageSetting']) {
    const select = document.getElementById(id);
    if (select) select.value = String(postsPerPage);
  }
}
