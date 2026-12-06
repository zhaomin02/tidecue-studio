import type { Action, LanguageConfig, LanguageProfile, ModelKind, Network, Orientation, ProxyRule, ProxySecretField, SecretEdits, SecretField, SecretUpdate, Settings, VoiceConfig } from './types';

export const proxyLabels = { system: '跟随 Windows', manual: '指定本机代理', direct: '不加应用代理' } as const;

export function effective(network: Network, provider: 'language' | 'voice'): ProxyRule {
  return network[provider] ?? network.default;
}

export function routeField(network: Network, kind: ModelKind): ProxySecretField {
  return network[kind] === null ? 'default_proxy' : `${kind}_proxy`;
}

export function keyField(kind: ModelKind, id: string): SecretField {
  return `${kind}:${id}`;
}

function scope(settings: Settings, field: SecretField): string | undefined {
  if (field.startsWith('language:')) {
    const config = settings.language_profiles.find(profile => keyField('language', profile.id) === field)?.config;
    if (!config) return undefined;
    if (config.protocol === 'chat_completions') return JSON.stringify([config.protocol, config.connection.format, config.connection.base_url]);
    return JSON.stringify([config.protocol, config.base_url, config.protocol === 'anthropic_messages' ? config.auth : null]);
  }
  if (field.startsWith('voice:')) {
    const config = settings.voice_profiles.find(profile => keyField('voice', profile.id) === field)?.config;
    return config && JSON.stringify([config.provider, config.provider === 'cosyvoice' ? config.workspace : null]);
  }
  const rule = field === 'default_proxy' ? settings.network.default
    : field === 'language_proxy' ? settings.network.language : settings.network.voice;
  return rule?.mode === 'manual' && rule.username ? JSON.stringify([rule.address, rule.username]) : undefined;
}

export function sameSecretScope(previous: Settings, next: Settings, field: SecretField): boolean {
  const before = scope(previous, field);
  return before !== undefined && before === scope(next, field);
}

export function testContext(settings: Settings, kind: ModelKind, id: string): string | undefined {
  const profile = (kind === 'language' ? settings.language_profiles : settings.voice_profiles).find(profile => profile.id === id);
  if (!profile) return undefined;
  const config = profile.config;
  const configValues = 'protocol' in config ? [config.model, config.protocol === 'anthropic_messages' ? config.version : null]
    : [config.model, config.voice_id, config.provider === 'cosyvoice' ? config.rate : null];
  return JSON.stringify([scope(settings, keyField(kind, id)), configValues,
    kind === 'language' ? settings.persona : settings.output_device, networkScope(settings.network, kind)]);
}

function networkScope(network: Network, kind: ModelKind) {
  return [routeField(network, kind), effective(network, kind)];
}

export function testSecrets(edits: SecretEdits, network: Network, kind: ModelKind, id: string): SecretUpdate[] {
  return secretUpdates(edits).filter(({ field }) => field === keyField(kind, id) || field === routeField(network, kind));
}

export const languageProviders = {
  deepseek: 'DeepSeek', zhipu: '智谱', zhipu_coding: '智谱 GLM Coding Plan', compatible: 'OpenAI 兼容', openai: 'OpenAI Chat Completions',
  responses: 'OpenAI Responses', anthropic_messages: 'Anthropic Messages',
} as const;
export const zhipuBase = 'https://open.bigmodel.cn/api/paas/v4';
export const zhipuCodingBase = 'https://open.bigmodel.cn/api/coding/paas/v4';

function zhipuAddress(config: LanguageConfig): string | undefined {
  if (config.protocol === 'chat_completions' && config.connection.format === 'zhipu') {
    return modelURL(config)?.href.replace(/\/+$/, '');
  }
}

export function languageProvider(config: LanguageConfig): keyof typeof languageProviders {
  if (zhipuAddress(config) === zhipuCodingBase) return 'zhipu_coding';
  return config.protocol === 'chat_completions' ? config.connection.format : config.protocol;
}

export function languageLabel(config: LanguageConfig): string {
  return languageProviders[languageProvider(config)];
}

export function languageBase(config: LanguageConfig): string {
  return config.protocol === 'chat_completions' ? config.connection.base_url : config.base_url;
}

