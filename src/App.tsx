import { invoke, isTauri } from '@tauri-apps/api/core';
import { ArrowDown, ArrowLeft, ArrowRight, AudioLines, CircleHelp, Compass, Database, Headphones, LayoutDashboard, Layers3,
  Monitor, Network, Pause, Play, Radio, Save, ShieldCheck, Square, Terminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import logo from '../branding/moon-tide.svg';
import { version as previewVersion } from '../package.json';
import { errorText, secretUpdates, unsaved } from './logic';
import { Chip, ModelsPanel, NetworkPanel, Preview, SourceCard, StagePanel } from './panels';
import { initialSettings } from './types';
import type { Action, SecretEdits, SecretField, Settings, Snapshot } from './types';

const tabs = [
  { id: 'desk', label: '工作台', en: 'CONTROL ROOM', icon: LayoutDashboard, title: '开始你的夜航', description: '先听见声音，再把画面交给 OBS。' },
  { id: 'stage', label: '舞台', en: 'PROGRAM', icon: Layers3, title: '舞台与画面', description: '在潮汐调整舞台，用 OBS 接走同一份输出。' },
  { id: 'models', label: '模型与声音', en: 'VOICE CAST', icon: AudioLines, title: '给主播一把声音', description: '配置语言与语音，再分别确认实际回复和播放。' },
  { id: 'network', label: '模型网络', en: 'ROUTING', icon: Network, title: '互不干扰的网络', description: '一个默认代理，两种模型；需要时再各自覆盖。' },
  { id: 'system', label: '系统', en: 'SYSTEM', icon: Database, title: '本机与诊断', description: '管理自己的备份，排查问题时只导出必要信息。' },
] as const;

type Tab = typeof tabs[number]['id'];
type Confirmation = { title: string; text: string; button: string; accept: () => void };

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
  const [simulation, setSimulation] = useState('');
  const first = useRef(false);
  const busy = useRef(false);
  const mainArea = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!native) return;
    let ended = false;
    let timer = 0;
    async function observe() {
      let interval = 470;
      try {
        const next = await invoke<Snapshot>('studio_snapshot');
        if (ended) return;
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
  const voiceConfigured = !!snapshot?.secrets.includes('voice_key') && !!snapshot?.settings.voice_id;
  const languageConfigured = !!snapshot?.secrets.includes('language_key');

  function navigate(next: Tab) {
    setTab(next);
    mainArea.current?.scrollTo({ top: 0 });
    if (next === 'models' && snapshot && !devices.length) void refreshDevices();
  }

  async function run(command: string, payload?: Record<string, unknown>): Promise<boolean> {
    if (!native || busy.current) return false;
    busy.current = true; setPending(true); setNotice(undefined);
    try {
      const result = await invoke<unknown>(command, payload);
      const fresh = await invoke<Snapshot>('studio_snapshot');
      setSnapshot(fresh);
      if (command === 'save_settings' || command === 'restore_config') { setDraft(fresh.settings); setSecrets({}); }
      if (command === 'export_diagnostics' && result === true) setNotice({ text: '已导出诊断，不包含原文、代理地址或凭据。' });
      return true;
    } catch (error) {
      setNotice({ text: errorText(error), error: true });
      return false;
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
  }

  function start(action: Action, content = '') {
    if (action === 'rehearsal') return void run('start_action', { action, approved: false, text: '' });
    const labels = { language_test: '测试语言模型', voice_test: '测试语音模型', pipeline_test: '运行模拟互动联调', speak: '向本机输出人工播报' };
    const details = {
      language_test: '用保存的代理规则请求 DeepSeek。测试会发送一句本机提示，可能产生 API 费用。',
      voice_test: '用保存的代理规则请求 Fish Audio，生成并真实播放一小段声音。请先关闭直播伴侣声音采集；可能产生 API 费用。',
      pipeline_test: '将你输入的模拟弹幕发给 DeepSeek，并将回复交给 Fish Audio 播放。可能计费；不会标记为真实弹幕。',
      speak: '输入文字会发送给 Fish Audio，并使用当前本机输出设备播放。如果直播伴侣正在收音，观众可能听见；可能产生 API 费用。',
    };
    setDialog({ title: labels[action], text: details[action], button: '确认联网', accept: () => void run('start_action', { action, approved: true, text: content }) });
  }

  function stopStage() {
    setDialog({ title: '停止本机舞台？', text: '将停止本机舞台和播报。OBS 和直播伴侣仍保持原状；若已在平台开播，请记得手动下播。', button: '停止本机舞台', accept: () => void run('stop_stage') });
  }

  const save = () => void run('save_settings', { settings: draft, secrets: secretUpdates(secrets) });
  const secretProps = { edits: secrets, saved: snapshot?.secrets ?? [], edit: editSecret };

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
        {dirty && <div className="draft-bar"><span><i className="signal"/>设置有未保存的修改</span><div className="row"><button className="button subtle compact" onClick={() => { if (snapshot) setDraft(snapshot.settings); setSecrets({}); }}>放弃</button><button className="button primary compact" onClick={save} disabled={!editable || acting}><Save size={15}/>保存设置</button></div></div>}

        {tab === 'desk' && <div className="page-stack">
          <div className="work-grid"><Preview frame={frame} stage={ready} busy={acting && snapshot?.active !== 'language_test'}/>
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
              <button className="button primary" disabled={disabled || !ready || !voiceConfigured || dirty || !text.trim()} onClick={() => start('speak', text)}>人工播报<ArrowRight size={16}/></button>
              {acting && ready && <button className="icon-button" disabled={pending || !!snapshot?.cancelling} onClick={() => void run('stop_action')} aria-label="停止播报"><Square size={16}/></button>}</div>
          </section>
        </div>}

        {tab === 'stage' && <div className="page-stack"><div className="work-grid"><Preview frame={{ scene: draft.scene, mouth: frame.mouth, subtitle: frame.subtitle }} stage={false} busy={false}/>
          <StagePanel draft={draft.scene} change={scene => setDraft({ ...draft, scene })} snapshot={snapshot}/></div><section className="panel padded"><SourceCard snapshot={snapshot} onCopy={() => void copyAddress()}/></section></div>}
        {tab === 'models' && <ModelsPanel draft={draft} change={setDraft} snapshot={snapshot} devices={devices} refresh={() => void refreshDevices()} test={start} disabled={disabled || dirty} simulation={simulation} setSimulation={setSimulation} {...secretProps}/>}
        {tab === 'network' && <NetworkPanel network={draft.network} change={network => setDraft({ ...draft, network })} {...secretProps}/>}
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
