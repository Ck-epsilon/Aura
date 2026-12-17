'use strict'
/**
 * Put the official Caddy release binary where packaging expects it.
 *
 *   node scripts/prepare-caddy.cjs                 # this host's target
 *   node scripts/prepare-caddy.cjs darwin-arm64 darwin-x64
 *   node scripts/prepare-caddy.cjs --force win32-x64
 *
 * The archive checksum is verified against Caddy's official SHA-512 checksums
 * asset. The extracted binary is gitignored, like cloudflared.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const {
  CADDY_CHECKSUMS_URL,
  CADDY_MIN_BYTES,
  CADDY_URLS,
  CADDY_VERSION,
  cloudflaredKey,
} = require('../launcher/remote.js')

const ROOT = path.join(__dirname, '..')
const argv = process.argv.slice(2)
const force = argv.includes('--force')
const targets = argv.filter((arg) => !arg.startsWith('--'))
if (targets.length === 0) targets.push(cloudflaredKey(process.platform, process.arch))

function binaryName(target) {
  return target.split('-')[0] === 'win32' ? 'caddy.exe' : 'caddy'
}
function sha512(file) {
  return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('hex')
}
async function fetchBytes(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'aurafolio-prepare-caddy' } })
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url)
  return Buffer.from(await response.arrayBuffer())
}
function versionOf(file, target) {
  if (target !== cloudflaredKey(process.platform, process.arch)) return ''
  const probe = spawnSync(file, ['version'], { encoding: 'utf8', windowsHide: true })
  return String(probe.stdout || probe.stderr || '').trim().split(/\r?\n/)[0] || ''
}
function extractArchive(archive, destination) {
  // GitHub's Windows runners put Git's GNU tar first on PATH. GNU tar cannot
  // extract a zip and reads `C:\...` as a remote `C:` host ("Cannot connect to
  // C: resolve failed"), so Windows zip extraction must not go through `tar`.
  if (process.platform === 'win32' && archive.toLowerCase().endsWith('.zip')) {
    const quote = (value) => "'" + String(value).replace(/'/g, "''") + "'"
    const powershell = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe'
    const result = spawnSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        'Expand-Archive -LiteralPath ' + quote(archive) + ' -DestinationPath ' + quote(destination) + ' -Force'],
      { stdio: 'inherit' },
    )
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error('PowerShell Expand-Archive failed with exit code ' + result.status)
    return
  }
  const result = spawnSync('tar', ['-xf', archive, '-C', destination], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('tar failed with exit code ' + result.status)
}
function report(state, target, file) {
  console.log(JSON.stringify({
    state,
    target,
    version: CADDY_VERSION,
    path: path.relative(ROOT, file).split(path.sep).join('/'),
    bytes: fs.statSync(file).size,
    sha512: sha512(file),
    runtime: versionOf(file, target),
  }))
}

async function prepare(target) {
  const url = CADDY_URLS[target]
  if (!url) throw new Error('unsupported target ' + target + ' (known: ' + Object.keys(CADDY_URLS).join(', ') + ')')
  const name = binaryName(target)
  const dir = path.join(ROOT, 'launcher', 'assets', 'caddy', target)
  const dest = path.join(dir, name)
  if (!force && fs.existsSync(dest)) {
    const size = fs.statSync(dest).size
    if (size >= CADDY_MIN_BYTES) { report('already prepared', target, dest); return }
  }
  fs.mkdirSync(dir, { recursive: true })
  const asset = path.basename(new URL(url).pathname)
  const tmp = path.join(os.tmpdir(), 'auraf-caddy-' + target + '-' + process.pid + (asset.endsWith('.zip') ? '.zip' : '.tar.gz'))
  console.log('downloading ' + target + ' <- ' + url)
  try {
    const checksums = (await fetchBytes(CADDY_CHECKSUMS_URL)).toString('utf8')
    const line = checksums.split(/\r?\n/).find((entry) => entry.trim().endsWith(' ' + asset) || entry.trim().endsWith('*' + asset))
    if (!line) throw new Error('checksum entry missing for ' + asset)
    const expected = line.trim().split(/\s+/)[0].toLowerCase()
    const archive = await fetchBytes(url)
    const actual = crypto.createHash('sha512').update(archive).digest('hex')
    if (expected !== actual) throw new Error('checksum mismatch for ' + asset)
    fs.writeFileSync(tmp, archive)
    extractArchive(tmp, dir)
    if (!fs.existsSync(dest)) throw new Error('archive did not contain ' + name + ' (expected at ' + dest + ')')
    const size = fs.statSync(dest).size
    if (size < CADDY_MIN_BYTES) throw new Error('caddy is too small after extraction: ' + size + ' bytes')
    if (target.split('-')[0] !== 'win32') fs.chmodSync(dest, 0o755)
    report('prepared', target, dest)
  } finally {
    try { fs.unlinkSync(tmp) } catch (_cleanupFailed) {}
  }
}

async function main() {
  for (const target of targets) await prepare(target)
}

main().catch((error) => {
  console.error('prepare-caddy: ' + String((error && error.message) || error))
  process.exit(1)
})
