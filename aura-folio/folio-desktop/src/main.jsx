import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import WindowChrome from './WindowChrome';
import './window-chrome.css';
import './folio.css';
import { applyDocumentTheme, prefersDark, readThemePreference, resolveTheme } from './theme';

// Paint the saved appearance before React mounts. The rendered `data-theme`
// is always concrete (light or dark); "system" stays the saved preference.
let initialPreference = 'system';
try {
  initialPreference = readThemePreference(window.localStorage);
} catch {
  // Storage is optional; fall through to the operating-system appearance.
}
applyDocumentTheme(resolveTheme(initialPreference, prefersDark()));

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <WindowChrome />
    <App />
  </StrictMode>,
);
