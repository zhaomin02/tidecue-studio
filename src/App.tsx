import { invoke, isTauri } from '@tauri-apps/api/core';
import { ArrowRight, AudioLines, ChevronDown, CircleAlert, CircleCheck, CircleHelp, Database, Headphones, LayoutDashboard, Layers3, Lock, Monitor, Moon, Network,
  Pause, Play, Radio, Save, ShieldCheck, Square, Sun, Terminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import logo from '../branding/moon-tide.svg';
import { version as previewVersion } from '../package.json';
import { activity, errorText, keyField, languageLabel, modelReady, modelURL, routeField, sameSecretScope, secretUpdates, testContext, testSecrets, unsaved } from './logic';
import { ModelsPanel } from './models';
import { AvatarPanel, NetworkPanel, Preview, SourceCard, StagePanel, Tag } from './panels';
import { initialSettings } from './types';
import type { LanguageModelListDraft, LanguageProfile, ModelDraft, ModelKind, SavedAction, SceneSettings, SecretEdits, SecretField, Settings, Snapshot, TestDraft } from './types';

const tabs = [
  { id: 'desk', label: '工作台', icon: LayoutDashboard, title: '开始你的夜航', description: '先听见声音，再把画面交给 OBS。' },
  { id: 'stage', label: '舞台', icon: Layers3, title: '舞台与画面', description: '在潮汐调整舞台，用 OBS 接走同一份输出。' },
  { id: 'models', label: '模型与声音', icon: AudioLines, title: '模型与声音', description: '分别连接语言和语音服务，手动选好模型后保存。' },
  { id: 'network', label: '模型网络', icon: Network, title: '互不干扰的网络', description: '一个默认代理，两种模型；需要时再各自覆盖。' },
  { id: 'system', label: '系统', icon: Database, title: '本机与诊断', description: '管理自己的备份，排查问题时只导出必要信息。' },
] as const;

type Tab = typeof tabs[number]['id'];
export type Theme = 'light' | 'dark';
const THEME_KEY = 'tidecue-studio.theme';
type Confirmation = { title: string; text: string; button: string; accept: () => void };
type TestMarker = { requestId: string; profileId: string; context: string; input: string; proxyField: SecretField; failure?: string };

// 每盏灯的文字跟着本机事实走，不借用平台状态
const lampText = {
  rehearsal: { none: ['is-off', '未试播'], run: ['is-run', '试播中 · 本机'], done: ['is-done', '已完成'] },
  simulate: { idle: ['is-off', '待机'], run: ['is-sim', '进行中 · 非真实弹幕'], paused: ['is-paused', '已暂停'] },
  test: { none: ['is-off', '空闲'], language: ['is-sim', '语言测试中 · 可能计费'], voice: ['is-sim', '语音试听中 · 可能计费'], pipeline: ['is-sim', '模拟联调中 · 非真实弹幕'] },
} as const;

export function initialTheme(): Theme {
  try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

function Lamp({ tone, name, children }: { tone: string; name: string; children: ReactNode }) {
  return <div className={`lamp ${tone}`}><i className="lamp-light" aria-hidden="true"/><span className="lamp-name">{name}</span><span className="lamp-state">{children}</span></div>;
}

function ThemeSwitch({ theme, change }: { theme: Theme; change: (theme: Theme) => void }) {
  const option = (value: Theme, label: string, icon: ReactNode) => <button type="button" className={`theme-btn${theme === value ? ' is-on' : ''}`} aria-pressed={theme === value} title={label} onClick={() => change(value)}>{icon}</button>;
  return <div className="theme" role="group" aria-label="配色模式">{option('light', '浅色模式', <Sun className="i"/>)}{option('dark', '深色模式', <Moon className="i"/>)}</div>;
}

function Modal({ dialog, dismiss }: { dialog: Confirmation | null; dismiss: () => void }) {
  const reference = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = reference.current;
    if (!node) return;
    if (dialog && !node.open) node.showModal();
    if (!dialog && node.open) node.close();
  }, [dialog]);
  return <dialog ref={reference} className="dialog" onCancel={dismiss} aria-labelledby="dialog-title" aria-describedby="dialog-text">
    {dialog && <><div className="dialog-head"><span className="dialog-icon" aria-hidden="true"><CircleHelp className="i"/></span><button type="button" className="btn btn-icon btn-sm" onClick={dismiss} aria-label="关闭确认"><X className="i i-sm"/></button></div>
      <h2 id="dialog-title">{dialog.title}</h2><p id="dialog-text">{dialog.text}</p>
      <div className="dialog-actions"><button type="button" className="btn btn-secondary" onClick={dismiss} autoFocus>取消</button><button type="button" className="btn btn-primary" onClick={() => { dismiss(); dialog.accept(); }}>{dialog.button}</button></div></>}
  </dialog>;
}

