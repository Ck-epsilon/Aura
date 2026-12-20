// The frameless window keeps the familiar desktop controls, but they are now
// rendered by Folio. Keep the action-to-Tauri mapping in one testable place.
export const WINDOW_ACTION_METHODS = Object.freeze({
  minimize: 'minimize',
  toggleMaximize: 'toggleMaximize',
  close: 'close',
});

export function runWindowAction(windowHandle, action) {
  const method = WINDOW_ACTION_METHODS[action];
  if (!method) return Promise.reject(new Error(`Unknown window action: ${action}`));
  return windowHandle[method]();
}

export function windowControlLabel(action, maximized = false) {
  if (action === 'minimize') return '最小化窗口';
  if (action === 'close') return '关闭窗口';
  if (action === 'toggleMaximize') return maximized ? '还原窗口' : '最大化窗口';
  throw new Error(`Unknown window action: ${action}`);
}
