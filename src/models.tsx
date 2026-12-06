import { AudioLines, Headphones, MessageSquare, Plus, RefreshCw, Sparkles, Square } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { errorText, keyField, languageBase, languageCatalogContext, languageProvider, languageProviders, modelListIssue, modelURL, zhipuBase, zhipuCandidates, zhipuCodingBase } from './logic';
import { SecretInput, Tag } from './panels';
import type { SecretProps } from './panels';
import { deepseekBase } from './types';
import type { LanguageConfig, LanguageProfile, ModelDraft, ModelKind, Profile, Settings, Snapshot, TestResult, VoiceConfig } from './types';

const openaiBase = 'https://api.openai.com/v1';
const languagePresets = ['deepseek', 'zhipu', 'zhipu_coding', 'compatible'] as const;
const advancedLanguagePresets = ['openai', 'responses', 'anthropic_messages'] as const;
const voiceProviders = { fish_audio: 'Fish Audio', cosyvoice: '阿里云百炼 CosyVoice（北京）' } as const;
const voicePresets = ['fish_audio', 'cosyvoice'] as const;

function defaultLanguage(provider: keyof typeof languageProviders): LanguageConfig {
  if (provider === 'anthropic_messages') return { protocol: provider, base_url: 'https://api.anthropic.com/v1', model: '', auth: 'bearer', version: '2026-10-21' };
  if (provider === 'responses') return { protocol: provider, base_url: openaiBase, model: '' };
  const base_url = ({ deepseek: deepseekBase, zhipu: zhipuBase, zhipu_coding: zhipuCodingBase, openai: openaiBase, compatible: '' })[provider];
  const format = provider === 'zhipu_coding' ? 'zhipu' : provider;
  return { protocol: 'chat_completions', connection: { format, base_url }, model: '' };
}

function defaultVoice(provider: VoiceConfig['provider']): VoiceConfig {
  return provider === 'cosyvoice' ? { provider, workspace: '', model: '', voice_id: '', rate: 100 }
    : { provider, model: '', voice_id: '' };
}

function profileName<Config>(profile: Profile<Config>, providerName: string) {
  const name = profile.name.trim();
  return !name || name === providerName ? providerName : `${providerName} · ${name}`;
}

function ProfileSelector<Config, Provider extends string>({ label, profiles, profile, provider, labels, presets, advanced, choose, add }: {
  label: string; profiles: Profile<Config>[]; profile: Profile<Config>; provider: (config: Config) => Provider;
  labels: Record<Provider, string>; presets: readonly Provider[]; advanced?: readonly Provider[];
  choose: (id: string) => void; add: (provider: Provider) => void;
}) {
  const options = (providers: readonly Provider[], showNew: boolean) => providers.flatMap(value => {
    const existing = profiles.filter(item => provider(item.config) === value);
    return existing.length ? existing.map(item => <option key={item.id} value={item.id}>{profileName(item, labels[value])}</option>)
      : showNew ? [<option key={value} value={value} disabled={profiles.length >= 32}>{labels[value]}</option>] : [];
  });
  const advancedOptions = advanced ? options(advanced, false) : [];
  return <label className="field"><span className="field-label">{label}服务商 / 配置</span><span className="select-wrap">
    <select className="select" value={profile.id} onChange={event => {
      const value = event.target.value;
      if (profiles.some(item => item.id === value)) choose(value);
      else add(value as Provider);
    }}>
      {options(presets, true)}
      {advancedOptions.length > 0 && <optgroup label="高级配置">{advancedOptions}</optgroup>}
    </select>
  </span></label>;
}

function ProfileManager<Config, Provider extends string>({ profiles, profile, current, labels, presets, advanced, add, rename, remove, children }: {
  profiles: Profile<Config>[]; profile: Profile<Config>; current: Provider; labels: Record<Provider, string>;
  presets: readonly Provider[]; advanced?: readonly Provider[]; add: (provider: Provider) => void;
  rename: (name: string) => void; remove: () => void; children: ReactNode;
}) {
  const [newProvider, setNewProvider] = useState<Provider>();
  const provider = newProvider ?? current;
  return <details className="model-options"><summary>管理配置</summary><div className="fields model-options-body">
    <label className="field"><span className="field-label">配置名称</span><input className="input" maxLength={40} value={profile.name} onChange={event => rename(event.target.value)}/></label>
    <div className="field"><label className="field-label" htmlFor={`add-${profile.id}`}>新增独立配置</label><div className="inline">
      <span className="select-wrap"><select id={`add-${profile.id}`} className="select" value={provider} onChange={event => setNewProvider(event.target.value as Provider)}>
        {presets.map(value => <option key={value} value={value}>{labels[value]}</option>)}
        {advanced && <optgroup label="高级协议">{advanced.map(value => <option key={value} value={value}>{labels[value]}</option>)}</optgroup>}
      </select></span><button type="button" className="btn btn-secondary btn-sm" disabled={profiles.length >= 32}
        onClick={() => { add(provider); setNewProvider(undefined); }}><Plus className="i i-sm"/>新增</button>
    </div></div>
    {children}
    <div className="row between rule"><small className="hint">{profiles.length === 1 ? '每种用途至少保留一套配置。' : '删除在保存后生效。'}</small>
      <button type="button" className="btn btn-secondary btn-sm" disabled={profiles.length <= 1} onClick={remove}>删除当前配置</button></div>
  </div></details>;
}

