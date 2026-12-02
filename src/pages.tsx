import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { bridge, DEFAULT_STAGE, message, projectLink, readValue, type Effect, type ImportPreview, type NativeFile, type Orientation, type Snapshot, type Stage, type StagePanel } from './bridge';
import { AccordionFields, Field, FieldList, groups, labelOf, type FieldsProps } from './fields';
import { Icon } from './icons';
import { Dimensions, Scene } from './scene';
import { type Ask } from './workbench';

export function Heading({index, title, subtitle, action}: {index: string; title: string; subtitle: string; action?: ReactNode}) {
  return <div className="page-intro"><div><div className="eyebrow"><i/> CONTROL ROOM <b>{index}</b></div><h1>{title}<span>.</span></h1><p>{subtitle}</p></div>{action && <div className="intro-actions">{action}</div>}</div>;
}

export function Guide({preview, choose, commit, next, ready, dirty}: {preview: ImportPreview | null; choose: () => void; commit: (keys: boolean) => void; next: (page: 'voice' | 'stage' | 'connect' | 'desk') => void; ready: boolean; dirty: boolean}) {
  const [keyConsent, setKeyConsent] = useState(false);
  useEffect(() => setKeyConsent(false), [preview?.token]);
  return <><Heading index="00" title="首次设置" subtitle="选一条路径，设置会在你明确保存后保留。"/>
    <div className="split-cards">
      <section className="panel pad guide-card"><span className="eyebrow">01 / 重新布置</span><h2>全新开始</h2><p>从人设与声音开始，不需要先准备直播账号。之后再设置舞台和弹幕来源。</p><button className="button primary" onClick={() => next('voice')}>配置人设与声音 <Icon name="next"/></button></section>
      <section className="panel pad guide-card"><span className="eyebrow">02 / 迁移工作区</span><h2>导入旧项目</h2><p>选择旧项目的配置 JSON，预览可迁移内容。不会修改旧项目，Cookie 默认跳过。</p><button className="button" onClick={choose}><Icon name="file"/>选择旧配置…</button></section>
    </div>
    {preview && <section className="panel pad"><h2>预览导入</h2><div className="key-stats"><span>{preview.migratable.length} 组可迁移</span><span>{preview.secretCount} 处凭据已排除</span><span>{preview.hasStage ? '有舞台设置' : '无自定义舞台设置'}</span></div>
      {preview.retired.length > 0 && <p>已退役：{preview.retired.join('、')}</p>}
      {preview.resetPaths.length > 0 && <p>旧数据库、日志与缓存不复制；相关写入改用新工作区。</p>}
      {preview.missing.length > 0 && <details className="simple-details"><summary>{preview.missing.length} 个路径需重新选择</summary><ul>{preview.missing.map((entry, index) => <li key={`${entry}-${index}`}>{entry}</li>)}</ul></details>}
      {preview.importableKeys.length > 0 && <label className="consent"><input type="checkbox" checked={keyConsent} onChange={event => setKeyConsent(event.target.checked)}/>同时将模型与 Fish 的已知 Key 迁入本机 Windows 凭据库</label>}
      {dirty && <p className="warning-text">导入会替换现有本机草稿；请先保存或明确放弃。</p>}
      <button className="button primary" onClick={() => commit(keyConsent)}>确认导入</button>
    </section>}
    <section className="panel pad"><div className="row-between"><h2>下一步</h2>{ready && <button className="button" onClick={() => next('desk')}>返回工作台</button>}</div><div className="steps">
      {([{page:'voice', title:'人设与声音', hint:'模型、密钥和试听'}, {page:'stage', title:'布置舞台', hint:'横屏、竖屏和 OBS 来源'}, {page:'connect', title:'平台接入', hint:'外部弹幕工具与依赖'}] as const).map((step, index) => <button key={step.page} className="step" onClick={() => next(step.page)}><b>0{index + 1}</b><span>{step.title}<small>{step.hint}</small></span><Icon name="next"/></button>)}
    </div></section>
  </>;
}

