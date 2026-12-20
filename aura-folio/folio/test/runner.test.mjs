import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initFolio, databaseFile } from '../src/config.js';
import { runMission } from '../src/runner.js';
import { OfficialDshClient } from '../src/sdk-client.js';
import { FolioStore } from '../src/store.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin = new PassThrough();
    this.exitCode = null;
    this.signalCode = null;
  }

  finish(code, signal = null) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }

  kill() {
    this.finish(null, 'SIGTERM');
  }
}

function envelope(seq, type, data) {
  return { seq, time: 1700000000000 + seq, type, data };
}

function fullEvents() {
  return [
    envelope(0, 'permission/preset', { preset: 'danger-full-access' }),
    envelope(1, 'approval/policy', { policy: 'never' }),
    envelope(2, 'turn/start', { turn: 1 }),
    envelope(3, 'tool/call', { name: 'read' }),
    envelope(4, 'tool/result', { message: { isError: false } }),
    envelope(5, 'assistant/message', {
      message: { content: [{ type: 'text', text: '这是模拟传输夹具的文本，不是真模型证据。' }] },
      usage: { totalTokens: 17 },
    }),
    envelope(6, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ];
}

function harness(t, mode) {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, 'fake-dsh');
  mkdirSync(path.join(install, 'lib'), { recursive: true });
  writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.4' }));
  writeFileSync(path.join(install, 'lib', 'bin.js'), '// Never executed: spawnProcess and the transport are injected in these adapter tests.');
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace);
  const home = path.join(root, 'folio-home');
  initFolio({ home, workspace, dshInstall: install, provider: 'fixture-route', model: 'fixture-model' });
  const calls = [];
  const child = new FakeChild();
  let transport;

  class FakeTransport {
    constructor() { transport = this; }
    start() {}
    onNotification(fn) { this.notification = fn; }
    onRequest(fn) { this.requestHandler = fn; }
    close() { this.closed = true; }
    async request(method, params, signal) {
      calls.push({ method, params });
      if (method === 'initialize') {
        this.initializeSignal = signal;
        if (mode === 'init-fails') throw Object.assign(new Error('fixture init refused'), { code: 'FIXTURE_INIT' });
        if (mode === 'init-slow') await new Promise((resolve) => setTimeout(resolve, 120));
        if (mode === 'init-hangs') await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        return { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } };
      }
      if (method === 'session/prompt') {
        this.sessionId = params.sessionId;
        if (mode === 'prompt-rejects') throw Object.assign(new Error('fixture prompt transport failed'), { code: 'FIXTURE_PROMPT' });
        const emit = (item) => this.notification('session.event', { sessionId: params.sessionId, event: item });
        if (mode === 'no-terminal') emit(envelope(0, 'turn/start', { turn: 1 }));
        else if (mode === 'gap') {
          emit(envelope(0, 'turn/start', { turn: 1 }));
          emit(envelope(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }));
        } else {
          for (const item of fullEvents()) emit(item);
          if (mode === 'duplicate') emit(fullEvents().at(-1));
        }
        return { messageId: 'official-message-receipt-fixture' };
      }
      if (method === 'session/wait') {
        if (mode === 'wait-fails-after-terminal') throw new Error('fixture transport dropped after terminal');
        return {};
      }
      if (method === 'shutdown') {
        queueMicrotask(() => child.finish(0));
        return {};
      }
      throw new Error(`unexpected fixture method ${method}`);
    }
  }

  const read = () => {
    const store = new FolioStore(databaseFile(home));
    try { return store.listRuns()[0]; } finally { store.close(); }
  };
  const run = (overrides = {}) => runMission({
    home, title: '外层任务夹具', brief: '只做适配器测试。', timeoutMs: 10000,
    _protocol: { JsonRpcLineTransport: FakeTransport },
    spawnProcess: (command, args, options) => {
      assert.equal(command, process.execPath);
      assert.deepEqual(args, [path.join(install, 'lib', 'bin.js'), '--profile', 'sdk']);
      assert.equal(options.env.DSH_HOME, path.join(home, 'runtime', 'dsh-home'));
      assert.equal(options.env.DSH_PERMISSION_MODE, 'danger-full-access');
      assert.equal(options.cwd, workspace);
      return child;
    },
    ...overrides,
  });
  return { root, home, run, calls, read, child, get transport() { return transport; } };
}

