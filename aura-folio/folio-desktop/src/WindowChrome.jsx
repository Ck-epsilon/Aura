import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { runWindowAction, windowControlLabel } from './windowActions.js';

// A transparent drag rail at the top edge replaces the operating-system title
// bar. The app paints all the way to the edge; only the three custom controls
// are visible. Tauri's drag-region handler ignores the buttons themselves.
export default function WindowChrome() {
  const available = isTauri();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!available) return undefined;
    const windowHandle = getCurrentWindow();
    let active = true;
    let unlisten;
    const readMaximized = async () => {
      try {
        const next = await windowHandle.isMaximized();
        if (active) setMaximized(next);
      } catch {
        // A closing window can reject this read; keep the last known icon.
      }
    };
    void readMaximized();
    windowHandle.onResized(() => { void readMaximized(); })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [available]);

  if (!available) return null;
  const windowHandle = getCurrentWindow();
  const activate = (action) => {
    runWindowAction(windowHandle, action).catch(() => {});
  };

  return (
    <div className="window-chrome" data-window-chrome data-tauri-drag-region="deep">
      <div className="window-controls" role="group" aria-label="窗口控制">
        <button
          type="button"
          className="window-control"
          data-window-action="minimize"
          aria-label={windowControlLabel('minimize')}
          title={windowControlLabel('minimize')}
          onClick={() => activate('minimize')}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5h10" /></svg>
        </button>
        <button
          type="button"
          className="window-control"
          data-window-action="toggleMaximize"
          data-window-maximized={maximized ? 'true' : 'false'}
          aria-label={windowControlLabel('toggleMaximize', maximized)}
          title={windowControlLabel('toggleMaximize', maximized)}
          onClick={() => activate('toggleMaximize')}
        >
          {maximized ? (
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M5.5 5.5h7v7h-7zM3.5 10.5v-7h7" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5h9v9h-9z" /></svg>
          )}
        </button>
        <button
          type="button"
          className="window-control window-control-close"
          data-window-action="close"
          aria-label={windowControlLabel('close')}
          title={windowControlLabel('close')}
          onClick={() => activate('close')}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
        </button>
      </div>
    </div>
  );
}
