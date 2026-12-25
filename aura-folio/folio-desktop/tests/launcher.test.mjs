import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_STATUS,
  STEP_LABELS,
  createLauncherClient,
  errorMessage,
  phaseNote,
  progressFor,
} from '../src/launcher.js';

test('normal startup lights exactly the current official-Host step', () => {
  assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'checking' }), ['active', 'pending', 'pending']);
  assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'preparing', dshVersion: '0.3.0-rc.4' }), ['done', 'active', 'pending']);
assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'starting', dshVersion: '0.3.0-rc.4', pluginCount: 9 }), ['done', 'done', 'active']);
assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'ready', dshVersion: '0.3.0-rc.4', pluginCount: 9 }), ['done', 'done', 'done']);
});

test('an existing unowned Host is shown as paused, never as connected', () => {
  const existing = { ...INITIAL_STATUS, phase: 'existingHost', existingHost: true, port: 3080, canRetry: true };
  assert.deepEqual(progressFor(existing), ['done', 'paused', 'paused']);
  assert.match(phaseNote(existing), /^PAUSED/);
  assert.equal(STEP_LABELS.length, 3);
});

test('failure marks the first genuinely unfinished step', () => {
  assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'error' }), ['error', 'pending', 'pending']);
  assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'error', dshVersion: '0.3.0-rc.4' }), ['done', 'error', 'pending']);
assert.deepEqual(progressFor({ ...INITIAL_STATUS, phase: 'error', dshVersion: '0.3.0-rc.4', pluginCount: 9 }), ['done', 'done', 'error']);
});

test('a current linked profile still counts as prepared on later starts', () => {
  // pluginCount is the verified payload total, not only the number of links
  // changed during this particular launch.
const second = { ...INITIAL_STATUS, phase: 'starting', dshVersion: '0.3.0-rc.4', pluginCount: 9 };
  assert.deepEqual(progressFor(second), ['done', 'done', 'active']);
});

test('an outdated DSH pauses before any installation mutation', () => {
  const offer = {
    ...INITIAL_STATUS,
    phase: 'upgrade',
    dshVersion: '0.3.0-rc.1',
    upgrade: {
      currentVersion: '0.3.0-rc.1',
      targetVersion: '0.3.0-rc.4',
      installLabel: 'npm 全局安装',
      prefix: 'E:\\tools\\node-global',
      backupRoot: 'C:\\Users\\demo\\AppData\\Roaming\\dev.aurafolio.folio\\backups\\dsh-upgrades',
    },
  };
  assert.deepEqual(progressFor(offer), ['paused', 'pending', 'pending']);
  assert.match(phaseNote(offer), /还没有改动安装/);
  assert.deepEqual(progressFor({ ...offer, phase: 'upgrading' }), ['active', 'pending', 'pending']);
  assert.equal(offer.upgrade.targetVersion, '0.3.0-rc.4');
});

test('the React surface has a small, fixed launcher IPC vocabulary', async () => {
  const calls = [];
  const fakeInvoke = async (name, args) => { calls.push([name, args]); return { ok: true }; };
  const client = createLauncherClient(fakeInvoke, 'http://tauri.localhost/index.html');
  await client.registerShell();
  await client.status();
  await client.retry();
  await client.openExisting();
  await client.startUpgrade();
  assert.deepEqual(calls, [
    ['launcher_shell_ready', { url: 'http://tauri.localhost/index.html' }],
    ['launcher_status', undefined],
    ['launcher_retry', undefined],
    ['launcher_open_existing', undefined],
    ['launcher_start_upgrade', undefined],
  ]);
});

test('error messages stay plain strings', () => {
  assert.equal(errorMessage('版本不兼容'), '版本不兼容');
  assert.equal(errorMessage(new Error('本地服务未响应')), '本地服务未响应');
  assert.match(errorMessage(null), /重新打开 Folio/);
});