test('runner drives the SDK request order and persists returned, not accepted, after a completed terminal', async (t) => {
  const h = harness(t, 'ok');
  const run = await h.run();
  assert.equal(run.status, 'returned');
  assert.deepEqual(h.calls.map((item) => item.method), ['initialize', 'session/prompt', 'session/wait', 'shutdown']);
  assert.equal(h.calls[0].params.provider, 'fixture-route');
  assert.equal(h.calls[0].params.model, 'fixture-model');
  assert.equal(h.calls[0].params.approvalRequests, true);
  assert.deepEqual(h.calls[1].params.contentBlocks, [{ type: 'text', text: '只做适配器测试。' }]);
  assert.equal(run.message_id, 'official-message-receipt-fixture');
  assert.equal(run.projection.toolCalls, 1);
  assert.equal(run.projection.finalText, '这是模拟传输夹具的文本，不是真模型证据。');
  assert.deepEqual(run.projection.effectivePolicy, { preset: 'danger-full-access', approval: 'never' });
  assert.deepEqual(run.transitions.map((item) => item.to_status), ['prepared', 'started', 'enqueued', 'returned']);
  assert.equal(run.receipts, undefined);
  assert.equal(h.transport.closed, true);
  assert.equal(h.read().status, 'returned');
  assert.equal((await h.transport.requestHandler('approval/request', {})).outcome, 'cancelled');
  assert.equal((await h.transport.requestHandler('user-question/ask', {})).cancelled, true);
});

test('initialize failure is recorded as not submitted and never sends a prompt', async (t) => {
  const h = harness(t, 'init-fails');
  const run = await h.run();
  assert.equal(run.status, 'failed_to_start');
  assert.deepEqual(h.calls.map((item) => item.method), ['initialize', 'shutdown']);
  assert.equal(run.message_id, null);
  assert.equal(run.projection.receipts.count, 0);
  assert.equal(run.transitions.at(-1).detail.code, 'FIXTURE_INIT');
});

test('initialize uses the run budget instead of a fixed startup allowance', { timeout: 3000 }, async (t) => {
  const h = harness(t, 'init-hangs');
  const started = Date.now();
  const run = await h.run({ timeoutMs: 80 });
  assert.equal(run.status, 'failed_to_start');
  assert.equal(run.transitions.at(-1).detail.name, 'TimeoutError');
  assert.equal(h.calls[0].method, 'initialize');
  assert.equal(h.transport.initializeSignal.aborted, true);
  assert.equal(h.calls.some((item) => item.method === 'session/prompt'), false);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 60, 'initialization must wait for the caller budget, not abort immediately');
  assert.ok(elapsed < 1000, 'a much longer fixed timer, including the old 30-second one, must not end initialization');
});

test('a slow initialize within the caller budget can still start the session', async (t) => {
  const h = harness(t, 'init-slow');
  const run = await h.run({ timeoutMs: 1000 });
  assert.equal(run.status, 'returned');
  assert.deepEqual(run.transitions.map((item) => item.to_status), ['prepared', 'started', 'enqueued', 'returned']);
  assert.equal(h.transport.initializeSignal.aborted, false);
});