export function Voice({forms, save, run, ask, command}: {forms: FieldsProps; save: ReactNode; run: Effect; ask: Ask; command: string}) {
  const {draft, snapshot} = forms;
  const chat = readValue(draft, ['chat_type']);
  const profile = readValue(draft, ['model_profile']);
  const audio = readValue(draft, ['audio_synthesis_type']);
  const test = snapshot.session.test;
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (test.kind !== 'voice' || test.phase !== 'success') { setPreview(''); return; }
    void bridge<{mime: string; bytes: string}>('test_audio').then(value => value && setPreview(`data:${value.mime};base64,${value.bytes}`), problem => setError(message(problem)));
  }, [test.kind, test.phase, test.revision]);
  const request = (kind: 'model' | 'voice') => ask('确认真实联网测试？', '使用上次保存的设置，不会加入直播输出。供应商可能收取费用。', () => void run('online_test', {kind, confirmed: true}), '同意并测试');

  return <><Heading index="02" title="人设与声音" subtitle="先选档案，再填写连接。每套模型保留各自的凭据。" action={save}/>
    <div className="split-cards">
      <section className="panel pad"><div className="section-label"><Icon name="chat"/><h2>模型</h2></div>
        <Field {...forms} path={['chat_type']}/>
        {chat === 'chatgpt' && <><Field {...forms} path={['model_profile']}/>
          {profile === 'deepseek' ? <FieldList {...forms} paths={[["deepseek","api"],["deepseek","model"],["deepseek","api_key"]]}/> : <FieldList {...forms} paths={[["openai","api"],["chatgpt","model"],["openai","api_key"]]}/>}
          <button className="button" disabled={test.phase === 'testing' || !!command || snapshot.session.phase === 'local_ready'} onClick={() => request('model')}>测试已保存模型</button></>}
        {typeof chat === 'string' && !['none','reread','chatgpt'].includes(chat) && <Field {...forms} path={[chat]}/>}
      </section>
      <section className="panel pad"><div className="section-label"><Icon name="mic"/><h2>声音</h2></div><Field {...forms} path={['audio_synthesis_type']}/>
        {typeof audio === 'string' && audio !== 'none' && <Field {...forms} path={[audio]}/>}
        {['fish_audio','edge-tts'].includes(String(audio)) && <button className="button" disabled={test.phase === 'testing' || !!command || snapshot.session.phase === 'local_ready'} onClick={() => request('voice')}><Icon name="sound"/>试听已保存声音</button>}
        {preview && <audio className="audio-preview" controls src={preview}/>} {error && <p className="warning-text">{error}</p>}
      </section>
    </div>
    {['model','voice'].includes(test.kind ?? '') && test.phase !== 'idle' && <div className={`notice ${test.phase === 'failed' ? 'error' : ''}`} role="status"><b>{test.kind === 'model' ? '模型' : '试听'} · {test.phase === 'success' ? '通过' : test.phase === 'testing' ? '等待中' : '失败'}</b> {test.detail} {test.revision !== snapshot.revision && '（旧配置结果）'}</div>}
    <section className="panel pad"><h2>主播人设</h2><Field {...forms} path={['chatgpt', 'preset']}/><AccordionFields {...forms} names={['before_prompt','after_prompt','reply_template','chatgpt','play_audio','audio_random_speed']}/></section>
  </>;
}

type Source = {url: string; width: number; height: number; active: boolean};

