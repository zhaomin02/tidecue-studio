import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activity, effective, keyField, languageCatalogContext, languageProvider, modelListIssue, modelReady, modelURL, sameSecretScope, size, secretUpdates, testContext, testSecrets, unsaved, zhipuBase, zhipuCandidates, zhipuCodingBase } from '../src/logic.ts';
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

test('the model list is scoped to the selected connection, effective proxy and credential revision', () => {
  const [initialProfile] = initialSettings.language_profiles;
  const context = (profile = initialProfile, network = initialSettings.network, revision = 0) =>
    languageCatalogContext({ ...initialSettings, language_profiles: [profile], network }, profile, revision);
  const original = context();
  assert.equal(context({ ...initialProfile, config: { ...initialProfile.config, model: 'selected-manually' } }), original);
  assert.equal(context(initialProfile, { ...initialSettings.network, voice: { mode: 'direct' } }), original);
  assert.notEqual(context({ ...initialProfile, id: 'another-profile' }), original);
  const moved = { ...initialProfile, config: { ...initialProfile.config, connection: { format: 'deepseek', base_url: 'https://another.example/v1' } } };
  assert.notEqual(context(moved), original);
  assert.equal(sameSecretScope(initialSettings, { ...initialSettings, language_profiles: [moved] }, keyField('language', moved.id)), false);
  assert.notEqual(context(initialProfile, { ...initialSettings.network, language: { mode: 'direct' } }), original);
  assert.notEqual(context(initialProfile, initialSettings.network, 1), original);
});

test('discovery needs a usable connection but does not require a selected model', () => {
  const [{ config }] = initialSettings.language_profiles;
  const network = initialSettings.network;
  assert.equal(config.model, '');
  assert.equal(modelListIssue(config, network, true), undefined);
  assert.match(modelListIssue(config, network, false), /密钥/);
  const local = { ...config, connection: { format: 'compatible', base_url: 'http://127.0.0.1:11434/tenant/v1' } };
  assert.match(modelListIssue(local, network, false), /代理/);
  assert.equal(modelListIssue(local, { ...network, language: { mode: 'direct' } }, false), undefined);
  assert.match(modelListIssue({ ...config, connection: { ...config.connection, base_url: 'https://fixture.example/v1/models/' } }, network, true), /Base URL/);
});

test('only the official Zhipu connection shows candidates and voice readiness requires an explicit model', () => {
  const zhipu = { protocol: 'chat_completions', connection: { format: 'zhipu', base_url: `${zhipuBase}/` }, model: '' };
  assert.deepEqual(zhipuCandidates(zhipu), ['glm-4.7-flash', 'glm-5.3', 'glm-5.4']);
  assert.deepEqual(zhipuCandidates({ ...zhipu, connection: { ...zhipu.connection, base_url: 'https://fixture.example/v1' } }), []);
  assert.deepEqual(zhipuCandidates({ ...zhipu, connection: { ...zhipu.connection, format: 'compatible' } }), []);
  const [profile] = initialSettings.voice_profiles;
  const key = keyField('voice', profile.id);
  const withVoice = model => ({ ...initialSettings, voice_profiles: [{ ...profile, config: { ...profile.config, voice_id: 'fixture-voice', model } }] });
  assert.equal(modelReady(withVoice(''), 'voice', [key]), false);
  assert.equal(modelReady(withVoice('s2.1-pro'), 'voice', []), false);
  assert.equal(modelReady(withVoice('s2.1-pro'), 'voice', [key]), true);
});

test('Zhipu Coding Plan has separate candidates and does not inherit the standard API key', () => {
  const [profile] = initialSettings.language_profiles;
  const draft = (base_url, model = '') => ({
    ...initialSettings,
    language_profiles: [{ ...profile, config: { protocol: 'chat_completions', connection: { format: 'zhipu', base_url }, model } }],
  });
  const standard = draft(zhipuBase);
  const coding = draft(`${zhipuCodingBase}/`);
  const [{ config }] = coding.language_profiles;
  const key = keyField('language', profile.id);
  assert.equal(languageProvider(standard.language_profiles[0].config), 'zhipu');
  assert.equal(languageProvider(config), 'zhipu_coding');
  assert.deepEqual(zhipuCandidates(config), ['glm-5.4', 'glm-5.3', 'glm-5.3-flash']);
  assert.equal(sameSecretScope(standard, coding, key), false);
  assert.equal(modelReady(coding, 'language', [key]), false);
  assert.equal(modelReady(draft(zhipuCodingBase, 'glm-5.4'), 'language', []), false);
  assert.equal(modelReady(draft(zhipuCodingBase, 'glm-5.4'), 'language', [key]), true);
});

test('desk lamps report the local rehearsal, the simulation switch and model tests as what they are', () => {
  assert.deepEqual(activity(undefined, false, false), { rehearsal: 'none', simulate: 'idle', test: 'none' });
  assert.deepEqual(activity('rehearsal', false, false), { rehearsal: 'run', simulate: 'idle', test: 'none' });
  assert.deepEqual(activity(null, true, true), { rehearsal: 'done', simulate: 'paused', test: 'none' });
  assert.deepEqual(activity('speak', false, true), { rehearsal: 'done', simulate: 'idle', test: 'none' });
  assert.deepEqual(activity('language_test', false, true), { rehearsal: 'done', simulate: 'idle', test: 'language' });
  assert.equal(activity('voice_test', false, true).test, 'voice');
  assert.deepEqual(activity('pipeline_test', false, true), { rehearsal: 'done', simulate: 'run', test: 'pipeline' });
  assert.deepEqual(activity('pipeline_test', true, true), { rehearsal: 'done', simulate: 'paused', test: 'pipeline' });
});
