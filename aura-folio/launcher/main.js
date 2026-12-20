// AuraFolio launcher — Electron main process.
//
// Why Electron and not Tauri: this machine's Rust toolchain is
// x86_64-pc-windows-gnu backed by LLVM-MinGW (no libgcc/libgcc_eh) and the MSVC
// toolchain has no link.exe; both fail at link time. The Tauri scaffold stays in
// launcher-tauri/ as a record.
//
// M5 coverage:
//   C5.1  own one dsh child, read its `dsh web: <url>` line, open the window
//   C5.2  kill the whole child tree on quit; reap stale dsh on next start
//   C5.3  single instance
//   C5.4  restart with backoff; local reconnect page while dsh is away
//   C5.5  tray, autostart toggle, window-state memory
//   C5.6  version gate against the shipped engines.dsh range (known-good is advice)
//   D1    bootstrap the shared web profile (plugin add initializes it) and install the bundle packages
const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, session, nativeTheme, shell } = require('electron')
const platform = require('./platform')
const { createRemote, shouldAutoResume } = require('./remote')
const { createUnreadStore } = require('./unread-store')
const ipv6 = require('./ipv6')
const { createUpdater, isNsisInstall } = require('./update')
const { parseVersion, satisfiesDsh, readSupportRange } = require('./dsh-compat')
const { resolveHome } = require('./dsh-home')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
// Loaded per call, not once at startup: bridge.js and workspace-scope.js are the
// parts that will change most often, and a cached require would make every
// change need another restart.
const BRIDGE_PATH = require.resolve('./bridge')
const SCOPE_PATH = require.resolve('./workspace-scope')
function loadBridge() {
  try {
    // bridge.js requires workspace-scope.js; drop both so a page reload picks up
    // scope edits too, not just bridge edits.
    delete require.cache[SCOPE_PATH]
    delete require.cache[BRIDGE_PATH]
    return require(BRIDGE_PATH)
  } catch (error) {
    log('bridge load failed: ' + error.message)
    return { drain: () => [] }
  }
}
/** The registry parser alone, for the roots cache; same reload rule as the bridge. */
function loadScope() {
  delete require.cache[SCOPE_PATH]
  return require(SCOPE_PATH)
}

// Default to the browser's shipped `web` profile, so the browser and desktop share
// one set of sessions, credentials, pstack/model settings and plugin selections.
// AURAFOLIO_PROFILE stays as an explicit override for development or a custom profile.
const PROFILE = process.env.AURAFOLIO_PROFILE || 'web'
// DSH reserves these shipped profile names: --from-default-profile refuses them as a
// target. Keep this in sync with @deepseek-ai/dsh-official-bundles PROFILE_TEMPLATES.
// Only the explicit custom-profile path below consults it; the default `web` path
// lets `dsh plugin add` initialize the user layer from the shipped template.
const SHIPPED_PROFILES = new Set(['acp', 'web', 'headless', 'sdk', 'sdk-preset', 'sdk-minimal'])
// Share the browser's ~/.dsh. An older launcher-owned home is adopted into it
// after the exclusive-Host check in tryStart, when no live Host owns that home.
const SHARED_DSH_HOME = path.join(platform.homeDir(), '.dsh')
const FOLO_DSH_HOME = path.join(platform.appDataDir(), 'AuraFolio', 'dsh-home')
let HOME =
  process.env.AURAFOLIO_HOME ||
  process.env.DSH_HOME ||
  (fs.existsSync(SHARED_DSH_HOME) ? SHARED_DSH_HOME : FOLO_DSH_HOME)
// AuraFolio's own state (review switch, loop tasks) must live under the SAME home
// the Host reads: the review plugin reads <DSH_HOME>/aurafolio/review.json. The old
// constant was built from ~/.dsh regardless of HOME, so the switch was written where
// nothing reads it — and its mkdir created ~/.dsh, silently changing the home a
// later launch would pick.
let AURAFOLIO_HOME = path.join(HOME, 'aurafolio')

// 独立审查的读写面（与宿主插件同一份文件）：徽标只读结论，设置页只写开关。
function reviewRead() {
  const out = { enabled: true, auto: true, minIntervalMs: 60000, reviews: [] }
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(AURAFOLIO_HOME, 'review.json'), 'utf8'))
    out.enabled = cfg.enabled !== false
    out.auto = cfg.auto !== false
    out.minIntervalMs = Number(cfg.minIntervalMs) > 0 ? Number(cfg.minIntervalMs) : 60000
  } catch (_noSwitch) {}
  try {
    const lines = fs.readFileSync(path.join(AURAFOLIO_HOME, 'reviews.jsonl'), 'utf8').trim().split('\n').filter(Boolean).slice(-20)
    for (const line of lines) {
      try { out.reviews.push(JSON.parse(line)) } catch (_badLine) {}
    }
  } catch (_noReviews) {}
  return out
}
function reviewSet(enabled) {
  const current = reviewRead()
  try {
    fs.mkdirSync(AURAFOLIO_HOME, { recursive: true })
    fs.writeFileSync(
      path.join(AURAFOLIO_HOME, 'review.json'),
      JSON.stringify({ enabled: Boolean(enabled), auto: current.auto, minIntervalMs: current.minIntervalMs }, null, 2),
    )
  } catch (error) {
    return { ...reviewRead(), error: String((error && error.message) || error) }
  }
  return reviewRead()
}

// Sharing HOME carries the session history over, which is the whole point of
// replacing the browser. Two Hosts on one machine still collide
// (session/create answers 403), so the exclusive-host guard below refuses to
// start while another dsh is running.
// dsh persists its workspace registry as the `workspace` storage-json unit under
// this home. It is the file bridge's only trusted source of writable roots.
let WORKSPACE_STORE = path.join(HOME, 'storages', 'workspace.json')

function applyHome(next) {
  if (next === HOME) return
  HOME = next
  AURAFOLIO_HOME = path.join(HOME, 'aurafolio')
  WORKSPACE_STORE = path.join(HOME, 'storages', 'workspace.json')
}

// Packaged builds carry the packages as resources; the portable dist keeps them
// beside app/; the env var wins for a hand-wired install.
const PACKAGES =
  process.env.AURAFOLIO_PACKAGES ||
  (fs.existsSync(path.join(__dirname, '..', 'packages'))
    ? path.join(__dirname, '..', 'packages')
    : path.join(process.resourcesPath || __dirname, 'packages'))
// Derived from the directory, not hand-maintained: this list and package.ps1's used
// to drift, and a package that exists in source but not here is never linked into the
// profile (the bundle row then fails to load). `context` is the retired memory tool.
const PACKAGE_NAMES = (() => {
  try {
    return fs
      .readdirSync(PACKAGES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'context')
      .filter((entry) => fs.existsSync(path.join(PACKAGES, entry.name, 'package.json')))
      .map((entry) => entry.name)
      .sort()
  } catch (_unreadablePackages) {
    return ['bundle', 'cardea', 'core', 'loop', 'memory', 'rail', 'review', 'settings', 'theme', 'tools']
  }
})()

// A fixed port keeps the page origin stable, which is what makes browser-local
// preferences (theme, rail layers) survive a restart. Fall back to an ephemeral
// port when 1830 is taken: preferences then reset, so it is logged.
const PREFERRED_PORT = Number(process.env.AURAFOLIO_PORT || 1830)

const START_TIMEOUT_MS = 180000
// The shell polls the page queue for bridge ops; the build probe waits for the
// first paint to report which client bundle actually loaded.
const WATCH_POLL_MS = 300
const BUILD_PROBE_DELAY_MS = 1500
const BACKOFF_BASE_MS = 1000
const BACKOFF_MAX_MS = 30000

// The window and the tray must show the same mark, and it must be the official
// one: the packed-in whale (dsh-web-frontend icon-192.png), not a hand-drawn glyph.
// AuraFolio's own mark: three offset slabs with an accent dot. It is drawn here,
// not borrowed, so no third-party logo ships with the app. The plate variant keeps
// the glyph visible on both light and dark taskbars.
const APP_ICON = path.join(__dirname, 'assets', 'folio-plate-1024.png')
const TRAY_ICON = path.join(__dirname, 'assets', 'folio-plate-32.png')

let win = null
let tray = null
let remote = null
// The URL dsh printed, token included: the remote proxy appends that token itself so
// it never appears in the QR code.
let hostUrl = ''
// Workspace roots cached from dsh's persisted registry; null means no trusted
// list has been read yet, which refuses every bridge write (fail-closed).
let workspaceRoots = null
let workspaceRootsMtime = 0
let workspaceRootsFailure = ''

// Attention state: a finished turn marks the taskbar and the title until focus returns.
let baseTitle = 'AuraFolio'
let alerting = false
let child = null
let waiting = null
let restartTimer = null
let splashTicker = null
let saveTimer = null
let attempts = 0
let quitting = false
let autoStart = false
// Why a persisted phone-access preference did not come back automatically. The
// panel reads it through remote-status instead of reporting a silent failure.
let phoneAccessError = ''
let phoneResuming = false
// The user-facing reason the last package bootstrap failed, when dsh itself
// printed a cause (exit 127 = pnpm missing). Cleared at the start of every attempt.
let bootstrapFailure = ''
let updater = null

// Launcher output used to go to stderr only, which `start` swallows — leaving no
// record of whether a launch cleared the cache, which URL it loaded, or which
// build the Host served. Everything of that kind goes to a file the user can send.
function logPath() {
  return path.join(app.getPath('userData'), 'launcher.log')
}

// That file only ever grew (150 KB after a few weeks), so it rotates at 5 MB: the
// old log becomes launcher.log.1 and a fresh one starts. The size is cached and
// advanced by what is appended, so the normal path costs no stat per line.
const LOG_MAX_BYTES = 5 * 1024 * 1024
let logBytes = -1

/** Start a fresh log; a rename the OS refuses must not swallow the line. */
function rotateLog(file) {
  try {
    fs.renameSync(file, file + '.1')
  } catch (_held) {
    /* another launcher may hold the file open: keep appending to the big one */
  }
  logBytes = 0
}

function log(message) {
  const line = '[' + new Date().toISOString().slice(11, 19) + '] ' + message
  console.error('[aurafolio] ' + message)
  const file = logPath()
  try {
    if (logBytes < 0) {
      try {
        logBytes = fs.statSync(file).size
      } catch (_absent) {
        logBytes = 0
      }
    }
    if (logBytes > LOG_MAX_BYTES) rotateLog(file)
    const text = line + '\n'
    fs.appendFileSync(file, text)
    logBytes += Buffer.byteLength(text)
  } catch (_unwritable) {
    /* logging must never break the launcher */
  }
}

