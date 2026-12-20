'use strict'
/**
 * Resolve the DSH home used by the Electron launcher.
 *
 * The browser's `~/.dsh` is the shared home. A launcher-owned home from an older
 * release is *moved* there when it is safe (shared home absent and no other Host
 * running), so switching between browser dsh and AuraFolio never forks sessions.
 * A failed move leaves the old home in use; nothing is copied or deleted.
 */
const fs = require('node:fs')
const path = require('node:path')

function directoryHasEntries(dir) {
  try {
    return fs.readdirSync(dir).length > 0
  } catch (_missing) {
    return false
  }
}

function resolveHome({
  env = process.env,
  sharedHome,
  appHome,
  allowAdopt,
  log = () => {},
}) {
  const override = env.AURAFOLIO_HOME || env.DSH_HOME
  if (override) return override
  if (!sharedHome) return appHome

  let sharedStat = null
  try {
    sharedStat = fs.statSync(sharedHome)
  } catch (_missing) {
    /* absent: may adopt or create a new shared home */
  }
  if (sharedStat && sharedStat.isDirectory()) return sharedHome
  if (sharedStat) {
    log('dsh home: ' + sharedHome + ' exists but is not a directory; keeping the launcher-owned home')
    return appHome
  }

  let appStat = null
  try {
    appStat = fs.statSync(appHome)
  } catch (_missing) {
    /* a fresh user has no launcher-owned home to migrate */
  }
  const existing = appStat && appStat.isDirectory() && directoryHasEntries(appHome)
  if (existing && allowAdopt) {
    try {
      fs.mkdirSync(path.dirname(sharedHome), { recursive: true })
      fs.renameSync(appHome, sharedHome)
      log('dsh home: adopted ' + appHome + ' into ' + sharedHome)
      return sharedHome
    } catch (error) {
      log(
        'dsh home: keeping ' + appHome + ' because adoption failed: ' +
          String((error && error.message) || error),
      )
    }
  }
  if (existing) return appHome
  return sharedHome
}

module.exports = { resolveHome }
