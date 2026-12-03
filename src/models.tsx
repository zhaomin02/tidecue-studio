import { AudioLines, Headphones, MessageSquare, Plus, RefreshCw, Square } from 'lucide-react';
import { useState } from 'react';
import { keyField, languageBase, languageProtocols } from './logic';
import { Chip, SecretInput } from './panels';
import type { SecretProps } from './panels';
import type { ChatConnection, LanguageConfig, ModelDraft, ModelKind, Profile, Settings, Snapshot, TestResult, VoiceConfig } from './types';

const openaiBase = 'https://api.openai.com/v1';

function defaultLanguage(protocol: LanguageConfig['protocol']): LanguageConfig {
  if (protocol === 'anthropic_messages') return { protocol, base_url: 'https://api.anthropic.com/v1', model: '', auth: 'bearer', version: '2026-10-21' };
  if (protocol === 'responses') return { protocol, base_url: openaiBase, model: '' };
  return { protocol, connection: { format: 'openai', base_url: openaiBase }, model: '' };
}

function defaultVoice(provider: VoiceConfig['provider']): VoiceConfig {
  return provider === 'cosyvoice' ? { provider, workspace: '', model: 'cosyvoice-v3-flash', voice_id: 'longanyang', rate: 100 }
    : { provider, model: 's2.1-pro', voice_id: '' };
}

function ProfileSelector<Config>({ label, profiles, profile, active, savedActive, choose, add, rename, activate, remove }: {
  label: string; profiles: Profile<Config>[]; profile: Profile<Config>; active: string; savedActive?: Profile<Config>;
  choose: (id: string) => void; add: () => void; rename: (name: string) => void; activate: () => void; remove: () => void;
}) {
  return <div className="model-library">
    <div className="field"><label htmlFor={`${label}-profile`}>编辑配置档</label><div className="input-row">
      <select id={`${label}-profile`} aria-label={`${label}配置档`} value={profile.id} onChange={event => choose(event.target.value)}>
        {profiles.map(item => <option key={item.id} value={item.id}>{item.name.trim() || '未命名配置'}{item.id === active ? ' · 已选择启用' : ''}</option>)}
      </select><button type="button" className="button subtle compact" disabled={profiles.length >= 32} onClick={add}><Plus size={14}/>新建</button>
    </div></div>
    <label className="field"><span>配置档名称</span><input maxLength={40} value={profile.name} onChange={event => rename(event.target.value)}/></label>
    <div className="model-active row between"><span className="hint">当前已保存启用：<strong>{savedActive?.name ?? '—'}</strong></span>
      {profile.id === active ? <Chip tone={profile.id === savedActive?.id ? 'good' : 'warn'}>{profile.id === savedActive?.id ? '已启用' : '保存后启用'}</Chip>
        : <button type="button" className="button subtle compact" onClick={activate}>设为启用</button>}
    </div>
    <div className="model-remove row between"><small>{profile.id === active ? '删除启用档前，请先指定替代档。' : '删除在保存后生效。'}</small>
      <button type="button" className="button subtle compact" disabled={profile.id === active} onClick={remove}>删除此档</button></div>
  </div>;
}