function LanguageConnection({ config, change }: { config: LanguageConfig; change: (config: LanguageConfig) => void }) {
  const codingPlan = languageProvider(config) === 'zhipu_coding';
  return <label className="field"><span className="field-label">Base URL</span><input className="input" maxLength={512} spellCheck={false} autoComplete="off"
    placeholder="https://服务地址/v1" value={languageBase(config)} readOnly={codingPlan} onChange={event => {
      const base_url = event.target.value.trim();
      change(config.protocol === 'chat_completions' ? { ...config, connection: { ...config.connection, base_url } } : { ...config, base_url });
    }}/><small className="hint">{codingPlan ? '固定使用套餐专用地址，不会切换到标准 API。' : '保留服务商的路径前缀，不填接口路径。更改地址后须重填密钥。'}</small></label>;
}

type Catalog = { status: 'idle' | 'loading' } | { status: 'ready'; ids: string[] } | { status: 'error'; message: string };

function LanguageModelField({ profile, change, issue, listModels }: {
  profile: LanguageProfile; change: (config: LanguageConfig) => void; issue?: string;
  listModels: (profile: LanguageProfile) => Promise<string[]>;
}) {
  const { config } = profile;
  const [catalog, setCatalog] = useState<Catalog>({ status: 'idle' });
  const [manual, setManual] = useState(false);
  const loading = useRef(false);
  const codingPlan = languageProvider(config) === 'zhipu_coding';
  const remote = config.protocol === 'chat_completions' && config.connection.format !== 'zhipu';
  const candidates = zhipuCandidates(config);
  const ids = remote && catalog.status === 'ready' ? catalog.ids : candidates;
  const select = ids.length > 0 && !manual;
  const optionId = `model-${profile.id}`;
  const update = (model: string) => change({ ...config, model });
  const status = remote
    ? catalog.status === 'loading' ? '正在获取模型列表…'
      : catalog.status === 'error' ? catalog.message
      : catalog.status === 'ready' ? ids.length ? `已获取 ${ids.length} 个模型 ID，请手动选择语言模型。` : '服务未返回可用的模型 ID，可手动填写。'
      : issue ?? '只获取模型 ID，不发送测试文本。'
    : codingPlan ? '直播台不在智谱的套餐适用工具列表中，请仅在获智谱授权时使用。候选不代表账号已开通。'
      : candidates.length ? '使用智谱标准 API 密钥，不消耗 Coding Plan 额度。官方候选不代表账号已开通。' : undefined;

  async function fetchModels() {
    if (loading.current || issue) return;
    loading.current = true;
    setCatalog({ status: 'loading' });
    try { setCatalog({ status: 'ready', ids: await listModels(profile) }); }
    catch (error) { setCatalog({ status: 'error', message: errorText(error) }); }
    finally { loading.current = false; }
  }

  return <div className="field">
    <label className="field-label" htmlFor={optionId}>语言模型{!select && ' ID'}</label>
    <div className="inline">
      {select ? <span className="select-wrap"><select className="select" id={optionId} value={config.model} onChange={event => update(event.target.value)}>
        <option value="">请选择模型</option>
        {config.model && !ids.includes(config.model) && <option value={config.model}>{config.model}（未列出）</option>}
        {ids.map(id => <option key={id} value={id}>{id}</option>)}
      </select></span> : <input className="input" id={optionId} spellCheck={false} autoComplete="off" maxLength={160}
        value={config.model} placeholder="手动填写模型 ID" onChange={event => update(event.target.value.trim())}/>}
      {remote && <button className="btn btn-secondary" type="button" onClick={() => void fetchModels()} disabled={!!issue || catalog.status === 'loading'}
        aria-describedby={`${optionId}-status`}><RefreshCw className="i i-sm"/>{catalog.status === 'loading' ? '获取中…' : catalog.status === 'ready' ? '刷新模型' : '获取模型'}</button>}
    </div>
    {status && <small id={`${optionId}-status`} role="status" className={`hint${catalog.status === 'error' ? ' is-error' : ''}`}>{status}</small>}
    {ids.length > 0 && <button type="button" className="model-text-button" onClick={() => setManual(!manual)}>{manual ? '从列表选择' : '手动填写模型 ID'}</button>}
  </div>;
}

