import { invoke, isTauri } from '@tauri-apps/api/core';
import { ArrowDown, ArrowLeft, ArrowRight, AudioLines, CircleHelp, Compass, Database, Headphones, LayoutDashboard, Layers3,
  Monitor, Network, Pause, Play, Radio, Save, ShieldCheck, Square, Terminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import logo from '../branding/moon-tide.svg';
import { version as previewVersion } from '../package.json';
import { errorText, keyField, languageLabel, modelReady, modelURL, routeField, sameSecretScope, secretUpdates, testContext, testSecrets, unsaved } from './logic';
import { ModelsPanel } from './models';
import { AvatarPanel, Chip, NetworkPanel, Preview, SourceCard, StagePanel } from './panels';
import { initialSettings } from './types';
import type { ModelDraft, ModelKind, SavedAction, SecretEdits, SecretField, Settings, Snapshot, TestDraft } from './types';

const tabs = [
  { id: 'desk', label: '工作台', en: 'CONTROL ROOM', icon: LayoutDashboard, title: '开始你的夜航', description: '先听见声音，再把画面交给 OBS。' },
  { id: 'stage', label: '舞台', en: 'PROGRAM', icon: Layers3, title: '舞台与画面', description: '在潮汐调整舞台，用 OBS 接走同一份输出。' },
  { id: 'models', label: '模型与声音', en: 'VOICE CAST', icon: AudioLines, title: '给主播一把声音', description: '保存多套配置，先试回复和声音，再选择启用哪一套。' },
  { id: 'network', label: '模型网络', en: 'ROUTING', icon: Network, title: '互不干扰的网络', description: '一个默认代理，两种模型；需要时再各自覆盖。' },
  { id: 'system', label: '系统', en: 'SYSTEM', icon: Database, title: '本机与诊断', description: '管理自己的备份，排查问题时只导出必要信息。' },
] as const;

type Tab = typeof tabs[number]['id'];
type Confirmation = { title: string; text: string; button: string; accept: () => void };
type TestMarker = { requestId: string; profileId: string; context: string; input: string; proxyField: SecretField; failure?: string };

function Modal({ dialog, dismiss }: { dialog: Confirmation | null; dismiss: () => void }) {
  const reference = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = reference.current;
    if (!node) return;
    if (dialog && !node.open) node.showModal();
    if (!dialog && node.open) node.close();
  }, [dialog]);
  return <dialog ref={reference} className="confirm-panel" onCancel={dismiss} aria-labelledby="confirm-title">
    {dialog && <><div className="row between"><CircleHelp size={22}/><button type="button" className="icon-button" onClick={dismiss} aria-label="关闭确认"><X size={17}/></button></div>
      <h2 id="confirm-title">{dialog.title}</h2><p>{dialog.text}</p>
      <div className="modal-actions"><button type="button" className="button subtle" onClick={dismiss} autoFocus>取消</button><button type="button" className="button primary" onClick={() => { dismiss(); dialog.accept(); }}>{dialog.button}<ArrowRight size={15}/></button></div></>}
  </dialog>;
}

function RunLog({ snapshot }: { snapshot?: Snapshot }) {
  return <details className="run-log panel"><summary><span><Terminal size={16}/> 运行记录</span><span className="mono">{snapshot?.log.length ?? 0} 条<ArrowDown size={14}/></span></summary><div className="log-items">
    {snapshot?.log.length ? [...snapshot.log].reverse().map((event, index) => <div key={`${event.elapsed}-${index}`}><time>{new Date(event.elapsed * 1000).toLocaleTimeString('zh-CN', { hour12: false })}</time><i className={event.level}/><span>{event.message}</span></div>) : <p>尚无运行记录。</p>}
  </div></details>;
}

