'use strict'
/**
 * Legacy Electron file bridge: read-only helpers for the desktop page.
 *
 * The old memory sidecar write protocol (and its AGENTS.md write path) has
 * been removed. Handoff documents are edited through @aurafolio/handoff's
 * authenticated Host API instead. The remaining read/stat operations are
 * kept for existing readers; there is no filesystem write operation here.
 */
const fs = require('node:fs')

const ALLOWED_OPS = new Set(['read', 'stat'])

/**
 * @param {Array<{id: string, op: string, path?: string}>} ops
 * @returns {Array<{id: string, ok: boolean, data?: unknown, error?: string}>}
 */
function drain(ops) {
  const out = []
  for (const item of Array.isArray(ops) ? ops : []) {
    const id = String((item && item.id) || '')
    if (id === '') continue
    try {
      const op = String((item && item.op) || '')
      if (!ALLOWED_OPS.has(op)) {
        out.push({ id, ok: false, error: 'unsupported op: ' + op })
        continue
      }
      const target = String((item && item.path) || '')
      if (target === '') {
        out.push({ id, ok: false, error: 'missing path' })
        continue
      }
      if (op === 'read') {
        out.push({ id, ok: true, data: fs.readFileSync(target, 'utf8') })
      } else {
        let stat = null
        try {
          stat = fs.statSync(target)
        } catch (_missing) {}
        out.push({
          id,
          ok: true,
          data: { exists: Boolean(stat), bytes: stat ? stat.size : 0, mtimeMs: stat ? stat.mtimeMs : 0 },
        })
      }
    } catch (error) {
      out.push({ id, ok: false, error: String((error && error.message) || error) })
    }
  }
  return out
}

module.exports = { drain, ALLOWED_OPS }