function statePath() {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), 'utf8'))
  } catch (_missing) {
    return {}
  }
}

function writeState(next) {
  try {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true })
    fs.writeFileSync(statePath(), JSON.stringify(next, null, 2))
  } catch (error) {
    log('state save failed: ' + error.message)
  }
}

function saveBounds() {
  if (!win || win.isDestroyed() || win.isMinimized()) return
  const bounds = win.getBounds()
  writeState({ ...readState(), ...bounds, autoStart })
}

function scheduleSaveBounds() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    saveBounds()
  }, 400)
}

function reconnectPage() {
  return path.join(__dirname, 'ui', 'reconnect.html')
}

function startingPage() {
  return path.join(__dirname, 'ui', 'starting.html')
}

function busyPage() {
  return path.join(__dirname, 'ui', 'busy.html')
}

/**
 * Ports of dsh hosts that are already running (any profile). A second Host on
 * one machine degrades the API gateway: `/api/session/create` answers 403, so a
 * conversation can never start. Detecting that here turns a confusing silent
 * failure into a sentence the user can act on.
 */
function findOtherHosts() {
  return platform.findOtherHostPorts(PROFILE)
}

/**
 * Run one dsh subcommand through the platform seam and resolve with its output
 * (never rejects). A GUI-launched app on macOS inherits none of the login shell's
 * PATH, so a bare `dsh` spawned through a shell fails exactly where the platform
 * module already knows the resolved binary; spawnHost is that one resolution.
 */
function runDsh(args, env = {}) {
  return new Promise((resolve) => {
    const proc = platform.spawnHost(args, { ...process.env, ...env })
    let out = ''
    let err = ''
    proc.stdout.on('data', (chunk) => {
      out += chunk
    })
    proc.stderr.on('data', (chunk) => {
      err += chunk
    })
    proc.on('error', () => resolve({ code: -1, out, err }))
    proc.on('exit', (code) => resolve({ code, out, err }))
  })
}

function killTree(pid) {
  return platform.killTree(pid)
}

function hostStatePath() {
  return path.join(app.getPath('userData'), 'host.json')
}

function readHostState() {
  try {
    return JSON.parse(fs.readFileSync(hostStatePath(), 'utf8'))
  } catch (_missing) {
    return null
  }
}

function writeHostState(state) {
  try {
    fs.mkdirSync(path.dirname(hostStatePath()), { recursive: true })
    fs.writeFileSync(hostStatePath(), JSON.stringify(state))
  } catch (error) {
    log('host state write failed: ' + error.message)
  }
}

function clearHostState() {
  try {
    fs.rmSync(hostStatePath(), { force: true })
  } catch (_missing) {
    /* nothing to remove */
  }
}

/**
 * Reap the dsh a previous launcher run left behind.
 *
 * Only the pid we recorded last time is considered. Matching every node process
 * on its profile string used to sweep a *running* AuraFolio's host — which is
 * exactly what a second launch from another directory would do.
 */
function cleanupStale() {
  const recorded = readHostState()
  clearHostState()
  if (!recorded || !Number.isInteger(recorded.pid)) return Promise.resolve()
  return platform.killStaleHost(recorded.pid, PROFILE).then((killed) => {
    if (killed) log('reaped stale dsh pid ' + recorded.pid)
  })
}

async function checkVersion() {
  let range
  try {
    range = readSupportRange(PACKAGES)
  } catch (error) {
    log('version check: cannot read the supported range: ' + error.message)
    dialog.showErrorBox(
      'AuraFolio：无法检查 DSH 兼容性',
      '读取随包的兼容区间失败：' +
        error.message +
        '\n\n请重新安装 AuraFolio 后再试。',
    )
    return false
  }
  let known = null
  try {
    known = JSON.parse(fs.readFileSync(path.join(__dirname, 'known-good.json'), 'utf8'))
  } catch (error) {
    log('version check: cannot read known-good.json: ' + error.message)
  }
  const recommendedText =
    known && typeof known.dsh === 'string' ? known.dsh.trim() : ''
  const result = await runDsh(['--version'], { DSH_HOME: HOME })
  const version = parseVersion(result.out || '')
  if (!version) {
    const detail = String(result.err || result.out || '').trim().slice(-800)
    log('version check: no parsable dsh version (code ' + result.code + '): ' + detail)
    dialog.showErrorBox(
      'AuraFolio：无法读取 DSH 版本',
      'dsh --version 没有返回可识别的版本号，AuraFolio 已停止启动。\n\n' +
        'AuraFolio 不随包 Node 或 DSH，需要你先安装 Node 和官方 DSH，并且可以联网。' +
        '请确认终端里 dsh --version 可用。\n\n' +
        '安装 Node 后，先运行 npm prefix -g 查看 npm 全局前缀，再在终端安装官方 DSH：\n' +
        '  npm install -g --prefix "<npm 全局前缀>" @deepseek-ai/dsh@' +
        (recommendedText || '<版本>') +
        '\n如果 npm 警告依赖安装脚本被跳过（npm 11.19+），按提示加上 --allow-scripts=... 重试。\n\n' +
        (detail ? '输出：\n' + detail + '\n\n' : '') +
        '修复后从托盘菜单选择「重新检测并启动」。',
    )
    return false
  }
  if (satisfiesDsh(version, range)) {
    if (recommendedText && version.version !== recommendedText) {
      log(
        'dsh ' + version.version + ' is supported by ' + range +
          '; keeping it (recommended baseline ' + recommendedText + ')',
      )
    } else {
      log('version ok: ' + version.version + ' (' + range + ')')
    }
    return true
  }
  const baseline = recommendedText ? parseVersion(recommendedText) : null
  const canRecommend =
    baseline && baseline.version !== version.version && satisfiesDsh(baseline, range)
  const message = [
    '当前 dsh 版本：' + version.version,
    '支持范围：' + range + '（来自随包的 engines.dsh）',
    ...(canRecommend ? ['推荐基线：' + baseline.version] : []),
    '',
    '这个版本不在支持范围内，AuraFolio 已停止启动。继续启动可能导致插件被禁用，或 Host 启动失败。',
    '支持区间内的其他版本会照常启动，不会再弹出版本提示。',
    '',
    ...(canRecommend
      ? [
          '修复方式（npm prefix -g 可查看 npm 全局前缀；在终端里用安装 dsh 时的同一个前缀重装）：',
          '  npm install -g --prefix "<npm 全局前缀>" @deepseek-ai/dsh@' + baseline.version,
          '如果 npm 警告有依赖安装脚本被跳过（npm 11.19+），再执行它给出的 --allow-scripts=... 命令，' +
            '并同样加上 --prefix "<npm 全局前缀>"（或用于 npm rebuild --global --prefix "<npm 全局前缀>" --allow-scripts=<列表>）。',
          'Windows 上 dsh.cmd 所在目录就是该前缀。安装后从托盘菜单选择「重新检测并启动」。',
        ]
      : ['随包的推荐基线不可用或不在支持范围内，请重新安装 AuraFolio 或修正随包元数据。']),
  ].join('\n')
  log(
    'version unsupported: running ' + version.version + ', supported ' + range +
      ', recommended ' + (canRecommend ? baseline.version : 'unknown'),
  )
  dialog.showErrorBox('AuraFolio：DSH 版本不兼容', message)
  return false
}

/**
 * The realpath of a directory, or '' when it does not exist. Used to compare a
 * profile's `link:` target with the payload that this launch carries: pnpm writes
 * link targets as paths, and two copies of the same package are only the same
 * bytes when their real paths agree.
 * @param {string} value
 * @returns {string}
 */
function realPath(value) {
  try {
    return fs.realpathSync(value)
  } catch (_missing) {
    return ''
  }
}

/**
 * Why a profile dependency does not point at this payload's package directory:
 * '' when it does, 'missing' when the dependency is absent, 'stale' otherwise.
 * dsh records local installs as `link:`/`file:` paths, relative to the profile
 * dir or absolute (`~` is the home directory); a registry spec is stale here
 * because these packages are meant to load the files shipped beside the launcher.
 * @param {unknown} spec
 * @param {string} targetDir
 * @param {string} profileDir
 * @returns {''|'missing'|'stale'}
 */
function packageLinkProblem(spec, targetDir, profileDir) {
  const raw = String(spec || '')
  if (raw === '') return 'missing'
  const match = /^(?:link|file):(.+)$/.exec(raw)
  if (!match) return 'stale'
  let target = match[1]
  if (target === '~') target = platform.homeDir()
  else if (target.startsWith('~/') || target.startsWith('~\\')) target = path.join(platform.homeDir(), target.slice(2))
  if (!path.isAbsolute(target)) target = path.resolve(profileDir, target)
  const want = realPath(targetDir)
  const got = realPath(path.resolve(target))
  if (want === '' || got === '') return 'stale'
  const same = process.platform === 'win32' ? want.toLowerCase() === got.toLowerCase() : want === got
  return same ? '' : 'stale'
}

