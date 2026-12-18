// src/core/auth.js

import { currentUser, setCurrentUser } from '../config.js';
import { showNotification } from '../ui/notifications.js';
import { loginWithHiveKeychain, isKeychainInstalled, waitForKeychain } from '../blockchain/hiveKeychain.js';
import { openOnchainBlacklistModal } from '../ui/onchainBlacklistModal.js';
import { getProxiedImageUrl } from '../utils/imageProxy.js';

export function initLoginSystem() {
  const dialog = document.getElementById('loginModal');
  const keychainForm = document.getElementById('keychainLoginForm');
  const keychainUsername = document.getElementById('keychainUsername');
  const submitKeychain = document.getElementById('btnSubmitKeychain');
  const manualToggle = document.getElementById('manualLogin');
  const manualForm = document.getElementById('manualLoginForm');
  const manualUsername = document.getElementById('username');
  const avatar = document.getElementById('userAvatarImg');
  let signing = false;
  let loginFlow = 0;

  function setManualOpen(open) {
    manualForm.classList.toggle('hidden', !open);
    manualToggle.setAttribute('aria-expanded', String(open));
  }

  function closeLogin(user) {
    loginFlow++;
    setCurrentUser(user);
    localStorage.setItem('currentUser', JSON.stringify(user));
    updateUserInfo();
    dialog.classList.add('hidden');
  }

  avatar?.addEventListener('load', () => {
    if (!avatar.getAttribute('src') || !currentUser) return;
    avatar.classList.remove('hidden');
    document.querySelector('.ui-avatar-initial')?.classList.add('hidden');
  });
  avatar?.addEventListener('error', () => {
    avatar.classList.add('hidden');
    if (currentUser) document.querySelector('.ui-avatar-initial')?.classList.remove('hidden');
  });

  waitForKeychain(1500).then(updateKeychainStatusBanner);

  const savedUser = localStorage.getItem('currentUser');
  if (savedUser) {
    try {
      const user = JSON.parse(savedUser);
      if (!user || typeof user.username !== 'string' || !user.username.trim()) throw new TypeError('Invalid local profile');
      setCurrentUser(user);
      dialog.classList.add('hidden');
      updateUserInfo();
    } catch {
      localStorage.removeItem('currentUser');
    }
  }

  keychainForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (signing) return;
    const username = keychainUsername.value.trim();
    if (!username) {
      showNotification('Enter your Hive username to sign in.', 'warning');
      keychainUsername.focus();
      return;
    }

    const label = submitKeychain.querySelector('span');
    const icon = submitKeychain.querySelector('i');
    const attempt = ++loginFlow;
    signing = true;
    submitKeychain.disabled = true;
    submitKeychain.setAttribute('aria-busy', 'true');
    label.textContent = 'Waiting for signature…';
    icon.className = 'fas fa-spinner fa-spin';
    try {
      const session = await loginWithHiveKeychain(username);
      if (attempt !== loginFlow || dialog.classList.contains('hidden')) return;
      closeLogin(session);
      showNotification(`Connected as @${session.username} with Hive Keychain.`, 'success');
    } catch (error) {
      if (attempt !== loginFlow || dialog.classList.contains('hidden')) return;
      updateKeychainStatusBanner(isKeychainInstalled());
      showNotification(`Could not connect: ${error.message || error}`, 'error');
    } finally {
      signing = false;
      submitKeychain.disabled = false;
      submitKeychain.removeAttribute('aria-busy');
      label.textContent = 'Sign in with Keychain';
      icon.className = 'fas fa-shield-halved';
      if (attempt === loginFlow && !dialog.classList.contains('hidden')) submitKeychain.focus();
    }
  });

  document.getElementById('guestLoginBtn')?.addEventListener('click', () => {
    closeLogin({ username: 'guest', role: 'viewer', loginMethod: 'guest' });
    showNotification('Browsing as a read-only guest.', 'info');
  });

  manualToggle.addEventListener('click', () => {
    const open = manualForm.classList.contains('hidden');
    setManualOpen(open);
    if (open) manualUsername.focus();
  });

  manualForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const username = manualUsername.value.trim().toLowerCase().replace(/^@/, '');
    if (!username) {
      showNotification('Enter your Hive username.', 'warning');
      manualUsername.focus();
      return;
    }
    closeLogin({ username, role: 'moderator', loginMethod: 'manual' });
    showNotification(`Using @${username} as your local profile.`, 'success');
  });

  document.getElementById('logoutBtn')?.addEventListener('click', () => {
    loginFlow++;
    setCurrentUser(null);
    localStorage.removeItem('currentUser');
    updateUserInfo();
    setManualOpen(false);
    dialog.classList.remove('hidden');
    showNotification('Signed out.', 'info');
  });

  document.getElementById('openLoginNavBtn')?.addEventListener('click', () => {
    loginFlow++;
    setManualOpen(false);
    dialog.classList.remove('hidden');
    if (isKeychainInstalled()) updateKeychainStatusBanner(true);
  });
  document.getElementById('navBlacklistBtn')?.addEventListener('click', () => openOnchainBlacklistModal());
}