export function StageEditor({stage, orientation, setOrientation, edit, save, snapshot, runNative, feedback}: {
  stage: Stage; orientation: Orientation; setOrientation: (orientation: Orientation) => void; edit: (panel: StagePanel) => void; save: ReactNode;
  snapshot: Snapshot; runNative: <Result>(kind: string, orientation?: Orientation) => Promise<Result | undefined>; feedback: (message: string, error?: boolean) => void;
}) {
  const panel = stage[orientation];
  const [source, setSource] = useState<Source | null>(null);
  const active = snapshot.session.liveUrl;
  const configuredPort = readValue(snapshot.config, ['live2d','port']);
  useEffect(() => {
    let mounted = true;
    void bridge<Source>('source', {orientation}).then(result => mounted && setSource(result), () => mounted && setSource(null));
    return () => { mounted = false; };
  }, [orientation, active, configuredPort]);
  const copy = async () => {
    if (!source) return;
    try { await navigator.clipboard.writeText(source.url); feedback('已复制 OBS 来源地址'); }
    catch { feedback('剪贴板不可用，请手动选择地址复制', true); }
  };
  const number = (label: string, value: number, minimum: number, maximum: number, step: number, change: (value: number) => void) => <label className="field"><span>{label}</span><input type="number" min={minimum} max={maximum} step={step} value={value} onChange={event => Number.isFinite(event.target.valueAsNumber) && change(Math.min(maximum, Math.max(minimum, event.target.valueAsNumber)))}/></label>;
  return <><Heading index="03" title="舞台编辑" subtitle="拖动角色和字幕定位。草稿预览不会写到正在播出的画面。" action={save}/>
    <div className="stage-grid"><section className="panel monitor"><div className="panel-top"><div className="panel-heading"><Icon name="screen"/>布局草稿</div><Dimensions orientation={orientation} set={setOrientation}/></div><Scene orientation={orientation} settings={panel} caption="潮汐直播台 · 字幕预览" onChange={edit}/><div className="monitor-foot"><span>拖动角色或字幕</span><span>草稿 · 不进入直播</span></div></section>
      <section className="panel pad editor-controls"><h2>布局与显示</h2><label className="field"><span>舞台标题</span><input value={panel.header.title} maxLength={20} onChange={event => edit({...panel, header:{...panel.header, title:event.target.value}})}/></label>
        <label className="consent"><input type="checkbox" checked={panel.header.show_usage} onChange={event => edit({...panel, header:{...panel.header, show_usage:event.target.checked}})}/>在直播画面显示返回的 Token 用量</label>
        <div className="fields editor-fields">
          {number('角色横坐标', panel.model.x, -2000, 4000, 1, value => edit({...panel, model:{...panel.model, x:value}}))}
          {number('角色纵坐标', panel.model.y, -2000, 4000, 1, value => edit({...panel, model:{...panel.model, y:value}}))}
          {number('角色缩放', panel.model.scale, .2, 3, .05, value => edit({...panel, model:{...panel.model, scale:value}}))}
          {number('字幕横坐标', panel.caption.x, -2000, 4000, 1, value => edit({...panel, caption:{...panel.caption, x:value}}))}
          {number('字幕底距', panel.caption.bottom, -1000, 2400, 1, value => edit({...panel, caption:{...panel.caption, bottom:value}}))}
          {number('字幕宽度', panel.caption.width, 150, 3000, 1, value => edit({...panel, caption:{...panel.caption, width:value}}))}
          {number('字幕字号', panel.caption.font_size, 12, 150, 1, value => edit({...panel, caption:{...panel.caption, font_size:value}}))}
          {number('字幕背景透明度', panel.caption.opacity, 0, 1, .05, value => edit({...panel, caption:{...panel.caption, opacity:value}}))}
          <label className="field"><span>文字色</span><input type="color" value={panel.caption.color} onChange={event => edit({...panel, caption:{...panel.caption, color:event.target.value}})}/></label>
          <label className="field"><span>字幕背景色</span><input type="color" value={panel.caption.background} onChange={event => edit({...panel, caption:{...panel.caption, background:event.target.value}})}/></label>
        </div>
        <div className="button-row"><button className="button small" onClick={() => void runNative<{asset: string}>('background').then(result => result && edit({...panel, background: result.asset}))}>导入背景</button><button className="button subtle small" onClick={() => edit(structuredClone(DEFAULT_STAGE[orientation]))}>恢复本方向默认</button></div>
      </section>
    </div>
    <section className="panel pad"><div className="row-between"><div><h2>交给 OBS</h2><p>{source?.active ? '来源已由本机提供。' : '先准备直播，地址才会开始输出。'} 用浏览器来源添加，虚拟摄像机和电脑声音请手动确认。</p></div><span className="state-badge">{source ? `${source.width} × ${source.height}` : '—'}</span></div>
      <div className="input-row"><input aria-label="OBS 来源地址" className="mono" readOnly value={source?.url ?? ''} onFocus={event => event.target.select()}/><button className="button" disabled={!source} onClick={() => void copy()}><Icon name="copy"/>复制地址</button><button className="button" disabled={!source} onClick={() => void runNative('obs', orientation)}>导出场景集合</button></div>
    </section>
  </>;
}

