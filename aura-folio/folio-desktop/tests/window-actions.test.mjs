import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WINDOW_ACTION_METHODS,
  runWindowAction,
  windowControlLabel,
} from '../src/windowActions.js';

test('custom chrome uses only native minimize, toggle-maximize, and close operations', async () => {
  assert.deepEqual(WINDOW_ACTION_METHODS, {
    minimize: 'minimize',
    toggleMaximize: 'toggleMaximize',
    close: 'close',
  });
  const calls = [];
  const handle = Object.fromEntries(
    Object.values(WINDOW_ACTION_METHODS).map((method) => [method, async () => { calls.push(method); }]),
  );
  await runWindowAction(handle, 'minimize');
  await runWindowAction(handle, 'toggleMaximize');
  await runWindowAction(handle, 'close');
  assert.deepEqual(calls, ['minimize', 'toggleMaximize', 'close']);
});

test('maximize control becomes restore only while maximized', () => {
  assert.equal(windowControlLabel('minimize'), '最小化窗口');
  assert.equal(windowControlLabel('close'), '关闭窗口');
  assert.equal(windowControlLabel('toggleMaximize', false), '最大化窗口');
  assert.equal(windowControlLabel('toggleMaximize', true), '还原窗口');
});

test('unknown actions are rejected without invoking the window handle', async () => {
  let called = false;
  const handle = { destroy: () => { called = true; } };
  await assert.rejects(runWindowAction(handle, 'destroy'), /Unknown window action/);
  assert.throws(() => windowControlLabel('destroy'), /Unknown window action/);
  assert.equal(called, false);
});

test('window action failures are returned to the caller, not hidden in the mapping', async () => {
  const denied = { close: async () => { throw new Error('not allowed'); } };
  await assert.rejects(runWindowAction(denied, 'close'), /not allowed/);
});
