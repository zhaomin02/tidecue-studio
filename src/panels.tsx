import { ArrowRight, Cable, Check, Copy, FolderOpen, Monitor, ShieldCheck, Smartphone, Sparkles, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { effective, proxyLabels, size } from './logic';
import type { Frame, Network, Orientation, ProxyRule, SceneSettings, SecretEdits, SecretField, Snapshot } from './types';
import { Scene } from './scene';

const atmospheres = { moon: '月汐 · 月紫', aurora: '极光 · 深蓝', ink: '墨夜 · 低饱和' } as const;
const orientations: Record<Orientation, string> = { portrait: '竖屏 1080 × 1920', landscape: '横屏 1920 × 1080' };

export function Tag({ tone = 'off', children }: { tone?: 'off' | 'good' | 'warn' | 'danger'; children: ReactNode }) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

export function Preview({ frame, footer, avatarName = '月汐鳐', avatars, goStage }: {
  frame: Frame; footer?: ReactNode; avatarName?: string; avatars?: boolean; goStage: () => void;
}) {
  const { scene, subtitle } = frame;
  const [width, height] = size(scene.orientation);
  const title = scene.title.trim() || '未命名节目';
  const caption = subtitle && scene.subtitles ? `，字幕：${subtitle}` : '';
  return <section className="panel monitor" aria-labelledby="monitor-title">
    <header className="panel-head"><h2 className="panel-title" id="monitor-title"><Monitor className="i"/>舞台监看</h2><span className="readout mono">{width} × {height}</span></header>
    <div className="scope">
      {/* 预览框对读屏软件是一张图：用文字说明画面内容，而不是让人去读缩略图里的小字 */}
      <div className="stage-wrap"><div className={`frame ${scene.orientation}`} role="img" aria-label={`舞台画面预览：${title}，角色${avatarName}，${orientations[scene.orientation]}${caption}`}>
        <Scene frame={frame} avatarSource={avatars ? 'desktop' : undefined}/></div></div>
      <div className="scope-side"><dl className="scope-meta">
        <div><dt>角色</dt><dd>{avatarName}</dd></div>
        <div><dt>氛围</dt><dd>{atmospheres[scene.atmosphere]}</dd></div>
        <div><dt>字幕</dt><dd>{scene.subtitles ? '开' : '关'}</dd></div>
      </dl>
        <button className="scope-link" type="button" onClick={goStage}>调整画面<ArrowRight className="i i-sm"/></button></div>
    </div>
    <footer className="panel-foot">{footer ?? <><span className="signal"><i aria-hidden="true"/><span>本地预监</span></span><span className="readout mono">{width} × {height}</span></>}</footer>
  </section>;
}

export function SourceCard({ snapshot, onCopy, variant = 'chain' }: { snapshot?: Snapshot; onCopy: () => void; variant?: 'chain' | 'stage' }) {
  const orientation = snapshot?.frame.scene.orientation ?? 'portrait';
  const [width, height] = size(orientation);
  return <div className="source">
    {variant === 'chain'
      ? <div className="source-head"><b>OBS 浏览器来源</b><span className="readout mono">{width} × {height}</span></div>
      : <h2 className="panel-title" id="source-title"><Cable className="i"/>OBS 浏览器来源</h2>}
    <div className="source-row"><input className="input mono" readOnly aria-label="OBS 来源地址" value={snapshot?.stage_url ?? ''} placeholder="准备本机舞台后生成地址" onFocus={event => event.target.select()}/><button className="btn btn-icon" type="button" disabled={!snapshot?.stage_url} aria-label="复制 OBS 地址" onClick={onCopy}><Copy className="i"/></button></div>
    <p className="hint">在 OBS 添加「浏览器」来源，保持画面尺寸一致。直播伴侣选 OBS 虚拟摄像头；声音另外采集潮汐使用的 Windows 输出设备。</p>
  </div>;
}

export function StagePanel({ draft, change, snapshot }: { draft: SceneSettings; change: (scene: SceneSettings) => void; snapshot?: Snapshot }) {
  return <section className="panel card" aria-labelledby="scene-title">
    <h2 className="panel-title" id="scene-title"><Monitor className="i"/>画面与来源</h2>
    <div className="field"><span className="field-label">舞台比例</span><div className="seg" role="group" aria-label="舞台比例">
      <button type="button" aria-pressed={draft.orientation === 'portrait'} onClick={() => change({ ...draft, orientation: 'portrait' })}><Smartphone className="i i-sm"/>竖屏</button>
      <button type="button" aria-pressed={draft.orientation === 'landscape'} onClick={() => change({ ...draft, orientation: 'landscape' })}><Monitor className="i i-sm"/>横屏</button>
    </div></div>
    <label className="field"><span className="field-label">节目标题</span><input className="input" maxLength={32} value={draft.title} onChange={event => change({ ...draft, title: event.target.value })}/></label>
    <label className="field"><span className="field-label">舞台氛围</span><span className="select-wrap"><select className="select" value={draft.atmosphere} onChange={event => change({ ...draft, atmosphere: event.target.value as SceneSettings['atmosphere'] })}>
      {Object.entries(atmospheres).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></span></label>
    <label className="switch"><input type="checkbox" checked={draft.subtitles} onChange={event => change({ ...draft, subtitles: event.target.checked })}/>显示跟随播放的字幕</label>
    <label className="field"><span className="field-label">本机端口</span><span className="input-unit"><input className="input mono" type="number" min={1024} max={65535} value={draft.port || ''} onChange={event => change({ ...draft, port: Number(event.target.value) })}/>
      <small className="hint">仅监听 127.0.0.1。端口冲突时不会自动换端口或关闭其他程序。</small></span></label>
    {snapshot?.stage_url && <p className="hint bracket">此处是舞台草稿。保存后，下次准备本机舞台才应用。</p>}
  </section>;
}

type AvatarPanelProps = {
  snapshot?: Snapshot; selected?: string; select: (id?: string) => void;
  canSelect: boolean; canManage: boolean; chooseFile: (kind: 'core' | 'model') => void;
  remove: (id: string, name: string) => void;
};

export function AvatarPanel({ snapshot, selected, select, canSelect, canManage, chooseFile, remove }: AvatarPanelProps) {
  const catalog = snapshot?.avatars;
  const saved = snapshot?.settings.scene.avatar;
  const choices = [{ id: undefined, name: '月汐鳐' }, ...(catalog?.characters ?? [])];
  const missing = selected && !catalog?.characters.some(character => character.id === selected);
  return <section className="panel card" aria-labelledby="cast-title">
    <h2 className="panel-title" id="cast-title"><Sparkles className="i"/>角色</h2>
    <div className="options" role="group" aria-label="角色选择">
      {choices.map(({ id, name }) => {
        const current = selected === id;
        // 正在预监或已保存的角色不能直接移除：先切到别的角色并保存
        const locked = !canManage || id === saved || current;
        return <div key={id ?? 'builtin'} className={`option${current ? ' is-selected' : ''}`}>
          <button className="option-pick" type="button" aria-pressed={current} disabled={!canSelect || !!id && !catalog?.core_ready} onClick={() => select(id)}>
            <span className="radio" aria-hidden="true">{current && <Check className="i i-sm"/>}</span>
            <span className="option-body"><b>{name}</b><small>{id ? '本机 Live2D' : '内置 · 离线可用'}</small></span>
          </button>
          {saved === id && <Tag tone="good">已保存</Tag>}
          {id && <button className="btn btn-icon btn-sm" type="button" aria-label={`移除 ${name}`} title={id === selected || id === saved ? '先切换到其他角色并保存' : '从潮汐角色库移除'} disabled={locked} onClick={() => remove(id, name)}><Trash2 className="i i-sm"/></button>}
        </div>;
      })}
    </div>
    {missing && <p className="hint bracket">找不到已选择的角色。可重新导入，或切回月汐鳐再保存。</p>}
    <div className="row"><button className="btn btn-secondary btn-sm" type="button" disabled={!canManage} onClick={() => chooseFile('model')}><FolderOpen className="i i-sm"/>导入 Live2D</button>
      {catalog?.core_ready ? <span className="ready"><Check className="i i-sm"/>Core 已载入</span> : <button className="btn btn-secondary btn-sm" type="button" disabled={!canManage} onClick={() => chooseFile('core')}>载入本地 Core</button>}
    </div>
    <p className="hint">选择 <code>.model3.json</code> 入口文件并保留旁边的 <code>.moc3</code> 和 PNG 贴图。选角色会立即预监，保存后用于下次准备 OBS 舞台。</p>
    {!catalog?.core_ready && <details className="avatar-help"><summary>如何准备 Live2D 运行组件？</summary><p className="hint">首次使用需载入兼容的 Live2D 官方 Web Core。已有旧版可选择原 <code>live2dcubismcore.js</code>；其他用户可查看项目使用说明。应用不会联网下载组件或模型。</p></details>}
    {snapshot?.stage_url && <p className="hint bracket">需停止当前本机舞台才能导入或移除。当前 OBS 画面保持原角色。</p>}
  </section>;
}

export type SecretProps = { edits: SecretEdits; saved: SecretField[]; edit: (field: SecretField, value: string | null | undefined) => void };

export function SecretInput({ field, label, edits, saved, edit, disabled }: SecretProps & { field: SecretField; label: string; disabled?: boolean }) {
  const removed = edits[field] === null;
  const exists = saved.includes(field);
  return <div className="field"><label className="field-label" htmlFor={field}>{label}</label>
    <div className="inline"><input className="input" id={field} type="password" autoComplete="off" maxLength={1024} spellCheck={false} value={edits[field] ?? ''} disabled={disabled}
      placeholder={removed ? '保存后移除' : exists ? '已保存 · 留空不变' : '仅保存到 Windows 凭据库'}
      onChange={event => edit(field, event.target.value || undefined)}/>
      {exists && <button className="btn btn-secondary" type="button" disabled={disabled} onClick={() => edit(field, removed ? undefined : null)}>{removed ? '撤销移除' : '移除'}</button>}</div>
  </div>;
}

function nextRule(mode: ProxyRule['mode'], prior: ProxyRule | null): ProxyRule {
  return mode === 'manual' ? prior?.mode === 'manual' ? prior : { mode: 'manual', address: '', username: '' } : { mode };
}

export function NetworkPanel({ network, change, ...secrets }: SecretProps & { network: Network; change: (network: Network) => void }) {
  const definitions = [
    ['default', '模型默认规则', '一次设置，供语言和语音共用。', 'default_proxy'],
    ['language', '语言模型规则', '所有语言协议共用此规则。本机 HTTP 服务须选择「不加应用代理」。', 'language_proxy'],
    ['voice', '语音模型规则', '适用于所有语音供应方。', 'voice_proxy'],
  ] as const;
  return <>
    <section className="panel card banner"><span className="banner-icon"><ShieldCheck className="i"/></span><div><h2 className="panel-title">模型代理只影响模型请求</h2>
      <p className="hint">潮汐只读取 Windows 代理，不修改系统、VPN、证书或其他应用的设置。使用 VPN 隧道时，「不加应用代理」也不会绕过 Windows 路由。</p></div></section>
    <div className="triple">{definitions.map(([key, title, detail, field]) => {
      const rule = network[key];
      const active = key === 'default' ? network.default : effective(network, key);
      return <section className="panel card" key={key}>
        <h2 className="panel-title">{title}</h2>
        <span className="effective"><Check className="i i-sm"/>所选规则：{proxyLabels[active.mode]}</span>
        <p className="hint">{detail}</p>
        <label className="field"><span className="field-label">连接方式</span><span className="select-wrap"><select className="select" value={rule?.mode ?? 'inherit'} onChange={event => {
          const mode = event.target.value as ProxyRule['mode'] | 'inherit';
          if (key === 'default' && mode === 'inherit') return;
          change({ ...network, [key]: mode === 'inherit' ? null : nextRule(mode, rule) });
        }}>
          {key !== 'default' && <option value="inherit">继承默认规则</option>}{Object.entries(proxyLabels).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </select></span></label>
        {rule?.mode === 'manual' && <><label className="field"><span className="field-label">本机代理地址</span><input className="input" spellCheck={false} maxLength={160} value={rule.address} onChange={event => change({ ...network, [key]: { ...rule, address: event.target.value } })} placeholder="http://127.0.0.1:7890"/><small className="hint">也可以填 socks5://127.0.0.1:端口</small></label>
          <label className="field"><span className="field-label">代理用户名（选填）</span><input className="input" maxLength={128} autoComplete="off" value={rule.username} onChange={event => change({ ...network, [key]: { ...rule, username: event.target.value } })}/></label>
          {!!rule.username && <SecretInput label="代理密码（选填）" field={field} {...secrets}/>}</>}
      </section>;
    })}</div>
    <p className="hint bracket">单档测试使用当前编辑值；模拟联调和人工播报使用已保存的规则。代理故障不会改走直连，OBS 的本机舞台不使用这里的设置。</p>
  </>;
}
