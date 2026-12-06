import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { App, initialTheme } from './App';
import './styles.css';

// 首次绘制前就套用保存的配色，避免先亮后暗
document.documentElement.dataset.theme = initialTheme();

function Workbench() {
  useLayoutEffect(() => { document.title = '潮汐直播台 · TideCue Studio'; }, []);
  return <App/>;
}

createRoot(document.getElementById('root')!).render(<Workbench/>);
