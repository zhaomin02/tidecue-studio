import { Cable, Check, Copy, FolderOpen, Monitor, ShieldCheck, Smartphone, Sparkles, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { effective, proxyLabels, size } from './logic';
import type { Frame, Network, ProxyRule, SceneSettings, SecretEdits, SecretField, Snapshot } from './types';
import { Scene } from './scene';

export function Chip({ tone = 'soft', children }: { tone?: 'soft' | 'good' | 'warn'; children: ReactNode }) {
  return <span className={`chip ${tone}`}><i/>{children}</span>;
}

export function Preview({ frame, stage, busy, avatars }: { frame: Frame; stage: boolean; busy: boolean; avatars?: boolean }) {
  const [width, height] = size(frame.scene.orientation);
  return <section className="panel preview-panel" aria-label="舞台监看">
    <div className="panel-heading"><div className="panel-label"><Monitor size={16}/><span>舞台监看</span></div><span className="mono panel-aside">PROGRAM <b>01</b></span></div>
    <div className={`preview-window ${frame.scene.orientation}`}>
      <span className="grid-mark top">┌</span><span className="grid-mark right">┐</span>
      <div className="monitor-scene"><Scene frame={frame} avatarSource={avatars ? 'desktop' : undefined}/></div>
      <span className="grid-mark bottom">└</span><span className="grid-mark corner">┘</span>
      <span className="preview-side">信号监看 &nbsp;／&nbsp; LOCAL SIGNAL</span>
    </div>
    <footer className="panel-foot"><span><i className={stage || busy ? 'signal good' : 'signal'}/>{stage ? '本机 OBS 舞台' : busy ? '本机试听中' : '本地预监'}</span><span className="mono">{width} × {height}</span></footer>
  </section>;
}

export function SourceCard({ snapshot, onCopy }: { snapshot?: Snapshot; onCopy: () => void }) {
  const orientation = snapshot?.frame.scene.orientation ?? 'portrait';
  const [width, height] = size(orientation);
  return <div className="source-card">
    <div className="row between"><div className="panel-label"><Cable size={16}/> OBS 浏览器来源</div><span className="mono muted">{width} × {height}</span></div>
    <div className="source-address"><input readOnly aria-label="OBS 来源地址" value={snapshot?.stage_url ?? ''} placeholder="准备本机舞台后生成地址" onFocus={event => event.target.select()}/><button className="icon-button" disabled={!snapshot?.stage_url} aria-label="复制 OBS 地址" onClick={onCopy}><Copy size={16}/></button></div>
    <p className="hint">在 OBS 添加「浏览器」来源，保持画面尺寸一致。直播伴侣选 OBS 虚拟摄像头；声音另外采集潮汐使用的 Windows 输出设备。</p>
  </div>;
}

export function StagePanel({ draft, change, snapshot }: { draft: SceneSettings; change: (scene: SceneSettings) => void; snapshot?: Snapshot }) {
  return <section className="panel settings-panel">
    <div className="panel-label"><Monitor size={17}/> 画面与来源</div>
    <div className="field"><span>舞台比例</span><div className="segment" role="group" aria-label="舞台比例">
      <button type="button" aria-pressed={draft.orientation === 'portrait'} onClick={() => change({ ...draft, orientation: 'portrait' })}><Smartphone size={15}/> 竖屏</button>
      <button type="button" aria-pressed={draft.orientation === 'landscape'} onClick={() => change({ ...draft, orientation: 'landscape' })}><Monitor size={15}/> 横屏</button>
    </div></div>
    <label className="field"><span>节目标题</span><input maxLength={32} value={draft.title} onChange={event => change({ ...draft, title: event.target.value })}/></label>
    <label className="field"><span>舞台氛围</span><select value={draft.atmosphere} onChange={event => change({ ...draft, atmosphere: event.target.value as SceneSettings['atmosphere'] })}><option value="moon">月汐 · 月紫</option><option value="aurora">极光 · 深蓝</option><option value="ink">墨夜 · 低饱和</option></select></label>
    <label className="toggle"><input type="checkbox" checked={draft.subtitles} onChange={event => change({ ...draft, subtitles: event.target.checked })}/>显示跟随播放的字幕</label>
    <label className="field"><span>本机端口</span><input type="number" min={1024} max={65535} value={draft.port || ''} onChange={event => change({ ...draft, port: Number(event.target.value) })}/><small>仅监听 127.0.0.1。端口冲突时不会自动换端口或关闭其他程序。</small></label>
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
  return <section className="panel settings-panel avatar-panel" aria-label="本机角色库">
    <div className="row between avatar-heading"><div className="panel-label"><Sparkles size={17}/> 角色</div><span className="mono panel-aside">LOCAL CAST</span></div>
    <div className="avatar-list" aria-label="角色选择">
      {choices.map(({ id, name }) => <div key={id ?? 'builtin'} className={`avatar-option${selected === id ? ' chosen' : ''}`}>
        <button className="avatar-choice" type="button" aria-pressed={selected === id} disabled={!canSelect || !!id && !catalog?.core_ready} onClick={() => select(id)}>
          <span className="avatar-indicator" aria-hidden="true">{selected === id && <Check size={12}/>}</span>
          <span className="avatar-name"><b>{name}</b><small>{id ? '本机 Live2D' : '内置 · 离线可用'}</small></span>
          {saved === id && <Chip tone="good">已保存</Chip>}
        </button>
        {id && <button className="icon-button avatar-remove" type="button" aria-label={`移除 ${name}`} title={id === selected || id === saved ? '先切换到其他角色并保存' : '从潮汐角色库移除'} disabled={!canManage || id === saved || id === selected} onClick={() => remove(id, name)}><Trash2 size={15}/></button>}
      </div>)}
    </div>
    {missing && <p className="hint bracket">找不到已选择的角色。可重新导入，或切回月汐鳐再保存。</p>}
    <div className="row avatar-actions"><button className="button subtle compact" type="button" disabled={!canManage} onClick={() => chooseFile('model')}><FolderOpen size={15}/>导入 Live2D</button>
      {catalog?.core_ready ? <span className="hint avatar-ready"><Check size={14}/> Core 已载入</span> : <button className="button subtle compact" type="button" disabled={!canManage} onClick={() => chooseFile('core')}>载入本地 Core</button>}
    </div>
    <p className="hint">选择 <code>.model3.json</code> 入口文件并保留旁边的 <code>.moc3</code> 和 PNG 贴图。选角色会立即预监，保存后用于下次准备 OBS 舞台。</p>
    {!catalog?.core_ready && <details className="avatar-help"><summary>如何准备 Live2D 运行组件？</summary><p className="hint">首次使用需载入兼容的 Live2D 官方 Web Core。已有旧版可选择原 <code>live2dcubismcore.js</code>；其他用户可查看项目使用说明。应用不会联网下载组件或模型。</p></details>}
    {snapshot?.stage_url && <p className="hint bracket">需停止当前本机舞台才能导入或移除。当前 OBS 画面保持原角色。</p>}
  </section>;
}

export type SecretProps = { edits: SecretEdits; saved: SecretField[]; edit: (field: SecretField, value: string | null | undefined) => void };

export function SecretInput({ field, label, edits, saved, edit }: SecretProps & { field: SecretField; label: string }) {
  const removed = edits[field] === null;
  const exists = saved.includes(field);
  return <div className="field"><label htmlFor={field}>{label}</label>
    <div className="input-row"><input id={field} type="password" autoComplete="off" maxLength={1024} spellCheck={false} value={edits[field] ?? ''}
      placeholder={removed ? '保存后移除' : exists ? '已保存 · 留空不变' : '仅保存到 Windows 凭据库'}
      onChange={event => edit(field, event.target.value || undefined)}/>
      {exists && <button className="button subtle compact" type="button" onClick={() => edit(field, removed ? undefined : null)}>{removed ? '撤销移除' : '移除'}</button>}</div>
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
  return <div className="page-stack"><div className="panel network-intro"><ShieldCheck size={20}/><div><strong>模型代理只影响模型请求</strong><p>潮汐只读取 Windows 代理，不修改系统、VPN、证书或其他应用的设置。使用 VPN 隧道时，「不加应用代理」也不会绕过 Windows 路由。</p></div></div>
    <div className="network-grid">{definitions.map(([key, title, detail, field]) => {
      const rule = network[key];
      const active = key === 'default' ? network.default : effective(network, key);
      return <section className="panel settings-panel" key={key}>
        <div className="panel-label">{title}</div><span className="network-active"><Check size={14}/>所选规则：{proxyLabels[active.mode]}</span>
        <p className="hint">{detail}</p>
        <label className="field"><span>连接方式</span><select value={rule?.mode ?? 'inherit'} onChange={event => {
          const mode = event.target.value as ProxyRule['mode'] | 'inherit';
          if (key === 'default' && mode === 'inherit') return;
          change({ ...network, [key]: mode === 'inherit' ? null : nextRule(mode, rule) });
        }}>
          {key !== 'default' && <option value="inherit">继承默认规则</option>}{Object.entries(proxyLabels).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </select></label>
        {rule?.mode === 'manual' && <><label className="field"><span>本机代理地址</span><input spellCheck={false} maxLength={160} value={rule.address} onChange={event => change({ ...network, [key]: { ...rule, address: event.target.value } })} placeholder="http://127.0.0.1:7890"/><small>也可以填 socks5://127.0.0.1:端口</small></label>
          <label className="field"><span>代理用户名（选填）</span><input maxLength={128} autoComplete="off" value={rule.username} onChange={event => change({ ...network, [key]: { ...rule, username: event.target.value } })}/></label>
          {!!rule.username && <SecretInput label="代理密码（选填）" field={field} {...secrets}/>}</>}
      </section>;
    })}</div>
    <p className="hint bracket">单档测试使用当前编辑值；模拟联调和人工播报使用已保存的规则。代理故障不会改走直连，OBS 的本机舞台不使用这里的设置。</p>
  </div>;
}
