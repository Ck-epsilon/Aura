(function () {
  'use strict';

  // Run only in the official loopback Host document. Folio's local React
  // launcher paints the same controls through WindowChrome.jsx.
  var host = window.location.hostname;
  if (host === 'tauri.localhost' || host === 'tauri' || window.location.port === '1420') return;
  if (window.top !== window) return;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') return;

  var cssText = __FOLIO_CHROME_CSS__;
  var LABELS = {
    minimize: '最小化窗口',
    maximize: '最大化窗口',
    restore: '还原窗口',
    close: '关闭窗口'
  };
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var iconPaths = {
    minimize: ['M3 8.5h10'],
    maximize: ['M3.5 3.5h9v9h-9z'],
    restore: ['M5.5 5.5h7v7h-7z', 'M3.5 10.5v-7h7'],
    close: ['M3.5 3.5l9 9', 'M12.5 3.5l-9 9']
  };

  function controlIcon(name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < iconPaths[name].length; i++) {
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', iconPaths[name][i]);
      svg.appendChild(path);
    }
    return svg;
  }

  function internals() {
    var api = window.__TAURI_INTERNALS__;
    return api && typeof api.invoke === 'function' ? api : null;
  }

  function windowInvoke(command, args) {
    var api = internals();
    if (!api) return Promise.reject(new Error('window controls unavailable'));
    var label = api.metadata && api.metadata.currentWindow && api.metadata.currentWindow.label;
    var payload = { label: label || 'main' };
    if (args) for (var key in args) if (Object.prototype.hasOwnProperty.call(args, key)) payload[key] = args[key];
    return api.invoke('plugin:window|' + command, payload);
  }

  function installReservations() {
    var headers = document.querySelectorAll('header');
    var hasTopHeader = false;
    for (var i = 0; i < headers.length; i++) {
      var header = headers[i];
      var r = header.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.top <= 1 && r.bottom <= 80 && r.left >= 0 && r.right <= window.innerWidth + 1) {
        hasTopHeader = true;
        header.setAttribute('data-folio-window-reserve', 'gutter');
        // Tauri's native drag handler ignores buttons, links and inputs below
        // this attribute, so official header actions remain clickable while
        // blank title areas move and double-click-maximize the window.
        header.setAttribute('data-tauri-drag-region', 'deep');
      }
    }
    document.documentElement.toggleAttribute('data-folio-window-no-header', !hasTopHeader);

    // A pane such as the official right sidebar has its own top-right action
    // group. Move that small group, not the whole pane or its contents.
    var controls = document.querySelectorAll('button, a, [role="button"]');
    var corner = [];
    for (var j = 0; j < controls.length; j++) {
      var control = controls[j];
      if (control.closest && control.closest('.folio-shell-chrome')) continue;
      var b = control.getBoundingClientRect();
      if (b.width > 0 && b.height > 0 && b.top < 38 && b.bottom > 0
          && b.right > window.innerWidth - 140 && b.left < window.innerWidth) {
        corner.push({ element: control, right: b.right });
      }
    }
    corner.sort(function (a, b) { return b.right - a.right; });
    if (corner.length === 0) return;
    var anchor = corner[0].element;
    var group = anchor.parentElement;
    if (group && group !== document.body && group !== document.documentElement) {
      var style = window.getComputedStyle(group);
      var rect = group.getBoundingClientRect();
      if (style.display.indexOf('flex') !== -1 && rect.height <= 44 && rect.width <= 260
          && rect.right <= window.innerWidth + 1 && rect.left >= window.innerWidth - 300
          && !group.hasAttribute('data-folio-window-reserve')) {
        group.setAttribute('data-folio-window-reserve', 'trail');
        return;
      }
    }
    // A lone floating action: move the button itself.
    if (!anchor.hasAttribute('data-folio-window-reserve')) {
      anchor.setAttribute('data-folio-window-reserve', 'trail');
    }
  }

  function mount() {
    if (!document.body || document.getElementById('folio-shell-window-chrome')) return;
    var style = document.createElement('style');
    style.id = 'folio-shell-window-chrome-style';
    style.textContent = cssText;
    (document.head || document.documentElement).appendChild(style);

    var bar = document.createElement('div');
    bar.id = 'folio-shell-window-chrome';
    bar.className = 'folio-shell-chrome';
    bar.setAttribute('data-folio-window-chrome', '');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '窗口控制');

    var buttons = {};
    var maximized = false;

    function paint(isMaximized) {
      maximized = Boolean(isMaximized);
      var button = buttons.maximize;
      var name = maximized ? 'restore' : 'maximize';
      button.replaceChildren(controlIcon(name));
      button.setAttribute('data-folio-window-maximized', maximized ? 'true' : 'false');
      button.setAttribute('aria-label', LABELS[name]);
      button.setAttribute('title', LABELS[name]);
    }

    function addButton(action, className) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'folio-shell-control ' + className;
      button.setAttribute('data-folio-window-action', action);
      var label = action === 'toggleMaximize' ? LABELS.maximize : action === 'minimize' ? LABELS.minimize : LABELS.close;
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
      button.appendChild(controlIcon(action === 'toggleMaximize' ? 'maximize' : action));
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        var command = action === 'toggleMaximize' ? 'toggle_maximize' : action;
        windowInvoke(command).then(function () {
          if (action === 'toggleMaximize') window.setTimeout(readMaximized, 40);
        }).catch(function () {});
      });
      bar.appendChild(button);
      return button;
    }

    buttons.minimize = addButton('minimize', 'folio-shell-minimize');
    buttons.maximize = addButton('toggleMaximize', 'folio-shell-maximize');
    buttons.close = addButton('close', 'folio-shell-close');
    var dragFallback = document.createElement('div');
    dragFallback.id = 'folio-shell-drag-fallback';
    dragFallback.className = 'folio-shell-drag-fallback';
    dragFallback.setAttribute('data-tauri-drag-region', 'deep');
    dragFallback.setAttribute('aria-hidden', 'true');
    bar.appendChild(dragFallback);
    document.body.appendChild(bar);
    paint(false);

    function readMaximized() {
      windowInvoke('is_maximized').then(paint).catch(function () {});
    }

    var pending = 0;
    function scheduleReservations() {
      if (pending) return;
      pending = window.setTimeout(function () {
        pending = 0;
        installReservations();
      }, 120);
    }

    window.addEventListener('resize', function () {
      scheduleReservations();
      readMaximized();
    });
    if (typeof MutationObserver === 'function') {
      new MutationObserver(scheduleReservations).observe(document.body, { childList: true, subtree: true });
    }
    installReservations();
    window.setTimeout(installReservations, 0);
    readMaximized();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