export function Interaction({forms, save, run, ask, runNative}: {forms: FieldsProps; save: ReactNode; run: Effect; ask: Ask; runNative: NativeFile}) {
  const [text, setText] = useState('');
  const session = forms.snapshot.session;
  return <><Heading index="04" title="互动设置" subtitle="管理节目内容、弹幕与自动互动。不把测试消息误当成观众弹幕。" action={save}/>
    <div className="split-cards">
      <section className="panel pad"><h2>节目与互动规则</h2><AccordionFields {...forms} names={groups.interaction}/></section>
      <section className="panel pad feed-panel"><div className="row-between"><h2>本次互动</h2><span className="state-badge">{session.lastComment ? '已收到真实弹幕' : '暂无真实弹幕'}</span></div>
        <div className="feed">{session.feed.length ? session.feed.slice().reverse().map((line, index) => <div className="feed-line" key={`${line.at}-${index}`}><b>{line.speaker || '主播'}</b><small>{line.kind === 'reply' ? '回复' : line.simulated ? '本地测试' : '平台消息'}</small><p>{line.text}</p></div>) : <p>真实平台消息和本机模拟会在这里区分显示。</p>}</div>
        <form className="input-row" onSubmit={event => { event.preventDefault(); if (text.trim()) ask('发送本机模拟弹幕？', '它可能触发真实模型、配音和当前直播声音；不会发到平台聊天框，也不会标记收到真实弹幕。', () => void run('simulate', {text}, '已提交本地测试').then(result => result && setText('')), '发送本机测试'); }}>
          <input aria-label="测试弹幕" maxLength={500} value={text} onChange={event => setText(event.target.value)} placeholder="模拟一条弹幕"/><button disabled={!text.trim() || session.phase !== 'local_ready' || session.paused} className="button">测试</button>
        </form>
      </section>
    </div><CopyDesk runNative={runNative} run={run} ask={ask} snapshot={forms.snapshot}/></>;
}

function CopyDesk({runNative, run, ask, snapshot}: {runNative: NativeFile; run: Effect; ask: Ask; snapshot: Snapshot}) {
  const [copy, setCopy] = useState('');
  const ready = snapshot.session.phase === 'local_ready';
  const preview = snapshot.session.test;
  const voice = readValue(snapshot.config, ['audio_synthesis_type']);
  return <section className="panel pad"><h2>文案编辑</h2><p>打开本地 UTF-8 文案或另存副本。用于定时播报的文件路径在上面的文案规则中设置。</p><label className="field"><span>文案内容</span><textarea rows={4} value={copy} onChange={event => setCopy(event.target.value)}/></label><div className="button-row">
    <button className="button" onClick={() => void runNative<{text:string}>('open_copy').then(result => result && setCopy(result.text))}>打开文案</button>
    <button className="button" disabled={!copy.trim()} onClick={() => void runNative('save_copy', undefined, copy)}>另存为文本</button>
    <button className="button" disabled={ready || !copy.trim() || copy.length > 1800 || !['edge-tts','fish_audio'].includes(String(voice)) || preview.phase === 'testing'} onClick={() => ask('联网合成文案？', '使用已保存的 Fish 或 Edge 声音，不进入实时输出；可能计费。', () => void run('copy_render', {text:copy, confirmed:true}), '开始合成')}>用已保存音色合成</button>
    {preview.kind === 'copy' && preview.phase === 'success' && <button className="button" onClick={() => void runNative('save_copy_audio')}>导出合成 WAV</button>}
    {ready && <><button className="button" onClick={() => void run('copy_pause', {paused:true}, '已提交暂停文案播放')}>暂停文案播放</button><button className="button" onClick={() => void run('copy_pause', {paused:false}, '已提交恢复文案播放')}>恢复文案播放</button></>}
  </div>{preview.kind === 'copy' && <p className="check-note" role="status">{preview.detail}</p>}</section>;
}

