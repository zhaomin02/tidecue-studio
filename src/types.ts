export type Orientation = 'portrait' | 'landscape';
export type Atmosphere = 'moon' | 'aurora' | 'ink';
export type ProxyRule = { mode: 'system' | 'direct' } | { mode: 'manual'; address: string; username: string };
export type Network = { default: ProxyRule; language: ProxyRule | null; voice: ProxyRule | null };
export type SceneSettings = { title: string; orientation: Orientation; atmosphere: Atmosphere; subtitles: boolean; port: number; avatar?: string };
export type AvatarCatalog = { core_ready: boolean; characters: { id: string; name: string }[] };
export type ChatConnection = { format: 'deepseek' | 'zhipu' | 'openai' | 'compatible'; base_url: string };
export type LanguageConfig =
  | { protocol: 'chat_completions'; connection: ChatConnection; model: string }
  | { protocol: 'responses'; base_url: string; model: string }
  | { protocol: 'anthropic_messages'; base_url: string; model: string; auth: 'bearer' | 'api_key'; version: '2026-10-21' | '2023-06-01' };
export type VoiceConfig =
  | { provider: 'fish_audio'; model: string; voice_id: string }
  | { provider: 'cosyvoice'; workspace: string; model: string; voice_id: string; rate: number };
export type Profile<Config> = { id: string; name: string; config: Config };
export type LanguageProfile = Profile<LanguageConfig>;
export type VoiceProfile = Profile<VoiceConfig>;
export type ModelKind = 'language' | 'voice';
export type Settings = {
  scene: SceneSettings; network: Network; language_profiles: LanguageProfile[]; active_language: string; persona: string;
  voice_profiles: VoiceProfile[]; active_voice: string; output_device: string;
};
export type Frame = { scene: SceneSettings; subtitle: string; mouth: number };
export type ProxySecretField = 'default_proxy' | 'language_proxy' | 'voice_proxy';
export type SecretField = `${ModelKind}:${string}` | ProxySecretField;
export type SecretEdits = Partial<Record<SecretField, string | null>>;
export type SecretUpdate = { field: SecretField; value: string | null };
export type Action = 'rehearsal' | 'language_test' | 'voice_test' | 'pipeline_test' | 'speak';
export type SavedAction = Exclude<Action, 'language_test' | 'voice_test'>;
export type ModelDraft =
  | { kind: 'language'; profile: LanguageProfile; persona: string }
  | { kind: 'voice'; profile: VoiceProfile; output_device: string };
export type TestDraft = { request_id: string; model: ModelDraft; network: Network; secrets: SecretUpdate[] };
export type LanguageModelListDraft = { profile: LanguageProfile; network: Network; secrets: SecretUpdate[] };
export type TestResult = { request_id: string; status: 'running' | 'passed' | 'failed' | 'stopped'; message: string; sample: string | null };
export type LogEntry = { elapsed: number; level: 'info' | 'ok' | 'error'; message: string };
export type Snapshot = {
  version: string; settings: Settings; secrets: SecretField[]; recovery: string | null; backup: boolean;
  stage_url: string | null; frame: Frame; active: Action | null; cancelling: boolean; confirmed: boolean;
  avatars: AvatarCatalog;
  paused: boolean; demo_complete: boolean; note: string; language_test: TestResult | null;
  voice_test: TestResult | null; pipeline_sample: string | null; log: LogEntry[];
};

export const initialScene: SceneSettings = { title: '夜航电台', orientation: 'portrait', atmosphere: 'moon', subtitles: true, port: 17568 };
export const deepseekBase = 'https://api.deepseek.com';
const initialLanguage = '00000000-0000-4000-8000-000000000001';
const initialVoice = '00000000-0000-4000-8000-000000000002';
export const initialSettings: Settings = {
  scene: initialScene, network: { default: { mode: 'system' }, language: null, voice: null },
  active_language: initialLanguage, language_profiles: [{ id: initialLanguage, name: 'DeepSeek', config: { protocol: 'chat_completions', connection: { format: 'deepseek', base_url: deepseekBase }, model: '' } }],
  persona: '你是夜航电台的主播。用自然、简短的中文回复，最多两句话。',
  active_voice: initialVoice, voice_profiles: [{ id: initialVoice, name: 'Fish Audio', config: { provider: 'fish_audio', model: '', voice_id: '' } }],
  output_device: '',
};
