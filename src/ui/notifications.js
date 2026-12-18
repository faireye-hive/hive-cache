// src/ui/notifications.js

const STYLES = Object.freeze({
  info: { icon: 'info-circle', color: '#3498db' },
  success: { icon: 'check-circle', color: '#27ae60' },
  error: { icon: 'exclamation-circle', color: '#e74c3c' },
  warning: { icon: 'exclamation-triangle', color: '#f39c12' },
});

export function showNotification(message, type = 'info') {
  const variant = Object.hasOwn(STYLES, type) ? type : 'info';
  const { icon, color } = STYLES[variant];
  document.querySelectorAll('.notification').forEach((notice) => notice.remove());

  const notification = document.createElement('div');
  notification.className = `notification notification-${variant}`;
  notification.setAttribute('role', variant === 'error' ? 'alert' : 'status');

  const iconElement = document.createElement('i');
  iconElement.className = `fas fa-${icon}`;
  iconElement.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.textContent = String(message ?? '');
  notification.append(iconElement, label);

  notification.style.cssText = `
        position: fixed;
        top: 100px;
        right: 20px;
        padding: 15px 20px;
        background: ${color};
        color: white;
        border-radius: 5px;
        display: flex;
        align-items: center;
        gap: 10px;
        z-index: 10000;
        animation: slideIn 0.3s ease-out;
        box-shadow: 0 4px 6px rgba(0,0,0,0.1);
        max-width: 400px;
    `;

  document.body.appendChild(notification);

  setTimeout(() => {
    notification.style.animation = "slideOut 0.3s ease-out";
    setTimeout(() => notification.remove(), 300);
  }, 5000);
}
