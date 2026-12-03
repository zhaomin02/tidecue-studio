import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

export type AvatarSource = 'desktop' | 'program';
type WorkerResult = { type: 'ready' } | { type: 'error'; message: string };
type Status = { kind: 'loading' | 'ready' } | { kind: 'error'; message: string };

async function payload(source: AvatarSource, id: string, signal: AbortSignal) {
  if (source === 'desktop') return invoke<ArrayBuffer>('avatar_payload', { id });
  const response = await fetch('./avatar', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('本机舞台的角色资源不可用。');
  return response.arrayBuffer();
}

export function AvatarView({ id, source, mouth }: { id: string; source: AvatarSource; mouth: number }) {
  const host = useRef<HTMLDivElement>(null);
  const worker = useRef<Worker | null>(null);
  const lastMouth = useRef(mouth);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });

  useEffect(() => {
    lastMouth.current = mouth;
    worker.current?.postMessage({ type: 'mouth', value: mouth });
  }, [mouth]);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const controller = new AbortController();
    let renderer: Worker | undefined;
    let observer: ResizeObserver | undefined;
    let timeout = 0;
    function dispose() {
      controller.abort();
      window.clearTimeout(timeout);
      observer?.disconnect();
      renderer?.terminate();
      if (worker.current === renderer) worker.current = null;
    }
    function fail(message: string) {
      if (controller.signal.aborted) return;
      dispose();
      setStatus({ kind: 'error', message });
    }
    function dimensions(element: HTMLElement) {
      const { clientWidth, clientHeight } = element;
      const scale = Math.min(window.devicePixelRatio || 1, 2, 2048 / Math.max(1, clientWidth, clientHeight));
      return { width: Math.max(1, Math.round(clientWidth * scale)), height: Math.max(1, Math.round(clientHeight * scale)) };
    }
    timeout = window.setTimeout(() => fail('角色加载超时。'), 12_000);
    async function start(element: HTMLDivElement) {
      if (!('transferControlToOffscreen' in HTMLCanvasElement.prototype)) {
        fail('当前 WebView 或 OBS 浏览器组件不支持离屏角色画布。');
        return;
      }
      try {
        const bytes = await payload(source, id, controller.signal);
        if (controller.signal.aborted) return;
        if (!(bytes instanceof ArrayBuffer)) { fail('本机角色资源格式无效。'); return; }
        const canvas = document.createElement('canvas');
        const size = dimensions(element);
        canvas.width = size.width;
        canvas.height = size.height;
        element.append(canvas);
        const offscreen = canvas.transferControlToOffscreen();
        renderer = new Worker(new URL('./avatar-worker.ts', import.meta.url));
        worker.current = renderer;
        renderer.onmessage = (event: MessageEvent<WorkerResult>) => {
          if (controller.signal.aborted) return;
          if (event.data.type === 'error') fail(event.data.message);
          else { window.clearTimeout(timeout); setStatus({ kind: 'ready' }); }
        };
        renderer.onerror = () => fail('本机角色渲染进程无法启动。');
        renderer.onmessageerror = () => fail('本机角色渲染数据无法读取。');
        renderer.postMessage({ type: 'start', canvas: offscreen, payload: bytes, ...size, mouth: lastMouth.current }, [offscreen, bytes]);
        observer = new ResizeObserver(() => renderer?.postMessage({ type: 'resize', ...dimensions(element) }));
        observer.observe(element);
      } catch (error) {
        fail(typeof error === 'string' ? error : '无法打开本机角色或角色画布。');
      }
    }
    void start(container);
    return () => { dispose(); container.replaceChildren(); };
  }, [id, source]);

  return <div className="character-avatar" data-avatar-status={status.kind} role={status.kind === 'ready' ? 'img' : undefined} aria-label={status.kind === 'ready' ? '本机 Live2D 角色' : undefined}>
    <div className="character-viewport" ref={host}/>
    {source === 'desktop' && status.kind !== 'ready' && <span className="character-status" role="status">
      {status.kind === 'error' ? `${status.message} 已显示月汐鳐。` : '正在加载本机角色…'}
    </span>}
  </div>;
}
