import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effective, keyField, modelReady, modelURL, sameSecretScope, size, secretUpdates, testContext, testSecrets, unsaved } from '../src/logic.ts';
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
  const voice = keyField('voice', initialSettings.active_voice);
  const language = keyField('language', initialSettings.active_language);
  assert.deepEqual(secretUpdates({ [voice]: null, default_proxy: undefined, [language]: 'ephemeral-test' }), [
    { field: voice, value: null }, { field: language, value: 'ephemeral-test' },
  ]);
  assert.equal(unsaved(initialSettings, initialSettings, { [voice]: null }), true);
});

test('a test sends only its profile key and the effective proxy edit', () => {
  const language = keyField('language', initialSettings.active_language);
  const voice = keyField('voice', initialSettings.active_voice);
  const overrides = { ...initialSettings.network, language: { mode: 'direct' } };
  const edits = { [language]: null, [voice]: 'fixture-voice', default_proxy: 'fixture-proxy' };
  assert.deepEqual(testSecrets(edits, overrides, 'language', initialSettings.active_language), [{ field: language, value: null }]);
  assert.deepEqual(testSecrets(edits, overrides, 'voice', initialSettings.active_voice), [
    { field: voice, value: 'fixture-voice' }, { field: 'default_proxy', value: 'fixture-proxy' },
  ]);
});

test('test status follows the configuration, not the display name or active selection', () => {
  const [previous] = initialSettings.language_profiles;
  const custom = { ...previous, config: { protocol: 'responses', base_url: 'https://fixture.example/v1', model: 'fixture' } };
  const settings = { ...initialSettings, language_profiles: [custom] };
  const edited = { ...settings, active_language: 'other-profile', language_profiles: [{ ...custom, name: 'new name' }] };
  const field = keyField('language', previous.id);
  assert.equal(testContext(edited, 'language', previous.id), testContext(settings, 'language', previous.id));
  assert.notEqual(testContext({ ...settings, persona: 'another persona' }, 'language', previous.id), testContext(settings, 'language', previous.id));
  assert.equal(sameSecretScope(settings, edited, field), true);
  for (const config of [{ ...custom.config, base_url: 'https://different.example/v1' }, previous.config]) {
    const changed = { ...settings, language_profiles: [{ ...custom, config }] };
    assert.equal(sameSecretScope(settings, changed, field), false);
    assert.notEqual(testContext(settings, 'language', previous.id), testContext(changed, 'language', previous.id));
  }
});

test('local HTTP models only appear configured under a direct rule', () => {
  const local = { protocol: 'responses', base_url: 'http://localhost:11434/v1', model: 'fixture' };
  const profile = { ...initialSettings.language_profiles[0], config: local };
  const settings = { ...initialSettings, language_profiles: [profile] };
  assert.equal(modelReady(settings, 'language', []), false);
  assert.equal(modelReady({ ...settings, network: { ...settings.network, language: { mode: 'direct' } } }, 'language', []), true);
  for (const address of ['http://gateway.example/v1', 'http://127.0.0.1@remote.example', 'https://fixture.example/v1/responses', 'https://fixture.example/v1?token=sample']) {
    assert.equal(modelURL({ ...local, base_url: address }), undefined);
  }
});
