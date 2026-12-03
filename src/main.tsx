import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

function Workbench() {
  useLayoutEffect(() => { document.title = '潮汐直播台 · TideCue Studio'; }, []);
  return <App/>;
}

createRoot(document.getElementById('root')!).render(<Workbench/>);
