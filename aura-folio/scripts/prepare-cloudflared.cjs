'use strict'
/**
 * Put the cloudflared release binary where packaging expects it.
 *
 *   node scripts/prepare-cloudflared.cjs                # this host's target
 *   node scripts/prepare-cloudflared.cjs darwin-arm64 darwin-x64
 *   node scripts/prepare-cloudflared.cjs --force win32-x64
 *
 * The output directories are gitignored (binaries never enter git); CI and a
 * local packaging run both use this script so they agree on the layout. The URL
 * map and the downloader come from launcher/remote.js, which is the single
 * source of truth for the runtime fallback as well.
 *
 * Fails loudly: a download, extraction, or size problem exits non-zero instead
 * of leaving a package that silently downloads cloudflared on first use.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const {
  CLOUDFLARED_MIN_BYTES,
  CLOUDFLARED_URLS,
  CLOUDFLARED_CHECKSUMS,
  cloudflaredKey,
  downloadCloudflared,
} = require('../launcher/remote.js')

const ROOT = path.join(__dirname, '..')
const argv = process.argv.slice(2)
const force = argv.includes('--force')
const targets = argv.filter((arg) => !arg.startsWith('--'))
if (targets.length === 0) targets.push(cloudflaredKey(process.platform, process.arch))

function binaryName(target) {
  return target.split('-')[0] === 'win32' ? 'cloudflared.exe' : 'cloudflared'
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** Only runnable when target == host; cross-arch mac builds cannot execute here. */
function versionOf(file, target) {
  if (target !== cloudflaredKey(process.platform, process.arch)) return ''
  const probe = spawnSync(file, ['--version'], { encoding: 'utf8', windowsHide: true })
  const text = String(probe.stdout || '') + String(probe.stderr || '')
  return text.trim().split(/\r?\n/)[0] || ''
}

function report(state, target, file) {
  const info = {
    state,
    target,
    path: path.relative(ROOT, file).split(path.sep).join('/'),
    bytes: fs.statSync(file).size,
    sha256: sha256(file),
    version: versionOf(file, target),
  }
  console.log(JSON.stringify(info))
}

async function prepare(target) {
  const url = CLOUDFLARED_URLS[target]
  const expected = CLOUDFLARED_CHECKSUMS[target]
  if (!url || !expected) throw new Error('unsupported or unpinned target ' + target + ' (known pinned: ' + Object.keys(CLOUDFLARED_CHECKSUMS).join(', ') + ')')
  const platform = target.split('-')[0]
  const name = binaryName(target)
  const dir = path.join(ROOT, 'launcher', 'assets', 'cloudflared', target)
  const dest = path.join(dir, name)

  if (!force && fs.existsSync(dest) && fs.statSync(dest).size >= CLOUDFLARED_MIN_BYTES && sha256(dest) === expected) {
    report('already prepared', target, dest)
    return
  }

  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(
    os.tmpdir(),
    'auraf-cloudflared-' + target + '-' + process.pid + (url.endsWith('.tgz') ? '.tgz' : '.exe'),
  )
  console.log('downloading ' + target + ' <- ' + url)
  try {
    await downloadCloudflared(url, tmp)
    if (sha256(tmp) !== expected) throw new Error('downloaded cloudflared SHA-256 does not match the pinned official artifact')
    if (url.endsWith('.tgz')) {
      // Do not let Git's GNU tar shadow Windows' bsdtar: it can mistake a
      // drive-letter path for a remote host on the GitHub Windows runner.
      const executable = process.platform === 'win32'
        ? path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar'
      if (process.platform === 'win32' && !fs.existsSync(executable)) {
        throw new Error('Windows system tar.exe was not found at ' + executable)
      }
      const tar = spawnSync(executable, ['-xzf', tmp, '-C', dir], { stdio: 'inherit' })
      if (tar.error) throw tar.error
      if (tar.status !== 0) throw new Error('tar failed with exit code ' + tar.status)
    } else {
      fs.copyFileSync(tmp, dest)
    }
    if (!fs.existsSync(dest)) throw new Error('archive did not contain ' + name + ' (expected at ' + dest + ')')
    if (platform !== 'win32') fs.chmodSync(dest, 0o755)
    const size = fs.statSync(dest).size
    if (size < CLOUDFLARED_MIN_BYTES) {
      throw new Error('cloudflared is too small after extraction: ' + size + ' bytes < ' + CLOUDFLARED_MIN_BYTES)
    }
    report('prepared', target, dest)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch (_cleanupFailed) {}
  }
}

async function main() {
  for (const target of targets) await prepare(target)
}

main().catch((error) => {
  console.error('prepare-cloudflared: ' + String((error && error.message) || error))
  process.exit(1)
})
