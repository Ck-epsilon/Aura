import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import WindowChrome from './WindowChrome';
import './window-chrome.css';
import './launcher.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <WindowChrome />
    <App />
  </StrictMode>,
);
