import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { bridge, DEFAULT_STAGE, type Orientation, type StagePanel } from './bridge';

export type Rehearsal = { active: boolean; caption: string; mouth: number; completed: boolean };
const QUIET: Rehearsal = {active: false, caption: '', mouth: 0, completed: false};

export function useRehearsal() {
  const [state, setState] = useState<Rehearsal>(QUIET);
  const current = useRef<{ cancel: () => void } | null>(null);

  useEffect(() => () => current.current?.cancel(), []);

  async function start() {
    current.current?.cancel();
    const context = new AudioContext();
    await context.resume();
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    oscillator.type = 'sine';
    oscillator.connect(envelope).connect(analyser).connect(context.destination);
    const phrase = ['你好，欢迎来到潮汐直播台。', '这是一段本地测试音。', '字幕与口型已在预览中联动。'];
    const begins = context.currentTime + .06;
    const sample = new Float32Array(256);
    envelope.gain.value = 0;
    [330, 415, 494, 392, 330, 440, 523, 440, 349, 392, 330, 262].forEach((note, index) => {
      const moment = begins + index * .34;
      oscillator.frequency.setValueAtTime(note, moment);
      envelope.gain.setValueAtTime(0, moment);
      envelope.gain.linearRampToValueAtTime(.09, moment + .045);
      envelope.gain.linearRampToValueAtTime(.012, moment + .25);
      envelope.gain.linearRampToValueAtTime(0, moment + .29);
    });
    let frame = 0;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (context.state !== 'closed') void context.close();
    };
    const tick = () => {
      if (cancelled) return;
      const time = context.currentTime - begins;
      if (time >= 4.1) {
        stop();
        setState({active: false, caption: '试播完成 · 你听到了测试音吗？', mouth: 0, completed: true});
        return;
      }
      analyser.getFloatTimeDomainData(sample);
      const signal = Math.sqrt(sample.reduce((total, value) => total + value * value, 0) / sample.length);
      setState({active: true, caption: phrase[Math.min(2, Math.max(0, Math.floor(time / 1.38)))], mouth: Math.min(1, signal * 16), completed: false});
      frame = requestAnimationFrame(tick);
    };
    current.current = {cancel: stop};
    oscillator.start(begins);
    oscillator.stop(begins + 4.1);
    tick();
  }

  return {state, start, stop: () => { current.current?.cancel(); setState(QUIET); }};
}

export function Dimensions({orientation, set}: {orientation: Orientation; set: (orientation: Orientation) => void}) {
  return <div className="segmented" aria-label="画面方向">
    <button type="button" aria-pressed={orientation === 'landscape'} onClick={() => set('landscape')}>横屏</button>
    <button type="button" aria-pressed={orientation === 'portrait'} onClick={() => set('portrait')}>竖屏</button>
  </div>;
}

export function Scene({orientation, settings, caption, mouth, output, onChange}: {
  orientation: Orientation; settings?: StagePanel; caption?: string; mouth?: number; output?: string; onChange?: (panel: StagePanel) => void;
}) {
  const view = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; horizontal: number; vertical: number; x: number; y: number; target: 'model' | 'caption' } | null>(null);
  const initial = DEFAULT_STAGE[orientation];
  const panel = settings ?? initial;
  const [background, setBackground] = useState('');
  useEffect(() => {
    let current = true;
    setBackground('');
    if (panel.background.includes('stage-backgrounds/')) {
      void bridge<string>('background_read', {asset: panel.background}).then(value => current && setBackground(value), () => undefined);
    }
    return () => { current = false; };
  }, [panel.background]);
  const [width, height] = orientation === 'landscape' ? [1920, 1080] : [1080, 1920];
  const startDrag = (event: PointerEvent, target: 'model' | 'caption') => {
    if (!onChange || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {id: event.pointerId, horizontal: event.clientX, vertical: event.clientY, x: panel[target].x,
      y: target === 'model' ? panel.model.y : panel.caption.bottom, target};
  };
  const move = (event: PointerEvent) => {
    const current = drag.current;
    const dimension = view.current?.getBoundingClientRect();
    if (!current || !dimension || current.id !== event.pointerId || !onChange) return;
    const changeX = Math.round((event.clientX - current.horizontal) * width / dimension.width);
    const changeY = Math.round((event.clientY - current.vertical) * height / dimension.height);
    const x = Math.min(4000, Math.max(-2000, current.x + changeX));
    if (current.target === 'model') onChange({...panel, model: {...panel.model, x, y: Math.min(4000, Math.max(-2000, current.y + changeY))}});
    else onChange({...panel, caption: {...panel.caption, x, bottom: Math.min(2400, Math.max(-1000, current.y - changeY))}});
  };
  const stopDrag = () => { drag.current = null; };
  const safeOutput = output && /^http:\/\/127\.0\.0\.1:\d+\/Live2D\/$/.test(output);
  return <div className={`scene-well ${orientation}`}>
    <div ref={view} className={`scene ${orientation} ${onChange ? 'is-editing' : ''}`} style={background ? {backgroundImage: `url(${background})`} : undefined}>
      {safeOutput ? <iframe title="真实本地舞台输出" src={`${output}stage-${orientation}.html`} sandbox="allow-scripts allow-same-origin"/> : <>
        <span className="scene-tag"><span className="glint"/> {panel.header.title || '本地预监'}</span>
        <div className="scene-orbit" aria-hidden="true"/>
        <div className="actor" style={{left: `${50 + (panel.model.x - initial.model.x) / width * 100}%`, top:`${53 + (panel.model.y - initial.model.y) / height * 100}%`, transform: `translate(-50%,-50%) scale(${panel.model.scale / initial.model.scale})`}}
          onPointerDown={event => startDrag(event, 'model')} onPointerMove={move} onPointerUp={stopDrag} onPointerCancel={stopDrag}>
          <img src="/assets/ray.svg" alt="原创试播角色，潮汐鳐" draggable="false"/>
          <i className="actor-mouth" style={{transform:`scaleY(${.34 + (mouth ?? 0) * 2.8})`}}/>
        </div>
        {caption && <div className="scene-caption" style={{bottom: `${panel.caption.bottom / height * 100}%`, left: `${panel.caption.x / width * 100}%`, width: `${panel.caption.width / width * 100}%`, color: panel.caption.color, backgroundColor: `${panel.caption.background}${Math.round(panel.caption.opacity * 255).toString(16).padStart(2,'0')}`, fontSize: `clamp(12px, ${panel.caption.font_size / width * 100}cqw, 50px)`}}
          onPointerDown={event => startDrag(event, 'caption')} onPointerMove={move} onPointerUp={stopDrag} onPointerCancel={stopDrag}>{caption}</div>}
      </>}
    </div>
  </div>;
}
