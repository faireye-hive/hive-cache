// The old "clear cache" action resets browser moderation state, not server data.
export function initLocalReset(resetLocalState) {
  const dialog = document.createElement('dialog');
  dialog.className = 'hc-local-reset';
  dialog.setAttribute('aria-labelledby', 'hcResetTitle');
  dialog.setAttribute('aria-describedby', 'hcResetDescription');
  dialog.innerHTML = `
    <div class="hc-reset-content">
      <p class="hc-reset-eyebrow">This browser only</p>
      <h2 id="hcResetTitle">Reset the local workspace?</h2>
      <p id="hcResetDescription">This removes your local flags, hidden-user list and moderation settings. It does not delete Hive posts or change the shared server cache.</p>
      <p class="hc-reset-error" role="alert" hidden>Could not reset browser data. Try again.</p>
      <form method="dialog">
        <button type="submit" value="cancel" class="btn-secondary" autofocus>Keep my settings</button>
        <button type="button" class="btn-danger" data-confirm-local-reset>Reset local workspace</button>
      </form>
    </div>`;
  document.body.append(dialog);

  const confirm = dialog.querySelector('[data-confirm-local-reset]');
  const error = dialog.querySelector('.hc-reset-error');
  let opener;
  const open = () => {
    if (dialog.open) return;
    opener = document.activeElement;
    error.hidden = true;
    dialog.showModal();
  };
  document.getElementById('clearCacheBtn')?.addEventListener('click', open);

  dialog.addEventListener('close', () => {
    if (opener?.isConnected && !opener.closest('details:not([open])') && opener.getClientRects().length) opener.focus({ preventScroll: true });
    else document.querySelector('#cacheActionsMenu summary')?.focus({ preventScroll: true });
  });
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    error.hidden = true;
    try {
      await resetLocalState();
      dialog.close();
    } catch {
      error.hidden = false;
    } finally {
      confirm.disabled = false;
    }
  });
  return open;
}
