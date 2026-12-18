const ICONS = Object.freeze({
  info: 'info-circle',
  success: 'check-circle',
  error: 'exclamation-circle',
  warning: 'exclamation-triangle',
});
let noticeTimer;

export function showNotification(message, type = 'info') {
  const variant = Object.hasOwn(ICONS, type) ? type : 'info';
  clearTimeout(noticeTimer);
  document.querySelectorAll('.notification').forEach(notice => notice.remove());

  const notification = document.createElement('div');
  notification.className = `notification notification-${variant}`;
  notification.setAttribute('role', variant === 'error' ? 'alert' : 'status');
  notification.setAttribute('aria-atomic', 'true');

  const iconElement = document.createElement('i');
  iconElement.className = `fas fa-${ICONS[variant]}`;
  iconElement.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.textContent = String(message ?? '');
  notification.append(iconElement, label);

  // The browser's native top layer would hide a toast attached to <body>.
  const visibleNativeDialog = Array.from(document.querySelectorAll('dialog[open]')).at(-1);
  (visibleNativeDialog ?? document.body).appendChild(notification);
  noticeTimer = setTimeout(() => notification.remove(), variant === 'error' ? 7500 : 5000);
}