test('outer cancellation during initialize is recorded as not submitted', { timeout: 3000 }, async (t) => {
  const h = harness(t, 'init-hangs');
  const controller = new AbortController();
  const pending = h.run({ timeoutMs: 10000, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort(new Error('fixture cancellation during initialize'));
  const run = await pending;
  assert.equal(run.status, 'failed_to_start');
  assert.equal(run.transitions.at(-1).detail.message, 'fixture cancellation during initialize');
  assert.equal(h.transport.initializeSignal.aborted, true);
  assert.equal(h.calls.some((item) => item.method === 'session/prompt'), false);
});

test('out-of-range timer budgets are rejected before a client or run is created', async (t) => {
  const h = harness(t, 'ok');
  let spawned = false;
  const client = new OfficialDshClient({
    config: {}, home: '', runtimeHome: '', protocol: {},
    spawnProcess: () => { spawned = true; },
  });
  assert.throws(() => client.start({ timeoutMs: 2147483648 }), /start timeoutMs must be an integer from 1 to 2147483647/);
  assert.equal(spawned, false);
  assert.equal(client.child, null);
  await assert.rejects(h.run({ timeoutMs: 2147483648 }), {
    code: 'INVALID_ARGUMENT', message: 'timeoutMs must be an integer from 1 to 2147483647',
  });
  assert.equal(h.calls.length, 0);
  assert.equal(h.read(), undefined);
});

test('cleanup grace uses the shared timer range before touching a live client', async () => {
  const invalid = [0, -1, 1.5, NaN, Infinity, 2147483648, Number.MAX_SAFE_INTEGER, '5000'];
  for (const graceMs of invalid) {
    const child = new FakeChild();
    const calls = [];
    let transportClosed = false;
    const client = new OfficialDshClient({
      config: {}, home: '', runtimeHome: '', protocol: {},
    });
    client.child = child;
    client.transport = {
      async request(method) { calls.push(method); return {}; },
      close() { transportClosed = true; },
    };
    await assert.rejects(client.close({ graceMs }), {
      message: 'cleanup graceMs must be an integer from 1 to 2147483647',
    });
    assert.deepEqual(calls, [], `grace ${String(graceMs)} must not send shutdown`);
    assert.equal(transportClosed, false);
    assert.equal(client.shutdownError, undefined);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
  }
});

test('a bounded cleanup grace still waits and then terminates a child that did not exit', { timeout: 3000 }, async () => {
  const child = new FakeChild();
  const calls = [];
  let transportClosed = false;
  const client = new OfficialDshClient({
    config: {}, home: '', runtimeHome: '', protocol: {},
  });
  client.child = child;
  client.transport = {
    async request(method) { calls.push(method); return {}; },
    close() { transportClosed = true; },
  };
  const started = Date.now();
  await client.close({ graceMs: 40 });
  const elapsed = Date.now() - started;
  assert.deepEqual(calls, ['shutdown']);
  assert.equal(elapsed >= 25, true, 'cleanup must honor the positive grace interval');
  assert.equal(elapsed < 1000, true, 'cleanup must not turn into a near-immediate overflow or a long hang');
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, 'SIGTERM');
  assert.equal(client.shutdownError, undefined);
  assert.equal(transportClosed, true);
});

test('lost prompt acknowledgement is unknown, never failed and never retried', async (t) => {
  const h = harness(t, 'prompt-rejects');
  const run = await h.run();
  assert.equal(run.status, 'unknown');
  assert.equal(h.calls.filter((item) => item.method === 'session/prompt').length, 1);
  assert.equal(run.message_id, null);
  assert.equal(run.transitions.at(-1).detail.code, 'FIXTURE_PROMPT');
});

test('a wait without official terminal evidence remains unknown', async (t) => {
  const h = harness(t, 'no-terminal');
  const run = await h.run();
  assert.equal(run.status, 'unknown');
  assert.equal(run.transitions.at(-1).detail.code, 'NO_OFFICIAL_TERMINAL');
  assert.equal(run.projection.receipts.count, 1);
});

test('completed terminal with a missing receipt seq does not become returned', async (t) => {
  const h = harness(t, 'gap');
  const run = await h.run();
  assert.equal(run.status, 'unknown');
  assert.equal(run.transitions.at(-1).detail.code, 'RECEIPT_GAP');
  assert.deepEqual(run.transitions.at(-1).detail.missing, [1]);
  assert.deepEqual(run.projection.turnEnd.reason, { kind: 'completed' });
});

test('official terminal received before transport loss still supports returned with the loss recorded', async (t) => {
  const h = harness(t, 'wait-fails-after-terminal');
  const run = await h.run();
  assert.equal(run.status, 'returned');
  assert.equal(run.transitions.at(-1).detail.transportEndedEarly, true);
  assert.equal(run.transitions.at(-1).detail.reason.kind, 'completed');
});

test('duplicate terminal notification is ignored without destroying receipt continuity', async (t) => {
  const h = harness(t, 'duplicate');
  const run = await h.run();
  assert.equal(run.status, 'returned');
  assert.equal(run.projection.receipts.duplicatesIgnored, 1);
  assert.equal(run.projection.receipts.continuous, true);
  assert.equal(run.projection.receipts.count, 7);
});

test('an already aborted outer signal never creates or sends a run', async (t) => {
  const h = harness(t, 'ok');
  await assert.rejects(h.run({ signal: AbortSignal.abort(new Error('fixture abort')) }), { code: 'ABORTED_BEFORE_RUN' });
  assert.equal(h.calls.length, 0);
  assert.equal(h.read(), undefined);
});
