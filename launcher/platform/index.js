'use strict'
/**
 * The one seam between AuraFolio and the OS.
 *
 * Everything platform-specific lives in a sibling module: how the host is
 * spawned, how a stale host or a process tree is killed, how attention is shown,
 * and where the user's home and app-data directories are. The rest of the
 * launcher calls this interface and never mentions an OS.
 */
const platform = process.platform
if (platform === 'win32') {
  module.exports = require('./win32')
} else if (platform === 'darwin') {
  module.exports = require('./darwin')
} else {
  throw new Error('AuraFolio supports win32 and darwin; got ' + platform)
}