/** First run: ensure the profile exists and install/link the bundle packages. */
async function bootstrap() {
  bootstrapFailure = ''
  fs.mkdirSync(HOME, { recursive: true })
  const profileDir = path.join(HOME, 'profiles', PROFILE)
  const profileManifest = path.join(profileDir, 'package.json')
  // `--from-default-profile` only replaces a *custom* profile. For a shipped profile
  // such as web, DSH 0.3 rejects the command when the target name is also shipped.
  // Let the plugin install below initialize the shipped/user layer from its own
  // template; an existing layer (pstack, model settings, UI settings) is preserved.
  // A custom AURAFOLIO_PROFILE keeps the explicit creation path.
  if (!SHIPPED_PROFILES.has(PROFILE.toLowerCase()) && !fs.existsSync(profileManifest)) {
    log('first run: creating custom profile ' + PROFILE + ' from the web template')
    const created = await runDsh(
      ['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'],
      { DSH_HOME: HOME },
    )
    if (created.code !== 0) {
      log('profile bootstrap failed: ' + (created.err || created.out || '').slice(0, 400))
      return false
    }
  }
  // AuraFolio's own packages plus any extra plugin a machine declares in
  // extra-plugins.json (AuraCardea, aura-basetools-dsh, …): those are part of the
  // product experience here, but they live outside this repo.
  // Extras may be declared next to the app (a development checkout) or in userData
  // (a packaged install, where the app directory is replaced on every update).
  // Both are read; the union is de-duplicated. Missing entries are logged instead
  // of silently disappearing, which is what made the old file look machine-bound.
  const extrasFiles = [
    path.join(__dirname, 'extra-plugins.json'),
    path.join(app.getPath('userData'), 'extra-plugins.json'),
  ]
  const extras = []
  for (const file of extrasFiles) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Array.isArray(parsed)) continue
      for (const dir of parsed) {
        if (typeof dir === 'string' && dir !== '' && !extras.includes(dir)) extras.push(dir)
      }
    } catch (_missing) {
      /* absent is normal: neither file is required */
    }
  }
  const present = extras.filter((dir) => {
    if (fs.existsSync(path.join(dir, 'package.json'))) return true
    log('extra plugin skipped (no package.json): ' + dir)
    return false
  })
  const dirs = PACKAGE_NAMES.map((name) => path.join(PACKAGES, name))
    .concat(present)
    .filter((dir) => fs.existsSync(path.join(dir, 'package.json')))
  if (dirs.length === 0) {
    log('no packages found under ' + PACKAGES)
    return false
  }
  // Skip the install when every package is already linked to THIS payload:
  // running a package manager on every launch rewrites the profile lockfile for
  // no reason and adds seconds to startup. A dependency NAME is not proof of the
  // target: a profile linked by another checkout (or an older dist/) keeps its
  // own `link:` path, so the Host would load those stale bytes instead of the
  // ones shipped with this launcher. Compare realpaths and relink the stale set.
  const expected = []
  for (const dir of dirs) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      const name = String((manifest && manifest.name) || '')
      if (name !== '') expected.push({ name, dir: path.resolve(dir) })
    } catch (_unreadable) {
      /* the existence filter above already refused an unreadable package */
    }
  }
  let dependencies = {}
  let selectedBundles = []
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'))
    dependencies = (manifest && manifest.dependencies) || {}
    selectedBundles =
      manifest && manifest.dsh && manifest.dsh.profile && Array.isArray(manifest.dsh.profile.bundles)
        ? manifest.dsh.profile.bundles
        : []
  } catch (_unreadable) {
    /* first run: the install below creates the profile manifest */
  }
  const bundle = expected.find((item) => item.name === '@aurafolio/bundle')
  if (bundle === undefined) {
    log('AuraFolio bundle package missing from ' + PACKAGES)
    bootstrapFailure = 'AuraFolio 安装包内缺少 @aurafolio/bundle，无法加载界面。'
    return false
  }
  const bundleSelected = selectedBundles.includes('@aurafolio/bundle')
  const stale = expected
    .map((item) => ({ ...item, problem: packageLinkProblem(dependencies[item.name], item.dir, profileDir) }))
    .filter((item) => item.problem !== '')
  if (stale.length === 0 && bundleSelected) {
    log('packages already linked (' + expected.length + ')')
    return true
  }
  for (const item of stale) {
    log(
      'package ' +
        (item.problem === 'missing' ? 'not linked' : 'linked elsewhere') +
        ': ' + item.name + ' (' + (dependencies[item.name] || 'absent') + ' -> ' + item.dir + ')',
    )
  }
  if (!bundleSelected) log('AuraFolio bundle is linked but not selected; selecting @aurafolio/bundle')
  const installDirs = stale.map((item) => item.dir)
  if (!bundleSelected && !installDirs.includes(bundle.dir)) installDirs.push(bundle.dir)
  const installed = await runDsh(
    ['plugin', '--profile', PROFILE, 'add', ...installDirs],
    { DSH_HOME: HOME },
  )
  if (installed.code !== 0) {
    const detail = (installed.err || installed.out || '').trim().slice(0, 400)
    // dsh forwards `plugin add` to pnpm, and 127 is the shell's "command not
    // found"; dsh already wrote the cause to stderr. A clean machine has dsh but
    // not pnpm, and the generic "dsh runtime failed" box gave the user nothing to
    // act on. Keep dsh's own words in the reason the launch dialog shows.
    if (installed.code === 127) {
      bootstrapFailure =
        '插件安装需要 pnpm，但当前环境找不到它（dsh plugin add 退出码 127）。\n\n' +
        '安装 pnpm 后重启 AuraFolio：\n' +
        '  npm install -g pnpm\n' +
        'Node 自带的 corepack 也可以：\n' +
        '  corepack enable pnpm\n\n' +
        'dsh 输出：\n' +
        detail
    }
    log('package install failed: ' + detail)
    return false
  }
  // `dsh plugin add` selects the bundle it installs, but the bundle selection is
  // the one thing that decides whether any AuraFolio UI loads at all. Verify it
  // instead of trusting a successful pnpm run (a user can unselect the bundle in
  // the plugin manager while every dependency stays correctly linked).
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'))
    const selected = manifest && manifest.dsh && manifest.dsh.profile && manifest.dsh.profile.bundles
    if (!Array.isArray(selected) || !selected.includes('@aurafolio/bundle')) {
      log('package install succeeded but @aurafolio/bundle is still not selected')
      bootstrapFailure = 'AuraFolio 插件已安装，但未在 DSH profile 中启用 @aurafolio/bundle。'
      return false
    }
  } catch (_unreadableManifest) {
    log('package install succeeded but the profile manifest could not be read')
    bootstrapFailure = 'AuraFolio 插件已安装，但无法读取 DSH profile 清单。'
    return false
  }
  log('packages ready (' + installDirs.length + ' linked/selected, ' + expected.length + ' total)')
  return true
}

/**
 * Advance the splash's step list. `step` is one of env / version / packages / host /
 * window; `state` is pending / active / done / error. A ticking seconds counter was
 * the only feedback before, which says "alive" but not "how far".
 */
function splashStep(step, state, detail) {
  if (!win || win.isDestroyed()) return
  win.webContents
    .executeJavaScript(
      'window.__aurafStage && window.__aurafStage(' +
        JSON.stringify(String(step)) +
        ',' +
        JSON.stringify(String(state)) +
        ',' +
        JSON.stringify(String(detail || '')) +
        ')',
    )
    .catch(() => {})
}

function showReconnect() {
  if (win && !win.isDestroyed()) {
    win.loadFile(reconnectPage()).catch(() => {})
    if (!win.isVisible()) win.show()
  }
}

/**
 * The window exists from the first moment, so a slow bootstrap or a failed page
 * load still leaves the user looking at a window that explains itself instead of
 * a silent no-op ("double-clicked, nothing happened").
 */
function showStarting() {
  const target = createWindow()
  if (!target) return
  target.loadFile(startingPage(), { query: { theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' } }).catch((error) => log('starting page failed: ' + error.message))
  if (!target.isVisible()) target.show()
}

function focusWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow() {
  if (win && !win.isDestroyed()) return win
  const saved = readState()
  win = new BrowserWindow({
    width: typeof saved.width === 'number' ? saved.width : 1280,
    height: typeof saved.height === 'number' ? saved.height : 880,
    x: typeof saved.x === 'number' ? saved.x : undefined,
    y: typeof saved.y === 'number' ? saved.y : undefined,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#141416',
    icon: APP_ICON,
    title: 'AuraFolio',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })
  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.show()
  })
  // The rail bundle publishes `window.__aurafBridge` only inside the desktop shell;
  // it needs this marker because the same bundle also runs in a plain browser, where
  // a file bridge would be a dead queue. `dom-ready` fires again on every reload
  // (hot reload, crash restore), so the flag is re-applied without extra wiring.
  win.webContents.on('dom-ready', () => {
    win.webContents.executeJavaScript('window.__AURAFOLIO_DESKTOP__ = true').catch((error) => {
      log('desktop marker failed: ' + error.message)
    })
  })
  // The taskbar dot and the title bullet are attention cues, not a state badge.
  // The page normally clears them, but a lost message must not leave the dot on
  // forever: coming back to the window is the user's acknowledgement.
  win.on('focus', () => {
    if (!alerting || !win || win.isDestroyed()) return
    alerting = false
    try {
      win.flashFrame(false)
      platform.clearAttention(win)
      win.setTitle(baseTitle)
    } catch (_attentionClearError) {}
  })
  // The page owns a session title (e.g. "读取会话内容 — DeepSeek Harness"); keep
  // AuraFolio's name in front of it instead of replacing the window title.
  win.on('page-title-updated', (event, pageTitle) => {
    event.preventDefault()
    const raw = String(pageTitle || '').trim()
    const clean = raw
      .replace(/\s*[—–-]\s*DeepSeek Harness\s*$/, '')
      .replace(/^DeepSeek Harness$/, '')
      .replace(/^AuraFolio\s*·\s*/, '')
      .replace(/^AuraFolio$/, '')
      .trim()
    baseTitle = clean ? 'AuraFolio · ' + clean : 'AuraFolio'
    if (win && !win.isDestroyed()) win.setTitle(alerting ? '● ' + baseTitle : baseTitle)
  })
  win.on('resize', scheduleSaveBounds)
  win.on('move', scheduleSaveBounds)
  win.webContents.on('did-fail-load', (_event, code, description, failedUrl) => {
    log('page load failed (' + code + ' ' + description + '): ' + failedUrl)
    showReconnect()
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone: ' + (details && details.reason))
    showReconnect()
  })
  win.on('close', (event) => {
    saveBounds()
    // Closing the window keeps AuraFolio alive in the tray; only the tray's
    // "退出" (or app.quit) actually ends the process and its dsh child.
    if (!quitting) {
      event.preventDefault()
      win.hide()
    }
  })
  win.on('closed', () => {
    win = null
  })
  return win
}

/**
 * Workspace roots for the file bridge. dsh persists its registry as the
 * `workspace` storage-json unit at <DSH_HOME>/storages/workspace.json; that is
 * the trusted list of projects whose `.aurafolio/` sidecars may be written. The
 * page never supplies a root: it only names a path, and bridge.js checks it
 * against this list. If the list cannot be read, every write is refused.
 * @param {boolean} [force] read even when the cache and store mtime agree
 */
function ensureWorkspaceRoots(force) {
  let storeStat = null
  try {
    storeStat = fs.statSync(WORKSPACE_STORE)
  } catch (error) {
    // No readable registry means no trusted roots: drop the cache and refuse.
    failWorkspaceRoots(error)
    return
  }

  if (!force && workspaceRoots !== null && storeStat.mtimeMs === workspaceRootsMtime) return
  try {
    const roots = loadScope().loadRoots(WORKSPACE_STORE)
    const changed =
      workspaceRoots === null ||
      workspaceRoots.length !== roots.length ||
      workspaceRoots.some((root, index) => root !== roots[index])
    workspaceRoots = roots
    workspaceRootsMtime = storeStat.mtimeMs
    workspaceRootsFailure = ''
    if (changed) {
      log('workspace roots: ' + roots.length + ' registered' + (roots.length > 0 ? ' (' + roots.join('; ') + ')' : ''))
    }
  } catch (error) {
    failWorkspaceRoots(error)
  }
}

/** Record why no trusted roots are available, once per distinct reason. */
function failWorkspaceRoots(error) {
  workspaceRoots = null
  const message = String((error && error.message) || error)
  if (message === workspaceRootsFailure) return
  workspaceRootsFailure = message
  log('workspace roots unavailable (' + message + '); bridge writes refused (fail-closed)')
}

// Extensions that launch code rather than display content: `shell.openPath` hands
// the file to its default handler, and on Windows a .js/.vbs/.bat double-click runs
// a script. A transcript path is data, so these are refused before the OS sees them.
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.msi', '.msc', '.cpl', '.scr', '.pif', '.lnk', '.sh', '.command', '.jar', '.app',
])