export function languageCatalogContext(settings: Settings, profile: LanguageProfile, credentialRevision: number): string {
  return JSON.stringify([profile.id, scope(settings, keyField('language', profile.id)), networkScope(settings.network, 'language'), credentialRevision]);
}

export function zhipuCandidates(config: LanguageConfig): readonly string[] {
  const address = zhipuAddress(config);
  if (address === zhipuCodingBase) return ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'];
  return address === zhipuBase ? ['glm-4.7-flash', 'glm-5.3', 'glm-5.4'] : [];
}

export function modelListIssue(config: LanguageConfig, network: Network, hasKey: boolean): string | undefined {
  const url = modelURL(config);
  if (!url || /\/models\/*$/.test(url.pathname)) return '请填写有效的 Base URL，不包含协议端点。';
  if (url.protocol === 'http:' && effective(network, 'language').mode !== 'direct') return '本机 HTTP 服务需在「模型网络」选择不加应用代理。';
  if (!hasKey && !loopback(url)) return '填写 API 密钥后可获取模型。';
  return undefined;
}

export function modelURL(config: LanguageConfig | VoiceConfig): URL | undefined {
  const address = 'protocol' in config ? languageBase(config) : config.provider === 'fish_audio'
    ? 'https://api.fish.audio' : /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(config.workspace)
      ? `https://${config.workspace}.cn-beijing.maas.aliyuncs.com` : '';
  if (new TextEncoder().encode(address).length > 512 || !/^https?:\/\/[^/]/i.test(address) || /[\s\\?#\x00-\x1f\x7f-\x9f]/.test(address) || address.split('/')[2].includes('@')) return undefined;
  try {
    const url = new URL(address);
    if (url.port === '0' || 'protocol' in config && /\/(chat\/completions|responses|messages)\/*$/.test(url.pathname)) return undefined;
    if (url.protocol === 'https:' || url.protocol === 'http:' && loopback(url)) return url;
  } catch { return undefined; }
  return undefined;
}

function loopback(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
}

export function modelReady(settings: Settings, kind: ModelKind, saved: SecretField[]): boolean {
  const profile = kind === 'language'
    ? settings.language_profiles.find(profile => profile.id === settings.active_language)
    : settings.voice_profiles.find(profile => profile.id === settings.active_voice);
  if (!profile) return false;
  const target = modelURL(profile.config);
  if (!target) return false;
  const hasKey = saved.includes(keyField(kind, profile.id));
  return 'protocol' in profile.config
    ? !!profile.config.model && (hasKey || loopback(target)) && (target.protocol !== 'http:' || effective(settings.network, kind).mode === 'direct')
    : !!profile.config.model && !!profile.config.voice_id && hasKey;
}

export function size(orientation: Orientation): [number, number] {
  return orientation === 'portrait' ? [1080, 1920] : [1920, 1080];
}

export function unsaved(saved: Settings, draft: Settings, secrets: SecretEdits): boolean {
  return JSON.stringify(saved) !== JSON.stringify(draft) || Object.keys(secrets).length > 0;
}

export function secretUpdates(edits: SecretEdits): SecretUpdate[] {
  return (Object.keys(edits) as SecretField[]).flatMap(field => {
    const value = edits[field];
    return value === undefined ? [] : [{ field, value }];
  });
}

export type Activity = { rehearsal: 'none' | 'run' | 'done'; simulate: 'idle' | 'paused' | 'run'; test: 'none' | 'language' | 'voice' | 'pipeline' };

// 首页三盏灯只说本机事实：试播看当前动作和是否播完过，模拟互动只看是否暂停，模型测试区分语言、语音和联调。
export function activity(active: Action | null | undefined, paused: boolean, demoComplete: boolean): Activity {
  return {
    rehearsal: active === 'rehearsal' ? 'run' : demoComplete ? 'done' : 'none',
    simulate: paused ? 'paused' : active === 'pipeline_test' ? 'run' : 'idle',
    test: active === 'language_test' ? 'language' : active === 'voice_test' ? 'voice' : active === 'pipeline_test' ? 'pipeline' : 'none',
  };
}

export function errorText(problem: unknown): string {
  if (typeof problem === 'string') return problem;
  return '本机命令未完成。请重试，或展开运行记录。';
}