function updateKeychainStatusBanner(installed) {
  const status = document.getElementById('keychainStatusInfo');
  if (!status) return;
  status.dataset.state = installed ? 'ready' : 'no-extension';
  status.querySelector('i').className = installed ? 'fas fa-circle-check' : 'fas fa-circle-info';
  status.querySelector('span').textContent = installed
    ? 'Hive Keychain is ready.'
    : 'Hive Keychain not detected. Open this page in a browser with the extension enabled to sign in.';
}

/**
 * Atualiza o bloco de informações do usuário na barra de navegação superior
 */
export function updateUserInfo() {
  const currentUserSpan = document.getElementById("currentUser");
  const userAvatarImg = document.getElementById("userAvatarImg");
  const logoutBtn = document.getElementById("logoutBtn");
  const openLoginNavBtn = document.getElementById("openLoginNavBtn");
  const navBlacklistBtn = document.getElementById("navBlacklistBtn");
  const settingsBtn = document.getElementById("settingsBtn");
  const keychainBadge = document.getElementById("keychainBadge");

  const avatarHost = document.getElementById('userProfileBadge');
  let initials = avatarHost?.querySelector('.ui-avatar-initial');
  if (avatarHost && !initials) {
    initials = document.createElement('span');
    initials.className = 'ui-avatar-initial hidden';
    initials.setAttribute('aria-hidden', 'true');
    avatarHost.prepend(initials);
  }

  if (currentUser) {
    if (currentUserSpan) {
      currentUserSpan.textContent = `@${currentUser.username}`;
      currentUserSpan.title = `@${currentUser.username}`;
    }
    if (initials) {
      initials.textContent = String(currentUser.username).replace(/^@/, '').slice(0, 2).toUpperCase() || 'H';
      initials.classList.remove('hidden');
    }
    if (userAvatarImg) {
      userAvatarImg.classList.add('hidden');
      const hiveAvatar = currentUser.loginMethod === 'guest'
        ? ''
        : `https://images.hive.blog/u/${encodeURIComponent(currentUser.username)}/avatar/small`;
      const avatarUrl = hiveAvatar && getProxiedImageUrl(hiveAvatar, 96, 96);
      if (avatarUrl) {
        userAvatarImg.alt = '';
        userAvatarImg.src = avatarUrl;
        if (userAvatarImg.complete && userAvatarImg.naturalWidth > 0) {
          userAvatarImg.classList.remove('hidden');
          initials?.classList.add('hidden');
        }
      } else {
        userAvatarImg.removeAttribute('src');
      }
    }

    if (keychainBadge) {
      if (currentUser.loginMethod === "keychain") {
        keychainBadge.classList.remove("hidden");
      } else {
        keychainBadge.classList.add("hidden");
      }
    }

    if (logoutBtn) logoutBtn.classList.remove("hidden");
    if (openLoginNavBtn) openLoginNavBtn.classList.add("hidden");
    if (navBlacklistBtn) navBlacklistBtn.classList.remove("hidden");
    if (settingsBtn) settingsBtn.classList.remove("hidden");
  } else {
    if (currentUserSpan) {
      currentUserSpan.textContent = "Not signed in";
      currentUserSpan.removeAttribute("title");
    }

    initials?.classList.add("hidden");
    if (userAvatarImg) {
      userAvatarImg.classList.add("hidden");
      userAvatarImg.removeAttribute("src");
    }

    if (keychainBadge) {
      keychainBadge.classList.add("hidden");
    }

    if (logoutBtn) logoutBtn.classList.add("hidden");
    if (openLoginNavBtn) openLoginNavBtn.classList.remove("hidden");
    if (navBlacklistBtn) navBlacklistBtn.classList.remove("hidden"); // Permite abrir o gestor mesmo deslogado para ver histórico
  }
}
