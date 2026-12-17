'use strict'
/**
 * Pure checks for the AuraFolio updater wiring.
 *
 * No app start, network request, or installed copy is touched: these verify the
 * version comparison, feed configuration consistency, support gate, and the
 * install handoff guard. The NSIS/electron-updater runtime path is exercised by
 * packaging, not here.
 */
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const update = require('../launcher/update.js')

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'launcher', 'package.json'), 'utf8'))

// Semver order, including the release-vs-prerelease rule.
assert.strictEqual(update.compareVersions('0.1.3', '0.1.2'), 1)
assert.strictEqual(update.compareVersions('0.1.2', '0.1.3'), -1)
assert.strictEqual(update.compareVersions('0.1.2', '0.1.2'), 0)
assert.strictEqual(update.compareVersions('1.0.0', '1.0.0-beta.1'), 1)
assert.strictEqual(update.compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1)
assert.strictEqual(update.compareVersions('not-a-version', '0.1.2'), null)
assert.strictEqual(update.isNewerVersion('0.1.3', '0.1.2'), true)
assert.strictEqual(update.isNewerVersion('0.1.2', '0.1.2'), false)
assert.strictEqual(update.isNewerVersion('0.1.1', '0.1.2'), false)
assert.strictEqual(update.isNewerVersion('bad', '0.1.2'), false)

assert.deepStrictEqual(update.evaluateOffer('0.1.2', '0.1.3'), { available: true, reason: 'newer' })
assert.deepStrictEqual(update.evaluateOffer('0.1.3', '0.1.3'), { available: false, reason: 'not-newer' })
assert.deepStrictEqual(update.evaluateOffer('not-a-version', '0.1.3'), {
  available: false,
  reason: 'invalid-current',
})
assert.deepStrictEqual(update.evaluateOffer('0.1.2', 'not-a-version'), {
  available: false,
  reason: 'invalid-offered',
})

// Only installed NSIS builds of the packaged Windows app show the tray action.
assert.deepStrictEqual(update.updateSupport({ platform: 'win32', packaged: true }), {
  supported: true,
  reason: '',
})
assert.deepStrictEqual(update.updateSupport({ platform: 'win32', packaged: false }), {
  supported: false,
  reason: 'unpackaged',
})
assert.deepStrictEqual(update.updateSupport({ platform: 'darwin', packaged: true }), {
  supported: false,
  reason: 'platform',
})
assert.deepStrictEqual(update.updateSupport({ platform: 'win32', packaged: true, installed: false }), {
  supported: false,
  reason: 'not-installed',
})
assert.deepStrictEqual(update.updateSupport({ platform: 'win32', packaged: true, installed: true }), {
  supported: true,
  reason: '',
})
const nsisDir = path.join(os.tmpdir(), 'auraf-nsis-install-check')
const nsisUninstaller = path.join(nsisDir, 'Uninstall AuraFolio.exe')
assert.strictEqual(
  update.isNsisInstall(path.join(nsisDir, 'AuraFolio.exe'), { exists: (file) => file === nsisUninstaller }),
  true,
)
assert.strictEqual(
  update.isNsisInstall(path.join(nsisDir, 'AuraFolio.exe'), { exists: () => false }),
  false,
)
assert.strictEqual(update.isNsisInstall('', { exists: () => true }), false)
assert.strictEqual(update.isNsisInstall(path.join(nsisDir, 'AuraFolio.exe'), { exists: () => { throw new Error('denied') } }), false)

// The fixed generic feed and the package.json publish config cannot drift apart.
assert.strictEqual(update.FEED_TAG, 'aurafolio-feed')
assert.strictEqual(update.FEED_URL, 'https://github.com/Ck-epsilon/Aura/releases/download/aurafolio-feed/')
assert.strictEqual(update.normalizeFeedUrl('https://example.com/feed'), 'https://example.com/feed/')
assert.strictEqual(update.normalizeFeedUrl('http://example.com/feed'), '')
assert.strictEqual(update.normalizeFeedUrl('https://user:pass@example.com/feed/'), '')
assert.strictEqual(update.normalizeFeedUrl('https://example.com/feed/?x=1'), '')
assert.strictEqual(update.feedUrlFromPublishConfig(pkg.build.publish), update.FEED_URL)
assert.strictEqual(update.feedUrlFromPublishConfig([{ provider: 'github' }]), '')
assert.ok(Array.isArray(pkg.build.publish) && pkg.build.publish[0].provider === 'generic')
assert.ok(pkg.build.win.target.includes('nsis'), 'Windows must build the NSIS updater target')
assert.ok(pkg.build.win.target.includes('zip'), 'the portable zip remains a fallback artifact')
assert.ok(pkg.dependencies && pkg.dependencies['electron-updater'], 'electron-updater must be a runtime dependency')
assert.match(pkg.build.nsis.artifactName, /AuraFolio-Setup-\$\{version\}\.\$\{ext\}/)
assert.strictEqual(pkg.build.nsis.perMachine, false)
assert.strictEqual(pkg.build.nsis.oneClick, true)

// One install handoff at a time, and only after the host is stopped.
const guard = update.createInstallGuard()
assert.strictEqual(guard.phase, 'idle')
assert.strictEqual(guard.markHostStopped(), false, 'host cannot be ready before an install starts')
assert.strictEqual(guard.begin(), true)
assert.strictEqual(guard.phase, 'preparing')
assert.strictEqual(guard.begin(), false, 'a second click must not start a second handoff')
assert.strictEqual(guard.canInstall(), false, 'install is not allowed while dsh may still run')
assert.strictEqual(guard.markHostStopped(), true)
assert.strictEqual(guard.canInstall(), true)
assert.strictEqual(guard.markHostStopped(), false, 'marking stopped twice must not pass')
guard.reset()
assert.strictEqual(guard.phase, 'idle')
assert.strictEqual(guard.begin(), true, 'a failed handoff can be retried after reset')

// Unsupported builds never attempt to load electron-updater.
const disabled = update.createUpdater({
  platform: 'linux',
  packaged: true,
  getVersion: () => '0.1.2',
  dialog: null,
  log: () => {},
})
assert.strictEqual(disabled.enabled, false)
assert.strictEqual(disabled.getState().status, 'disabled')
assert.strictEqual(disabled.isPreparingInstall(), false)
assert.strictEqual(disabled.quitAndInstall(), false)
const portable = update.createUpdater({
  platform: 'win32',
  packaged: true,
  installed: false,
  getVersion: () => '0.1.2',
  dialog: null,
  log: () => {},
})
assert.strictEqual(portable.enabled, false)
assert.strictEqual(portable.getState().status, 'disabled')

console.log(
  JSON.stringify({
    pass: true,
    versionOrder: true,
    offerGate: true,
    supportGate: true,
    nsisGate: true,
    feedConfig: true,
    installGuard: true,
    disabledController: true,
  }),
)
