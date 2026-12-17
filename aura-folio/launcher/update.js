'use strict'
const fs = require('node:fs')
const path = require('node:path')

/**
 * AuraFolio application updater.
 *
 * The Windows product is distributed as an NSIS installer; electron-builder
 * writes `latest.yml` and `resources/app-update.yml` from the publish config in
 * package.json. This module owns the check/download/install prompts and keeps
 * the installer handoff ordered: the caller stops the dsh tree and phone remote
 * before `quitAndInstall` is called.
 *
 * No electron modules are required at load time. The pure helpers can therefore
 * be exercised by scripts/test-update.cjs under plain node, and the local
 * unpacked dist (where app.isPackaged is false) never tries to load
 * electron-updater.
 */

const FEED_TAG = 'aurafolio-feed'
// Must match build.publish[0].url in launcher/package.json. The test script
// asserts both stay in sync; electron-updater itself reads app-update.yml that
// electron-builder generates from that publish config.
const FEED_URL = 'https://github.com/Ck-epsilon/Aura/releases/download/aurafolio-feed/'

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

function parseVersion(value) {
  const match = SEMVER_RE.exec(String(value === undefined || value === null ? '' : value).trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function comparePrerelease(a, b) {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right)
      if (diff !== 0) return diff < 0 ? -1 : 1
    } else if (leftNumeric !== rightNumeric) {
      // Semver: numeric identifiers always sort before non-numeric identifiers.
      return leftNumeric ? -1 : 1
    } else if (left !== right) {
      return left < right ? -1 : 1
    }
  }
  return 0
}

/** Compare two semver strings; null when either is not a version. */
function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return null
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  return comparePrerelease(a.prerelease, b.prerelease)
}

/** True only for a valid offered version strictly newer than current. */
function isNewerVersion(offered, current) {
  const result = compareVersions(offered, current)
  return result !== null && result > 0
}

/**
 * Decide whether an offered version should replace the current one. Kept separate
 * from electron-updater so the tray/test can explain why an offer was ignored.
 */
function evaluateOffer(currentVersion, offeredVersion) {
  if (!parseVersion(currentVersion)) return { available: false, reason: 'invalid-current' }
  if (!parseVersion(offeredVersion)) return { available: false, reason: 'invalid-offered' }
  if (!isNewerVersion(offeredVersion, currentVersion)) {
    return { available: false, reason: 'not-newer' }
  }
  return { available: true, reason: 'newer' }
}

/**
 * Normalize a publish feed URL. Updates are distributed only over HTTPS; the
 * feed URL must be absolute, credential-free, and end with a slash so relative
 * installer names in latest.yml resolve beside the manifest.
 */
function normalizeFeedUrl(value) {
  let parsed
  try {
    parsed = new URL(String(value === undefined || value === null ? '' : value).trim())
  } catch (_invalidUrl) {
    return ''
  }
  if (parsed.protocol !== 'https:') return ''
  if (parsed.username !== '' || parsed.password !== '') return ''
  if (parsed.search !== '' || parsed.hash !== '') return ''
  if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
  return parsed.href
}

/** Read the generic provider URL from an electron-builder publish config. */
function feedUrlFromPublishConfig(publish) {
  const entries = Array.isArray(publish) ? publish : [publish]
  const generic = entries.find((entry) => entry && entry.provider === 'generic')
  return generic ? normalizeFeedUrl(generic.url) : ''
}

/**
 * NSIS installs place an `Uninstall <product>.exe` beside the application and the
 * updater relies on its bundled NSIS. A portable zip extraction has no uninstaller,
 * so showing the tray entry there would promise an in-place update the zip cannot
 * perform. `exists` is injectable for the pure test.
 */
function isNsisInstall(executablePath, options) {
  if (typeof executablePath !== 'string' || executablePath === '') return false
  const exeName = path.basename(executablePath)
  if (!/\.exe$/i.test(exeName)) return false
  const base = exeName.slice(0, -4)
  const uninstaller = path.join(path.dirname(executablePath), 'Uninstall ' + base + '.exe')
  const exists = options && typeof options.exists === 'function' ? options.exists : fs.existsSync
  try {
    return Boolean(exists(uninstaller))
  } catch (_noAccess) {
    return false
  }
}

/** Whether this build may show the update entry at all. */
function updateSupport({ platform, packaged, installed }) {
  if (platform !== 'win32') return { supported: false, reason: 'platform' }
  if (!packaged) return { supported: false, reason: 'unpackaged' }
  // Undefined keeps old callers/tests working; the launcher always passes the
  // result of isNsisInstall(process.execPath).
  if (installed === false) return { supported: false, reason: 'not-installed' }
  return { supported: true, reason: '' }
}

/**
 * Serialize one update-install handoff. `begin` wins exactly once; the host must
 * be stopped before `markHostStopped` allows autoUpdater.quitAndInstall. A failed
 * handoff calls `reset` so the user can try again.
 */
