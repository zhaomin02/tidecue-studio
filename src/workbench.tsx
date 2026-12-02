import { useState } from 'react';
import { phaseLabels, type Effect, type Orientation, type Page, type Snapshot } from './bridge';
import { Icon } from './icons';
import { Dimensions, Scene, type Rehearsal } from './scene';

export type Ask = (title: string, detail: string, action: () => void, verb?: string) => void;

export function Log({snapshot}: {snapshot?: Snapshot}) {
  const log = snapshot?.session.logs ?? [];
  return <details className="log-panel"><summary><Icon name="log"/><span>运行日志</span><small>{log.length ? `${log.length} 条本次记录` : '尚无运行记录'}</small><Icon name="chevron" size={16}/></summary>
    <div className="log-content">{log.length ? log.slice().reverse().map((row, index) => <div className="log-row" key={`${row.at}-${index}`}><time>{new Date(row.at).toLocaleTimeString('zh-CN', {hour12: false})}</time><strong>{row.level}</strong><span>{row.text}</span></div>) : <p>启动本地组件后会在这里显示进度和错误。</p>}</div>
  </details>;
}

export function Workbench({snapshot, navigate, orientation, setOrientation, rehearsal, replay, stopPreview, run, ask, dirty, command}: {
  snapshot?: Snapshot; navigate: (page: Page) => void; orientation: Orientation; setOrientation: (orientation: Orientation) => void;
  rehearsal: Rehearsal; replay: () => void; stopPreview: () => void; run: Effect; ask: Ask; dirty: boolean; command: string;
}) {
  const [spoken, setSpoken] = useState('');
  const online = snapshot?.session.phase === 'local_ready';
  const phase = snapshot?.session.phase ?? 'idle';
  const transition = ['checking', 'starting', 'stopping'].includes(phase);
  const configured = snapshot?.configured ?? false;
  const changed = online && (snapshot?.session.appliedRevision !== snapshot?.revision || snapshot?.session.appliedStageRevision !== snapshot?.stageRevision);
  const mainAction = () => configured ? dirty ? navigate('guide') : void run('start') : replay();

  return <>
    <div className="page-intro"><div><div className="eyebrow"><i/> CONTROL ROOM <b>01</b></div><h1>工作台<span>.</span></h1><p>从试播到开播，在这里看清下一步。</p></div>
      <div className="intro-actions">{!online && !transition && <button className="button primary" disabled={!!command} onClick={rehearsal.active ? stopPreview : mainAction}><Icon name={rehearsal.active ? 'stop' : 'play'} size={17}/>{rehearsal.active ? '停止试播' : configured ? '准备直播' : '体验试播'}</button>}
        {online && <button className="button danger" onClick={() => ask('停止本地主播？', '只会停止潮汐直播台启动的组件，不会在直播伴侣下播。', () => void run('stop'), '停止主播')}><Icon name="stop"/>停止主播</button>}
        {transition && <button className="button" disabled={phase === 'stopping'} onClick={() => void run('stop')}>{phase === 'stopping' ? '正在停止…' : '取消启动'}</button>}</div>
    </div>
    {snapshot?.recovery && <div className="notice error">{snapshot.recovery}</div>}
    {dirty && <div className="notice">有未保存的配置或舞台草稿。先保存再启动，避免使用旧设置。</div>}
    {changed && <div className="notice">设置已保存，正在输出的会话未自动切换。结束本机后，再启动以应用新版。</div>}
    <div className="workbench-grid">
      <section className="panel monitor" aria-label="舞台预监">
        <div className="panel-top"><div className="panel-heading"><Icon name="screen"/><span>舞台预监</span><small>MONITOR</small></div><Dimensions orientation={orientation} set={setOrientation}/></div>
        <Scene orientation={orientation} settings={snapshot?.stage[orientation]} output={online ? snapshot?.session.liveUrl : undefined} caption={rehearsal.caption || (online ? snapshot?.session.caption : '')} mouth={rehearsal.mouth}/>
        <div className="monitor-foot"><span><i className={`indicator ${online ? 'good' : rehearsal.active ? 'warm' : ''}`}/>{online ? '真实本机输出' : rehearsal.active ? '离线试播 · 不进入直播' : '本地预监'}</span><span className="mono">{orientation === 'portrait' ? '1080 × 1920' : '1920 × 1080'}</span></div>
      </section>
      <aside className="panel readiness">
        <div className="panel-top"><div className="panel-heading"><Icon name="compass"/><span>开播清单</span></div><span className={`state-badge ${online ? 'good' : ''}`}>{phaseLabels[phase]}</span></div>
        {!configured && !online ? <div className="first-step"><span className="mono overline">FIRST TIME / 初次使用</span><h2>{rehearsal.completed ? '试播完成' : '先试播，再接入'}</h2><p>{rehearsal.completed ? '如果听到测试音，也看见字幕和口型，就可以配置自己的直播间。' : '不用账号、密钥或 OBS。先看看本机的画面、字幕和口型。'}</p><button type="button" className="button subtle" onClick={() => navigate('guide')}>设置直播间 <Icon name="next" size={15}/></button></div> :
          <div className="checks">{snapshot?.checks.map(row => <button key={row.label} className="check-row" onClick={() => navigate(row.page)}><i className={`indicator ${row.blocking ? 'warm' : ''}`}/><span><b>{row.label}</b><small>{row.detail}</small></span><em>{row.status}</em></button>)}</div>}
        {snapshot?.session.detail && <p className={`check-note ${['blocked','interrupted'].includes(phase) ? 'warning-text' : ''}`} role="status">{snapshot.session.detail}</p>}
        {online && <div className="handoff"><div><span>真实弹幕</span><small>{snapshot.session.lastComment ? `${new Date(snapshot.session.lastComment).toLocaleTimeString('zh-CN')} · 已收到` : '本次尚未收到'}</small></div>
          <label className="handoff-check"><input type="checkbox" checked={snapshot.session.confirmed} onChange={event => void run('confirm_platform', {value: event.target.checked})}/>我已在直播伴侣确认开播</label><button className="button small" onClick={() => navigate('stage')}>查看 OBS 设置 <Icon name="next" size={15}/></button></div>}
      </aside>
    </div>
    {online && <section className="panel command-line"><div><h2>人工接管</h2><p>{snapshot.session.paused ? '自动新回复已暂停；可继续人工播报。' : '暂停会清理待播队列；不会操作直播平台。'}</p></div>
      <button className="button" onClick={() => void run('pause', {paused: !snapshot.session.paused})}><Icon name={snapshot.session.paused ? 'play' : 'pause'}/>{snapshot.session.paused ? '恢复自动互动' : '暂停自动互动'}</button>
      <form onSubmit={event => { event.preventDefault(); if (spoken.trim()) void run('speak', {text: spoken}, '已提交人工播报').then(result => result && setSpoken('')); }}>
        <input aria-label="人工播报内容" placeholder="输入一句要播报的话" maxLength={500} value={spoken} onChange={event => setSpoken(event.target.value)}/><button className="button" disabled={!spoken.trim()}>播报</button>
      </form>
    </section>}
    <Log snapshot={snapshot}/>
  </>;
}
