import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { isTauri } from '@tauri-apps/api/core';
import { bridge, DEFAULT_STAGE, message, nativeFile, phaseLabels, writeValue, type Config, type Effect, type ImportPreview, type Orientation, type Page, type Snapshot, type Stage } from './bridge';
import { Icon, type IconName } from './icons';
import { useRehearsal } from './scene';
import { Connect, Guide, Heading, Interaction, StageEditor, System, Voice } from './pages';
import { Workbench, type Ask } from './workbench';
import type { FieldsProps, SecretEdit } from './fields';
import './style.css';

const NAV: {id: Page; icon: IconName; label: string; caption: string}[] = [
  {id:'desk', icon:'grid', label:'工作台', caption:'开播与控制'},
  {id:'guide', icon:'compass', label:'首次设置', caption:'创建或导入'},
  {id:'voice', icon:'mic', label:'人设与声音', caption:'模型与配音'},
  {id:'stage', icon:'screen', label:'舞台编辑', caption:'画面与 OBS'},
  {id:'interaction', icon:'chat', label:'互动设置', caption:'节目与弹幕'},
  {id:'connect', icon:'link', label:'接入与高级', caption:'平台及外设'},
  {id:'system', icon:'system', label:'系统与版本', caption:'备份与更新'},
];

type Dialog = {title: string; detail: string; action: () => void; verb: string};
type Banner = {text: string; error: boolean};

function Confirm({dialog, close}: {dialog: Dialog; close: () => void}) {
  const reference = useRef<HTMLDialogElement>(null);
  useEffect(() => { reference.current?.showModal(); }, []);
  return <dialog ref={reference} className="dialog" onCancel={close} aria-labelledby="dialog-title"><span className="eyebrow">请确认 / CONFIRM</span><h2 id="dialog-title">{dialog.title}</h2><p>{dialog.detail}</p><div className="button-row"><button autoFocus className="button" onClick={close}>取消</button><button className="button primary" onClick={() => {close(); dialog.action();}}>{dialog.verb}</button></div></dialog>;
}

