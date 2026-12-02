import { Cable, Check, Copy, Headphones, Monitor, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import type { ReactNode } from 'react';
import { effective, proxyLabels, size } from './logic';
import type { Action, Frame, Network, ProxyRule, SceneSettings, SecretEdits, SecretField, Settings, Snapshot } from './types';
import { Scene } from './scene';

export function Chip({ tone = 'soft', children }: { tone?: 'soft' | 'good' | 'warn'; children: ReactNode }) {
  return <span className={`chip ${tone}`}><i/>{children}</span>;
}

export function Preview({ frame, stage, busy }: { frame: Frame; stage: boolean; busy: boolean }) {
  const [width, height] = size(frame.scene.orientation);
  return <section className="panel preview-panel" aria-label="舞台监看">
    <div className="panel-heading"><div className="panel-label"><Monitor size={16}/><span>舞台监看</span></div><span className="mono panel-aside">PROGRAM <b>01</b></span></div>
    <div className={`preview-window ${frame.scene.orientation}`}>
      <span className="grid-mark top">┌</span><span className="grid-mark right">┐</span>
      <div className="monitor-scene"><Scene frame={frame}/></div>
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

type SecretProps = { edits: SecretEdits; saved: SecretField[]; edit: (field: SecretField, value: string | null | undefined) => void };

function SecretInput({ field, label, edits, saved, edit }: SecretProps & { field: SecretField; label: string }) {
  const removed = edits[field] === null;
  const exists = saved.includes(field);
  return <div className="field"><label htmlFor={field}>{label}</label>
    <div className="input-row"><input id={field} type="password" autoComplete="off" maxLength={1024} spellCheck={false} value={edits[field] ?? ''}
      placeholder={removed ? '保存后移除' : exists ? '已保存 · 留空不变' : '仅保存到 Windows 凭据库'}
      onChange={event => edit(field, event.target.value || undefined)}/>
      {exists && <button className="button subtle compact" type="button" onClick={() => edit(field, removed ? undefined : null)}>{removed ? '撤销移除' : '移除'}</button>}</div>
  </div>;
}

type ModelProps = SecretProps & {
  draft: Settings; change: (next: Settings) => void; snapshot?: Snapshot; devices: string[];
  refresh: () => void; test: (action: Action, text?: string) => void; disabled: boolean;
  simulation: string; setSimulation: (value: string) => void;
};

export function ModelsPanel({ draft, change, snapshot, devices, refresh, test, disabled, simulation, setSimulation, ...secrets }: ModelProps) {
  return <div className="page-stack">
    <div className="split-panel">
      <section className="panel settings-panel">
        <div className="row between"><div className="panel-label">语言 · DeepSeek</div><span className="mono micro">01 / LLM</span></div>
        <p className="hint">固定使用 DeepSeek 官方 API。代理选择在「模型网络」。</p>
        <SecretInput field="language_key" label="DeepSeek API Key" {...secrets}/>
        <label className="field"><span>语言模型</span><select value={draft.language_model} onChange={event => change({ ...draft, language_model: event.target.value })}><option value="deepseek-v4-flash">DeepSeek V4 Flash</option><option value="deepseek-v4-pro">DeepSeek V4 Pro</option></select></label>
        <label className="field"><span>主播人设</span><textarea rows={3} maxLength={1000} value={draft.persona} onChange={event => change({ ...draft, persona: event.target.value })}/></label>
        <div className="test-line"><button className="button subtle" disabled={disabled || !snapshot?.secrets.includes('language_key')} onClick={() => test('language_test')}>测试语言模型</button><small>{snapshot?.language_check || '收到有效文本才算通过'}</small></div>
      </section>
      <section className="panel settings-panel">
        <div className="row between"><div className="panel-label">语音 · Fish Audio</div><span className="mono micro">02 / TTS</span></div>
        <p className="hint">使用自己的 API Key 和有权使用的音色；不会自动下载音色。</p>
        <SecretInput field="voice_key" label="Fish Audio API Key" {...secrets}/>
        <label className="field"><span>音色 ID</span><input maxLength={128} spellCheck={false} value={draft.voice_id} onChange={event => change({ ...draft, voice_id: event.target.value.trim() })} placeholder="已获授权的音色 ID"/></label>
        <label className="field"><span>语音模型</span><select value={draft.voice_model} onChange={event => change({ ...draft, voice_model: event.target.value })}><option value="s2.1-pro">S2.1 Pro</option><option value="s2.1-pro-free">S2.1 Pro Free</option></select></label>
        <div className="field"><label htmlFor="device"><Headphones size={14}/> Windows 播放设备</label><div className="input-row">
          <select id="device" value={draft.output_device} onChange={event => change({ ...draft, output_device: event.target.value })}><option value="">Windows 默认设备</option>
            {draft.output_device && !devices.includes(draft.output_device) && <option value={draft.output_device}>{draft.output_device}（未列出）</option>}
            {devices.map(device => <option key={device} value={device}>{device}</option>)}</select><button className="icon-button" onClick={refresh} aria-label="刷新设备"><RefreshCw size={15}/></button></div></div>
        <div className="test-line"><button className="button subtle" disabled={disabled || !!snapshot?.stage_url || !snapshot?.secrets.includes('voice_key') || !snapshot?.settings.voice_id} onClick={() => test('voice_test')}>测试语音模型</button><small>{snapshot?.voice_check || '生成并播放声音才算通过'}</small></div>
      </section>
    </div>
    <section className="panel settings-panel">
      <div className="row between"><div className="panel-label">互动联调</div><Chip tone="warn">模拟输入</Chip></div>
      <p className="hint">模拟一句弹幕，依次请求语言和声音。只在未输出 OBS 舞台时可测，不会标记真实弹幕。</p>
      <div className="input-row"><input aria-label="模拟弹幕文字" maxLength={280} value={simulation} onChange={event => setSimulation(event.target.value)} placeholder="例如：晚安，海上能看到月亮吗？"/>
        <button className="button subtle" onClick={() => test('pipeline_test', simulation)} disabled={disabled || !simulation.trim() || !!snapshot?.stage_url || !!snapshot?.paused}>运行联调</button></div>
      {snapshot?.language_sample && <output className="sample"><span className="mono micro">模型的实际回复</span><br/>{snapshot.language_sample}</output>}
    </section>
  </div>;
}

function nextRule(mode: ProxyRule['mode'], prior: ProxyRule | null): ProxyRule {
  return mode === 'manual' ? prior?.mode === 'manual' ? prior : { mode: 'manual', address: '', username: '' } : { mode };
}

export function NetworkPanel({ network, change, ...secrets }: SecretProps & { network: Network; change: (network: Network) => void }) {
  const definitions = [
    ['default', '模型默认规则', '一次设置，供语言和语音共用。', 'default_proxy'],
    ['language', '语言模型规则', '仅作用于 DeepSeek。', 'language_proxy'],
    ['voice', '语音模型规则', '仅作用于 Fish Audio。', 'voice_proxy'],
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
    <p className="hint bracket">保存后用于下一次模型请求。测试成功以实际回复或播放为准；指定代理故障时不会改走直连。OBS 的本机舞台不使用这里的代理规则。</p>
  </div>;
}
