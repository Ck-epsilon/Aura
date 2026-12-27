'use strict'

/**
 * The phone-remote page must boot on browsers older than DSH 0.4's client
 * baseline. The Host injects these shims at the start of <head>; this test
 * keeps the injection contract and the standalone ES5 script honest without
 * touching Node's own prototypes or a browser profile.
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { pathToFileURL } = require('node:url')

const coreDir = path.join(__dirname, '..', 'packages', 'core')
const compatUrl = pathToFileURL(path.join(coreDir, 'compat.js')).href
const coreUrl = pathToFileURL(path.join(coreDir, 'index.js')).href

function legacyBrowserContext() {
  const context = vm.createContext({ setTimeout, clearTimeout, __HostURL: URL })
  vm.runInContext(`
    delete Promise.withResolvers;
    delete Array.prototype.toSorted;
    delete Array.prototype.toReversed;
    delete String.prototype.isWellFormed;
    delete String.prototype.toWellFormed;
    class DOMException extends Error {
      constructor(message, name) {
        super(message);
        this.name = name || 'Error';
      }
    }
    class AbortSignal {
      constructor() {
        this.aborted = false;
        this.reason = undefined;
        this.listeners = [];
      }
      addEventListener(type, listener) {
        if (type === 'abort') this.listeners.push(listener);
      }
      removeEventListener(type, listener) {
        if (type !== 'abort') return;
        const index = this.listeners.indexOf(listener);
        if (index >= 0) this.listeners.splice(index, 1);
      }
    }
    class AbortController {
      constructor() {
        this.signal = new AbortSignal();
      }
      abort(reason) {
        if (this.signal.aborted) return;
        this.signal.aborted = true;
        this.signal.reason = reason === undefined
          ? new DOMException('This operation was aborted', 'AbortError')
          : reason;
        for (const listener of this.signal.listeners.slice()) {
          listener.call(this.signal, { type: 'abort', target: this.signal });
        }
      }
    }
    class Crypto {
      getRandomValues(bytes) {
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) & 255;
        return bytes;
      }
    }
    class URL {
      constructor(input, base) {
        if (typeof globalThis.__HostURL !== 'function') throw new TypeError('URL unavailable');
        const parsed = new globalThis.__HostURL(String(input), base);
        this.href = parsed.href;
      }
    }
    globalThis.DOMException = DOMException;
    globalThis.AbortSignal = AbortSignal;
    globalThis.AbortController = AbortController;
    globalThis.Crypto = Crypto;
    globalThis.crypto = new Crypto();
    globalThis.URL = URL;
  `, context)
  return context
}

test('core host plugin injects the compatibility script at the head of every page', async () => {
  const { AURA_FOLIO_BROWSER_COMPAT } = await import(compatUrl)
  const { apply } = await import(coreUrl)
  let listener
  const ctx = {
    on(name, callback) {
      assert.equal(name, 'webserver/index-inject')
      listener = callback
      return () => {}
    },
  }
  apply(ctx)
  assert.equal(typeof listener, 'function')
  const table = []
  listener(table, { id: 'owner' })
  assert.equal(table.length, 1)
  assert.equal(table[0].kind, 'script')
  assert.equal(table[0].placement, 'head')
  assert.equal(table[0].text, AURA_FOLIO_BROWSER_COMPAT)
  assert.ok(table[0].text.includes("'withResolvers'"))
  assert.ok(table[0].text.includes('AbortSignal.any'))
  assert.ok(!table[0].text.toLowerCase().includes('</script'))
})

test('compatibility script installs the missing APIs and preserves their behavior', async () => {
  const { AURA_FOLIO_BROWSER_COMPAT } = await import(compatUrl)
  const context = legacyBrowserContext()
  const before = JSON.parse(vm.runInContext(`JSON.stringify({
    promiseWithResolvers: typeof Promise.withResolvers,
    abortSignalAny: typeof AbortSignal.any,
    abortSignalTimeout: typeof AbortSignal.timeout,
    throwIfAborted: typeof AbortSignal.prototype.throwIfAborted,
    toSorted: typeof Array.prototype.toSorted,
    toReversed: typeof Array.prototype.toReversed,
    urlCanParse: typeof URL.canParse,
    toWellFormed: typeof String.prototype.toWellFormed,
    isWellFormed: typeof String.prototype.isWellFormed,
    randomUUID: typeof Crypto.prototype.randomUUID,
  })`, context))
  for (const [name, type] of Object.entries(before)) assert.equal(type, 'undefined', name)

  vm.runInContext(AURA_FOLIO_BROWSER_COMPAT, context, { filename: 'browser-compat.js' })
  vm.runInContext(AURA_FOLIO_BROWSER_COMPAT, context, { filename: 'browser-compat-again.js' })
  const after = JSON.parse(vm.runInContext(`JSON.stringify({
    promiseWithResolvers: typeof Promise.withResolvers,
    abortSignalAny: typeof AbortSignal.any,
    abortSignalTimeout: typeof AbortSignal.timeout,
    throwIfAborted: typeof AbortSignal.prototype.throwIfAborted,
    toSorted: typeof Array.prototype.toSorted,
    toReversed: typeof Array.prototype.toReversed,
    urlCanParse: typeof URL.canParse,
    toWellFormed: typeof String.prototype.toWellFormed,
    isWellFormed: typeof String.prototype.isWellFormed,
    randomUUID: typeof Crypto.prototype.randomUUID,
  })`, context))
  for (const [name, type] of Object.entries(after)) assert.equal(type, 'function', name)

  const resolved = JSON.parse(await vm.runInContext(`(async () => {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    let value = '';
    let rejected = false;
    first.promise.then(v => { value = v; });
    second.promise.catch(() => { rejected = true; });
    first.resolve('ready');
    second.reject(new Error('expected'));
    await Promise.resolve();
    await Promise.resolve();
    return JSON.stringify({ value, rejected });
  })()`, context))
  assert.deepEqual(resolved, { value: 'ready', rejected: true })

  const signals = JSON.parse(vm.runInContext(`(() => {
    const a = new AbortController();
    const b = new AbortController();
    const joined = AbortSignal.any([a.signal, b.signal]);
    let threwBefore = false;
    try { joined.throwIfAborted(); } catch (_) { threwBefore = true; }
    const firstReason = { from: 'a' };
    a.abort(firstReason);
    let caught;
    try { joined.throwIfAborted(); } catch (error) { caught = error; }
    const already = AbortSignal.any([a.signal, b.signal]);
    b.abort({ from: 'b' });
    let invalidRejected = false;
    try { AbortSignal.any([{}]); } catch (error) { invalidRejected = error instanceof TypeError; }
    return JSON.stringify({
      threwBefore,
      aborted: joined.aborted,
      sameReason: caught === firstReason,
      alreadyAborted: already.aborted,
      alreadyReason: already.reason === firstReason,
      invalidRejected,
    });
  })()`, context))
  assert.deepEqual(signals, {
    threwBefore: false,
    aborted: true,
    sameReason: true,
    alreadyAborted: true,
    alreadyReason: true,
    invalidRejected: true,
  })

  const timeout = JSON.parse(await vm.runInContext(`(async () => {
    const signal = AbortSignal.timeout(5);
    const before = signal.aborted;
    await new Promise(resolve => setTimeout(resolve, 25));
    return JSON.stringify({ before, after: signal.aborted, name: signal.reason && signal.reason.name });
  })()`, context))
  assert.deepEqual(timeout, { before: false, after: true, name: 'TimeoutError' })

  const values = JSON.parse(vm.runInContext(`JSON.stringify((() => {
    const source = [3, 1, 2];
    const sorted = source.toSorted((a, b) => a - b);
    const reversed = source.toReversed();
    const lone = 'a' + String.fromCharCode(0xd800) + 'b';
    const repaired = lone.toWellFormed();
    const pair = '\\ud83d\\ude00';
    return {
      source,
      sorted,
      reversed,
      sourceUnchanged: JSON.stringify(source) === '[3,1,2]',
      repairedLength: repaired.length,
      repairedMiddle: repaired.charCodeAt(1),
      loneWellFormed: lone.isWellFormed(),
      pairWellFormed: pair.isWellFormed(),
      canParseGood: URL.canParse('https://example.com/a'),
      canParseBad: URL.canParse('not a url'),
      uuid: Crypto.prototype.randomUUID.call(crypto),
    };
  })())`, context))
  assert.deepEqual(values.source, [3, 1, 2])
  assert.deepEqual(values.sorted, [1, 2, 3])
  assert.deepEqual(values.reversed, [2, 1, 3])
  assert.equal(values.sourceUnchanged, true)
  assert.equal(values.repairedLength, 3)
  assert.equal(values.repairedMiddle, 0xfffd)
  assert.equal(values.loneWellFormed, false)
  assert.equal(values.pairWellFormed, true)
  assert.equal(values.canParseGood, true)
  assert.equal(values.canParseBad, false)
  assert.match(values.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

  const storage = JSON.parse(vm.runInContext(`(() => {
    const store = localStorage;
    store.clear();
    store.setItem('theme', 'dark');
    store.setItem('layout', 'wide');
    const keys = [store.key(0), store.key(1)].sort();
    store.removeItem('theme');
    const afterRemove = store.length;
    store.clear();
    return JSON.stringify({
      initialValue: store.getItem('missing'),
      keys,
      afterRemove,
      finalLength: store.length,
    });
  })()`, context))
  assert.deepEqual(storage.keys, ['layout', 'theme'])
  assert.equal(storage.initialValue, null)
  assert.equal(storage.afterRemove, 1)
  assert.equal(storage.finalLength, 0)
})
