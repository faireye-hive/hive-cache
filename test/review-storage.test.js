import test from 'node:test';
import assert from 'node:assert/strict';

test('invalid saved moderation data does not prevent the workspace loading', async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: name => ({
      flaggedPosts: 'an incomplete JSON value',
      mutedUsers: '{"not":"a list"}',
      hive_posts_view_mode: 'unknown',
    })[name] ?? null },
  });
  try {
    const state = await import('../src/config.js?broken-review-test');
    assert.deepEqual(Object.keys(state.flaggedPosts), []);
    assert.deepEqual(state.moderationSettings.mutedUsers, []);
    assert.equal(state.getViewMode(), 'grid');
  } finally {
    delete globalThis.localStorage;
  }
});
