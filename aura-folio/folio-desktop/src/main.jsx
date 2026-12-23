import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import UpdateApp from './UpdateApp';
import WindowChrome from './WindowChrome';
import './window-chrome.css';
import './launcher.css';

const updating = new URLSearchParams(window.location.search).get('surface') === 'update';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {updating ? <UpdateApp /> : <><WindowChrome /><App /></>}
  </StrictMode>,
);
