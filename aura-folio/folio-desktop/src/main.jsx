import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import UpdateApp from './UpdateApp';
import DafeiyuApp from './dafeiyu/DafeiyuApp';
import WindowChrome from './WindowChrome';
import './window-chrome.css';
import './launcher.css';

const updating = new URLSearchParams(window.location.search).get('surface') === 'update';
const dafeiyu = new URLSearchParams(window.location.search).get('surface') === 'dafeiyu';

if (dafeiyu) {
  document.documentElement.dataset.surface = 'dafeiyu';
  document.title = '大肥鱼';
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {updating ? <UpdateApp /> : dafeiyu ? <DafeiyuApp /> : <><WindowChrome /><App /></>}
  </StrictMode>,
);