function VoiceFields({ config, change }: { config: VoiceConfig; change: (config: VoiceConfig) => void }) {
  const cosy = config.provider === 'cosyvoice';
  const options = cosy ? [ ['cosyvoice-v3-flash', 'CosyVoice V3 Flash'], ['cosyvoice-v3-plus', 'CosyVoice V3 Plus'] ]
    : [ ['s2.1-pro', 'S2.1 Pro'], ['s2.1-pro-free', 'S2.1 Pro Free'], ['s3-pro', 'S3 Pro'] ];
  return <>
    <label className="field"><span className="field-label">语音模型</span><span className="select-wrap"><select className="select" value={config.model} onChange={event => change({ ...config, model: event.target.value })}>
      <option value="">请选择模型</option>{options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></span></label>
    <label className="field"><span className="field-label">音色 ID</span><input className="input" maxLength={128} spellCheck={false} value={config.voice_id}
      onChange={event => change({ ...config, voice_id: event.target.value.trim() })} placeholder="填写有权使用的音色 ID"/></label>
  </>;
}

function TestStrip({ label, icon, text, change, onTest, disabled, block, result, stop, cancelling }: {
  label: string; icon: ReactNode; text: string; change: (value: string) => void; onTest: () => void; disabled: boolean; block?: string;
  result?: TestResult; stop?: () => void; cancelling: boolean;
}) {
  return <div className="testbox">
    <label className="field"><span className="field-label">{label}文本</span><textarea className="textarea" rows={2} maxLength={280} value={text} disabled={disabled} onChange={event => change(event.target.value)}/></label>
    <div className="testline">{stop ? <button type="button" className="btn btn-secondary" onClick={stop} disabled={cancelling}><Square className="i i-sm"/>{cancelling ? '正在停止…' : '停止测试'}</button>
      : <button type="button" className="btn btn-secondary" disabled={disabled || !!block || !text.trim()} onClick={onTest}>{icon}<span>{label}</span></button>}
      <small aria-live="polite" className={`hint${result?.status === 'failed' ? ' is-error' : ''}`}>{block ?? result?.message ?? '使用当前编辑值，不保存。'}</small></div>
    {result?.sample && <output className="sample"><span className="readout">语言模型的实际回复</span>{result.sample}</output>}
  </div>;
}

type ModelProps = SecretProps & {
  draft: Settings; change: (next: Settings) => void; snapshot?: Snapshot; devices: string[]; refresh: () => void;
  test: (model: ModelDraft, text: string) => void; result: (kind: ModelKind, id: string, text: string) => TestResult | undefined;
  listModels: (profile: LanguageProfile) => Promise<string[]>; catalogRevision: number;
  stop: () => void; disabled: boolean; pipeline: (text: string) => void; pipelineReady: boolean;
};

function ConfigStatus({ current, saved }: { current: Profile<LanguageConfig | VoiceConfig>; saved?: typeof current }) {
  const differentSelection = saved && (saved.id !== current.id || saved.config.model !== current.config.model);
  const savedModel = saved?.config.model ? `${saved.name} / ${saved.config.model}` : '未选择模型';
  return <small className="hint wrap-anywhere">{differentSelection
    ? <>保存后应用所选配置 · 当前已保存：{savedModel}</>
    : saved?.config.model ? <>当前已保存：{savedModel}</> : '选好模型后，点击「保存设置」。'}</small>;
}

export function ModelsPanel({ draft, change, snapshot, devices, refresh, test, result, listModels, catalogRevision, stop, disabled, pipeline, pipelineReady, ...secrets }: ModelProps) {
  const [languageText, setLanguageText] = useState('请用一句不超过十个字的中文打招呼。');
  const [voiceText, setVoiceText] = useState('你好，这里是潮汐直播台。现在正在测试声音。');
  const [simulation, setSimulation] = useState('');
  const language = draft.language_profiles.find(profile => profile.id === draft.active_language)!;
  const voice = draft.voice_profiles.find(profile => profile.id === draft.active_voice)!;
  const savedLanguage = snapshot?.settings.language_profiles.find(profile => profile.id === snapshot.settings.active_language);
  const savedVoice = snapshot?.settings.voice_profiles.find(profile => profile.id === snapshot.settings.active_voice);
  const changeLanguage = (next: typeof language) => change({ ...draft, language_profiles: draft.language_profiles.map(profile => profile.id === next.id ? next : profile) });
  const changeVoice = (next: typeof voice) => change({ ...draft, voice_profiles: draft.voice_profiles.map(profile => profile.id === next.id ? next : profile) });
  const addLanguage = (provider: keyof typeof languageProviders) => {
    const profile = { id: crypto.randomUUID(), name: languageProviders[provider], config: defaultLanguage(provider) };
    change({ ...draft, active_language: profile.id, language_profiles: [...draft.language_profiles, profile] });
  };
  const addVoice = (provider: VoiceConfig['provider']) => {
    const profile = { id: crypto.randomUUID(), name: voiceProviders[provider], config: defaultVoice(provider) };
    change({ ...draft, active_voice: profile.id, voice_profiles: [...draft.voice_profiles, profile] });
  };
  const languageKey = keyField('language', language.id);
  const voiceKey = keyField('voice', voice.id);
  const provider = languageProvider(language.config);
  const hasLanguageKey = secrets.edits[languageKey] === undefined ? secrets.saved.includes(languageKey) : !!secrets.edits[languageKey];
  const cancelling = !!snapshot?.cancelling;
  const voiceConfig = voice.config;
  return <>
    <div className="split">
      <section className="panel card model-card" aria-labelledby="lang-title">
        <h2 className="panel-title" id="lang-title"><MessageSquare className="i"/>语言回复</h2>
        <fieldset className="fields" disabled={disabled}>
          <ProfileSelector label="语言" profiles={draft.language_profiles} profile={language} provider={languageProvider} labels={languageProviders}
            presets={languagePresets} advanced={advancedLanguagePresets} choose={active_language => change({ ...draft, active_language })} add={addLanguage}/>
          <LanguageConnection config={language.config} change={config => changeLanguage({ ...language, config })}/>
          <SecretInput field={languageKey} label={provider === 'zhipu_coding' ? 'Coding Plan 套餐 API 密钥' : '语言 API 密钥'} disabled={!modelURL(language.config)} {...secrets}/>
          <LanguageModelField key={languageCatalogContext(draft, language, catalogRevision)} profile={language} change={config => changeLanguage({ ...language, config })}
            issue={modelListIssue(language.config, draft.network, hasLanguageKey)} listModels={listModels}/>
          <ConfigStatus current={language} saved={savedLanguage}/>
          <ProfileManager profiles={draft.language_profiles} profile={language} current={provider} labels={languageProviders}
            presets={languagePresets} advanced={advancedLanguagePresets} add={addLanguage} rename={name => changeLanguage({ ...language, name })} remove={() => {
              const profiles = draft.language_profiles.filter(profile => profile.id !== language.id);
              if (profiles.length) change({ ...draft, active_language: profiles.find(profile => profile.id === savedLanguage?.id)?.id ?? profiles[0].id, language_profiles: profiles });
            }}>
            {language.config.protocol === 'anthropic_messages' && <div className="model-inline">
              <label className="field"><span className="field-label">认证方式</span><span className="select-wrap"><select className="select" value={language.config.auth} onChange={event => {
                if (language.config.protocol === 'anthropic_messages') changeLanguage({ ...language, config: { ...language.config, auth: event.target.value as typeof language.config.auth } });
              }}><option value="bearer">Authorization: Bearer</option><option value="api_key">x-api-key</option></select></span></label>
              <label className="field"><span className="field-label">API 版本</span><span className="select-wrap"><select className="select" value={language.config.version} onChange={event => {
                if (language.config.protocol === 'anthropic_messages') changeLanguage({ ...language, config: { ...language.config, version: event.target.value as typeof language.config.version } });
              }}><option value="2026-10-21">2026-10-21</option><option value="2023-06-01">2023-06-01</option></select></span></label>
            </div>}
            <label className="field"><span className="field-label">主播人设（所有语言配置共用）</span><textarea className="textarea" rows={2} maxLength={1000} value={draft.persona}
              onChange={event => change({ ...draft, persona: event.target.value })}/></label>
          </ProfileManager>
        </fieldset>
        <TestStrip label="测试语言" icon={<Sparkles className="i i-sm"/>} text={languageText} change={setLanguageText} disabled={disabled} cancelling={cancelling}
          block={language.config.model ? undefined : '请先选择或填写语言模型。'} stop={snapshot?.active === 'language_test' ? stop : undefined} result={result('language', language.id, languageText)}
          onTest={() => test({ kind: 'language', profile: language, persona: draft.persona }, languageText)}/>
      </section>
      <section className="panel card model-card" aria-labelledby="voice-title">
        <h2 className="panel-title" id="voice-title"><AudioLines className="i"/>语音合成</h2>
        <fieldset className="fields" disabled={disabled}>
          <ProfileSelector label="语音" profiles={draft.voice_profiles} profile={voice} provider={config => config.provider} labels={voiceProviders}
            presets={voicePresets} choose={active_voice => change({ ...draft, active_voice })} add={addVoice}/>
          {voiceConfig.provider === 'cosyvoice' && <label className="field"><span className="field-label">北京业务空间 ID</span><input className="input" value={voiceConfig.workspace}
            maxLength={63} spellCheck={false} autoComplete="off" onChange={event => changeVoice({ ...voice, config: { ...voiceConfig, workspace: event.target.value.trim() } })}/>
            <small className="hint">填写业务空间 ID，密钥须属于该业务空间。</small></label>}
          <SecretInput field={voiceKey} label="语音 API 密钥" disabled={!modelURL(voice.config)} {...secrets}/>
          <VoiceFields config={voiceConfig} change={config => changeVoice({ ...voice, config })}/>
          <ConfigStatus current={voice} saved={savedVoice}/>
          <ProfileManager profiles={draft.voice_profiles} profile={voice} current={voiceConfig.provider} labels={voiceProviders}
            presets={voicePresets} add={addVoice} rename={name => changeVoice({ ...voice, name })} remove={() => {
              const profiles = draft.voice_profiles.filter(profile => profile.id !== voice.id);
              if (profiles.length) change({ ...draft, active_voice: profiles.find(profile => profile.id === savedVoice?.id)?.id ?? profiles[0].id, voice_profiles: profiles });
            }}>
            {voiceConfig.provider === 'cosyvoice' && <label className="field"><span className="field-label">语速 · {(voiceConfig.rate / 100).toFixed(2)}×</span><input type="range" min={50} max={200} step={5} value={voiceConfig.rate}
              onChange={event => changeVoice({ ...voice, config: { ...voiceConfig, rate: Number(event.target.value) } })}/></label>}
            <div className="field"><label className="field-label" htmlFor="device"><Headphones className="i i-sm"/>Windows 播放设备（所有语音配置共用）</label><div className="inline">
              <span className="select-wrap"><select className="select" id="device" value={draft.output_device} onChange={event => change({ ...draft, output_device: event.target.value })}><option value="">Windows 默认设备</option>
                {draft.output_device && !devices.includes(draft.output_device) && <option value={draft.output_device}>{draft.output_device}（未列出）</option>}
                {devices.map(device => <option key={device} value={device}>{device}</option>)}</select></span><button type="button" className="btn btn-icon" onClick={refresh} aria-label="刷新设备"><RefreshCw className="i"/></button></div></div>
          </ProfileManager>
        </fieldset>
        <TestStrip label="语音试听" icon={<AudioLines className="i i-sm"/>} text={voiceText} change={setVoiceText} disabled={disabled} cancelling={cancelling}
          block={snapshot?.stage_url ? '请先停止本机 OBS 舞台。' : !voiceConfig.model ? '请先选择语音模型。' : undefined}
          stop={snapshot?.active === 'voice_test' ? stop : undefined} result={result('voice', voice.id, voiceText)}
          onTest={() => test({ kind: 'voice', profile: voice, output_device: draft.output_device }, voiceText)}/>
      </section>
    </div>
    <section className="panel card" aria-labelledby="pipeline-title">
      <div className="row between"><h2 className="panel-title" id="pipeline-title">互动联调</h2><Tag tone="warn">模拟输入</Tag></div>
      <p className="hint">使用已保存的配置完成语言回复和本机播放。未保存的修改不会影响联调。输入不是平台弹幕。</p>
      <div className="inline"><input className="input" aria-label="模拟弹幕文字" maxLength={280} value={simulation} onChange={event => setSimulation(event.target.value)} placeholder="例如：晚安，海上能看到月亮吗？"/>
        <button className="btn btn-secondary" type="button" onClick={() => pipeline(simulation)} disabled={disabled || !pipelineReady || !simulation.trim() || !!snapshot?.stage_url || !!snapshot?.paused}>运行联调</button></div>
      {snapshot?.pipeline_sample && <output className="sample"><span className="readout">模拟联调回复</span>{snapshot.pipeline_sample}</output>}
    </section>
  </>;
}