function RunLog({ snapshot }: { snapshot?: Snapshot }) {
  const entries = snapshot?.log ?? [];
  return <details className="panel runlog" onToggle={event => {
    // 记录在页面最底部：展开时滚进视野，点开就能看见
    if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }}><summary><span><Terminal className="i i-sm"/>运行记录</span><span className="readout"><span>{entries.length} 条</span><ChevronDown className="i i-sm"/></span></summary><ol className="log">
    {entries.length ? [...entries].reverse().map((event, index) => <li key={`${event.elapsed}-${index}`}><time>{new Date(event.elapsed * 1000).toLocaleTimeString('zh-CN', { hour12: false })}</time><i className={event.level === 'error' ? 'err' : event.level} aria-hidden="true"/><span>{event.message}</span></li>) : <li className="empty">尚无运行记录。</li>}
  </ol></details>;
}

export function App() {
  const native = isTauri();
  const [tab, setTab] = useState<Tab>('desk');
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Settings>(initialSettings);
  const [secrets, setSecrets] = useState<SecretEdits>({});
  const [devices, setDevices] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [dialog, setDialog] = useState<Confirmation | null>(null);
  const [pending, setPending] = useState(false);
  const [text, setText] = useState('');
  const [markers, setMarkers] = useState<Partial<Record<ModelKind, TestMarker>>>({});
  const [catalogRevision, setCatalogRevision] = useState(0);
  const first = useRef(false);
  const busy = useRef(false);
  const observation = useRef(0);
  const mainArea = useRef<HTMLElement>(null);

  useEffect(() => {
    // 窗口标题栏保持浅色：窗口可见时切换系统标题栏的主题，实测会出现底色不变而文字变白的半截状态
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* 存储不可用时，配色只在本次运行内生效 */ }
  }, [theme]);

  useEffect(() => {
    if (!native) return;
    let ended = false;
    let timer = 0;
    async function observe() {
      let interval = 470;
      try {
        if (busy.current) return;
        const revision = observation.current;
        const next = await invoke<Snapshot>('studio_snapshot');
        if (ended || observation.current !== revision) return;
        setSnapshot(next);
        if (!first.current) { setDraft(next.settings); first.current = true; }
        if (next.active) interval = 87;
      } catch (error) {
        if (!ended && !first.current) setNotice({ text: errorText(error), error: true });
      } finally {
        if (!ended) timer = window.setTimeout(observe, interval);
      }
    }
    void observe();
    return () => { ended = true; window.clearTimeout(timer); };
  }, [native]);

  const dirty = snapshot ? unsaved(snapshot.settings, draft, secrets) : false;
  const entry = tabs[tabs.findIndex(item => item.id === tab)];
  const ready = !!snapshot?.stage_url;
  const acting = !!snapshot?.active;
  const disabled = !snapshot || pending || acting || !!snapshot.recovery;
  const editable = !!snapshot && !snapshot.recovery && !pending;
  const frame = snapshot?.frame ?? { scene: initialSettings.scene, subtitle: '', mouth: 0 };
  const voiceConfigured = !!snapshot && modelReady(snapshot.settings, 'voice', snapshot.secrets);
  const languageConfigured = !!snapshot && modelReady(snapshot.settings, 'language', snapshot.secrets);
  const modelsReady = voiceConfigured && languageConfigured;
  const lamps = activity(snapshot?.active, !!snapshot?.paused, !!snapshot?.demo_complete);
  const rehearsal = lampText.rehearsal[lamps.rehearsal];
  const simulate = lampText.simulate[lamps.simulate];
  const test = lampText.test[lamps.test];
  const status: [string, string] = acting ? ['sim', '操作进行中'] : ready ? ['good', '本机就绪'] : ['idle', '本地待命'];
  const signal: [string, string] = snapshot?.active === 'speak' ? ['sim', '本机播报中'] : lamps.rehearsal === 'run' ? ['sim', '本机试播中'] : ready ? ['good', '本机 OBS 舞台'] : ['idle', '本地预监'];
  const avatarName = (scene: SceneSettings) => scene.avatar ? snapshot?.avatars.characters.find(character => character.id === scene.avatar)?.name ?? '本机角色' : '月汐鳐';
  const lead = (aside?: ReactNode) => <header className="lead"><div className="lead-text"><h1 className="lead-title">{entry.title}</h1><p className="lead-desc">{entry.description}</p></div>{aside}</header>;
  const stopAction = <button type="button" className="btn btn-secondary btn-sm" disabled={pending || !!snapshot?.cancelling} onClick={() => void run('stop_action')}>{snapshot?.cancelling ? '正在停止…' : '停止当前操作'}</button>;

  function navigate(next: Tab) {
    setTab(next);
    mainArea.current?.scrollTo({ top: 0 });
    if (next === 'models' && snapshot && !devices.length) void refreshDevices();
  }

  async function run(command: string, payload?: Record<string, unknown>, onFailure?: (message: string) => void): Promise<void> {
    if (!native || busy.current) return;
    observation.current += 1;
    busy.current = true; setPending(true); setNotice(undefined);
    try {
      const result = await invoke<unknown>(command, payload);
      const fresh = await invoke<Snapshot>('studio_snapshot');
      setSnapshot(fresh);
      if (command === 'save_settings' || command === 'restore_config') { setDraft(fresh.settings); setSecrets({}); }
      if (command === 'restore_config') { setMarkers({}); setCatalogRevision(revision => revision + 1); }
      if (command === 'export_diagnostics' && result === true) setNotice({ text: '已导出诊断，不包含原文、代理地址或凭据。' });
      if (command === 'import_avatar_file' && result === true) setNotice({ text: payload?.kind === 'core' ? 'Cubism Core 已载入。' : '已导入本机角色。选择角色可立即预监。' });
      if (command === 'remove_avatar') setNotice({ text: '已从本机角色库移除，原模型文件未改动。' });
    } catch (error) {
      const message = errorText(error);
      if (onFailure) onFailure(message); else setNotice({ text: message, error: true });
    } finally { busy.current = false; setPending(false); }
  }

  async function refreshDevices() {
    try { setDevices(await invoke<string[]>('audio_devices')); }
    catch (error) { setNotice({ text: errorText(error), error: true }); }
  }

  async function copyAddress() {
    if (!snapshot?.stage_url) return;
    try { await navigator.clipboard.writeText(snapshot.stage_url); setNotice({ text: '已复制本机舞台地址，粘贴到 OBS 浏览器来源。' }); }
    catch { setNotice({ text: '无法访问剪贴板。点击来源地址，按 Ctrl+C 复制。' }); }
  }

  function editSecret(field: SecretField, value: string | null | undefined) {
    if (field === keyField('language', draft.active_language) || field === routeField(draft.network, 'language')) {
      setCatalogRevision(revision => revision + 1);
    }
    setSecrets(prior => {
      const next = { ...prior };
      if (value === undefined) delete next[field]; else next[field] = value;
      return next;
    });
    setMarkers(prior => {
      const next = { ...prior };
      for (const kind of ['language', 'voice'] as const) {
        const marker = prior[kind];
        if (marker && (field === keyField(kind, marker.profileId) || field === marker.proxyField)) delete next[kind];
      }
      return next;
    });
  }

  function listModels(profile: LanguageProfile) {
    const payload: LanguageModelListDraft = { profile, network: draft.network, secrets: testSecrets(secrets, draft.network, 'language', profile.id) };
    return invoke<string[]>('list_language_models', { draft: payload });
  }

  function changeDraft(next: Settings) {
    setSecrets(prior => Object.fromEntries(secretUpdates(prior).filter(({ field }) => sameSecretScope(draft, next, field)).map(({ field, value }) => [field, value])));
    setMarkers(prior => {
      const retained = { ...prior };
      for (const kind of ['language', 'voice'] as const) {
        const marker = prior[kind];
        if (marker && testContext(next, kind, marker.profileId) !== marker.context) delete retained[kind];
      }
      return retained;
    });
    setDraft(next);
  }

  function start(action: SavedAction, content = '') {
    if (action === 'rehearsal') return void run('start_action', { action, approved: false, text: '' });
    const language = snapshot?.settings.language_profiles.find(profile => profile.id === snapshot.settings.active_language);
    const voice = snapshot?.settings.voice_profiles.find(profile => profile.id === snapshot.settings.active_voice);
    const name = (profile: typeof language | typeof voice) => profile ? `「${profile.name}」（${modelURL(profile.config)?.host ?? '未配置地址'}）` : '未配置';
    const pipeline = action === 'pipeline_test';
    const detail = pipeline
      ? `模拟输入会发给已保存的语言档${name(language)}，再由已保存的语音档${name(voice)}播放。可能计费；不会标记为真实弹幕。`
      : `输入文字会发给已保存的语音档${name(voice)}，在舞台当前设备播放。直播伴侣如在收音，观众可能听见；可能产生 API 费用。`;
    setDialog({ title: pipeline ? '运行模拟互动联调' : '向本机输出人工播报', text: detail, button: '确认请求', accept: () => void run('start_action', { action, approved: true, text: content }) });
  }

  function testModel(model: ModelDraft, input: string) {
    const kind = model.kind;
    const profileId = model.profile.id;
    const context = testContext(draft, kind, profileId);
    if (!context) return;
    const requestId = crypto.randomUUID();
    const marker: TestMarker = { requestId, profileId, input: input.trim(), context, proxyField: routeField(draft.network, kind) };
    const target = modelURL(model.profile.config);
    if (!target) {
      const failure = kind === 'voice' ? '请填写有效的北京业务空间 ID。' : '请填写有效的 API 基础地址，不包含密钥、查询参数或协议端点。';
      setMarkers(prior => ({ ...prior, [kind]: { ...marker, failure } }));
      return;
    }
    const language = model.kind === 'language';
    const label = language ? languageLabel(model.profile.config) : model.profile.config.provider === 'fish_audio' ? 'Fish Audio' : '百炼 CosyVoice（北京）';
    const action = language ? 'language_test' : 'voice_test';
    const payload: TestDraft = { request_id: requestId, model, network: draft.network, secrets: testSecrets(secrets, draft.network, kind, profileId) };
    setDialog({ title: language ? '测试当前语言配置？' : '试听当前语音配置？',
      text: `使用「${model.profile.name}」的当前编辑值向 ${label}（${target.host}）发送文本。不会保存，调用可能产生费用。${language ? '' : '请先关闭直播伴侣的声音采集；试听会在所选 Windows 设备播放。'}`,
      button: '确认测试', accept: () => {
        setMarkers(prior => ({ ...prior, [kind]: marker }));
        void run('start_action', { action, approved: true, text: input, test: payload }, failure => {
          setMarkers(prior => prior[kind]?.requestId === requestId ? { ...prior, [kind]: { ...marker, failure } } : prior);
        });
      } });
  }

  function testResult(kind: ModelKind, id: string, input: string) {
    const marker = markers[kind];
    const result = snapshot?.[kind === 'language' ? 'language_test' : 'voice_test'];
    if (marker?.profileId === id && marker.input === input.trim() && marker.context === testContext(draft, kind, id)) {
      if (marker.failure) return { request_id: marker.requestId, status: 'failed' as const, message: marker.failure, sample: null };
      if (result?.request_id === marker.requestId) return result;
    }
    return undefined;
  }

  function stopStage() {
    setDialog({ title: '停止本机舞台？', text: '将停止本机舞台和播报。OBS 和直播伴侣仍保持原状；若已在平台开播，请记得手动下播。', button: '停止本机舞台', accept: () => void run('stop_stage') });
  }

  const save = () => void run('save_settings', { settings: draft, secrets: secretUpdates(secrets) });
  const secretProps = { edits: secrets, saved: snapshot?.secrets.filter(field => sameSecretScope(snapshot.settings, draft, field)) ?? [], edit: editSecret };

  return <>
    <div className="shell"><div className="app">
      <aside className="side">
        <div className="brand"><img className="brand-mark" src={logo} alt=""/><div className="brand-text"><span className="brand-name">潮汐直播台</span><span className="brand-sub">TideCue Studio</span></div></div>
        <nav className="nav" aria-label="工作区">{tabs.map(({ id, label, icon: Icon }) => <button key={id} id={`tab-${id}`} type="button" onClick={() => navigate(id)} aria-current={tab === id ? 'page' : undefined} className={`nav-item${tab === id ? ' is-active' : ''}`}>
          <Icon className="i"/><span className="nav-label">{label}</span></button>)}</nav>
        <div className="side-foot"><span className="side-foot-title"><Lock className="i i-sm"/>离线优先</span><p>只监听 127.0.0.1；离线试播不需要账号与网络。</p></div>
      </aside>
      <div className="main">
        <header className="topbar">
          <span className="status" data-state={status[0]}><i aria-hidden="true"/><span>{status[1]}</span></span>
          <div className="tools"><span className="version">预览版 {snapshot?.version ?? previewVersion}</span><ThemeSwitch theme={theme} change={setTheme}/></div>
        </header>
        <main className="content" ref={mainArea}><div className="content-inner">
          {dirty && <div className="draft-sheet"><div className="draft-bar"><span className="draft-text"><CircleAlert className="i i-sm"/>设置有未保存的修改</span><div className="row">
            <button type="button" className="btn btn-secondary btn-sm" disabled={pending || acting} onClick={() => { if (snapshot) setDraft(snapshot.settings); setSecrets({}); setMarkers({}); setCatalogRevision(revision => revision + 1); }}>放弃</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={!editable || acting}><Save className="i i-sm"/>保存设置</button></div></div></div>}
          <div className="notices">
            {!native && <div className="notice" role="status"><CircleAlert className="i"/><span>当前是界面预览。播放、联网和本机舞台需要从桌面程序启动。</span></div>}
            {snapshot?.recovery && <div className="notice notice-error" role="alert"><CircleAlert className="i"/><span>{snapshot.recovery}</span><button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate('system')}>查看备份</button></div>}
            {notice && <div className={`notice notice-${notice.error ? 'error' : 'success'}`} role={notice.error ? 'alert' : 'status'}>{notice.error ? <CircleAlert className="i"/> : <CircleCheck className="i"/>}<span>{notice.text}</span>
              <button type="button" className="btn btn-icon btn-sm" onClick={() => setNotice(undefined)} aria-label="关闭提示"><X className="i i-sm"/></button></div>}
          </div>

          {tab === 'desk' && <section className="tab-panel" id="panel-desk" aria-labelledby="tab-desk">
            {lead(<>
              <div className="activity" role="group" aria-label="当前活动">
                <Lamp tone={rehearsal[0]} name="离线试播">{rehearsal[1]}</Lamp>
                <Lamp tone={simulate[0]} name="模拟互动">{simulate[1]}</Lamp>
                <Lamp tone={test[0]} name="模型测试">{test[1]}</Lamp>
              </div>
              <div className="lead-actions">
                {!ready && (acting ? <button type="button" className="btn btn-secondary" disabled={!!snapshot?.cancelling} onClick={() => void run('stop_action')}><Square className="i"/>{snapshot?.cancelling ? '正在停止…' : '停止当前操作'}</button>
                  : <button type="button" className="btn btn-primary" disabled={disabled || dirty} onClick={() => start('rehearsal')}><Play className="i"/><span>{snapshot?.demo_complete ? '再次试播' : '体验试播'}</span></button>)}
                {ready && <button type="button" className="btn btn-secondary" disabled={pending} onClick={stopStage}><Square className="i"/>停止本机舞台</button>}
              </div>
            </>)}
            <div className="work-grid">
              <Preview frame={frame} avatarName={avatarName(frame.scene)} avatars={native && snapshot?.avatars?.core_ready} goStage={() => navigate('stage')} footer={<>
                <span className="signal" data-state={signal[0]}><i aria-hidden="true"/><span>{signal[1]}</span></span>
                <span className="readout mono">{ready ? `127.0.0.1:${frame.scene.port}` : '仅本机预览'}</span></>}/>
              <section className="panel chain" aria-labelledby="chain-title">
                <header className="panel-head"><h2 className="panel-title" id="chain-title"><Radio className="i"/>开播检查</h2><span className="readout">已就绪 {(ready ? 1 : 0) + (modelsReady ? 1 : 0) + (snapshot?.confirmed ? 1 : 0)} / 4</span></header>
                <ol className="steps">
                  <li className={`step${ready ? ' is-done' : ''}`}>
                    <span className="step-node" aria-hidden="true"><span>1</span></span>
                    <div className="step-body"><b>本机舞台</b><small>{ready ? '可以在 OBS 添加浏览器来源' : '先试播，再准备画面来源'}</small></div>
                    <Tag tone={ready ? 'good' : 'off'}>{ready ? '已就绪' : '待准备'}</Tag>
                  </li>
                  <li className={`step is-link${modelsReady ? ' is-done' : ''}`}>
                    <span className="step-node" aria-hidden="true"><span>2</span></span>
                    <div className="step-body"><b>模型和声音</b><small>{modelsReady ? '需要分别完成联网测试' : '使用你的模型 Key 和授权音色'}</small></div>
                    <span className="step-end"><Tag tone={modelsReady ? 'good' : 'off'}>{modelsReady ? '已配置' : '待配置'}</Tag>{modelsReady && <ArrowRight className="i i-sm"/>}</span>
                    <button className="step-hit" type="button" onClick={() => navigate('models')}><span className="sr-only">模型和声音：去配置</span></button>
                  </li>
                  <li className="step is-wait">
                    <span className="step-node" aria-hidden="true"><span>3</span></span>
                    <div className="step-body"><b>抖音真实弹幕</b><small>此预览版不接入真实消息</small></div>
                    <Tag tone="warn">待授权</Tag>
                  </li>
                  <li className={`step${snapshot?.confirmed ? ' is-done' : ''}`}>
                    <span className="step-node" aria-hidden="true"><span>4</span></span>
                    <div className="step-body"><b>平台开播</b><small>由你在直播伴侣操作</small></div>
                    <span className="step-end">{ready
                      ? <label className="switch"><input type="checkbox" checked={!!snapshot?.confirmed} disabled={pending} onChange={event => void run('confirm_platform', { confirmed: event.target.checked })}/><span>{snapshot?.confirmed ? '已确认开播' : '我已在直播伴侣开播'}</span></label>
                      : <Tag>未确认</Tag>}</span>
                  </li>
                </ol>
                <div className="chain-extra">{ready ? <SourceCard snapshot={snapshot} onCopy={() => void copyAddress()}/>
                  : <div className="prepare"><p className="hint">本机舞台只给 OBS 画面，不会接通真实弹幕或自动开播。</p><button type="button" className="btn btn-secondary btn-wide" onClick={() => void run('prepare_stage')} disabled={disabled || dirty}><Monitor className="i"/>准备本机舞台<ArrowRight className="i"/></button></div>}</div>
              </section>
            </div>
            <section className="panel takeover" aria-labelledby="takeover-title">
              <div className="takeover-head"><div><h2 className="panel-title" id="takeover-title"><Headphones className="i"/>人工接管</h2><p className="hint">保持工作台在手边。模拟互动不会触发真实弹幕状态。</p></div>
                <button type="button" className="btn btn-secondary" disabled={!snapshot || pending} onClick={() => void run('set_pause', { paused: !snapshot?.paused })}>{snapshot?.paused ? <Play className="i i-sm"/> : <Pause className="i i-sm"/>}{snapshot?.paused ? '恢复模拟互动' : '暂停模拟互动'}</button></div>
              <div className="speak"><input className="input" aria-label="人工播报文字" maxLength={280} value={text} onChange={event => setText(event.target.value)} placeholder={ready ? '输入一句可以直播播报的文字…' : '准备本机舞台后可人工播报'}/>
                <button type="button" className="btn btn-primary" disabled={disabled || !ready || !voiceConfigured || !text.trim()} onClick={() => start('speak', text)}>人工播报<ArrowRight className="i i-sm"/></button>
                {snapshot?.active === 'speak' && ready && <button type="button" className="btn btn-icon" disabled={pending || !!snapshot.cancelling} onClick={() => void run('stop_action')} aria-label="停止播报"><Square className="i"/></button>}</div>
            </section>
          </section>}

          {tab === 'stage' && <section className="tab-panel" id="panel-stage" aria-labelledby="tab-stage">
            {lead()}
            <div className="work-grid">
              <Preview frame={{ scene: draft.scene, mouth: frame.mouth, subtitle: frame.subtitle }} avatarName={avatarName(draft.scene)} avatars={native && snapshot?.avatars?.core_ready} goStage={() => undefined}/>
              <div className="stack"><AvatarPanel snapshot={snapshot} selected={draft.scene.avatar} canSelect={editable && !acting} canManage={editable && !acting && !ready}
                select={avatar => setDraft(prior => ({ ...prior, scene: { ...prior.scene, avatar } }))}
                chooseFile={kind => void run('import_avatar_file', { kind })}
                remove={(id, name) => setDialog({ title: `移除「${name}」？`, text: '仅删除潮汐角色库里的副本。最初导入的模型目录不会改动。', button: '移除角色', accept: () => void run('remove_avatar', { id }) })}/>
                <StagePanel draft={draft.scene} change={scene => setDraft({ ...draft, scene })} snapshot={snapshot}/></div></div>
            <section className="panel card" aria-labelledby="source-title"><SourceCard snapshot={snapshot} variant="stage" onCopy={() => void copyAddress()}/>
              {!ready && <p className="hint">本机舞台尚未启动。回到工作台准备后，这里会生成 OBS 来源地址。</p>}</section>
          </section>}
          {tab === 'models' && <section className="tab-panel" id="panel-models" aria-labelledby="tab-models">{lead()}
            <ModelsPanel draft={draft} change={changeDraft} snapshot={snapshot} devices={devices} refresh={() => void refreshDevices()} test={testModel} result={testResult}
              listModels={listModels} catalogRevision={catalogRevision} stop={() => void run('stop_action')} disabled={disabled}
              pipeline={input => start('pipeline_test', input)} pipelineReady={modelsReady} {...secretProps}/></section>}
          {tab === 'network' && <section className="tab-panel" id="panel-network" aria-labelledby="tab-network">{lead()}
            <NetworkPanel network={draft.network} change={network => changeDraft({ ...draft, network })} {...secretProps}/></section>}
          {tab === 'system' && <section className="tab-panel" id="panel-system" aria-labelledby="tab-system">{lead()}
            <div className="split">
              <section className="panel card" aria-labelledby="local-title"><h2 className="panel-title" id="local-title"><Database className="i"/>本机设置</h2>
                <p className="hint">安装版和免安装版使用同一份 Next 数据。不读取旧项目；凭据由当前 Windows 用户加密。</p>
                <div className="row"><button type="button" className="btn btn-secondary" onClick={() => void run('backup_config')} disabled={!editable}><Save className="i i-sm"/>备份配置</button>
                  <button type="button" className="btn btn-secondary" disabled={!snapshot?.backup || acting || ready || pending} onClick={() => setDialog({ title: '恢复本机备份？', text: '恢复会替换当前已保存的设置和 Windows 凭据。不会影响 OBS 或旧项目。', button: '恢复备份', accept: () => void run('restore_config') })}>恢复备份</button></div></section>
              <section className="panel card" aria-labelledby="diag-title"><h2 className="panel-title" id="diag-title"><ShieldCheck className="i"/>诊断与发行</h2>
                <p className="hint">诊断只包含版本、状态、代理模式和事件级别，不含消息原文或凭据。本预览版未接入真实弹幕。</p>
                <div className="row"><button type="button" className="btn btn-secondary" disabled={!snapshot || pending} onClick={() => void run('export_diagnostics')}>导出脱敏诊断</button></div></section>
            </div></section>}
          {snapshot?.note && <p className="session-note" role="status"><span className="signal" aria-hidden="true"><i/></span>{snapshot.note}
            {acting && tab !== 'desk' && stopAction}
            {snapshot.paused && tab === 'models' && <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={() => void run('set_pause', { paused: false })}>恢复模拟互动</button>}
          </p>}
          <RunLog snapshot={snapshot}/>
          <footer className="foot"><span>舞台、模型、弹幕各自就绪才算接通</span></footer>
        </div></main>
      </div>
    </div></div>
    <Modal dialog={dialog} dismiss={() => setDialog(null)}/>
  </>;
}