function LanguageFields({ config, change }: { config: LanguageConfig; change: (config: LanguageConfig) => void }) {
  const deepseek = config.protocol === 'chat_completions' && config.connection.format === 'deepseek';
  return <>
    <label className="field"><span>语言协议</span><select value={config.protocol} onChange={event => change(defaultLanguage(event.target.value as LanguageConfig['protocol']))}>
      {Object.entries(languageProtocols).map(([protocol, label]) => <option key={protocol} value={protocol}>{label}</option>)}
    </select></label>
    {config.protocol === 'chat_completions' && <label className="field"><span>Chat Completions 格式</span><select value={config.connection.format} onChange={event => {
      const format = event.target.value as ChatConnection['format'];
      const connection: ChatConnection = format === 'deepseek' ? { format } : { format, base_url: deepseek ? openaiBase : languageBase(config) };
      change({ ...config, connection, model: format === 'deepseek' ? 'deepseek-flash' : deepseek ? '' : config.model });
    }}><option value="deepseek">DeepSeek 官方预设</option><option value="openai">OpenAI 官方格式</option><option value="compatible">传统兼容格式／Ollama</option></select></label>}
    {!deepseek && <label className="field"><span>API 基础地址</span><input maxLength={512} spellCheck={false} autoComplete="off"
      value={languageBase(config)} onChange={event => {
        const base_url = event.target.value.trim();
        if (config.protocol !== 'chat_completions') change({ ...config, base_url });
        else if (config.connection.format !== 'deepseek') change({ ...config, connection: { ...config.connection, base_url } });
      }}/><small>保留路径前缀（如 /v1），不填协议端点或密钥。改地址后须重填密钥；本机 HTTP 须关闭应用代理。</small></label>}
    {config.protocol === 'anthropic_messages' && <div className="model-inline">
      <label className="field"><span>认证方式</span><select value={config.auth} onChange={event => change({ ...config, auth: event.target.value as typeof config.auth })}>
        <option value="bearer">Authorization: Bearer</option><option value="api_key">x-api-key</option></select></label>
      <label className="field"><span>API 版本</span><select value={config.version} onChange={event => change({ ...config, version: event.target.value as typeof config.version })}>
        <option value="2026-10-21">2026-10-21</option><option value="2023-06-01">2023-06-01</option></select></label>
    </div>}
    <label className="field"><span>语言模型 ID</span>{deepseek ? <select value={config.model} onChange={event => change({ ...config, model: event.target.value })}>
      <option value="deepseek-flash">DeepSeek Flash</option><option value="deepseek-v4-pro">DeepSeek V4 Pro</option></select>
      : <input maxLength={160} spellCheck={false} value={config.model} placeholder="服务商提供的模型 ID" onChange={event => change({ ...config, model: event.target.value.trim() })}/>}</label>
  </>;
}

