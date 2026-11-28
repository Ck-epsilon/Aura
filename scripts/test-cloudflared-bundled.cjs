'use strict'
/**
 * Regression test for bundled-first cloudflared resolution.
 *
 * A packaged app must use resources/cloudflared/<platform>-<arch>/ and never
 * touch the network on first enable; a missing or invalid copy must fall back to
 * the previous download (or the cached download in userData). The binary itself
 * is represented by tiny files and an injected minBytes, so this test needs no
 * network and no 50 MB fixture.
 *
 * Usage: node scripts/test-cloudflared-bundled.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { ensureCloudflared, resolveBundledCloudflared, cloudflaredKey } = require('../launcher/remote.js')

const checks = []
const skipped = []
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail: String(detail) }) })
}
function skip(name, reason) {
  skipped.push({ name, reason })
}
function sizedFile(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
  fs.truncateSync(file, bytes)
  // Some fixtures simulate a win32 host while this test runs on POSIX; the
  // execute-bit check is host-level, so make every fixture executable by default.
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755)
  return file
}
function quiet() {
  return () => {}
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-cloudflared-test-'))
  try {
    const packagedRoot = path.join(tmp, 'packaged')
    const resources = path.join(packagedRoot, 'resources')
    const appDir = path.join(packagedRoot, 'app')
    const userData = path.join(packagedRoot, 'userdata')
    const win = { platform: 'win32', arch: 'x64' }
    const packaged = sizedFile(path.join(resources, 'cloudflared', 'win32-x64', 'cloudflared.exe'), 64)
    sizedFile(path.join(userData, 'tools', 'cloudflared.exe'), 64)

    // 1. packaged layout wins, even over a cached download.
    const logs = []
    const picked = await ensureCloudflared({
      userData,
      log: (line) => logs.push(line),
      resourcesPath: resources,
      appDir,
      minBytes: 64,
      ...win,
    })
    check('packaged resourcesPath is preferred', picked === packaged, picked)
    check(
      'log names the bundled path',
      logs.some((line) => line === 'remote: using bundled cloudflared (' + packaged + ')'),
      logs.join(' | '),
    )
    check('no download when bundled is usable', !logs.some((line) => line.includes('downloading cloudflared')), logs.join(' | '))

    // 2. development layout: <launcher>/assets/cloudflared/...
    const devRoot = path.join(tmp, 'dev')
    const devApp = path.join(devRoot, 'launcher')
    const dev = sizedFile(path.join(devApp, 'assets', 'cloudflared', 'win32-x64', 'cloudflared.exe'), 64)
    const devPick = await ensureCloudflared({
      userData: path.join(devRoot, 'userdata'),
      log: quiet(),
      resourcesPath: path.join(devRoot, 'no-resources'),
      appDir: devApp,
      minBytes: 64,
      ...win,
    })
    check('development assets layout resolves', devPick === dev, devPick)

    // 3. portable dist layout: <app>/../resources/cloudflared/...
    const portableRoot = path.join(tmp, 'portable')
    const portableApp = path.join(portableRoot, 'app')
    const portable = sizedFile(path.join(portableRoot, 'resources', 'cloudflared', 'win32-x64', 'cloudflared.exe'), 64)
    const portablePick = await ensureCloudflared({
      userData: path.join(portableRoot, 'userdata'),
      log: quiet(),
      resourcesPath: path.join(portableRoot, 'no-resources'),
      appDir: portableApp,
      minBytes: 64,
      ...win,
    })
    check('portable dist layout resolves', portablePick === portable, portablePick)

    // 4. a tiny/truncated bundled file is rejected with the real 20 MB floor.
    const tinyLogs = []
    const tinyRoot = path.join(tmp, 'tiny')
    const tiny = sizedFile(path.join(tinyRoot, 'resources', 'cloudflared', 'win32-x64', 'cloudflared.exe'), 32)
    const tinyPick = resolveBundledCloudflared({
      resourcesPath: path.join(tinyRoot, 'resources'),
      appDir: path.join(tinyRoot, 'app'),
      platform: 'win32',
      arch: 'x64',
      log: (line) => tinyLogs.push(line),
    })
    check('too-small bundled binary is rejected', tinyPick === '', tinyPick)
    check(
      'rejection says why',
      tinyLogs.some((line) => line.includes('bundled cloudflared rejected') && line.includes('too small')),
      tinyLogs.join(' | '),
    )
    check('tiny file really exists', fs.existsSync(tiny))

    // 5. unusable bundled falls back to the cached download in userData.
    const fallbackLogs = []
    const fallbackRoot = path.join(tmp, 'fallback')
    const cachedUserData = path.join(fallbackRoot, 'userdata')
    const cached = sizedFile(path.join(cachedUserData, 'tools', 'cloudflared.exe'), 64)
    const cachedPick = await ensureCloudflared({
      userData: cachedUserData,
      log: (line) => fallbackLogs.push(line),
      resourcesPath: path.join(fallbackRoot, 'tiny-resources'),
      appDir: path.join(fallbackRoot, 'app'),
      minBytes: 64,
      ...win,
    })
    check('invalid bundled falls back to cached download', cachedPick === cached, cachedPick)
    check(
      'fallback logs the cached copy',
      fallbackLogs.some((line) => line === 'remote: using cached cloudflared (' + cached + ')'),
      fallbackLogs.join(' | '),
    )

    // 6. unsupported platform fails before any network attempt.
    let unsupported = ''
    try {
      await ensureCloudflared({
        userData: path.join(tmp, 'linux', 'userdata'),
        log: quiet(),
        resourcesPath: path.join(tmp, 'linux', 'no-resources'),
        appDir: path.join(tmp, 'linux', 'app'),
        platform: 'linux',
        arch: 'x64',
        minBytes: 64,
      })
    } catch (error) {
      unsupported = String((error && error.message) || error)
    }
    check('unsupported platform reports no build', unsupported === 'no cloudflared build for linux-x64', unsupported)

    // 7. one key per platform/arch; non-arm64 normalizes to x64.
    check('key win32-x64', cloudflaredKey('win32', 'x64') === 'win32-x64')
    check('key darwin-arm64', cloudflaredKey('darwin', 'arm64') === 'darwin-arm64')
    check('key darwin-ia32 normalizes to x64', cloudflaredKey('darwin', 'ia32') === 'darwin-x64')

    // 8. Packaging contract: one extraResources directory per platform/arch, and
    // the same files must not also be embedded under app/assets.
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'launcher', 'package.json'), 'utf8'))
    const extra = pkg.build.extraResources || []
    check(
      'extraResources carries cloudflared by platform-arch',
      extra.some((item) => item.from === 'assets/cloudflared/${platform}-${arch}' && item.to === 'cloudflared/${platform}-${arch}'),
      JSON.stringify(extra),
    )
    check('app files exclude the bundled binary', (pkg.build.files || []).includes('!assets/cloudflared/**'), JSON.stringify(pkg.build.files))
    check(
      'THIRD-PARTY.md ships next to the install docs',
      ((extra.find((item) => item.to === 'docs') || {}).filter || []).includes('THIRD-PARTY.md'),
    )

    // 9. POSIX execute bit is part of validity. Windows access(X_OK) cannot see
    // POSIX modes, so this case is meaningful on the macOS CI runner only.
    if (process.platform === 'win32') {
      skip('darwin execute-bit validation', 'fs.access(X_OK) is not mode-based on Windows')
    } else {
      const macDir = path.join(tmp, 'mac', 'resources', 'cloudflared', 'darwin-arm64')
      const mac = sizedFile(path.join(macDir, 'cloudflared'), 64)
      fs.chmodSync(mac, 0o755)
      check(
        'executable darwin binary is accepted',
        resolveBundledCloudflared({
          resourcesPath: path.join(tmp, 'mac', 'resources'),
          appDir: path.join(tmp, 'mac', 'app'),
          platform: 'darwin',
          arch: 'arm64',
          minBytes: 64,
        }) === mac,
      )
      fs.chmodSync(mac, 0o644)
      check(
        'non-executable darwin binary is rejected',
        resolveBundledCloudflared({
          resourcesPath: path.join(tmp, 'mac', 'resources'),
          appDir: path.join(tmp, 'mac', 'app'),
          platform: 'darwin',
          arch: 'arm64',
          minBytes: 64,
        }) === '',
      )
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const failed = checks.filter((item) => !item.ok)
  console.log(JSON.stringify({ pass: failed.length === 0, checks, skipped }, null, 2))
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String((error && error.message) || error) }))
  process.exit(1)
})