function createInstallGuard() {
  let phase = 'idle'
  return {
    begin() {
      if (phase !== 'idle') return false
      phase = 'preparing'
      return true
    },
    markHostStopped() {
      if (phase !== 'preparing') return false
      phase = 'ready'
      return true
    },
    canInstall() {
      return phase === 'ready'
    },
    reset() {
      phase = 'idle'
    },
    get phase() {
      return phase
    },
  }
}

function errorText(error) {
  return String((error && error.message) || error || '未知错误')
}

function notesText(notes) {
  if (!notes) return ''
  const text = Array.isArray(notes)
    ? notes.map((entry) => (entry && entry.note) || '').join('\n')
    : String(notes)
  return text
    .replace(/<[^>]*>/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 600)
}

/**
 * Create the updater controller. Main supplies the dialog, log and the actual
 * shutdown handoff; this module supplies the user flow and state.
 *
 * options:
 *   app, dialog, log, getWindow(), getVersion(), onStateChange(state),
 *   install() async — stop dsh/phone, then call controller.quitAndInstall()
 */
function createUpdater(options) {
  const opts = options || {}
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const getWindow = typeof opts.getWindow === 'function' ? opts.getWindow : () => null
  const getVersion =
    typeof opts.getVersion === 'function'
      ? opts.getVersion
      : () => {
          try {
            return opts.app && typeof opts.app.getVersion === 'function' ? opts.app.getVersion() : ''
          } catch (_noVersion) {
            return ''
          }
        }
  const support = updateSupport({
    platform: opts.platform || process.platform,
    packaged: opts.packaged === undefined ? Boolean(opts.app && opts.app.isPackaged) : Boolean(opts.packaged),
    installed: opts.installed,
  })
  const state = {
    status: support.supported ? 'idle' : 'disabled',
    currentVersion: String(getVersion() || ''),
    version: '',
    percent: 0,
    error: '',
    reason: support.reason || '',
  }
  let enabled = support.supported
  let guard = enabled ? createInstallGuard() : null
  let autoUpdater = null
  let notifyTimer = null
  let lastNotify = 0
  let promptPending = false

  function snapshot() {
    return { ...state, enabled }
  }

  function emit(immediate) {
    if (typeof opts.onStateChange !== 'function') return
    if (immediate) {
      if (notifyTimer) {
        clearTimeout(notifyTimer)
        notifyTimer = null
      }
      lastNotify = Date.now()
      opts.onStateChange(snapshot())
      return
    }
    const now = Date.now()
    const wait = Math.max(0, 150 - (now - lastNotify))
    if (wait === 0) {
      lastNotify = now
      opts.onStateChange(snapshot())
    } else if (!notifyTimer) {
      notifyTimer = setTimeout(() => {
        notifyTimer = null
        lastNotify = Date.now()
        opts.onStateChange(snapshot())
      }, wait)
    }
  }

  function setState(status, patch) {
    state.status = status
    Object.assign(state, patch || {})
    emit(true)
  }

  async function messageBox(message) {
    if (!opts.dialog || typeof opts.dialog.showMessageBox !== 'function') {
      log('updater dialog unavailable: ' + String(message.message || ''))
      return { response: 1 }
    }
    let window = null
    try {
      window = getWindow()
    } catch (_noWindow) {}
    const parent =
      window && !window.isDestroyed() && (typeof window.isVisible !== 'function' || window.isVisible())
        ? window
        : null
    try {
      return parent
        ? await opts.dialog.showMessageBox(parent, message)
        : await opts.dialog.showMessageBox(message)
    } catch (error) {
      log('updater dialog failed: ' + errorText(error))
      return { response: 1 }
    }
  }

  async function showError(title, error) {
    await messageBox({
      type: 'error',
      title: 'AuraFolio 更新',
      message: title,
      detail: errorText(error).slice(0, 800) + '\n\n当前版本继续运行，可稍后从托盘重试。',
      buttons: ['好'],
      defaultId: 0,
      noLink: true,
    })
  }

  async function check() {
    if (!enabled || !autoUpdater) return false
    if (state.status === 'downloaded') return promptInstall()
    if (
      state.status === 'checking' ||
      state.status === 'available' ||
      state.status === 'downloading' ||
      state.status === 'installing'
    ) {
      return false
    }
    const current = String(getVersion() || state.currentVersion || '')
    state.currentVersion = current
    setState('checking', { version: '', percent: 0, error: '' })
    try {
      const result = await autoUpdater.checkForUpdates()
      const info = result && result.updateInfo
      const offered = info && info.version ? String(info.version) : ''
      const offer = evaluateOffer(current, offered)
      if (!offered || !offer.available) {
        setState('idle')
        if (offer.reason === 'invalid-current' || offer.reason === 'invalid-offered') {
          log('updater: ignored offer reason=' + offer.reason + ' current=' + current + ' offered=' + offered)
          await messageBox({
            type: 'warning',
            title: 'AuraFolio 更新',
            message: '无法比较版本信息',
            detail: '当前版本：' + (current || '未知') + '\n收到版本：' + (offered || '未知'),
            buttons: ['好'],
            defaultId: 0,
            noLink: true,
          })
        } else {
          await messageBox({
            type: 'info',
            title: 'AuraFolio 更新',
            message: '已是最新版本',
            detail: '当前版本：' + (current || '未知'),
            buttons: ['好'],
            defaultId: 0,
            noLink: true,
          })
        }
        return true
      }
      setState('available', { version: offered, percent: 0, error: '' })
      const notes = notesText(info.releaseNotes)
      const choice = await messageBox({
        type: 'info',
        title: 'AuraFolio 更新',
        message: '发现新版本 ' + offered,
        detail:
          '当前版本：' + current +
          (info.releaseDate ? '\n发布时间：' + String(info.releaseDate) : '') +
          (notes ? '\n\n' + notes : ''),
        buttons: ['下载并更新', '稍后'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      if (choice.response !== 0) {
        setState('idle', { version: '', percent: 0 })
        return true
      }
      await download(info)
      return true
    } catch (error) {
      setState('error', { error: errorText(error) })
      log('updater: check failed: ' + errorText(error))
      await showError('检查更新失败', error)
      return false
    }
  }

  async function download(info) {
    state.version = String((info && info.version) || state.version || '')
    setState('downloading', { percent: 0, error: '' })
    try {
      await autoUpdater.downloadUpdate()
      state.percent = 100
      setState('downloaded', { percent: 100 })
      log('updater: downloaded ' + state.version)
      await promptInstall()
      return true
    } catch (error) {
      setState('error', { error: errorText(error) })
      log('updater: download failed: ' + errorText(error))
      await showError('下载更新失败', error)
      return false
    }
  }

  async function promptInstall() {
    if (!enabled || !autoUpdater || state.status !== 'downloaded') return false
    if (promptPending) return false
    promptPending = true
    try {
      const choice = await messageBox({
        type: 'info',
        title: 'AuraFolio 更新',
        message: '更新 ' + (state.version || '') + ' 已下载完成',
        detail:
          '立即重启并安装会退出当前 dsh 与手机远程，然后运行 NSIS 安装器。\n' +
          '会话和登录数据保存在 DSH home，不会被删除。',
        buttons: ['立即重启并安装', '稍后'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      if (choice.response !== 0) return false
      return await installNow()
    } finally {
      promptPending = false
    }
  }

  async function installNow() {
    if (!enabled || !autoUpdater || state.status !== 'downloaded') return false
    if (!guard.begin()) return false
    if (notifyTimer) {
      clearTimeout(notifyTimer)
      notifyTimer = null
    }
    setState('installing', { error: '' })
    try {
      if (typeof opts.install !== 'function') throw new Error('缺少安装交接回调')
      await opts.install()
      if (!guard.canInstall()) throw new Error('更新安装器未被启动')
      return true
    } catch (error) {
      guard.reset()
      setState('error', { error: errorText(error) })
      log('updater: install handoff failed: ' + errorText(error))
      await showError('无法启动更新安装', error)
      return false
    }
  }

  function quitAndInstall() {
    if (!enabled || !autoUpdater) return false
    if (!guard.markHostStopped()) return false
    // The NSIS installer is spawned synchronously by quitAndInstall and the app
    // quits on the next turn; the caller already stopped dsh and phone remote.
    autoUpdater.quitAndInstall(true, true)
    return true
  }

  const controller = {
    enabled,
    getState: () => snapshot(),
    isPreparingInstall: () => Boolean(guard && guard.phase === 'preparing'),
    isInstalling: () => state.status === 'installing',
    check,
    promptInstall,
    installNow,
    quitAndInstall,
  }

  if (!enabled) return controller

  let electronUpdater
  try {
    electronUpdater = require('electron-updater')
    autoUpdater = electronUpdater.autoUpdater
  } catch (error) {
    enabled = false
    guard = null
    state.status = 'disabled'
    state.reason = 'missing-updater'
    state.error = errorText(error)
    log('updater: electron-updater unavailable: ' + errorText(error))
    return { ...controller, enabled: false }
  }

  autoUpdater.logger = {
    info: (message) => log('updater: ' + String(message)),
    warn: (message) => log('updater: ' + String(message)),
    error: (message) => log('updater: ' + String(message)),
  }
  // Never download or install without an explicit tray action and confirmation.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.autoRunAppAfterInstall = true
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.disableWebInstaller = true

  autoUpdater.on('download-progress', (progress) => {
    if (state.status !== 'downloading') return
    const raw = Number(progress && progress.percent)
    const percent = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : state.percent
    state.percent = Math.round(percent)
    emit(false)
  })
  autoUpdater.on('error', (error) => {
    log('updater: electron-updater error: ' + errorText(error))
  })

  // `enabled` can only become false at the require above; the returned object is
  // built after it so the tray never shows an enabled item for a disabled build.
  controller.enabled = enabled
  return controller
}

module.exports = {
  FEED_TAG,
  FEED_URL,
  parseVersion,
  compareVersions,
  isNewerVersion,
  evaluateOffer,
  normalizeFeedUrl,
  feedUrlFromPublishConfig,
  updateSupport,
  isNsisInstall,
  createInstallGuard,
  createUpdater,
}
