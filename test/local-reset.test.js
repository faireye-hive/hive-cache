import test from 'node:test';
import assert from 'node:assert/strict';
import { initLocalReset } from '../src/ui/localReset.js';

test('opening or cancelling reset does not erase moderation state', async () => {
  const controls = new Map();
  const confirmEvents = new Map();
  const dialogEvents = new Map();
  const confirm = {
    disabled: false,
    addEventListener: (name, cb) => confirmEvents.set(name, cb),
  };
  const error = { hidden: false };
  const dialog = {
    open: false,
    addEventListener: (name, cb) => dialogEvents.set(name, cb),
    setAttribute() {},
    querySelector: selector => selector === '.hc-reset-error' ? error : confirm,
    showModal() { this.open = true; },
    close() { this.open = false; dialogEvents.get('close')(); },
  };
  let resetCalls = 0;
  let restoredFocus = 0;
  const opener = {
    isConnected: true,
    getClientRects: () => [1],
    closest: () => null,
    focus: () => restoredFocus++,
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      activeElement: opener,
      createElement: () => dialog,
      body: { append() {} },
      getElementById: () => ({ addEventListener: (name, cb) => controls.set(name, cb) }),
    },
  });
  try {
    initLocalReset(async () => resetCalls++);
    controls.get('click')();
    assert.equal(dialog.open, true);
    assert.equal(resetCalls, 0);
    dialog.close();
    assert.equal(restoredFocus, 1);
    assert.equal(resetCalls, 0);

    controls.get('click')();
    await confirmEvents.get('click')();
    assert.equal(resetCalls, 1);
    assert.equal(dialog.open, false);
  } finally {
    delete globalThis.document;
  }
});