function App() {
  const [page, setPage] = useState<Page>('desk');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Config>({});
  const [stage, setStage] = useState<Stage>(DEFAULT_STAGE);
  const [secrets, setSecrets] = useState<SecretEdit[]>([]);
  const [orientation, setOrientation] = useState<Orientation>('landscape');
  const [error, setError] = useState('');
  const [banner, setBanner] = useState<Banner | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [command, setCommand] = useState('');
  const [conflict, setConflict] = useState(false);
  const pending = useRef(false);
  const revision = useRef(-1);
  const stageRevision = useRef(-1);
  const view = useRef<HTMLElement>(null);
  const rehearsal = useRehearsal();
  const native = isTauri();
  const dirtyConfig = !!snapshot && (JSON.stringify(draft) !== JSON.stringify(snapshot.config) || secrets.length > 0);
  const dirtyStage = !!snapshot && JSON.stringify(stage) !== JSON.stringify(snapshot.stage);
  const aliveDraft = useRef({config:false, stage:false});
  aliveDraft.current = {config:dirtyConfig, stage:dirtyStage};
  const feedback = (text: string, error = false) => setBanner({text, error});
  const navigate = (destination: Page) => { setPage(destination); view.current?.scrollTo({top:0}); };
  const ask: Ask = (title, detail, action, verb = '确认') => setDialog({title, detail, action, verb});
  const receive = useCallback((update: Snapshot, discard = false) => {
    if (revision.current !== update.revision) {
      if (discard || !aliveDraft.current.config || revision.current === -1) {
        setDraft(structuredClone(update.config));
        setSecrets([]);
        revision.current = update.revision;
        setConflict(false);
      } else setConflict(true);
    }
    if (stageRevision.current !== update.stageRevision) {
      if (discard || !aliveDraft.current.stage || stageRevision.current === -1) {
        setStage(structuredClone(update.stage));
        stageRevision.current = update.stageRevision;
        setConflict(false);
      } else setConflict(true);
    }
    setSnapshot(update);
    setError('');
  }, []);
  const isSnapshot = (value: unknown): value is Snapshot => typeof value === 'object' && !!value && 'session' in value && 'config' in value;

  useEffect(() => {
    if (!native) return;
    let active = true;
    let previous: number | undefined;
    const refresh = async () => {
      if (!active) return;
      if (pending.current) { previous = window.setTimeout(refresh, 650); return; }
      try { const next = await bridge<Snapshot>('snapshot'); if (active && !pending.current) receive(next); }
      catch (problem) { if (active) setError(message(problem)); }
      if (active) previous = window.setTimeout(refresh, 1150);
    };
    void refresh();
    return () => { active = false; window.clearTimeout(previous); };
  }, [receive, native]);

  useEffect(() => {
    if (!banner) return;
    const timer = window.setTimeout(() => setBanner(null), banner.error ? 8500 : 3800);
    return () => window.clearTimeout(timer);
  }, [banner]);

  const run: Effect = async <Result,>(op: string, payload: object = {}, success?: string) => {
    if (pending.current) return undefined;
    pending.current = true;
    setCommand(op);
    try {
      const result = await bridge<Result>(op, payload);
      if (isSnapshot(result)) {
        if (op === 'save_config') { aliveDraft.current.config = false; }
        if (op === 'save_stage') { aliveDraft.current.stage = false; }
        receive(result, ['import_commit','restore'].includes(op));
      }
      if (success) feedback(success);
      return result;
    } catch (problem) { feedback(message(problem), true); return undefined; }
    finally { pending.current = false; setCommand(''); }
  };

  async function runNative<Result>(kind: string, selected?: Orientation, text?: string) {
    if (pending.current) return undefined;
    pending.current = true;
    setCommand(kind);
    try {
      const result = await nativeFile<Result>(kind, selected, text);
      if (isSnapshot(result)) receive(result);
      if (result && ['diagnostics','obs','live2d','save_copy','save_copy_audio'].includes(kind)) feedback(kind === 'live2d' ? 'Live2D 舞台素材已导入' : '文件已导出');
      return result ?? undefined;
    } catch (problem) { feedback(message(problem), true); return undefined; }
    finally { pending.current = false; setCommand(''); }
  }

  const replay = () => {
    if (snapshot && ['checking','starting','local_ready','stopping'].includes(snapshot.session.phase)) {
      feedback('请先停止本地主播，再播放离线示例。', true);
    } else void rehearsal.start().catch(() => feedback('无法播放测试音，请检查默认的播放设备。', true));
  };
  const commit = (keys: boolean) => {
    if (!preview) return;
    ask('确认迁移到潮汐直播台？', '旧项目不会被修改。现有本机设置会先备份；当前未保存的草稿会被放弃。', () => {
      void run('import_commit', {token:preview.token, keys}, '旧项目已导入').then(result => {if (result) {setPreview(null); navigate('voice');}});
    }, '确认导入');
  };
  const reset = () => {
    if (!snapshot) return;
    ask('放弃未保存的改动？', '只恢复到当前已保存配置，不会更改正在输出的会话。', () => {
      revision.current = -1;
      stageRevision.current = -1;
      receive(snapshot, true);
    }, '放弃草稿');
  };

  const forms: FieldsProps | undefined = snapshot ? {draft, snapshot, secrets,
    edit: (path, value) => setDraft(current => writeValue(current, path, value)),
    secret: (path, value) => setSecrets(current => [...current.filter(item => JSON.stringify(item.path) !== JSON.stringify(path)), {path, value}]),
  } : undefined;
  const save = <button className="button primary" disabled={!snapshot || !dirtyConfig || !!command || conflict} onClick={() => void run('save_config', {revision:revision.current, config:draft, secrets}, '配置已保存')}>保存配置</button>;
  const saveStage = <button className="button primary" disabled={!snapshot || !dirtyStage || !!command || conflict} onClick={() => void run('save_stage', {revision:stageRevision.current, stage}, '舞台草稿已保存')}>保存画面</button>;

  return <div className="app-shell">
    <header className="topbar"><div className="brand"><img className="brand-mark" src="/assets/tidecue-icon.svg" alt="" width={36} height={36}/><div><strong>潮汐直播台</strong><small>TIDECUE / STUDIO</small></div></div><div className="topbar-right"><span className="app-build">WINDOWS / LOCAL STUDIO</span><span className={`state-badge ${snapshot?.session.phase === 'local_ready' ? 'good' : ''}`}><i className="indicator"/>{error ? '核心未连接' : native ? phaseLabels[snapshot?.session.phase ?? 'idle'] : '本地界面预览'}</span></div></header>
    <aside className="sidebar"><div className="rail-title">工作空间 <span>WORKSPACE</span></div><nav aria-label="工作区">{NAV.map(entry => <button className={page === entry.id ? 'selected' : ''} aria-current={page === entry.id ? 'page' : undefined} aria-label={entry.label} title={entry.label} key={entry.id} onClick={() => navigate(entry.id)}><Icon name={entry.icon}/><span>{entry.label}<small>{entry.caption}</small></span></button>)}</nav><div className="rail-bottom"><span className="rail-line"/><p><Icon name="circle" size={13}/> 仅在这台电脑上运行</p><span className="mono">v{snapshot?.appVersion ?? '1.0.0'}</span></div></aside>
    <main className="workspace" ref={view}>
      {error && <div className="notice error" role="alert"><Icon name="alert"/>{error}<button className="button small" onClick={() => void run('snapshot')}>重试</button></div>}
      {conflict && <div className="notice error" role="alert">配置快照已改变，草稿未覆盖，请放弃草稿后重新编辑。</div>}
      {(dirtyConfig || dirtyStage) && <div className="draft-bar"><span><i className="indicator warm"/>{[dirtyConfig && '配置', dirtyStage && '画面'].filter(Boolean).join('、')}有未保存修改</span><div className="button-row">{dirtyConfig && save}{dirtyStage && saveStage}<button className="button subtle small" onClick={reset}>放弃草稿</button></div></div>}
      {page === 'desk' ? <Workbench snapshot={snapshot} navigate={navigate} orientation={orientation} setOrientation={setOrientation} rehearsal={rehearsal.state} replay={replay} stopPreview={rehearsal.stop} run={run} ask={ask} dirty={dirtyConfig || dirtyStage} command={command}/>
      : page === 'guide' ? <Guide preview={preview} choose={() => void runNative<ImportPreview>('import').then(result => result && setPreview(result))} commit={commit} ready={!!snapshot?.configured} next={navigate} dirty={dirtyConfig || dirtyStage}/>
      : !snapshot || !forms ? <Heading index="—" title="等待本地核心" subtitle={native ? '连接建立后可在这里编辑设置。' : '完整的配置和舞台输出需要从桌面程序打开。'}/>
      : page === 'voice' ? <Voice forms={forms} save={save} run={run} ask={ask} command={command}/>
      : page === 'stage' ? <StageEditor stage={stage} orientation={orientation} setOrientation={setOrientation} edit={panel => setStage(value => ({...value, [orientation]:panel}))} save={saveStage} snapshot={snapshot} runNative={runNative} feedback={feedback}/>
      : page === 'interaction' ? <Interaction forms={forms} save={save} run={run} ask={ask} runNative={runNative}/>
      : page === 'connect' ? <Connect forms={forms} save={save} run={run} ask={ask} runNative={runNative}/>
      : <System snapshot={snapshot} run={run} ask={ask} runNative={runNative} feedback={feedback}/>}
    </main>
    {banner && <div className={`toast ${banner.error ? 'bad' : ''}`} role={banner.error ? 'alert' : 'status'}><Icon name={banner.error ? 'alert' : 'check'}/>{banner.text}<button className="icon-button" aria-label="关闭提示" onClick={() => setBanner(null)}><Icon name="close" size={16}/></button></div>}
    {dialog && <Confirm dialog={dialog} close={() => setDialog(null)}/>}
  </div>;
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App/>);
