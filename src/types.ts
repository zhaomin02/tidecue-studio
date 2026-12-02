export type Orientation = 'portrait' | 'landscape';
export type Atmosphere = 'moon' | 'aurora' | 'ink';
export type ProxyRule = { mode: 'system' | 'direct' } | { mode: 'manual'; address: string; username: string };
export type Network = { default: ProxyRule; language: ProxyRule | null; voice: ProxyRule | null };
export type SceneSettings = { title: string; orientation: Orientation; atmosphere: Atmosphere; subtitles: boolean; port: number };
export type Settings = {
  scene: SceneSettings; network: Network; language_model: string; persona: string;
  voice_model: string; voice_id: string; output_device: string;
};
export type Frame = { scene: SceneSettings; subtitle: string; mouth: number };
export type SecretField = 'language_key' | 'voice_key' | 'default_proxy' | 'language_proxy' | 'voice_proxy';
export type SecretEdits = Partial<Record<SecretField, string | null>>;
export type Action = 'rehearsal' | 'language_test' | 'voice_test' | 'pipeline_test' | 'speak';
export type LogEntry = { elapsed: number; level: 'info' | 'ok' | 'error'; message: string };
export type Snapshot = {
  version: string; settings: Settings; secrets: SecretField[]; recovery: string | null; backup: boolean;
  stage_url: string | null; frame: Frame; active: Action | null; cancelling: boolean; confirmed: boolean;
  paused: boolean; demo_complete: boolean; note: string; language_check: string;
  voice_check: string; language_sample: string; log: LogEntry[];
};

export const initialScene: SceneSettings = { title: '夜航电台', orientation: 'portrait', atmosphere: 'moon', subtitles: true, port: 17568 };
export const initialSettings: Settings = {
  scene: initialScene, network: { default: { mode: 'system' }, language: null, voice: null },
  language_model: 'deepseek-v4-flash', persona: '你是夜航电台的主播。用自然、简短的中文回复，最多两句话。',
  voice_model: 's2.1-pro', voice_id: '', output_device: '',
};