function SerialDesk({run, ask, live}: {run: Effect; ask: Ask; live: boolean}) {
  const [ports, setPorts] = useState<string[]>([]);
  const [port, setPort] = useState('');
  const [opened, setOpened] = useState('');
  const [baud, setBaud] = useState(115200);
  const [format, setFormat] = useState('ascii');
  const [text, setText] = useState('');
  const scan = () => void run<{ports:string[]; active:string}>('serial_list').then(result => { if (result) {setPorts(result.ports); setOpened(result.active); setPort(result.active || result.ports[0] || '');} });
  return <section className="panel pad"><h2>串口测试</h2><p>{live ? '请先停止本地主播，以免测试和运行中的外设争用。' : opened ? `已打开 ${opened}；测试完成后先关闭再开播。` : '只打开你选择的本机串口。发送前会再次确认。'}</p>
    <div className="fields"><label className="field"><span>设备</span><select value={port} onChange={event => setPort(event.target.value)}>{!ports.length && <option value="">未检测</option>}{ports.map(item => <option key={item}>{item}</option>)}</select></label>
    <label className="field"><span>波特率</span><select value={baud} onChange={event => setBaud(Number(event.target.value))}>{[9600,19200,38400,57600,115200].map(item => <option key={item}>{item}</option>)}</select></label></div>
    <div className="button-row"><button className="button" onClick={scan}>刷新串口</button><button className="button" disabled={!port || live || !!opened} onClick={() => void run<{active:string}>('serial_open', {port, baud}).then(result => result && setOpened(result.active))}>打开</button><button className="button" disabled={!opened} onClick={() => void run<{active:string}>('serial_close').then(result => result && setOpened(result.active))}>关闭</button></div>
    {opened && <div className="fields"><label className="field"><span>数据格式</span><select value={format} onChange={event => setFormat(event.target.value)}><option value="ascii">ASCII</option><option value="hex">Hex</option></select></label><label className="field"><span>发送内容</span><input maxLength={4096} value={text} onChange={event => setText(event.target.value)}/></label><button className="button" disabled={!text} onClick={() => ask(`向 ${opened} 发送数据？`, '它会实际写入连接的设备。请确认内容和设备。', () => void run('serial_send', {text, format}, '串口数据已写入'), '发送')}>发送测试数据</button></div>}
  </section>;
}