/**
 * Why `shell.openPath` must not run on this path, or '' when it may.
 *
 * The renderer is untrusted: it may hand over an existing path inside a registered
 * workspace only, and never something the OS would execute. The allowlist itself is
 * workspace-scope.js's `withinRoot`, the same rule the file bridge already uses.
 * @param {string} target
 * @returns {string}
 */
function openRefusal(target) {
  if (target === '') return 'missing path'
  if (!path.isAbsolute(target)) return 'path must be absolute'
  const resolved = path.resolve(target)
  if (!loadScope().withinRoot(workspaceRoots || [], resolved)) {
    return 'path is outside the registered workspaces'
  }
  const extension = path.extname(resolved).toLowerCase()
  if (EXECUTABLE_EXTENSIONS.has(extension)) return 'refusing to open an executable: ' + extension
  return ''
}

/* ---- IPv6 direct self-test -------------------------------------------------
 * One state machine owns "enable and test": detection, firewall, proxy on `::`,
 * then a 60-second wait for the first paired request. It lives in the main
 * process so closing the panel does not lose the verdict, and the proxy is
 * always stopped on timeout.
 */
let direct6Test = null

function clearDirect6Timers() {
  if (!direct6Test) return
  if (direct6Test.timer) {
    clearTimeout(direct6Test.timer)
    direct6Test.timer = null
  }
  if (direct6Test.poll) {
    clearInterval(direct6Test.poll)
    direct6Test.poll = null
  }
}

function cancelDirect6Test() {
  clearDirect6Timers()
  direct6Test = null
}

/** Stop whatever phone access is running and forget the test. */
function stopPhoneAccess(reason) {
  clearDirect6Timers()
  direct6Test = null
  if (remote) remote.stop(reason)
  if (reason === 'user') {
    // The explicit stop is the only action that turns persistence off. A host
    // restart or an app quit keeps the preference so the next host can resume.
    phoneAccessError = ''
    writeState({ ...readState(), remotePref: false })
  } else if (reason === 'host restart') {
    phoneAccessError = ''
  }
}

/** The saved pairing secret, or '' when there is none (or it is malformed). */
function persistedPairing() {
  const value = String(readState().remotePairing || '')
  return /^[a-f0-9]{36}$/.test(value) ? value : ''
}

/**
 * The phone credential must outlive the process; see remote.start({ pairing }).
 * `state` is any object carrying a pairing secret, so both a remote snapshot and
 * the remote module's persistence hook can call this.
 */
function rememberPairing(state) {
  const value = String((state && state.pairing) || '')
  if (!/^[a-f0-9]{36}$/.test(value)) return
  const saved = readState()
  if (saved.remotePairing !== value) writeState({ ...saved, remotePairing: value })
}

/**
 * The loop plugin's state (`<DSH_HOME>/aurafolio/`), read-only for the clients:
 * the desk asks through the file bridge, the phone through the LAN proxy. Tasks
 * are created and stopped by the `/loop` command, never by a click here — the
 * Host owns scheduling, the UI only reports it.
 */
function loopState() {
  const dir = path.join(HOME, 'aurafolio')
  const readJson = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (_missingOrBroken) {
      return fallback
    }
  }
  const raw = readJson(path.join(dir, 'loop-tasks.json'), [])
  const tasks = (Array.isArray(raw) ? raw : []).slice(0, 200).map((task) => ({
    id: String(task.id || ''),
    sessionId: String(task.sessionId || ''),
    dynamic: task.dynamic === true,
    intervalMs: Number(task.intervalMs) || 0,
    nextRunAt: Number(task.nextRunAt) || 0,
    runs: Number(task.runs) || 0,
    awaitingDelay: task.awaitingDelay === true,
    prompt: String(task.prompt || '').slice(0, 120),
    lastDelayReason: String(task.lastDelayReason || '').slice(0, 120),
  }))
  return { tasks }
}

/**
 * The shared unread set lives next to the launcher's other state: both the desk
 * (file bridge) and the phone (LAN proxy) read and write this one file.
 */
function unreadStoreFile() {
  return createUnreadStore(path.join(app.getPath('userData'), 'unread.json'))
}

/** Revoke: forget the credential so the next start mints a new one. */
function forgetPairing() {
  const saved = readState()
  if (saved.remotePairing === undefined) return
  writeState({ ...saved, remotePairing: '' })
}

/**
 * The LAN port is part of the phone's URL, so it has to outlive the process too: a
 * fresh random port on every start would strand every handset that already scanned
 * once, which is exactly what "scan once and stay connected" cannot allow.
 */
function persistedLanPort() {
  const value = Number(readState().remoteLanPort || 0)
  return Number.isFinite(value) && value > 0 && value < 65536 ? value : 0
}

function rememberLanPort(port) {
  const value = Number(port) || 0
  if (value <= 0) return
  const saved = readState()
  if (saved.remoteLanPort !== value) writeState({ ...saved, remoteLanPort: value })
}

function markPhoneAccessEnabled(mode) {
  const nextMode =
    mode === 'direct6' ? 'direct6' : mode === 'auto' ? 'auto' : mode === 'lan' ? 'lan' : 'tunnel'
  writeState({ ...readState(), remotePref: true, remoteMode: nextMode })
}

/**
 * The panel's one status read. It merges the live remote state with the saved
 * preference and the last auto-resume error, so a failed self-heal is visible
 * instead of looking like "the app forgot my setting".
 */
function remoteStatusPayload() {
  const saved = readState()
  const state = remote ? remote.state() : { active: false, phase: 'idle' }
  return {
    ...state,
    pref: saved.remotePref === true,
    savedMode: saved.remoteMode || '',
    resumeError: phoneAccessError,
    platform: process.platform,
  }
}

/** The stable address a detection chose, with a shape the caller can log. */
function chosenAddress(detection) {
  if (!detection) return null
  if (detection.chosen && detection.chosen.address) return detection.chosen
  const first = detection.addresses && detection.addresses[0]
  return first ? { ...first, reason: detection.addressReason || '' } : null
}

function direct6Snapshot() {
  if (!direct6Test) return { phase: 'idle', remote: remote ? remote.state() : { active: false } }
  return {
    phase: direct6Test.phase,
    startedAt: direct6Test.startedAt || 0,
    deadline: direct6Test.deadline || 0,
    verifiedAt: direct6Test.verifiedAt || 0,
    detection: direct6Test.detection || null,
    failure: direct6Test.failure || null,
    firewall: direct6Test.firewall || null,
    remote: remote ? remote.state() : { active: false },
  }
}

async function direct6DetectPayload() {
  const detection = await ipv6.detect({ addressDetails: process.platform === 'win32' })
  const plan = ipv6.firewallPlan(process.platform, process.execPath)
  const saved = readState()
  return {
    ok: true,
    detection,
    chosen: chosenAddress(detection),
    failure: detection.supported ? null : ipv6.detectionFailure(detection),
    pref: saved.direct6 === true || saved.remotePref === true,
    platform: process.platform,
    firewall: { mode: plan.mode, rule: plan.rule || '', note: plan.note || '' },
    test: direct6Snapshot(),
  }
}

function direct6StatusPayload() {
  const saved = readState()
  return {
    ok: true,
    pref: saved.direct6 === true || saved.remotePref === true,
    ...direct6Snapshot(),
    remoteStatus: remoteStatusPayload(),
  }
}

/**
 * "Enable and test": detection -> firewall -> proxy on :: -> wait for a paired
 * request. Success saves the direct6 preference; a timeout stops the proxy and
 * leaves the preference untouched.
 */
