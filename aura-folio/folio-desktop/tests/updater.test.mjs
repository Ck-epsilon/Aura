import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  STAGE_META,
  UPDATE_EVENT,
  allowsAction,
  formatBytes,
  journeyFor,
  preferSnapshot,
  progressFor,
  stageMeta,
} from '../src/updater.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(root, ...parts), 'utf8');

function view(stage, changes = {}) {
  return {
    revision: 1,
    stage,
    currentVersion: '0.3.2',
    targetVersion: null,
    heading: '标题',
    detail: '说明',
    source: null,
    notes: null,
    receivedBytes: 0,
    totalBytes: null,
    percent: null,
    actions: [],
    ...changes,
  };
}

test('a late invoke response never rolls the update window backwards', () => {
  const first = view('checking');
  const second = view('available', { revision: 2 });
  const third = view('downloading', { revision: 3 });
  assert.equal(preferSnapshot(null, first), first);
  assert.equal(preferSnapshot(first, second), second);
  assert.equal(preferSnapshot(second, first), second);
  assert.equal(preferSnapshot(third, second), third);
  assert.equal(preferSnapshot(second, { ...second, revision: 2 }), second);
  assert.equal(preferSnapshot(second, { ...second, revision: 9, actions: null }), second);
  assert.equal(preferSnapshot(second, null), second);
});

test('only a button present in the current snapshot can be sent', () => {
  const available = view('available', { actions: [{ id: 'download' }, { id: 'dismiss' }] });
  assert.equal(allowsAction(available, 'download'), true);
  assert.equal(allowsAction(available, 'dismiss'), true);
  assert.equal(allowsAction(available, 'install'), false);
  assert.equal(allowsAction(view('downloading'), 'dismiss'), false);
  assert.equal(allowsAction(null, 'dismiss'), false);
});

test('download progress only shows a percentage when the total is known', () => {
  const known = progressFor(view('downloading', { percent: 42, receivedBytes: 42, totalBytes: 100 }));
  assert.deepEqual(known, { kind: 'determinate', value: 42, label: '42%' });
  const unknown = progressFor(view('downloading', { percent: null, receivedBytes: 4096 }));
  assert.deepEqual(unknown, { kind: 'indeterminate', label: '正在接收' });
  const zero = progressFor(view('downloading', { percent: 0, totalBytes: 100 }));
  assert.equal(zero.kind, 'determinate');
  assert.equal(zero.value, 0);

  const verifying = progressFor(view('verifying', { receivedBytes: 100 }));
  assert.deepEqual(verifying, { kind: 'indeterminate', label: '进行中' });
  assert.equal('value' in verifying, false);
  assert.equal(progressFor(view('ready', { percent: 100 })).kind, 'complete');
  assert.equal(progressFor(view('available')), null);
});

test('byte counts are measured, never padded into fake precision', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1.0 KiB');
  assert.equal(formatBytes(1536 * 1024), '1.5 MiB');
  assert.equal(formatBytes(undefined), '—');
  assert.equal(formatBytes(-1), '—');
});

test('the journey advances once per real phase and does not call ready installed', () => {
  assert.deepEqual(journeyFor(view('available', { targetVersion: '0.3.3' })), null);
  assert.deepEqual(journeyFor(view('downloading', { targetVersion: '0.3.3' })).states, ['active', 'pending', 'pending']);
  assert.deepEqual(journeyFor(view('verifying', { targetVersion: '0.3.3' })).states, ['done', 'active', 'pending']);
  assert.deepEqual(journeyFor(view('ready', { targetVersion: '0.3.3' })).states, ['done', 'done', 'ready']);
  assert.deepEqual(journeyFor(view('installing', { targetVersion: '0.3.3' })).states, ['done', 'done', 'active']);
});

test('every native update stage has paper-and-ink presentation metadata', () => {
  assert.deepEqual(
    Object.keys(STAGE_META).sort(),
    ['available', 'checking', 'downloading', 'error', 'installing', 'ready', 'up-to-date', 'verifying'].sort(),
  );
  for (const meta of Object.values(STAGE_META)) {
    assert.ok(meta.section && meta.english && meta.number && meta.glyph && meta.tone && meta.footnote);
  }
  assert.equal(stageMeta('unknown-is-checking'), STAGE_META.checking);
  assert.equal(UPDATE_EVENT, 'folio-updater-state');
});

test('the update window routes to its own local surface and is not broadcast Host UI', () => {
  assert.match(read('src-tauri', 'src', 'update_window.rs'), /WebviewUrl::App\("index\.html\?surface=update"\.into\(\)\)/);
  assert.match(read('src', 'main.jsx'), /get\('surface'\) === 'update'/);
  assert.match(read('src', 'main.jsx'), /updating \? <UpdateApp \/>/);
  assert.match(read('src', 'UpdateApp.jsx'), /invoke\('updater_state'\)/);
  assert.match(read('src', 'UpdateApp.jsx'), /invoke\('updater_action', \{ action: id \}\)/);
  assert.doesNotMatch(read('src', 'UpdateApp.jsx'), /@tauri-apps\/plugin-dialog|window\.confirm|window\.alert/);
  assert.match(read('src-tauri', 'src', 'update_window.rs'), /app\.emit_to\(WINDOW, EVENT, view\)/);
  assert.doesNotMatch(read('src-tauri', 'src', 'update_window.rs'), /app\.emit\(EVENT/);
});

test('the update window displays the source that actually answered', () => {
  const updateApp = read('src', 'UpdateApp.jsx');
  assert.match(updateApp, /view\?\.source &&/);
  assert.match(updateApp, /实际来源/);
  const updater = read('src-tauri', 'src', 'updater.rs');
  assert.match(updater, /const FEED_ROUTES: &\[FeedRoute\]/);
  assert.match(updater, /async fn select_manifest</);
  assert.match(updater, /\.restore_update\(raw\)/);
  assert.match(updater, /builder\.no_proxy\(\)/);
  assert.match(updater, /if failures\.is_empty\(\)/);
  assert.match(updater, /candidate\.no_proxy = inherited_no_proxy \|\| route\.proxy_prefix\.is_some\(\);/);
  assert.doesNotMatch(updater, /progress_source|\.with_source\(route\.label\)/);
});

test('the updater uses Folio surfaces instead of native Windows dialogs', () => {
  const updater = read('src-tauri', 'src', 'updater.rs');
  assert.doesNotMatch(updater, /\.dialog\(\)|MessageDialogKind|MessageDialogButtons|\.blocking_show\(/);
  assert.match(updater, /fn show_error_and_wait\(/);
  assert.match(updater, /fn decide\(app: &AppHandle, view: UpdateView\)/);
  assert.match(read('src-tauri', 'src', 'download_progress.rs'), /pub\(crate\) struct ProgressReporter/);
});

test('the update window capability cannot touch files, processes, dialogs, or the main window', () => {
  const capability = JSON.parse(read('src-tauri', 'capabilities', 'folio-updater.json'));
  assert.deepEqual(capability.windows, ['folio-updater']);
  assert.deepEqual(capability.permissions, ['core:event:default', 'core:window:allow-start-dragging']);
  assert.doesNotMatch(JSON.stringify(capability), /plugin:dialog|plugin:fs|plugin:shell|launcher_|main/);
});
