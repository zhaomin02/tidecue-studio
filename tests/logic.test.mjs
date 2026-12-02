import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effective, size, secretUpdates, unsaved } from '../src/logic.ts';
import { initialSettings } from '../src/types.ts';

test('both provider panels initially follow the same Windows rule', () => {
  assert.equal(effective(initialSettings.network, 'language').mode, 'system');
  assert.equal(effective(initialSettings.network, 'voice').mode, 'system');
  const shared = { mode: 'manual', address: '127.0.0.1:7890', username: '' };
  assert.equal(effective({ default: shared, language: { mode: 'direct' }, voice: null }, 'language').mode, 'direct');
  assert.equal(effective({ default: shared, language: null, voice: { mode: 'direct' } }, 'language'), shared);
});

test('staging dimensions match OBS guidance and drafts do not alter saved values', () => {
  const draft = { ...initialSettings, scene: { ...initialSettings.scene, orientation: 'landscape' } };
  assert.deepEqual(size(initialSettings.scene.orientation), [1080, 1920]);
  assert.deepEqual(size(draft.scene.orientation), [1920, 1080]);
  assert.equal(unsaved(initialSettings, draft, {}), true);
  assert.equal(unsaved(initialSettings, initialSettings, {}), false);
});

test('untouched passwords are never sent back; explicit removals are preserved', () => {
  assert.deepEqual(secretUpdates({ voice_key: null, default_proxy: undefined, language_key: 'ephemeral-test' }), [
    { field: 'voice_key', value: null }, { field: 'language_key', value: 'ephemeral-test' },
  ]);
  assert.equal(unsaved(initialSettings, initialSettings, { voice_key: null }), true);
});
