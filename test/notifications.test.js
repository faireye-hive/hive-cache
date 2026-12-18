import test from 'node:test';
import assert from 'node:assert/strict';
import { showNotification } from '../src/ui/notifications.js';

test('notifications render external messages as literal text, with a known icon', (t) => {
  const nodes = [];
  const createElement = (tag) => ({
    tag,
    style: {},
    children: [],
    setAttribute(name, value) { this[name] = value; },
    append(...children) { this.children.push(...children); },
    set innerHTML(_html) { assert.fail('A notification should not parse HTML'); },
  });
  t.mock.method(globalThis, 'setTimeout', () => {});
  const original = globalThis.document;
  globalThis.document = {
    createElement,
    querySelectorAll: () => [],
    body: { appendChild: (node) => nodes.push(node) },
  };
  try {
    const message = 'Cloud sync: A < B & "waiting"';
    showNotification(message, 'error');
    const [notice] = nodes;
    assert.equal(notice.role, 'alert');
    assert.equal(notice.children[0].className, 'fas fa-exclamation-circle');
    assert.equal(notice.children[1].tag, 'span');
    assert.equal(notice.children[1].textContent, message);
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});
