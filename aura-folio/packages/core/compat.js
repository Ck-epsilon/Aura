/**
 * Browser compatibility shims for the APIs DSH 0.4 uses before a plugin bundle
 * can run. The Host injects this text into <head>; keep it as plain ES5 so an
 * old Chromium can parse it before any modern client module executes.
 */
export const AURA_FOLIO_BROWSER_COMPAT = String.raw`
(function () {
  'use strict';
  function define(target, name, value) {
    if (typeof target[name] === 'function') return;
    try {
      Object.defineProperty(target, name, { configurable: true, writable: true, value: value });
    } catch (_) {
      try { target[name] = value; } catch (_) {}
    }
  }
  function memoryStorage() {
    var data = Object.create(null);
    return {
      get length() { return Object.keys(data).length; },
      key: function (index) {
        var keys = Object.keys(data);
        return index >= 0 && index < keys.length ? keys[index] : null;
      },
      getItem: function (key) {
        key = String(key);
        return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
      },
      setItem: function (key, value) { data[String(key)] = String(value); },
      removeItem: function (key) { delete data[String(key)]; },
      clear: function () { data = Object.create(null); }
    };
  }
  function storageWorks(storage) {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return false;
    try {
      var probe = '__auraf_storage_probe__';
      storage.setItem(probe, '1');
      if (storage.getItem(probe) !== '1') return false;
      storage.removeItem(probe);
      return true;
    } catch (_) {
      return false;
    }
  }
  (function () {
    var current = null;
    try { current = globalThis.localStorage; } catch (_) {}
    if (storageWorks(current)) return;
    var fallback = null;
    try { fallback = globalThis.sessionStorage; } catch (_) {}
    if (!storageWorks(fallback)) fallback = memoryStorage();
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        enumerable: true,
        get: function () { return fallback; },
      });
    } catch (_) {
      try { globalThis.localStorage = fallback; } catch (_) {}
    }
  })();
  if (typeof Promise !== 'undefined') {
    define(Promise, 'withResolvers', function () {
      var resolve, reject;
      var promise = new this(function (res, rej) { resolve = res; reject = rej; });
      return { promise: promise, resolve: resolve, reject: reject };
    });
  }
  function abortReason(signal) {
    if (signal.reason !== undefined) return signal.reason;
    if (typeof DOMException === 'function') return new DOMException('signal is aborted without reason', 'AbortError');
    var error = new Error('signal is aborted without reason');
    error.name = 'AbortError';
    return error;
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortController !== 'undefined') {
    define(AbortSignal.prototype, 'throwIfAborted', function () {
      if (this.aborted) throw abortReason(this);
    });
    define(AbortSignal, 'any', function (signals) {
      var items = Array.from(signals);
      var controller = new AbortController();
      var list = [];
      for (var i = 0; i < items.length; i++) {
        var signal = items[i];
        if (!signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') {
          throw new TypeError('AbortSignal.any requires AbortSignal instances');
        }
        if (signal.aborted) {
          controller.abort(abortReason(signal));
          return controller.signal;
        }
        list.push(signal);
      }
      var onAbort = function () {
        for (var j = 0; j < list.length; j++) list[j].removeEventListener('abort', onAbort);
        controller.abort(abortReason(this));
      };
      for (var k = 0; k < list.length; k++) list[k].addEventListener('abort', onAbort);
      return controller.signal;
    });
    define(AbortSignal, 'timeout', function (milliseconds) {
      var ms = Number(milliseconds);
      if (!isFinite(ms)) throw new TypeError('AbortSignal.timeout requires a finite number');
      if (ms < 0) throw new RangeError('AbortSignal.timeout requires a non-negative number');
      var controller = new AbortController();
      setTimeout(function () {
        var error = typeof DOMException === 'function'
          ? new DOMException('The operation timed out.', 'TimeoutError')
          : new Error('The operation timed out.');
        if (typeof DOMException !== 'function') error.name = 'TimeoutError';
        controller.abort(error);
      }, ms);
      return controller.signal;
    });
  }
  define(Array.prototype, 'toReversed', function () {
    return Array.prototype.slice.call(this).reverse();
  });
  define(Array.prototype, 'toSorted', function (compareFn) {
    if (compareFn !== undefined && typeof compareFn !== 'function') {
      throw new TypeError('The comparison function must be either a function or undefined');
    }
    return Array.prototype.slice.call(this).sort(compareFn);
  });
  if (typeof URL !== 'undefined') {
    define(URL, 'canParse', function (input, base) {
      try { new URL(input, base); return true; } catch (_) { return false; }
    });
  }
  function isWellFormed(value) {
    var text = String(value);
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        if (i + 1 >= text.length) return false;
        var next = text.charCodeAt(i + 1);
        if (next < 0xdc00 || next > 0xdfff) return false;
        i++;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return false;
      }
    }
    return true;
  }
  define(String.prototype, 'isWellFormed', function () { return isWellFormed(this); });
  define(String.prototype, 'toWellFormed', function () {
    var text = String(this);
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        if (i + 1 < text.length) {
          var next = text.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            out += text.charAt(i) + text.charAt(i + 1);
            i++;
            continue;
          }
        }
        out += '\ufffd';
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        out += '\ufffd';
      } else {
        out += text.charAt(i);
      }
    }
    return out;
  });
  if (typeof Crypto !== 'undefined' && typeof crypto !== 'undefined' &&
      typeof crypto.getRandomValues === 'function') {
    define(Crypto.prototype, 'randomUUID', function () {
      var bytes = new Uint8Array(16);
      this.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = '';
      for (var i = 0; i < bytes.length; i++) hex += (bytes[i] + 0x100).toString(16).slice(1);
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' +
        hex.slice(16, 20) + '-' + hex.slice(20);
    });
  }
})();
`