export function Connect({forms, save, run, ask, runNative}: {forms: FieldsProps; save: ReactNode; run: Effect; ask: Ask; runNative: <Result>(kind: string, orientation?: Orientation) => Promise<Result | undefined>}) {
  const [search, setSearch] = useState('');
  const advanced = groups.advanced.filter(name => !search || `${name} ${labelOf(name)}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <><Heading index="05" title="接入与高级" subtitle="桌面端管理自有组件，直播发布和外部工具始终由你决定。" action={save}/>
    <div className="split-cards"><section className="panel pad"><h2>弹幕与形象</h2><FieldList {...forms} paths={[["platform"],["room_display_id"],["visual_body"]]}/><AccordionFields {...forms} names={['bilibili','twitch','live2d','web_captions_printer']}/></section>
      <section className="panel pad"><h2>外部组件</h2><p>抖音使用已配置的本机外部弹幕工具。潮汐不会帮你安装证书、改代理、提权或操作直播伴侣。请使用有权限的接入方式，由真人确认发布。</p><div className="button-row"><button className="button" onClick={() => void run('check', {}, '已检查本机依赖')}><Icon name="refresh"/>检查本机</button><button className="button" onClick={() => ask('导入已授权的 Live2D？', '选择可信的旧 Live2D 素材目录。包含的渲染脚本只可用于独立舞台来源，不会获得后台管理权限。', () => void runNative('live2d'), '选择 Live2D 目录')}>导入 Live2D…</button></div>
        <p className="check-note">{forms.snapshot.avatar ? `已导入 ${forms.snapshot.avatar}；本地正式输出用此模型，布局草稿使用示例图。` : '未导入 Live2D：舞台使用原创潮汐鳐。'}</p>
        {forms.snapshot.checks.filter(check => check.page === 'connect').map(check => <p className="check-note" key={check.label}><b>{check.status}</b> {check.detail}</p>)}
      </section></div>
    <section className="panel pad"><div className="row-between"><h2>专家配置</h2><input className="filter-input" aria-label="搜索高级配置" placeholder="搜索高级配置…" value={search} onChange={event => setSearch(event.target.value)}/></div>
      <p>只有选择相关模式时才使用这些配置。第三方依赖未装好时请在「系统」选定受信任的环境。</p><AccordionFields {...forms} names={advanced}/>{!advanced.length && <p>没有匹配的设置。</p>}
    </section><SerialDesk run={run} ask={ask} live={forms.snapshot.session.phase === 'local_ready'}/>
  </>;
}

export function System({snapshot, run, ask, runNative, feedback}: {snapshot: Snapshot; run: Effect; ask: Ask; runNative: <Result>(kind: string, orientation?: Orientation) => Promise<Result | undefined>; feedback: (message: string, error?: boolean) => void}) {
  const [analytics, setAnalytics] = useState<{available: boolean; counters: Record<string, number>; scores?: [string, number][]; gifts?: [string, number][]; words?: [string, number][]} | null>(null);
  const [ranking, setRanking] = useState('integral');
  const open = (link: string) => void projectLink(link).catch(error => feedback(message(error), true));
  return <><Heading index="06" title="系统与版本" subtitle="管理版本、备份与诊断。安装版与免安装版均由你手动更新。"/>
    <div className="split-cards">
      <section className="panel pad"><h2>版本</h2><dl className="kv-list"><div><dt>桌面端</dt><dd>v{snapshot.appVersion}</dd></div><div><dt>核心</dt><dd>{snapshot.coreVersion}</dd></div></dl><p>{snapshot.update.state === 'current' ? '已是当前稳定版' : snapshot.update.state === 'available' ? `有新版 ${snapshot.update.version}。退出托盘后，可运行新版安装程序，或将免安装包解压到新目录。` : snapshot.update.detail || '只在点击检查时访问 GitHub。'}</p>
        <div className="button-row"><button className="button" onClick={() => void run('updates')}><Icon name="refresh"/>检查更新</button><button className="button" onClick={() => open('releases')}>打开 Releases</button></div></section>
      <section className="panel pad"><h2>运行环境</h2><dl className="kv-list"><div><dt>Python 来源</dt><dd>{snapshot.environment.python}</dd></div><div><dt>FFmpeg</dt><dd>{snapshot.environment.ffmpeg ? '已找到' : '未检测到'}</dd></div></dl><p>日常功能使用随包环境；需要扩展时只选你自己维护的 Python 3.11 x64 环境。</p>
        <div className="button-row"><button className="button" onClick={() => ask('信任此本地环境？', '选定的 Python 会实际执行代码。只选择你自行维护、已安装相应依赖的解释器。', () => void runNative('advanced_python'), '选择解释器')}>选扩展环境</button><button className="button subtle" onClick={() => void runNative('reset_python')}>恢复随包环境</button>{!snapshot.environment.ffmpeg && <button className="button subtle" onClick={() => open('ffmpeg')}>FFmpeg 下载</button>}</div></section>
      <section className="panel pad"><h2>备份与诊断</h2><p>备份保留加密凭据，只能在对应 Windows 用户下使用。导出的诊断不包含凭据、日志内容或聊天记录。</p><div className="button-row"><button className="button" onClick={() => void run('backup', {}, '已建立配置备份')}><Icon name="file"/>立即备份</button><button className="button" onClick={() => void runNative('diagnostics')}>导出脱敏诊断</button></div>
        <div className="backup-list">{snapshot.backups.slice(0, 10).map(name => <div key={name}><span className="mono">{name}</span><button className="button small" onClick={() => ask('恢复此快照？', '停止本地主播后才能恢复；当前正常配置会先保存为备份。', () => void run('restore', {name}, '配置已恢复'), '确认恢复')}>恢复</button></div>)}</div>
      </section>
      <section className="panel pad"><h2>本地数据</h2><p>从本机数据库读取计数、榜单和高频词，不发送记录。</p><div className="button-row"><label className="field"><span>榜单口径</span><select value={ranking} onChange={event => setRanking(event.target.value)}><option value="integral">积分榜</option><option value="view_num">观看榜</option><option value="sign_num">签到榜</option><option value="total_price">金额榜</option></select></label><button className="button" onClick={() => void run<NonNullable<typeof analytics>>('analytics', {ranking}).then(result => result && setAnalytics(result))}>读取统计</button></div>
        {analytics && (analytics.available ? <><dl className="kv-list">{Object.entries(analytics.counters).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
          {([{label:'观众榜单', data:analytics.scores}, {label:'礼物统计', data:analytics.gifts}, {label:'弹幕高频词（最近 1000 条）', data:analytics.words}]).filter(section => section.data?.length).map(section => <details className="simple-details" key={section.label}><summary>{section.label}</summary><dl className="kv-list">{section.data?.map(([label, value], index) => <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></details>)}</> : <p>暂无本机数据库。请开启数据记录并运行主播。</p>)}
      </section>
    </div>
  </>;
}
