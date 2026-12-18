// Legacy class-toggled overlays share the keyboard behavior of native dialogs.
// Native <dialog> instances retain the browser's own focus and Escape handling.
const customSelector = '.modal:not(dialog)';
const initialSelector = '[data-modal-initial-focus], [data-dialog-initial-focus]';
const closeSelector = '[data-modal-dismiss], button.close-modal, button.close, [role=button].close-modal';
const focusableSelector = [
  'button:not([disabled])', 'input:not([disabled]):not([type=hidden])',
  'select:not([disabled])', 'textarea:not([disabled])', 'a[href]',
  'summary', '[tabindex]:not([tabindex="-1"])',
].join(',');

function canFocus(element) {
  if (!(element?.isConnected && element.getClientRects().length
    && getComputedStyle(element).visibility === 'visible'
    && !element.matches(':disabled, [aria-disabled=true]')
    && !element.closest('[inert], [hidden], [aria-hidden=true]'))) return false;

  // Chromium may expose layout rects for children of a closed <details>,
  // but it won't move focus into them; its <summary> remains focusable.
  for (let details = element.closest('details'); details; details = details.parentElement?.closest('details')) {
    if (!details.open && !details.querySelector(':scope > summary')?.contains(element)) return false;
  }
  return true;
}

function focusableIn(modal) {
  return [...modal.querySelectorAll(focusableSelector)].filter(element =>
    element.tabIndex >= 0 && canFocus(element));
}

function moveFocus(modal) {
  const preferred = modal.querySelector(initialSelector);
  const heading = modal.querySelector('.modal-header :is(h1,h2,h3)');
  const first = canFocus(preferred) ? preferred : heading ?? focusableIn(modal)[0] ?? modal;
  if (!first.hasAttribute('tabindex') && first.tabIndex < 0) first.tabIndex = -1;
  first.focus({ preventScroll: true });
}

export function initModalAccessibility(root = document) {
  const stack = [];
  const observed = new WeakSet();
  const fallback = () => root.getElementById('workspace-main');
  const active = () => stack[stack.length - 1]?.modal;
  let clickTrigger;
  root.addEventListener('click', event => {
    const trigger = event.target.closest?.('button, a[href], summary, [role=button]');
    if (!trigger) return;
    clickTrigger = trigger;
    setTimeout(() => { if (clickTrigger === trigger) clickTrigger = undefined; }, 0);
  }, true);

  function reconcile(records) {
    const previous = active();
    const previousEntry = stack.find(item => item.modal === previous);
    const returnFocus = previousEntry?.opener;
    const next = records
      .filter(modal => modal.isConnected && !modal.classList.contains('hidden') && !modal.hidden);
    for (let i = stack.length - 1; i >= 0; i--) {
      const old = stack[i].modal;
      if (!old.isConnected || old.classList.contains('hidden') || old.hidden) {
        delete old.dataset.uxDialogTop;
        stack.splice(i, 1);
      }
    }
    for (const modal of next) {
      if (stack.some(item => item.modal === modal)) continue;
      if (!modal.hasAttribute('role')) modal.setAttribute('role', 'dialog');
      if (!modal.hasAttribute('aria-modal')) modal.setAttribute('aria-modal', 'true');
      if (!modal.hasAttribute('aria-label') && !modal.hasAttribute('aria-labelledby')) {
        const heading = modal.querySelector('.modal-header :is(h1,h2,h3)');
        if (heading && modal.id) {
          heading.id ||= modal.id + '-label';
          modal.setAttribute('aria-labelledby', heading.id);
        }
      }
      // On a dialog-to-dialog transition remember the previous true opener,
      // rather than a button now disconnected or hidden in the old overlay.
      const candidate = clickTrigger ?? root.activeElement;
      const fromOtherModal = previous?.contains(candidate);
      const opener = fromOtherModal ? returnFocus : candidate;
      const openerFallback = fromOtherModal ? previousEntry?.openerFallback
        : candidate?.closest('details')?.querySelector('summary');
      stack.push({ modal, opener, openerFallback });
    }
    const top = active();
    for (const { modal } of stack) {
      if (modal === top) modal.dataset.uxDialogTop = '';
      else delete modal.dataset.uxDialogTop;
    }
    root.body.classList.toggle('hc-dialog-open', Boolean(top));
    if (root.querySelector('dialog[open]')) return;
    if (top && top !== previous && !top.contains(root.activeElement)) moveFocus(top);
    else if (previous && !top) {
      const target = [returnFocus, previousEntry?.openerFallback].find(canFocus) ?? fallback();
      target?.focus({ preventScroll: true });
    }
  }

  const observer = new MutationObserver(records => reconcile([...new Set(records.map(record => record.target))]));
  function watch(modal) {
    if (observed.has(modal)) return;
    observed.add(modal);
    observer.observe(modal, { attributes: true, attributeFilter: ['class', 'hidden'] });
  }

  const initial = [...root.querySelectorAll(customSelector)];
  initial.forEach(watch);
  reconcile(initial);

  // The existing app mounts generated overlays directly on the body.
  new MutationObserver(records => {
    const added = [];
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType === 1 && node.matches(customSelector)) {
        watch(node);
        added.push(node);
      }
    }
    reconcile(added);
  }).observe(root.body, { childList: true });

  root.addEventListener('keydown', event => {
    if (root.querySelector('dialog[open]')) return;
    const modal = active();
    if (!modal) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        const search = root.getElementById('searchInput');
        if (canFocus(search)) {
          event.preventDefault();
          search.focus();
          search.select();
        }
      }
      return;
    }
    if (event.key === 'Escape') {
      const close = [...modal.querySelectorAll(closeSelector)].find(canFocus);
      if (close || modal.getAttribute('aria-busy') === 'true') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (modal.getAttribute('aria-busy') !== 'true') close.click();
      }
      return;
    }
    if (event.key !== 'Tab') return;
    const targets = focusableIn(modal);
    if (!targets.length) {
      event.preventDefault();
      moveFocus(modal);
      return;
    }
    const index = targets.indexOf(root.activeElement);
    if (event.shiftKey ? index <= 0 : index < 0 || index === targets.length - 1) {
      event.preventDefault();
      (event.shiftKey ? targets[targets.length - 1] : targets[0]).focus();
    }
  }, true);
}