async function startDirect6Test() {
  if (!remote) throw new Error('远程模块尚未初始化')
  clearDirect6Timers()
  direct6Test = null
  const detection = await ipv6.detect({ addressDetails: process.platform === 'win32' })
  if (!detection.supported) {
    const failure = ipv6.detectionFailure(detection)
    phoneAccessError = failure.message
    direct6Test = { phase: 'failed', detection, failure, firewall: null }
    const saved = readState()
    return {
      ok: false,
      phase: 'failed',
      platform: process.platform,
      detection,
      failure,
      pref: saved.direct6 === true || saved.remotePref === true,
    }
  }
  const chosen = chosenAddress(detection)
  log(
    'direct6: chosen stable address ' +
      (chosen ? chosen.address + ' (' + (chosen.originLabel || chosen.suffixOrigin || 'unknown') + ')' : '(none)') +
      '; ' +
      ((chosen && chosen.reason) || detection.addressReason || ''),
  )
  const plan = ipv6.firewallPlan(process.platform, process.execPath)
  let firewall = { mode: plan.mode, rule: plan.rule || '', note: plan.note || '', applied: false }
  if (plan.mode === 'auto') {
    log('direct6: requesting firewall rule "' + plan.rule + '" for ' + process.execPath)
    const allowed = await ipv6.applyFirewall(plan)
    if (!allowed.ok) {
      const failure = ipv6.firewallFailure(allowed)
      phoneAccessError = failure.message
      direct6Test = { phase: 'failed', detection, failure, firewall }
      return {
        ok: false,
        phase: 'failed',
        platform: process.platform,
        detection,
        failure,
        firewall,
        pref: readState().direct6 === true,
      }
    }
    firewall = { ...firewall, applied: true }
  }
  if (!hostUrl) throw new Error('dsh 还没有就绪，稍后再试')
  const parsed = new URL(hostUrl)
  let info = null
  try {
    info = await remote.start({
      port: Number(parsed.port),
      token: parsed.searchParams.get('token') || '',
      mode: 'direct6',
      address: chosen ? chosen.address : detection.addresses[0].address,
      temporary: Boolean(chosen && chosen.temporary),
      addressReason: (chosen && chosen.reason) || detection.addressReason || '',
      pairing: persistedPairing(),
      lanPort: persistedLanPort(),
    })
    rememberPairing(info)
    rememberLanPort(info && info.localPort)
  } catch (error) {
    const failure = {
      code: 'proxy-start-failed',
      message: 'IPv6 代理启动失败：' + error.message,
      hint: '换一个网络/地址重试，或改用隧道模式。',
    }
    phoneAccessError = failure.message
    direct6Test = { phase: 'failed', detection, failure, firewall }
    return {
      ok: false,
      phase: 'failed',
      platform: process.platform,
      detection,
      failure,
      firewall,
      pref: readState().direct6 === true,
    }
  }
  // The proxy is up: this is an enabled connection even before the phone's first
  // scan. A timeout below explicitly turns the preference back off.
  markPhoneAccessEnabled('direct6')
  phoneAccessError = ''
  const startedAt = Date.now()
  direct6Test = {
    phase: 'waiting',
    startedAt,
    deadline: startedAt + ipv6.TEST_TIMEOUT_MS,
    detection,
    firewall,
    timer: null,
    poll: null,
  }
  direct6Test.timer = setTimeout(() => {
    const current = direct6Test
    if (!current || current.phase !== 'waiting') return
    current.phase = 'timeout'
    current.failure = {
      code: 'timeout',
      message: ipv6.TEST_TIMEOUT_MS / 1000 + ' 秒内没有收到手机的配对请求',
      reasons: ipv6.timeoutReasons(),
    }
    clearDirect6Timers()
    remote.stop('direct6 test timeout')
    phoneAccessError = 'IPv6 测试超时：60 秒内没有收到手机的配对请求'
    writeState({ ...readState(), remotePref: false })
    log('direct6: test timed out; proxy stopped, remotePref cleared')
  }, ipv6.TEST_TIMEOUT_MS)
  direct6Test.poll = setInterval(() => {
    const current = direct6Test
    if (!current || current.phase !== 'waiting' || !remote) return
    const state = remote.state()
    const verdict = ipv6.evaluateTest({
      startedAt: current.startedAt,
      pairedAt: state.pairedAt,
      lastRequestAt: state.lastRequestAt,
    })
    if (verdict.phase !== 'verified') return
    current.phase = 'verified'
    current.verifiedAt = Date.now()
    clearDirect6Timers()
    writeState({ ...readState(), direct6: true, remotePref: true, remoteMode: 'direct6' })
    phoneAccessError = ''
    const chosen = current.detection && current.detection.chosen
    log(
      'direct6: verified by a paired request after ' +
        (current.verifiedAt - current.startedAt) +
        ' ms; preference saved' +
        (chosen ? ' (stable ' + chosen.address + ', ' + (chosen.originLabel || chosen.suffixOrigin) + ')' : ''),
    )
  }, 1000)
  return {
    ok: true,
    phase: 'waiting',
    platform: process.platform,
    detection,
    firewall,
    pref: readState().direct6 === true,
    deadline: direct6Test.deadline,
    startedAt,
    ...info,
  }
}

/**
 * Host self-heal: a dsh restart (or a fresh app launch) must not silently drop
 * phone access the user left on. The saved `remotePref + remoteMode` is the
 * decision; the same detection/start code runs without any UI. IPv6 resume is
 * stable-only and never adds a firewall rule (an existing rule is reused; the
 * user's UAC gate stays where it was).
 */
async function maybeResumePhoneAccess() {
  if (!remote || !hostUrl || phoneResuming) return
  const saved = readState()
  if (!shouldAutoResume(saved)) return
  // A fast manual start wins the race: never tear down a connection the panel
  // already brought up while the resume timer was waiting.
  const live = remote.state()
  if (live.active || live.phase === 'reconnecting') return
  phoneResuming = true
  const mode =
    saved.remoteMode === 'direct6'
      ? 'direct6'
      : saved.remoteMode === 'auto'
        ? 'auto'
        : saved.remoteMode === 'lan'
          ? 'lan'
          : 'tunnel'
  try {
    const parsed = new URL(hostUrl)
    if (mode === 'direct6') {
      const detection = await ipv6.detect({ addressDetails: process.platform === 'win32' })
      if (!detection.supported) {
        phoneAccessError = '自动恢复失败：' + ipv6.detectionFailure(detection).message
        log('remote: auto-resume direct6 skipped (' + detection.reason + ')')
        return
      }
      const chosen = chosenAddress(detection)
      if (!chosen) {
        phoneAccessError = '自动恢复失败：没有稳定的 IPv6 地址'
        log('remote: auto-resume direct6 skipped (no stable address)')
        return
      }
      const state = await remote.start({
        port: Number(parsed.port),
        token: parsed.searchParams.get('token') || '',
        mode: 'direct6',
        address: chosen.address,
        temporary: false,
        addressReason: chosen.reason || detection.addressReason || '',
        pairing: persistedPairing(),
        // The QR names a port: reusing the remembered one keeps the resumed link
        // equal to the one the phone already scanned.
        lanPort: persistedLanPort(),
      })
      rememberPairing(state)
      rememberLanPort(state && state.localPort)
      phoneAccessError = ''
      log(
        'remote: auto-resumed direct6 at ' +
          state.address +
          ' (' +
          (chosen.originLabel || chosen.suffixOrigin || 'stable') +
          ')',
      )
    } else {
      const state = await remote.start({
        port: Number(parsed.port),
        token: parsed.searchParams.get('token') || '',
        mode,
        pairing: persistedPairing(),
        // Same reason as direct6: a remembered listener port is what keeps a
        // resumed LAN/auto link (and its QR) identical across restarts.
        lanPort: persistedLanPort(),
      })
      rememberPairing(state)
      rememberLanPort(state && state.localPort)
      phoneAccessError = ''
      log('remote: auto-resumed ' + mode + ' ' + (state.url ? 'up' : '(reconnecting)'))
    }
  } catch (error) {
    phoneAccessError = '自动恢复失败：' + String((error && error.message) || error)
    log('remote: auto-resume failed: ' + phoneAccessError)
  } finally {
    phoneResuming = false
  }
}

async function settleBridge(id, payload) {
  if (!win || win.isDestroyed()) return
  await win.webContents.executeJavaScript(
    'window.__aurafBridge.settle(' + JSON.stringify(String(id)) + ', true, ' + JSON.stringify(payload) + ')',
    true,
  )
}

