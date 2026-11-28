'use strict'
/**
 * The file-access side of the desktop shell bridge.
 *
 * The page cannot touch the filesystem, so it enqueues small operations; the main
 * process drains them here. Kept in its own module so the same function can be run
 * against a temp directory by a test — the wiring still needs a real app start, but
 * the behaviour does not need one to be verified.
 */
const fs = require('node:fs')
const path = require('node:path')

const ALLOWED_OPS = new Set(['read', 'write', 'stat'])

/**
 * @param {Array<{id: string, op: string, path?: string, data?: string}>} ops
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
      } else if (op === 'write') {
        // Write-then-rename: dossier.md and journal.md are the project's memory, and
        // a crash mid-write must not leave a truncated file behind.
        fs.mkdirSync(path.dirname(target), { recursive: true })
        const tmp = target + '.' + process.pid + '.' + Date.now() + '.tmp'
        fs.writeFileSync(tmp, String(item.data === undefined ? '' : item.data), 'utf8')
        fs.renameSync(tmp, target)
        out.push({ id, ok: true, data: true })
      } else {
        // One stat instead of existsSync + two statSync calls: the old form raced a
        // concurrent unlink and could throw after the existence check passed.
        let stat = null
        try {
          stat = fs.statSync(target)
        } catch (_missing) {}
        out.push({
          id,
          ok: true,
          data: {
            exists: Boolean(stat),
            bytes: stat ? stat.size : 0,
            // The age of a memory file is what tells the panel whether the project
            // state is still being written back; bytes alone cannot.
            mtimeMs: stat ? stat.mtimeMs : 0,
          },
        })
      }
    } catch (error) {
      out.push({ id, ok: false, error: String((error && error.message) || error) })
    }
  }
  return out
}

module.exports = { drain, ALLOWED_OPS }
