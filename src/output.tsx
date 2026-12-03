import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Scene } from './scene';
import type { Frame } from './types';
import './output.css';

function Output() {
  const [frame, setFrame] = useState<Frame>();
  useEffect(() => {
    let timer = 0;
    let stopped = false;
    let request: AbortController | undefined;
    async function refresh() {
      request = new AbortController();
      const deadline = window.setTimeout(() => request?.abort(), 1800);
      try {
        const response = await fetch('./frame', { cache: 'no-store', signal: request.signal });
        if (!response.ok) throw new Error('舞台不可用');
        const frame = await response.json() as Frame;
        if (!stopped) setFrame(frame);
      } catch {
        if (!stopped) setFrame(undefined);
      } finally {
        window.clearTimeout(deadline);
        if (!stopped) timer = window.setTimeout(refresh, 65);
      }
    }
    void refresh();
    return () => { stopped = true; request?.abort(); window.clearTimeout(timer); };
  }, []);
  return frame ? <Scene frame={frame} program avatarSource="program"/> : <div className="standby">TIDECUE STUDIO <small>等待本机舞台</small></div>;
}

createRoot(document.getElementById('stage')!).render(<Output/>);