export function App() {
  const native = isTauri();
  const [tab, setTab] = useState<Tab>('desk');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Settings>(initialSettings);
  const [secrets, setSecrets] = useState<SecretEdits>({});
  const [devices, setDevices] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [dialog, setDialog] = useState<Confirmation | null>(null);
  const [pending, setPending] = useState(false);
  const [text, setText] = useState('');
  const [markers, setMarkers] = useState<Partial<Record<ModelKind, TestMarker>>>({});
  const first = useRef(false);
  const busy = useRef(false);
  const observation = useRef(0);
  const mainArea = useRef<HTMLDivElement>(null);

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
  const index = tabs.findIndex(entry => entry.id === tab);
  const entry = tabs[index];
  const ready = !!snapshot?.stage_url;
  const acting = !!snapshot?.active;
  const disabled = !snapshot || pending || acting || !!snapshot.recovery;
  const editable = !!snapshot && !snapshot.recovery && !pending;
  const frame = snapshot?.frame ?? { scene: initialSettings.scene, subtitle: '', mouth: 0 };
  const voiceConfigured = !!snapshot && modelReady(snapshot.settings, 'voice', snapshot.secrets);
  const languageConfigured = !!snapshot && modelReady(snapshot.settings, 'language', snapshot.secrets);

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
      if (command === 'restore_config') setMarkers({});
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

  return <div className="shell">
    <aside className="rail">
      <div className="brand"><img src={logo} alt=""/><div><strong>潮汐直播台</strong><span>TIDECUE STUDIO</span></div></div>
      <div className="nav-kicker mono">工作区 <b>／</b> DESK</div>
      <nav aria-label="工作区">{tabs.map(({ id, label, en, icon: Icon }, tabIndex) => <button key={id} onClick={() => navigate(id)} aria-label={label} title={label} aria-current={tab === id ? 'page' : undefined} className={tab === id ? 'selected' : ''}>
        <Icon size={19} strokeWidth={1.65}/><span>{label}<small>{en}</small></span><i className="mono">0{tabIndex + 1}</i></button>)}</nav>
      <div className="rail-bottom"><div className="rail-orbit" aria-hidden="true"><i/><i/><span>✦</span></div><span className="mono">MOON TIDE / LOCAL</span><p>一切从这台电脑开始。</p></div>
    </aside>
    <div className="main-area" ref={mainArea}>
      <header className="topline"><div className="row"><Compass size={17}/><span className="mono">STUDIO <b>／</b> {entry.en}</span></div><div className="row"><span className="mono build">PREVIEW {snapshot?.version ?? previewVersion}</span><Chip tone={ready ? 'good' : 'soft'}>{ready ? '本机舞台就绪' : acting ? '操作进行中' : '本地待命'}</Chip></div></header>
      <main>
        <div className="page-lead"><div><span className="eyebrow mono"><i/> {entry.label} <b>／</b> 0{index + 1}</span><h1>{entry.title}<em>.</em></h1><p>{entry.description}</p></div>
          <div className="lead-actions">
            {tab === 'desk' && !ready && (acting ? <button className="button subtle" disabled={!!snapshot?.cancelling} onClick={() => void run('stop_action')}><Square size={16}/>{snapshot?.cancelling ? '正在停止…' : '停止当前操作'}</button> : <button className="button primary" disabled={disabled || dirty} onClick={() => start('rehearsal')}><Play size={17}/>{snapshot?.demo_complete ? '再次试播' : '体验试播'}</button>)}
            {tab === 'desk' && ready && <button className="button subtle" disabled={pending} onClick={stopStage}><Square size={16}/>停止本机舞台</button>}
            {tab !== 'desk' && <button className="button subtle" onClick={() => navigate('desk')}><ArrowLeft size={16}/>回到工作台</button>}
          </div></div>
        {!native && <div className="notice">当前是界面预览。播放、联网和本机舞台需要从桌面程序启动。</div>}
        {snapshot?.recovery && <div className="notice error" role="alert">{snapshot.recovery} <button className="button subtle compact" onClick={() => navigate('system')}>查看备份</button></div>}
        {notice && <div className={`notice ${notice.error ? 'error' : 'success'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}<button className="icon-button" onClick={() => setNotice(undefined)} aria-label="关闭提示"><X size={15}/></button></div>}
        {dirty && <div className="draft-bar"><span><i className="signal"/>设置有未保存的修改</span><div className="row"><button className="button subtle compact" disabled={pending || acting} onClick={() => { if (snapshot) setDraft(snapshot.settings); setSecrets({}); setMarkers({}); }}>放弃</button><button className="button primary compact" onClick={save} disabled={!editable || acting}><Save size={15}/>保存设置</button></div></div>}

        {tab === 'desk' && <div className="page-stack">
          <div className="work-grid"><Preview frame={frame} stage={ready} busy={acting && snapshot?.active !== 'language_test'} avatars={native && snapshot?.avatars?.core_ready}/>
            <section className="panel checklist">
              <div className="panel-heading"><div className="panel-label"><Radio size={16}/>开播检查</div><span className="mono micro">SIGNAL PATH</span></div>
              <div className="check-details">
                <div className="check-row"><span className="check-index mono">01</span><div><b>本机舞台</b><small>{ready ? '可以在 OBS 添加浏览器来源' : '先试播，再准备画面来源'}</small></div><Chip tone={ready ? 'good' : 'soft'}>{ready ? '已就绪' : '待准备'}</Chip></div>
                <button className="check-row" onClick={() => navigate('models')}><span className="check-index mono">02</span><div><b>模型和声音</b><small>{voiceConfigured && languageConfigured ? '需要分别完成联网测试' : '使用你的模型 Key 和授权音色'}</small></div><Chip tone={voiceConfigured && languageConfigured ? 'good' : 'soft'}>{voiceConfigured && languageConfigured ? '已配置' : '待配置'}</Chip></button>
                <div className="check-row"><span className="check-index mono">03</span><div><b>抖音真实弹幕</b><small>此预览版不接入真实消息</small></div><Chip tone="warn">待授权</Chip></div>
                <div className="check-row"><span className="check-index mono">04</span><div><b>平台开播</b><small>由你在直播伴侣操作</small></div><Chip tone={snapshot?.confirmed ? 'good' : 'soft'}>{snapshot?.confirmed ? '人工确认' : '未确认'}</Chip></div>
                {ready ? <><SourceCard snapshot={snapshot} onCopy={() => void copyAddress()}/><label className="toggle compact-toggle"><input type="checkbox" checked={!!snapshot?.confirmed} disabled={pending} onChange={event => void run('confirm_platform', { confirmed: event.target.checked })}/>我已在直播伴侣开播</label></> :
                  <div className="check-next"><p>本机舞台只给 OBS 画面，不会接通真实弹幕或自动开播。</p><button className="button subtle wide" onClick={() => void run('prepare_stage')} disabled={disabled || dirty}><Monitor size={16}/>准备本机舞台<ArrowRight size={15}/></button></div>}
              </div>
            </section></div>
          <section className="panel control"><div className="row between"><div><div className="panel-label"><Headphones size={17}/>人工接管</div><p className="hint">保持工作台在手边。模拟互动不会触发真实弹幕状态。</p></div><button className="button subtle" disabled={!snapshot || pending} onClick={() => void run('set_pause', { paused: !snapshot?.paused })}>{snapshot?.paused ? <Play size={15}/> : <Pause size={15}/>} {snapshot?.paused ? '恢复模拟互动' : '暂停模拟互动'}</button></div>
            <div className="input-row"><input aria-label="人工播报文字" maxLength={280} value={text} onChange={event => setText(event.target.value)} placeholder={ready ? '输入一句可以直播播报的文字…' : '准备本机舞台后可人工播报'}/>
              <button className="button primary" disabled={disabled || !ready || !voiceConfigured || !text.trim()} onClick={() => start('speak', text)}>人工播报<ArrowRight size={16}/></button>
              {acting && ready && <button className="icon-button" disabled={pending || !!snapshot?.cancelling} onClick={() => void run('stop_action')} aria-label="停止播报"><Square size={16}/></button>}</div>
          </section>
        </div>}

        {tab === 'stage' && <div className="page-stack"><div className="work-grid"><Preview frame={{ scene: draft.scene, mouth: frame.mouth, subtitle: frame.subtitle }} stage={false} busy={false} avatars={native && snapshot?.avatars?.core_ready}/>
          <div className="page-stack"><AvatarPanel snapshot={snapshot} selected={draft.scene.avatar} canSelect={editable && !acting} canManage={editable && !acting && !ready}
            select={avatar => setDraft(prior => ({ ...prior, scene: { ...prior.scene, avatar } }))}
            chooseFile={kind => void run('import_avatar_file', { kind })}
            remove={(id, name) => setDialog({ title: `移除「${name}」？`, text: '仅删除潮汐角色库里的副本。最初导入的模型目录不会改动。', button: '移除角色', accept: () => void run('remove_avatar', { id }) })}/>
            <StagePanel draft={draft.scene} change={scene => setDraft({ ...draft, scene })} snapshot={snapshot}/></div></div><section className="panel padded"><SourceCard snapshot={snapshot} onCopy={() => void copyAddress()}/></section></div>}
        {tab === 'models' && <ModelsPanel draft={draft} change={changeDraft} snapshot={snapshot} devices={devices} refresh={() => void refreshDevices()} test={testModel} result={testResult}
          stop={() => void run('stop_action')} disabled={disabled} pipeline={input => start('pipeline_test', input)} pipelineReady={voiceConfigured && languageConfigured} {...secretProps}/>}
        {tab === 'network' && <NetworkPanel network={draft.network} change={network => changeDraft({ ...draft, network })} {...secretProps}/>}
        {tab === 'system' && <div className="split-panel system-grid">
          <section className="panel settings-panel"><div className="panel-label"><Database size={17}/>本机设置</div><p className="hint">安装版和免安装版使用同一份 Next 数据。不读取旧项目；凭据由当前 Windows 用户加密。</p>
            <div className="button-row"><button className="button subtle" onClick={() => void run('backup_config')} disabled={!editable}>备份配置</button><button className="button subtle" disabled={!snapshot?.backup || acting || ready || pending} onClick={() => setDialog({ title: '恢复本机备份？', text: '恢复会替换当前已保存的设置和 Windows 凭据。不会影响 OBS 或旧项目。', button: '恢复备份', accept: () => void run('restore_config') })}>恢复备份</button></div>
          </section>
          <section className="panel settings-panel"><div className="panel-label"><ShieldCheck size={17}/>诊断与发行</div><p className="hint">诊断只包含版本、状态、代理模式和事件级别，不含消息原文或凭据。本预览版未接入真实弹幕。</p><button className="button subtle" disabled={!snapshot || pending} onClick={() => void run('export_diagnostics')}>导出脱敏诊断</button></section>
        </div>}
        {snapshot?.note && <p className="session-note" role="status"><i className="signal"/>{snapshot.note}
          {acting && tab !== 'desk' && <button className="button subtle compact" disabled={pending || snapshot.cancelling} onClick={() => void run('stop_action')}>{snapshot.cancelling ? '正在停止…' : '停止当前操作'}</button>}
          {snapshot.paused && tab === 'models' && <button className="button subtle compact" disabled={pending} onClick={() => void run('set_pause', { paused: false })}>恢复模拟互动</button>}
        </p>}
        <RunLog snapshot={snapshot}/>
        <footer className="work-footer"><span className="mono">TIDECUE / LOCAL BROADCAST DESK</span><span>舞台、模型、弹幕各自就绪才算接通</span></footer>
      </main>
    </div>
    <Modal dialog={dialog} dismiss={() => setDialog(null)}/>
  </div>;
}
