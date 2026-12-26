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
import {
  BADGE_FILL,
  BADGE_RING,
  addUpdateDot,
  badgedIcon,
  decodePng,
  readIco,
} from '../scripts/make-update-badge.mjs';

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

test('the update badge ICO stays a six-size derivative of the shipped icon', () => {
  const source = readFileSync(path.join(root, 'src-tauri', 'icons', 'folio.ico'));
  const generated = readFileSync(path.join(root, 'src-tauri', 'icons', 'folio-update-badge.ico'));
  const original = readIco(source);
  const badge = readIco(generated);
  const expected = readIco(badgedIcon(source));
  assert.deepEqual(
    badge.map(({ width, height }) => [width, height]),
    original.map(({ width, height }) => [width, height]),
  );
  assert.deepEqual(
    badge.map(({ width, height }) => [width, height]),
    expected.map(({ width, height }) => [width, height]),
  );

  for (let index = 0; index < original.length; index += 1) {
    const before = decodePng(original[index].png);
    const after = decodePng(badge[index].png);
    const derived = decodePng(expected[index].png);
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);
    assert.ok(after.rgba.equals(derived.rgba), `size ${before.width} matches the current generator`);
    let changed = 0;
    for (let offset = 0; offset < before.rgba.length; offset += 4) {
      if (!before.rgba.subarray(offset, offset + 4).equals(after.rgba.subarray(offset, offset + 4))) {
        changed += 1;
      }
    }
    assert.ok(changed > 0, `size ${before.width} has a notification dot`);
    assert.ok(changed / (before.width * before.height) < 0.2, `size ${before.width} keeps the rest of the icon`);
    const x = Math.round(before.width * 0.84);
    const y = Math.round(before.height * 0.16);
    const offset = (y * before.width + x) * 4;
    assert.ok(after.rgba[offset] > 230 && after.rgba[offset + 1] < 100 && after.rgba[offset + 2] < 100);
  }
});

test('badge edge pixels stay vivid over transparent straight-alpha pixels', () => {
  const width = 32;
  const height = 32;
  const painted = addUpdateDot(width, height, Buffer.alloc(width * height * 4));
  let translucentEdges = 0;
  for (let offset = 0; offset < painted.length; offset += 4) {
    if (painted[offset + 3] === 0) continue;
    assert.equal(painted[offset], 255, 'red stays straight-alpha red at every coverage level');
    if (painted[offset + 3] < 255) translucentEdges += 1;
  }
  assert.ok(translucentEdges > 0, 'the sampled dot has partially covered edge pixels');
});

test('badge compositing keeps translucent source colors in straight alpha', () => {
  const width = 32;
  const height = 32;
  const source = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < source.length; offset += 4) {
    source.set([183, 47, 41, 39], offset);
  }
  const painted = addUpdateDot(width, height, source);
  const size = Math.min(width, height);
  const centerX = width * 0.84;
  const centerY = height * 0.16;
  const outerRadius = size * 0.135;
  const innerRadius = outerRadius - Math.max(0.75, size * 0.027);
  const samples = size <= 32 ? 8 : 4;
  let checked = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let fill = 0;
      let ring = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const dx = x + (sx + 0.5) / samples - centerX;
          const dy = y + (sy + 0.5) / samples - centerY;
          const distance = Math.hypot(dx, dy);
          if (distance <= outerRadius) {
            if (distance <= innerRadius) fill += 1;
            else ring += 1;
          }
        }
      }
      const covered = fill + ring;
      if (covered === 0 || covered === samples * samples) continue;
      const offset = (y * width + x) * 4;
      const alpha = covered / (samples * samples);
      const sourceAlpha = source[offset + 3] / 255;
      const outputAlpha = alpha + sourceAlpha * (1 - alpha);
      for (let channel = 0; channel < 3; channel += 1) {
        const overlay = (BADGE_FILL[channel] * fill + BADGE_RING[channel] * ring) / covered;
        const expected = Math.round(
          (overlay * alpha + source[offset + channel] * sourceAlpha * (1 - alpha)) / outputAlpha,
        );
        assert.equal(painted[offset + channel], expected, `straight-alpha channel ${channel} at ${x},${y}`);
      }
      assert.equal(painted[offset + 3], Math.round(255 * outputAlpha));
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'checked at least one partially covered translucent edge');
});
