import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FolioStore } from '../src/store.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));

function tempStore(t) {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  const store = new FolioStore(path.join(root, 'folio.sqlite3'));
  t.after(() => {
    try { store.close(); } catch { /* already closed by the test */ }
    rmSync(root, { recursive: true, force: true });
  });
  return store;
}

function fingerprint(directory) {
  return Object.fromEntries(readdirSync(directory).sort().map((name) => {
    const file = path.join(directory, name);
    const stat = statSync(file, { bigint: true });
    const bytes = readFileSync(file);
    return [name, {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      mtimeNs: stat.mtimeNs.toString(),
    }];
  }));
}

function event(seq, type, data) {
  return { seq, time: 1700000000000 + seq, type, data };
}

function completeTimeline() {
  return [
    event(0, 'permission/preset', { preset: 'danger-full-access' }),
    event(1, 'sandbox/mode', { mode: 'danger-full-access' }),
    event(2, 'approval/policy', { policy: 'never' }),
    event(3, 'turn/start', { turn: 1 }),
    event(4, 'assistant/message', {
      message: { content: [{ type: 'reasoning', text: 'not final text' }, { type: 'text', text: '先读取。' }, { type: 'tool-call' }] },
      usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    }),
    event(5, 'tool/call', { name: 'read', callId: 'c1' }),
    event(6, 'tool/result', {
      message: { isError: true, content: [{ type: 'text', text: 'not found' }] },
      error: { code: 'FS_NOT_FOUND' },
    }),
    event(7, 'assistant/message', {
      message: { content: [{ type: 'text', text: '证据文件的标记是 ALPHA。' }] },
      usage: { inputTokens: 10, outputTokens: 12, totalTokens: 142 },
    }),
    event(8, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ];
}

test('outer receipt mirror projects official evidence without equating it with acceptance', (t) => {
  const store = tempStore(t);
  const created = store.createRun({
    title: '读取证据', brief: '只读取并报告。', workspace: 'E:/fixture/workspace', provider: 'fixture', model: 'fixture-model',
  });
  assert.equal(created.status, 'prepared');
  store.markStarted(created.id, { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' });
  store.markEnqueued(created.id, 'message-001');
  for (const item of completeTimeline()) {
    const result = store.appendReceipt(created.id, item);
    assert.equal(result.stored, true);
  }
  store.transition(created.id, 'returned', { reason: { kind: 'completed' } });
  const run = store.getRun(created.id);
  assert.equal(run.status, 'returned');
  assert.equal(run.message_id, 'message-001');
  assert.equal(run.projection.finalText, '证据文件的标记是 ALPHA。');
  assert.deepEqual(run.projection.turnEnd.reason, { kind: 'completed' });
  assert.deepEqual(run.projection.effectivePolicy, {
    preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never',
  });
  assert.equal(run.projection.toolCalls, 1);
  assert.equal(run.projection.toolResults, 1);
  assert.equal(run.projection.toolFailures, 1);
  assert.equal(run.projection.usage.totalTokens, 142);
  assert.deepEqual(run.projection.receipts, {
    count: 9, lastSeq: 8, duplicatesIgnored: 0, continuous: true, missing: [],
  });
  assert.deepEqual(run.transitions.map((item) => item.to_status), ['prepared', 'started', 'enqueued', 'returned']);
  store.close();

  const reopened = new FolioStore(store.file);
  try {
    assert.equal(reopened.getRun(created.id).projection.finalText, '证据文件的标记是 ALPHA。');
    assert.equal(reopened.listRuns()[0].id, created.id);
  } finally {
    reopened.close();
  }
});

test('duplicate official frames are counted; conflicting reuse and mutation are rejected', (t) => {
  const store = tempStore(t);
  const run = store.createRun({ title: 't', brief: 'b', workspace: 'E:/fixture', provider: 'p', model: 'm' });
  const original = event(0, 'turn/start', { turn: 1 });
  assert.equal(store.appendReceipt(run.id, original).stored, true);
  assert.deepEqual(store.appendReceipt(run.id, structuredClone(original)), { stored: false, duplicate: true, seq: 0 });
  assert.equal(store.getRun(run.id).duplicate_count, 1);
  assert.equal(store.getRun(run.id).projection.receipts.duplicatesIgnored, 1);
  assert.throws(() => store.appendReceipt(run.id, event(0, 'turn/start', { turn: 999 })), /receipt conflict/);
  assert.throws(() => store.db.prepare('UPDATE receipts SET payload = ? WHERE run_id = ? AND seq = 0').run('{}', run.id), /append-only/);
  assert.throws(() => store.db.prepare('DELETE FROM receipts WHERE run_id = ?').run(run.id), /append-only/);
  assert.throws(() => store.appendReceipt(run.id, { seq: -1, type: 'x', time: 0 }), /envelope/);
  assert.equal(store.getRun(run.id).projection.receipts.count, 1);
});

test('missing official sequence numbers remain visible as uncertainty', (t) => {
  const store = tempStore(t);
  const run = store.createRun({ title: 't', brief: 'b', workspace: 'E:/fixture', provider: 'p', model: 'm' });
  store.appendReceipt(run.id, event(0, 'turn/start', { turn: 1 }));
  store.appendReceipt(run.id, event(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }));
  const projection = store.getRun(run.id).projection;
  assert.equal(projection.receipts.continuous, false);
  assert.equal(projection.receipts.lastSeq, 2);
  assert.deepEqual(projection.receipts.missing, [1]);
});

test('run transitions cannot skip official acceptance or reopen a terminal run', (t) => {
  const store = tempStore(t);
  const run = store.createRun({ title: 't', brief: 'b', workspace: 'E:/fixture', provider: 'p', model: 'm' });
  assert.throws(() => store.transition(run.id, 'returned'), /invalid Folio run transition/);
  store.transition(run.id, 'failed_to_start', { code: 'INIT_FAILED' });
  assert.throws(() => store.transition(run.id, 'started'), /invalid Folio run transition/);
  assert.equal(store.getRun(run.id).finished_at !== null, true);
  assert.throws(() => store.db.prepare('DELETE FROM run_transitions WHERE run_id = ?').run(run.id), /append-only/);
});

test('an isolated read snapshot sees a closed WAL store without changing its files or leaving sidecars', (t) => {
  const source = tempStore(t);
  const created = source.createRun({ title: '已关闭账本', brief: '只供读取。', workspace: 'E:/fixture', provider: 'p', model: 'm' });
  source.close();
  const directory = path.dirname(source.file);
  const before = fingerprint(directory);
  assert.deepEqual(Object.keys(before), ['folio.sqlite3']);

  const snapshot = FolioStore.snapshot(source.file);
  const snapshotDirectory = path.dirname(snapshot.file);
  try {
    assert.notEqual(snapshot.file, source.file);
    assert.notEqual(snapshotDirectory, directory);
    assert.equal(snapshot.getRun(created.id).title, '已关闭账本');
    assert.equal(snapshot.listRuns()[0].id, created.id);
    assert.deepEqual(fingerprint(directory), before, 'SQLite setup and queries must touch only the private copy');
  } finally {
    snapshot.close();
  }
  assert.equal(existsSync(snapshotDirectory), false, 'normal close removes the private copy and its SQLite files');
});

test('an isolated read snapshot includes uncheckpointed WAL commits without touching the live source files', (t) => {
  const source = tempStore(t);
  const created = source.createRun({ title: '仍在 WAL 的提交', brief: '写连接未关闭。', workspace: 'E:/fixture', provider: 'p', model: 'm' });
  const directory = path.dirname(source.file);
  assert.ok(statSync(`${source.file}-wal`).size > 0, 'the fixture writer must hold uncheckpointed frames');
  const before = fingerprint(directory);

  const snapshot = FolioStore.snapshot(source.file);
  const snapshotDirectory = path.dirname(snapshot.file);
  try {
    assert.equal(snapshot.getRun(created.id).title, '仍在 WAL 的提交');
    assert.equal(snapshot.listRuns().length, 1);
    assert.deepEqual(fingerprint(directory), before, 'copying and querying a live WAL snapshot must not edit the source, WAL or shm');
  } finally {
    snapshot.close();
  }
  assert.equal(existsSync(snapshotDirectory), false);
});

test('a read snapshot reports a missing database without creating a home or empty SQLite file', (t) => {
  const root = mkdtempSync(path.join(testDir, '.tmp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'not-created');
  assert.throws(
    () => FolioStore.snapshot(path.join(home, 'folio.sqlite3')),
    (error) => error.code === 'FOLIO_DATABASE_MISSING' && /read-only commands do not create/.test(error.message),
  );
  assert.equal(existsSync(home), false);
  assert.deepEqual(readdirSync(root), []);
});