async function drainBridgeQueue() {
  if (!win || win.isDestroyed()) return 0
  let drained = 0
  // Drain the page's file-access queue. The operations themselves live in
  // ./bridge.js so the same code can be exercised by a test without a restart.
  try {
    if (win && !win.isDestroyed()) {
      const queued = await win.webContents.executeJavaScript(
        '(window.__aurafBridge && window.__aurafBridge.take()) || []',
        true,
      )
      if (Array.isArray(queued) && queued.length > 0) {
        drained = queued.length
        // Attention ops are window-level, not filesystem ops: a finished turn must
        // reach the user's eyes even when the window is behind everything else.
        const fsOps = []
        for (const item of queued) {
          const op = String((item && item.op) || '')
          if (op === 'flash') {
            try {
              alerting = true
              if (win.isFocused() === false) win.flashFrame(true)
              const dot = nativeImage.createFromPath(path.join(__dirname, 'assets', 'alert-dot.png'))
              platform.showAttention(win, dot)
              win.setTitle('● ' + baseTitle)
            } catch (flashError) {
              log('flash failed: ' + flashError.message)
            }
            await win.webContents.executeJavaScript(
              'window.__aurafBridge.settle(' + JSON.stringify(String(item.id)) + ', true, "flashed")',
              true,
            )
          } else if (
            op === 'remote-start' ||
            op === 'remote-stop' ||
            op === 'remote-status' ||
            op === 'remote-retry' ||
            op === 'remote-ack' ||
            op === 'remote-revoke'
          ) {
            // Phone access is managed from the panel, not from a popup that dies
            // with a click: start/stop/retry/status are explicit operations.
            let payload = null
            try {
              if (op === 'remote-start') {
                // The tunnel panel owns the proxy now: a pending IPv6 verdict
                // would otherwise read the tunnel's requests as its own success.
                cancelDirect6Test()
                const parsed = new URL(hostUrl)
                payload = await remote.start({
                  port: Number(parsed.port),
                  token: parsed.searchParams.get('token') || '',
                  mode:
                    item.mode === 'direct6'
                      ? 'direct6'
                      : item.mode === 'auto'
                        ? 'auto'
                        : item.mode === 'lan'
                          ? 'lan'
                          : 'tunnel',
                  address: typeof item.address === 'string' ? item.address : '',
                  pairing: persistedPairing(),
                  lanPort: persistedLanPort(),
                })
                rememberPairing(payload)
                rememberLanPort(payload && payload.localPort)
                if (payload && payload.mode && payload.phase !== 'disconnected') {
                  markPhoneAccessEnabled(payload.mode)
                  phoneAccessError = ''
                }
              } else if (op === 'remote-stop') {
                stopPhoneAccess('user')
                payload = remoteStatusPayload()
              } else if (op === 'remote-retry') {
                payload = await remote.retry()
                if (payload && payload.phase === 'connected') {
                  markPhoneAccessEnabled(payload.mode)
                  phoneAccessError = ''
                }
              } else if (op === 'remote-revoke') {
                // Changing machines, or a phone went missing: drop the credential so
                // the next start mints a new one, and take the proxy down now.
                const revoked = remote && typeof remote.revokeDevices === 'function'
                  ? await remote.revokeDevices()
                  : null
                forgetPairing()
                stopPhoneAccess('revoke')
                phoneAccessError = revoked && revoked.ok === false
                  ? '配对已重置；部分官方设备未能退出，请在设置 → 远程连接中确认'
                  : '配对已吊销，下次启动会生成新二维码'
                payload = remoteStatusPayload()
              } else if (op === 'remote-ack') {
                if (remote) remote.acknowledgeAddressChange()
                payload = remoteStatusPayload()
              } else {
                payload = remoteStatusPayload()
              }
            } catch (remoteError) {
              log('remote ' + op + ' failed: ' + remoteError.message)
              payload = { ...remoteStatusPayload(), error: remoteError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'unread-read' || op === 'unread-apply') {
            // The desk's half of the shared unread set (the phone's half is the LAN
            // proxy's /__aura/unread route). Same file, same process.
            let payload = null
            try {
              const store = unreadStoreFile()
              payload =
                op === 'unread-read'
                  ? store.read()
                  : store.apply({
                      mark: Array.isArray(item.mark) ? item.mark : [],
                      ack: Array.isArray(item.ack) ? item.ack : [],
                    })
            } catch (unreadError) {
              log('unread ' + op + ' failed: ' + unreadError.message)
              payload = { unread: [], updatedAt: 0, error: unreadError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'loop-read') {
            let payload = null
            try {
              payload = loopState()
            } catch (loopError) {
              log('loop read failed: ' + loopError.message)
              payload = { tasks: [], error: loopError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'review-read' || op === 'review-set') {
            let payload = null
            try {
              payload = op === 'review-set' ? reviewSet(item && item.enabled !== false) : reviewRead()
            } catch (reviewError) {
              log('review ' + op + ' failed: ' + reviewError.message)
              payload = { enabled: true, reviews: [], error: reviewError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'ipv6-detect') {

            let payload = null
            try {
              payload = await direct6DetectPayload()
            } catch (detectError) {
              log('ipv6 detect failed: ' + detectError.message)
              payload = { ok: false, error: detectError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'ipv6-start') {
            let payload = null
            try {
              payload = await startDirect6Test()
            } catch (startError) {
              log('ipv6 start failed: ' + startError.message)
              payload = { ok: false, error: startError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'ipv6-status') {
            await settleBridge(item.id, direct6StatusPayload())
          } else if (op === 'ipv6-stop') {
            // Only stop what this page started; a tunnel started elsewhere keeps
            // running when the user leaves the IPv6 page.
            const running = remote ? remote.state().mode : ''
            if (running === 'direct6') stopPhoneAccess('user')
            else cancelDirect6Test()
            await settleBridge(item.id, { ok: true, phase: 'idle', remoteStatus: remoteStatusPayload() })
          } else if (op === 'ipv6-firewall-revoke') {
            let payload = null
            try {
              const plan = ipv6.firewallPlan(process.platform, process.execPath)
              const result = await ipv6.revokeFirewall(plan)
              payload = { ...result }
            } catch (revokeError) {
              payload = { ok: false, error: revokeError.message }
            }
            await settleBridge(item.id, payload)
          } else if (op === 'open') {
            // A path in the transcript, opened with the OS default app. This is the
            // only way the renderer can hand a local file to the OS, so the path is
            // data from an untrusted page: it must sit inside a registered
            // workspace and must not be an executable the OS would run for it.
            try {
              const target = String((item && item.path) || '')
              // A workspace registered after launch becomes openable without a
              // restart; the registry read is cheap (one stat when unchanged).
              ensureWorkspaceRoots(false)
              const refusal = openRefusal(target)
              if (refusal !== '') log('open refused (' + refusal + '): ' + target.slice(0, 300))
              const failure = refusal === '' ? await shell.openPath(target) : refusal
              await win.webContents.executeJavaScript(
                'window.__aurafBridge.settle(' + JSON.stringify(String(item.id)) + ', ' + (failure === '' ? 'true' : 'false') + ', ' + JSON.stringify(failure === '' ? 'opened' : failure) + ')',
                true,
              )
            } catch (openError) {
              await win.webContents.executeJavaScript(
                'window.__aurafBridge.settle(' + JSON.stringify(String(item.id)) + ', false, ' + JSON.stringify(String(openError.message)) + ')',
                true,
              )
            }
          } else if (op === 'clear') {
            try {
              alerting = false
              win.flashFrame(false)
              platform.clearAttention(win)
              win.setTitle(baseTitle)
            } catch (clearError) {
              log('clear failed: ' + clearError.message)
            }
            await win.webContents.executeJavaScript(
              'window.__aurafBridge.settle(' + JSON.stringify(String(item.id)) + ', true, "cleared")',
              true,
            )
          } else {
            fsOps.push(item)
          }
        }
        // Refreshing on a write is what lets a workspace created after launch
        // become writable without a restart; a read-only batch needs none.
        if (fsOps.some((item) => item && item.op === 'write')) {
          ensureWorkspaceRoots(false)
        }
        for (const result of loadBridge().drain(fsOps, { roots: workspaceRoots || [] })) {
          await win.webContents.executeJavaScript(
            'window.__aurafBridge.settle(' + JSON.stringify(result.id) + ', ' + (result.ok ? 'true' : 'false') + ', ' + JSON.stringify(result.ok ? result.data : result.error) + ')',
            true,
          )
        }
      }
    }
  } catch (bridgeError) {
    log('file bridge error: ' + bridgeError.message)
  }
  return drained
}

/**
 * Hot reload channel: a file dropped into userData asks the window to clear its
 * cache and reload. Client-plugin changes then need no Host restart — and killing
 * the Host mid-turn is exactly what aborted a running task once.
 */
function watchReloadRequests() {
  const marker = path.join(app.getPath('userData'), 'reload.request')
  // A second channel that does NOT trigger a reload: writing eval.request runs the
  // code in the page and logs the JSON result. The old path only evaluated while
  // reloading, so a probe raced the reload trigger and sometimes never ran at all.
  const probe = path.join(app.getPath('userData'), 'eval.request')
  // Trusted input injection: a JSON array of Electron InputEvent objects, applied
  // through `sendInputEvent` so the page sees `isTrusted: true`. Page-side synthetic
  // events (eval.request) are enough for most checks, but pointer capture, drags and
  // keyboard layout only behave for real input.
  const inputRequest = path.join(app.getPath('userData'), 'input.request')
  // Burst capture: run a snippet, then take `count` PNGs at `interval` ms. Screen
  // automation is unavailable while a person is using the machine, so the app
  // photographs itself instead.
  const captureRequest = path.join(app.getPath('userData'), 'capture.request')
  // Only a *new* write counts: a marker left over from an earlier session must
  // not reload the page on every start (it did, and it re-ran a stale eval.js).
  let lastMtime = 0
  try {
    lastMtime = fs.statSync(marker).mtimeMs
  } catch (_noMarker) {}
  // Idle back-off for the file channels below: with nothing touched for 15 s, look
  // every fifth tick instead of every tick. Reload/probe latency grows to ~1.5 s
  // worst case, and the idle filesystem work drops 5x. (The bridge queue above is
  // always drained: page ops are use, not idle.)
  let lastControlSeen = Date.now()
  let skipTick = 0
  setInterval(async () => {
    // Drain the bridge queue first: it carries attention/remote/unread/review/loop/
    // open ops, which are ordinary use. The idle back-off below only skips the file
    // channels — it used to return before this drain, and only input/probe refreshed
    // lastControlSeen, so the launcher stayed idle while the page was being used.
    const drained = await drainBridgeQueue()
    if (drained > 0) lastControlSeen = Date.now()
    if (Date.now() - lastControlSeen > 15000) {
      skipTick += 1
      if (skipTick % 5 !== 0) return
    } else {
      skipTick = 0
    }
    try {
      // ── input.request: trusted clicks/keys ────────────────────────────────────
      // Accepted shapes: {type:'mouseDown'|'mouseUp'|'mouseMove', x, y, button?,
      // clickCount?} and {type:'char'|'keyDown'|'keyUp', keyCode}. Anything else is
      // dropped rather than forwarded: this channel types into a live app.
      if (fs.existsSync(inputRequest)) {
        lastControlSeen = Date.now()
        let events = []
        try {
          events = JSON.parse(fs.readFileSync(inputRequest, 'utf8'))
        } catch (parseError) {
          log('input: unreadable request: ' + parseError.message)
          events = []
        }
        try {
          fs.unlinkSync(inputRequest)
        } catch (_unlinkFailed) {}
        if (win && !win.isDestroyed() && Array.isArray(events)) {
          let applied = 0
          for (const event of events.slice(0, 64)) {
            const type = String((event && event.type) || '')
            if (type === 'mouseDown' || type === 'mouseUp' || type === 'mouseMove') {
              const x = Math.round(Number(event.x))
              const y = Math.round(Number(event.y))
              if (!Number.isFinite(x) || !Number.isFinite(y)) continue
              win.webContents.sendInputEvent({
                type,
                x,
                y,
                button: event.button === 'right' ? 'right' : 'left',
                clickCount: type === 'mouseMove' ? 0 : 1,
              })
              applied += 1
            } else if (type === 'char' || type === 'keyDown' || type === 'keyUp') {
              const keyCode = typeof event.keyCode === 'string' ? event.keyCode : ''
              if (keyCode === '') continue
              win.webContents.sendInputEvent({ type, keyCode })
              applied += 1
            }
          }
          log('input: applied ' + applied + '/' + events.length + ' event(s)')
        }
      }
      if (fs.existsSync(probe)) {
        lastControlSeen = Date.now()
        const code = fs.readFileSync(probe, 'utf8')
        try {
          fs.unlinkSync(probe)
        } catch (_unlinkFailed) {
          /* a second probe may still land */
        }
        if (!win || win.isDestroyed()) {
          log('probe: no window')
        } else {
          try {
            const result = await win.webContents.executeJavaScript(code, true)
            log('probe: ' + JSON.stringify(result).slice(0, 4000))
          } catch (error) {
            log('probe failed: ' + error.message)
            // The request was already unlinked; keep the first failed snippet so
            // it can be inspected (and re-run). Never overwrite one already kept.
            try {
              fs.writeFileSync(probe + '.failed', code, { encoding: 'utf8', flag: 'wx' })
            } catch (_keepFailed) {}
          }
        }
      }
    } catch (probeError) {
      log('probe channel error: ' + probeError.message)
    }
    try {
      if (fs.existsSync(captureRequest)) {
        const raw = fs.readFileSync(captureRequest, 'utf8')
        try {
          fs.unlinkSync(captureRequest)
        } catch (_unlinkFailed) {}
        if (win && !win.isDestroyed()) {
          let spec = {}
          try {
            spec = JSON.parse(raw)
          } catch (_badJson) {
            spec = {}
          }
          if (spec.js) {
            try {
              await win.webContents.executeJavaScript(spec.js, true)
            } catch (jsError) {
              log('capture js failed: ' + jsError.message)
            }
          }
          const count = Math.max(1, Math.min(12, Number(spec.count) || 4))
          const interval = Math.max(20, Math.min(2000, Number(spec.interval) || 100))
          const out = String(spec.path || path.join(app.getPath('userData'), 'capture-%d.png'))
          for (let index = 0; index < count; index += 1) {
            if (index > 0) {
              await new Promise((resolve) => setTimeout(resolve, interval))
            }
            try {
              const image = await win.webContents.capturePage()
              fs.writeFileSync(out.replace('%d', String(index)), image.toPNG())
            } catch (captureError) {
              log('capture frame failed: ' + captureError.message)
              break
            }
          }
          log('capture: ' + count + ' frame(s) -> ' + out)
        }
      }
    } catch (captureChannelError) {
      log('capture channel error: ' + captureChannelError.message)
    }
    let stat = null
    try {
      stat = fs.statSync(marker)
    } catch (_missing) {
      return
    }
    if (stat.mtimeMs <= lastMtime) return
    lastMtime = stat.mtimeMs
    if (!win || win.isDestroyed()) return
    // A companion channel: `eval.js` runs in the page and its JSON result is
    // logged. Without it the only way to inspect the running UI was to guess from
    // screenshots.
    const evalFile = path.join(app.getPath('userData'), 'eval.js')
    log('reload: eval.js ' + (fs.existsSync(evalFile) ? 'present' : 'missing'))
    if (fs.existsSync(evalFile)) {
      try {
        const code = fs.readFileSync(evalFile, 'utf8')
        const result = await win.webContents.executeJavaScript(code, true)
        log('eval: ' + JSON.stringify(result).slice(0, 1500))
      } catch (error) {
        log('eval failed: ' + error.message)
      }
    }
    try {
      await session.defaultSession.clearCache()
      win.webContents.reloadIgnoringCache()
      log('reload requested: cache cleared, page reloaded')
    } catch (error) {
      log('reload request failed: ' + error.message)
    }
    // Consume the request: leaving it in place made start-up replay the last
    // reload and eval every time the app was opened.
    try {
      fs.unlinkSync(marker)
    } catch (_markerGone) {}
    try {
      fs.unlinkSync(evalFile)
    } catch (_evalGone) {}
  }, WATCH_POLL_MS)
}

function showWindow(url) {
  const target = createWindow()
  if (!target) return
  // The token is the session's credential: log only where it points.
  log('loading ' + String(url).replace(/([?&]token=)[^&]+/, '$1***'))
  // Ask the page which client build it actually applied. Without this, "did the
  // restart pick up the new build" was answered by squinting at the UI.
  // `on`, not `once`: a hot reload must also report which build it ended up with.
  target.webContents.on('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const build = await target.webContents.executeJavaScript('window.__aurafolioBuild || null')
        log('client build applied: ' + (build === null ? 'none (plugins not applied?)' : build))
      } catch (error) {
        log('client build probe failed: ' + error.message)
      }
    }, BUILD_PROBE_DELAY_MS)
  })
  target.loadURL(url).catch((error) => {
    log('loadURL failed: ' + error.message)
    showReconnect()
  })
  if (!target.isVisible()) target.show()
}

function applyAutoStart(enabled) {
  autoStart = enabled
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: [app.getAppPath()],
    })
    log('autostart ' + (enabled ? 'enabled' : 'disabled'))
  } catch (error) {
    log('autostart update failed: ' + error.message)
  }
  writeState({ ...readState(), autoStart: enabled })
  refreshTrayMenu()
}

function refreshTrayMenu() {
  if (!tray) return
  const template = [
    { label: '显示 AuraFolio', click: () => focusWindow() },
    {
      label: '重新检测并启动',
      // A host is running, or a backoff timer owns the next launch: starting now
      // would race it into two hosts on the same DSH_HOME.
      enabled: !child && !restartTimer,
      click: () => {
        showStarting()
        tryStart()
      },
    },
    {
      label: '手机远程…',
      click: () => focusWindow(),
    },
  ]
  const updateItem = updateTrayItem()
  if (updateItem) template.push(updateItem)
  template.push(
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: autoStart,
      click: (item) => applyAutoStart(item.checked),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        quitting = true
        app.quit()
      },
    },
  )
  tray.setContextMenu(Menu.buildFromTemplate(template))
}

/** The update entry exists only for installed NSIS builds of the Windows app. */
function updateTrayItem() {
  if (!updater || !updater.enabled) return null
  const state = updater.getState()
  if (state.status === 'checking') return { label: '正在检查更新…', enabled: false }
  if (state.status === 'available') {
    return { label: '发现新版本 ' + (state.version || '') + '…', enabled: false }
  }
  if (state.status === 'downloading') {
    return { label: '正在下载更新 ' + Math.round(Number(state.percent) || 0) + '%', enabled: false }
  }
  if (state.status === 'downloaded') {
    return {
      label: '安装更新 ' + (state.version || '') + ' 并重启…',
      click: () => {
        updater.promptInstall().catch((error) => {
          log('update install: ' + String((error && error.message) || error))
        })
      },
    }
  }
  if (state.status === 'installing') return { label: '正在安装更新…', enabled: false }
  return {
    label: '检查更新…',
    click: () => {
      updater.check().catch((error) => {
        log('update check: ' + String((error && error.message) || error))
      })
    },
  }
}

/** Reflect updater state in the tray and on the window's taskbar progress. */
function updateStateChanged(state) {
  if (win && !win.isDestroyed()) {
    try {
      const value = state.status === 'downloading' ? Math.max(0, Math.min(1, Number(state.percent) / 100)) : -1
      win.setProgressBar(value)
    } catch (_progressFailed) {
      /* taskbar progress is cosmetic */
    }
  }
  if (!tray) return
  let tooltip = 'AuraFolio'
  if (state.status === 'checking') tooltip = 'AuraFolio — 正在检查更新'
  else if (state.status === 'downloading') {
    tooltip = 'AuraFolio — 正在下载更新 ' + Math.round(Number(state.percent) || 0) + '%'
  } else if (state.status === 'downloaded') tooltip = 'AuraFolio — 更新已下载，可从托盘安装'
  else if (state.status === 'installing') tooltip = 'AuraFolio — 正在安装更新'
  tray.setToolTip(tooltip)
  refreshTrayMenu()
}

/**
 * Wait for the cmd wrapper to exit after killTree. The updater must not start
 * NSIS while dsh still holds files in the install tree, and waiting also lets the
 * existing exit listener clear `child` before any failure recovery restarts it.
 */
function waitForChildExit(target, timeoutMs) {
  return new Promise((resolve) => {
    if (!target || target.exitCode !== null || target.signalCode !== null) {
      resolve(true)
      return
    }
    let settled = false
    let timer = null
    const finish = (exited) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      target.removeListener('exit', onExit)
      resolve(exited)
    }
    const onExit = () => finish(true)
    timer = setTimeout(() => finish(false), timeoutMs)
    target.once('exit', onExit)
  })
}

/**
 * Handoff invoked by update.js after the user confirms "restart and install".
 * Stop every child before electron-updater spawns the NSIS installer, and leave
 * the normal before-quit path in charge of quitting once the installer starts.
 */
async function installDownloadedUpdate() {
  try {
    quitting = true
    stopPhoneAccess('quit')
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    if (waiting) {
      clearTimeout(waiting)
      waiting = null
    }
    if (splashTicker) {
      clearInterval(splashTicker)
      splashTicker = null
    }
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    const target = child
    if (target && target.pid) {
      await killTree(target.pid)
      const exited = await waitForChildExit(target, 5000)
      if (!exited) throw new Error('dsh 仍在运行，已取消更新')
      log('dsh tree stopped for update')
    }
    child = null
    hostUrl = ''
    clearHostState()
    if (!updater || !updater.quitAndInstall()) {
      throw new Error('更新安装器未被启动')
    }
  } catch (error) {
    quitting = false
    log('update install handoff failed: ' + String((error && error.message) || error))
    // If the host had already stopped, bring it back after the old child's exit
    // listener has settled. The downloaded installer stays cached for a retry.
    if (!child) {
      setTimeout(() => {
        if (!quitting && !child) {
          startAgent().catch((spawnError) => {
            log('update recovery: ' + String((spawnError && spawnError.message) || spawnError))
          })
        }
      }, 500)
    }
    throw error
  }
}

/** Register the aurafolio:// scheme (idempotent). */
function ensureProtocol() {
  try {
    const registered = app.setAsDefaultProtocolClient('aurafolio')
    log('protocol aurafolio registered: ' + registered)
  } catch (error) {
    log('protocol registration failed: ' + error.message)
  }
}

function createTray() {
  try {
  tray = new Tray(nativeImage.createFromPath(TRAY_ICON))
    tray.setToolTip('AuraFolio')
    tray.on('double-click', () => focusWindow())
    refreshTrayMenu()
    log('tray ready')
  } catch (error) {
    log('tray failed: ' + error.message)
  }
}

function scheduleRestart() {
  if (quitting) return
  if (restartTimer) return
  const delay = Math.min(BACKOFF_BASE_MS * Math.pow(2, attempts), BACKOFF_MAX_MS)
  attempts += 1
  log('dsh exited; restarting in ' + delay + 'ms (attempt ' + attempts + ')')
  restartTimer = setTimeout(() => {
    restartTimer = null
    startAgent()
  }, delay)
  // Rebuild the menu so "重新检测并启动" is disabled while this timer owns the
  // next launch (it was built before the timer existed and stayed clickable).
  refreshTrayMenu()
}

/** Resolve true when nothing listens on the loopback port. */
function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

async function startAgent() {
  if (quitting) return
  // A pending backoff restart owns the next launch. Clear it before the await
  // below yields: a manual start that leaves it armed spawns a second host on the
  // same DSH_HOME (the timer's copy uses --port 0, so the collision is invisible
  // until session/create answers 403). A manual start also restarts the retry
  // ladder; an automatic retry (timer already null) keeps it for the backoff.
  if (restartTimer) {
    clearTimeout(restartTimer)
    restartTimer = null
    attempts = 0
    refreshTrayMenu()
  }
  const preferredFree = await portFree(PREFERRED_PORT)
  if (!preferredFree) log('port ' + PREFERRED_PORT + ' busy; using an ephemeral port (prefs reset)')
  const port = preferredFree ? String(PREFERRED_PORT) : '0'
  log('starting dsh (profile ' + PROFILE + ', port ' + port + ')')
  splashStep('host', 'active')
  // The host prints nothing for a while on a cold start; a ticking stage line is
  // what separates "still working" from "stuck" without a progress percentage to lie about.
  const tickStart = Date.now()
  if (splashTicker) clearInterval(splashTicker)
  splashTicker = setInterval(() => {
    const seconds = Math.round((Date.now() - tickStart) / 1000)
    splashStep('host', 'active', '已等待 ' + seconds + ' 秒')
  }, 1000)
  // New sessions start at full access (the user's request): DSH reads this at
  // composition time and seeds every new session's sandbox mode + approval policy.
  // A per-session switch in the UI still wins; AURAFOLIO_PERMISSION_MODE overrides.
  const permissionMode = process.env.AURAFOLIO_PERMISSION_MODE || 'danger-full-access'
  const spawnStartedAt = Date.now()
  child = platform.spawnHost(['--profile', PROFILE, '--no-open', '--port', port], {
    ...process.env,
    DSH_HOME: HOME,
    DSH_PERMISSION_MODE: permissionMode,
  })
  if (child && child.stderr) {
    // A GUI launch has no console; without this, dsh's stderr is lost exactly when
    // it is most needed (a crash on startup).
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        const text = line.trim()
        if (text !== '') log('dsh: ' + text.slice(0, 400))
      }
    })
  }
  if (child && child.pid) {
    writeHostState({ pid: child.pid, port, startedAt: new Date().toISOString() })
    refreshTrayMenu()
  }

  let buffer = ''
  let ready = false

  if (waiting) clearTimeout(waiting)
  waiting = setTimeout(() => {
    if (!ready) log('dsh did not report a URL within ' + START_TIMEOUT_MS + 'ms')
  }, START_TIMEOUT_MS)

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!ready) {
        const marker = line.indexOf('dsh web: ')
        if (marker >= 0) {
          const url = line.slice(marker + 'dsh web: '.length).trim()
          if (/^https?:\/\//.test(url)) {
            ready = true
            attempts = 0
            if (splashTicker) {
              clearInterval(splashTicker)
              splashTicker = null
            }
            if (waiting) {
              clearTimeout(waiting)
              waiting = null
            }
            splashStep('host', 'done')
            splashStep('window', 'active')
            hostUrl = url
            // Read the persisted workspace registry before the page can ask to
            // write anything; unreadable means every write is refused.
            ensureWorkspaceRoots(true)
            // Perf budget: the only number that matters to a user is time-to-first-usable
            // window, measured from spawn to the ready line.
            log('dsh ready in ' + (Date.now() - spawnStartedAt) + 'ms')
            // The menu was built before the host existed, so it still has the item
            // disabled; rebuilding here is what enables 手机远程.
            refreshTrayMenu()
            log('dsh ready; opening window')
            showWindow(url)
            // Self-heal: a host restart or a fresh app launch brings back the
            // phone link the user left on. The page is loaded first so its status
            // poll can report the resumed connection instead of an idle flash.
            if (shouldAutoResume(readState())) {
              setTimeout(() => {
                maybeResumePhoneAccess().catch((error) =>
                  log('remote: auto-resume error: ' + String((error && error.message) || error)),
                )
              }, 1500)
            }
          }
        }
      }
      index = buffer.indexOf('\n')
    }
  })

  child.on('error', (error) => log('spawn failed: ' + error.message))
  child.on('exit', (code, signal) => {
    child = null
    hostUrl = ''
    stopPhoneAccess('host restart')
    clearHostState()
    refreshTrayMenu()
    if (splashTicker) {
      clearInterval(splashTicker)
      splashTicker = null
    }
    if (waiting) {
      clearTimeout(waiting)
      waiting = null
    }
    if (quitting) return
    log('dsh exited (code ' + code + ', signal ' + signal + ')')
    if (ready) attempts = 0
    showReconnect()
    scheduleRestart()
  })
}