function VoiceFields({ config, change }: { config: VoiceConfig; change: (config: VoiceConfig) => void }) {
  const cosy = config.provider === 'cosyvoice';
  const options = cosy ? [ ['cosyvoice-v3-flash', 'CosyVoice V3 Flash'], ['cosyvoice-v3-plus', 'CosyVoice V3 Plus'] ]
    : [ ['s2.1-pro', 'S2.1 Pro'], ['s2.1-pro-free', 'S2.1 Pro Free'], ['s3-pro', 'S3 Pro'] ];
  return <>
    <label className="field"><span>语音供应方</span><select value={config.provider} onChange={event => change(defaultVoice(event.target.value as VoiceConfig['provider']))}>
      <option value="fish_audio">Fish Audio</option><option value="cosyvoice">阿里云百炼 CosyVoice（北京）</option></select></label>
    {cosy && <label className="field"><span>北京业务空间 ID</span><input value={config.workspace} maxLength={63} spellCheck={false} autoComplete="off"
      onChange={event => change({ ...config, workspace: event.target.value.trim() })}/><small>填写业务空间 ID，不填整个域名。密钥须属于对应业务空间。</small></label>}
    <div className={cosy ? 'model-inline' : undefined}>
      <label className="field"><span>语音模型</span><select value={config.model} onChange={event => change({ ...config, model: event.target.value })}>
        {options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      {cosy && <label className="field"><span>语速 · {(config.rate / 100).toFixed(2)}×</span><input type="range" min={50} max={200} step={5} value={config.rate}
        onChange={event => change({ ...config, rate: Number(event.target.value) })}/></label>}
    </div>
    <label className="field"><span>音色 ID</span><input maxLength={128} spellCheck={false} value={config.voice_id} onChange={event => change({ ...config, voice_id: event.target.value.trim() })} placeholder="有权使用的音色 ID"/></label>
  </>;
}

function TestStrip({ label, text, change, onTest, disabled, block, result, stop, cancelling }: {
  label: string; text: string; change: (value: string) => void; onTest: () => void; disabled: boolean; block?: string;
  result?: TestResult; stop?: () => void; cancelling: boolean;
}) {
  return <div className="model-test">
    <label className="field"><span>{label}文本</span><textarea rows={2} maxLength={280} value={text} disabled={disabled} onChange={event => change(event.target.value)}/></label>
    <div className="test-line">{stop ? <button type="button" className="button subtle" onClick={stop} disabled={cancelling}><Square size={14}/>{cancelling ? '正在停止…' : '停止测试'}</button>
      : <button type="button" className="button subtle" disabled={disabled || !!block || !text.trim()} onClick={onTest}>{label}</button>}
      <small aria-live="polite" className={result?.status === 'failed' ? 'test-error' : undefined}>{block ?? result?.message ?? '使用当前编辑值，不保存。'}</small></div>
    {result?.sample && <output className="sample"><span className="mono micro">语言模型的实际回复</span><br/>{result.sample}</output>}
  </div>;
}

type ModelProps = SecretProps & {
  draft: Settings; change: (next: Settings) => void; snapshot?: Snapshot; devices: string[]; refresh: () => void;
  test: (model: ModelDraft, text: string) => void; result: (kind: ModelKind, id: string, text: string) => TestResult | undefined;
  stop: () => void; disabled: boolean; pipeline: (text: string) => void; pipelineReady: boolean;
};

export function ModelsPanel({ draft, change, snapshot, devices, refresh, test, result, stop, disabled, pipeline, pipelineReady, ...secrets }: ModelProps) {
  const [languageId, setLanguageId] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [languageText, setLanguageText] = useState('请用一句不超过十个字的中文打招呼。');
  const [voiceText, setVoiceText] = useState('你好，这里是潮汐直播台。现在正在测试声音。');
  const [simulation, setSimulation] = useState('');
  const language = draft.language_profiles.find(profile => profile.id === languageId)
    ?? draft.language_profiles.find(profile => profile.id === draft.active_language)!;
  const voice = draft.voice_profiles.find(profile => profile.id === voiceId)
    ?? draft.voice_profiles.find(profile => profile.id === draft.active_voice)!;
  const savedLanguage = snapshot?.settings.language_profiles.find(profile => profile.id === snapshot.settings.active_language);
  const savedVoice = snapshot?.settings.voice_profiles.find(profile => profile.id === snapshot.settings.active_voice);
  const changeLanguage = (next: typeof language) => change({ ...draft, language_profiles: draft.language_profiles.map(profile => profile.id === next.id ? next : profile) });
  const changeVoice = (next: typeof voice) => change({ ...draft, voice_profiles: draft.voice_profiles.map(profile => profile.id === next.id ? next : profile) });
  const cancelling = !!snapshot?.cancelling;
  return <div className="page-stack">
    <div className="split-panel model-grid">
      <section className="panel settings-panel model-card">
        <div className="row between"><h2 className="panel-label"><MessageSquare size={16}/>语言配置档</h2><span className="mono micro">01 / LLM</span></div>
        <fieldset className="model-fields" disabled={disabled}>
          <ProfileSelector label="语言" profiles={draft.language_profiles} profile={language} active={draft.active_language} savedActive={savedLanguage}
            choose={setLanguageId} rename={name => changeLanguage({ ...language, name })} activate={() => change({ ...draft, active_language: language.id })}
            remove={() => { change({ ...draft, language_profiles: draft.language_profiles.filter(profile => profile.id !== language.id) }); setLanguageId(draft.active_language); }}
            add={() => {
              const profile = { id: crypto.randomUUID(), name: '新语言配置', config: defaultLanguage('chat_completions') };
              change({ ...draft, language_profiles: [...draft.language_profiles, profile] }); setLanguageId(profile.id);
            }}/>
          <LanguageFields config={language.config} change={config => changeLanguage({ ...language, config })}/>
          <SecretInput field={keyField('language', language.id)} label="语言 API 密钥（本机服务可留空）" {...secrets}/>
          <label className="field"><span>主播人设 · 所有语言档共用</span><textarea rows={2} maxLength={1000} value={draft.persona} onChange={event => change({ ...draft, persona: event.target.value })}/></label>
        </fieldset>
        <TestStrip label="测试语言" text={languageText} change={setLanguageText} disabled={disabled} cancelling={cancelling}
          stop={snapshot?.active === 'language_test' ? stop : undefined} result={result('language', language.id, languageText)}
          onTest={() => test({ kind: 'language', profile: language, persona: draft.persona }, languageText)}/>
      </section>
      <section className="panel settings-panel model-card">
        <div className="row between"><h2 className="panel-label"><AudioLines size={17}/>语音配置档</h2><span className="mono micro">02 / TTS</span></div>
        <fieldset className="model-fields" disabled={disabled}>
          <ProfileSelector label="语音" profiles={draft.voice_profiles} profile={voice} active={draft.active_voice} savedActive={savedVoice}
            choose={setVoiceId} rename={name => changeVoice({ ...voice, name })} activate={() => change({ ...draft, active_voice: voice.id })}
            remove={() => { change({ ...draft, voice_profiles: draft.voice_profiles.filter(profile => profile.id !== voice.id) }); setVoiceId(draft.active_voice); }}
            add={() => {
              const profile = { id: crypto.randomUUID(), name: '新语音配置', config: defaultVoice('fish_audio') };
              change({ ...draft, voice_profiles: [...draft.voice_profiles, profile] }); setVoiceId(profile.id);
            }}/>
          <VoiceFields config={voice.config} change={config => changeVoice({ ...voice, config })}/>
          <SecretInput field={keyField('voice', voice.id)} label="语音 API 密钥" {...secrets}/>
          <div className="field"><label htmlFor="device"><Headphones size={14}/> Windows 播放设备 · 所有语音档共用</label><div className="input-row">
            <select id="device" value={draft.output_device} onChange={event => change({ ...draft, output_device: event.target.value })}><option value="">Windows 默认设备</option>
              {draft.output_device && !devices.includes(draft.output_device) && <option value={draft.output_device}>{draft.output_device}（未列出）</option>}
              {devices.map(device => <option key={device} value={device}>{device}</option>)}</select><button type="button" className="icon-button" onClick={refresh} aria-label="刷新设备"><RefreshCw size={15}/></button></div></div>
        </fieldset>
        <TestStrip label="语音试听" text={voiceText} change={setVoiceText} disabled={disabled} cancelling={cancelling}
          block={snapshot?.stage_url ? '请先停止本机 OBS 舞台。' : undefined} stop={snapshot?.active === 'voice_test' ? stop : undefined} result={result('voice', voice.id, voiceText)}
          onTest={() => test({ kind: 'voice', profile: voice, output_device: draft.output_device }, voiceText)}/>
      </section>
    </div>
    <section className="panel settings-panel">
      <div className="row between"><div className="panel-label">互动联调</div><Chip tone="warn">模拟输入</Chip></div>
      <p className="hint">仅使用已保存的启用档，依次完成语言回复和本机播放。未保存的档位切换不会影响联调，也不会标记为真实弹幕。</p>
      <div className="input-row"><input aria-label="模拟弹幕文字" maxLength={280} value={simulation} onChange={event => setSimulation(event.target.value)} placeholder="例如：晚安，海上能看到月亮吗？"/>
        <button className="button subtle" onClick={() => pipeline(simulation)} disabled={disabled || !pipelineReady || !simulation.trim() || !!snapshot?.stage_url || !!snapshot?.paused}>运行联调</button></div>
      {snapshot?.pipeline_sample && <output className="sample"><span className="mono micro">模拟联调回复</span><br/>{snapshot.pipeline_sample}</output>}
    </section>
  </div>;
}