// Scriptable autostart control: `electron . --set-autostart=on|off` applies the
// login-item preference and exits, so a headless check can drive and verify it.
const autostartFlag = process.argv.find((arg) => arg.startsWith('--set-autostart='))

const gotLock = app.requestSingleInstanceLock()
// Headless probe for packaging/CI: proves the platform seam loads and reports the
// paths this build would use, without starting a host or opening a window.
if (process.argv.includes('--self-check')) {
  app.whenReady().then(() => {
    console.log(
      'self-check ' +
        JSON.stringify({
          platform: platform.name,
          electron: process.versions.electron,
          home: platform.homeDir(),
          appData: platform.appDataDir(),
          packages: PACKAGES,
          packagesExist: fs.existsSync(PACKAGES),
        }),
    )
    app.exit(0)
  })
} else if (autostartFlag) {
  const enable = autostartFlag.split('=')[1] !== 'off'
  app.whenReady().then(() => {
    ensureProtocol()
    applyAutoStart(enable)
    setTimeout(() => app.exit(0), 400)
  })
} else if (!gotLock) {
  log('another AuraFolio instance owns the lock; exiting')
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const link = (argv || []).find((arg) => typeof arg === 'string' && arg.startsWith('aurafolio://'))
    if (link) log('deep link ignored (not implemented): ' + link)
    focusWindow()
  })

  app.whenReady().then(async () => {
    // Which seam this build resolved: the one line that makes a mis-packaged
    // platform module visible in the log instead of inferred from behaviour.
    log('platform: ' + platform.name + ' · electron ' + process.versions.electron)
    // The client bundle URLs stay the same between builds, so Chromium's HTTP
    // cache happily serves yesterday's plugin code after a restart — the window
    // looks unchanged even though the Host serves new files. Clearing it on every
    // launch is cheap (local assets) and makes "restart = see the new build" true.
    try {
      const before = await session.defaultSession.getCacheSize()
      await session.defaultSession.clearCache()
      await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage', 'indexdb'] })
      const after = await session.defaultSession.getCacheSize()
      log('http cache cleared (' + before + ' -> ' + after + ' bytes)')
    } catch (error) {
      log('cache clear failed: ' + error.message)
    }
    // `remote6.hostname` is the documented DDNS seam: a bare hostname already
    // pointing at this machine makes the IPv6 QR use it instead of the literal.
    // No provider is bundled; an empty value keeps the literal bracket URL.
    const remote6 = readState().remote6
    remote = createRemote({
      userData: app.getPath('userData'),
      log,
      direct6Hostname: remote6 && typeof remote6.hostname === 'string' ? remote6.hostname : '',
      // A reconnect inside remote.js reuses the previous secret, but if it ever has
      // to mint one, that secret still has to outlive the process: this is the only
      // persistence hook the module has.
      persistPairing: (value) => rememberPairing({ pairing: value }),
    })
    // The phone's unread route and the desktop's bridge share this one store.
    remote.useUnreadStore(unreadStoreFile)
    // Loop tasks: read-only for both clients (the Host owns scheduling).
    remote.useLoopStore(loopState)
    watchReloadRequests()
    // Deep link scheme: aurafolio://open?cwd=...
    ensureProtocol()
    autoStart = readState().autoStart === true
    try {
      updater = createUpdater({
        app,
        dialog,
        log,
        installed: isNsisInstall(process.execPath),
        getWindow: () => (win && !win.isDestroyed() ? win : null),
        getVersion: () => app.getVersion(),
        onStateChange: updateStateChanged,
        install: installDownloadedUpdate,
      })
    } catch (error) {
      log('updater setup failed: ' + String((error && error.message) || error))
    }
    createTray()
    // Visible immediately: bootstrap can take a while and a silent app reads as
    // "nothing happened" (the failure the user hit with the packaged launcher).
    showStarting()

    await tryStart()
  })

  /**
   * Start the host unless another dsh already owns the machine. Shared by the
   * first launch and the tray's "重新检测并启动": closing the browser GUI used to
   * leave AuraFolio stuck on the busy page until the whole app was restarted.
   */
  async function tryStart() {
    splashStep('env', 'active')
    await cleanupStale()
    const others = await findOtherHosts()
    if (others.length > 0) {
      splashStep('env', 'error', '已有 dsh 在运行')
      log('another dsh host is running on port(s) ' + others.join(',') + '; not starting a second one')
      if (win && !win.isDestroyed()) {
        win.loadFile(busyPage(), { query: { ports: others.join(', ') } }).catch(() => {})
        if (!win.isVisible()) win.show()
      }
      return false
    }
    applyHome(
      resolveHome({
        env: process.env,
        sharedHome: SHARED_DSH_HOME,
        appHome: FOLO_DSH_HOME,
        allowAdopt: true,
        log,
      }),
    )
    log('dsh home: ' + HOME)
    splashStep('env', 'done')
    splashStep('version', 'active')
    if (!(await checkVersion())) {
      splashStep('version', 'error', 'DSH 版本不受支持')
      return false
    }
    splashStep('version', 'done')
    splashStep('packages', 'active')
    const ok = await bootstrap()
    if (!ok) {
      splashStep('packages', 'error', '插件准备失败')
      dialog.showErrorBox(
        'AuraFolio',
        bootstrapFailure ||
          '初始化失败：无法准备 dsh 运行时。\n\n查看控制台日志了解详情。',
      )
      app.quit()
      return false
    }
    splashStep('packages', 'done')
    splashStep('host', 'active')
    startAgent()
    return true
  }

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', (event) => {
    // While the updater is stopping dsh before spawning NSIS, a quit must not
    // take the app.exit(0) shortcut: that would discard the pending install.
    if (updater && updater.isPreparingInstall()) {
      event.preventDefault()
      return
    }
    quitting = true
    stopPhoneAccess('quit')
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    if (tray) {
      tray.destroy()
      tray = null
    }
    if (child && child.pid) {
      event.preventDefault()
      const target = child
      killTree(target.pid).finally(() => {
        log('dsh tree stopped')
        app.exit(0)
      })
    }
  })
}
