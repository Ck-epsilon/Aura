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
const os = require('node:os')
const path = require('node:path')
const { assertScope, loadRoots, normalizeRoots } = require('./workspace-scope')

const ALLOWED_OPS = new Set(['read', 'write', 'stat'])

// Which paths are writable is not decided here: workspace-scope.js owns the
// registry parser and the write-scope rules. This module only performs the I/O
// after a scope decision.
const MAX_WRITE_BYTES = 4 * 1024 * 1024


/**
 * Registry roots for a legacy in-process caller that omits `options` entirely.
 * The launcher's main.js passes roots explicitly; this fallback keeps the
 * already-running Electron main (which cannot be hot-reloaded) writing to real
 * workspaces across a page reload. It is still fail-closed: an unreadable store
 * yields no roots, and the roots themselves come only from dsh's registry.
 * @returns {string[]}
 */
function legacyWorkspaceRoots() {
  const home = process.env.AURAFOLIO_HOME || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  try {
    return loadRoots(path.join(home, 'storages', 'workspace.json'))
  } catch (_unavailable) {
    return []
  }
}

/**
 * @param {Array<{id: string, op: string, path?: string, data?: string}>} ops
 * @param {{roots?: string[]}} [options]
 * @returns {Array<{id: string, ok: boolean, data?: unknown, error?: string}>}
 */
function drain(ops, options) {
  // An explicit options object is authoritative: `{ roots: [] }` refuses every
  // write. Omitting it is the legacy launcher path above, never a grant.
  const roots = options === undefined ? legacyWorkspaceRoots() : normalizeRoots(options && options.roots)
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
        // The scope decision is the only gate: memory files under a registered
        // `.aurafolio/` (md/json/jsonl/txt or assets) plus the root AGENTS.md.
        const decision = assertScope({ roots, scope: 'memory', target })
        if (!decision.ok) {
          out.push({ id, ok: false, error: decision.message })
          continue
        }
        const allowed = decision.target
        const data = String(item.data === undefined ? '' : item.data)
        if (Buffer.byteLength(data, 'utf8') > MAX_WRITE_BYTES) {
          out.push({ id, ok: false, error: 'file too large' })
          continue
        }
        // Write-then-rename: dossier.md and journal.md are the project's memory, and
        // a crash mid-write must not leave a truncated file behind.
        fs.mkdirSync(path.dirname(allowed), { recursive: true })
        const tmp = allowed + '.' + process.pid + '.' + Date.now() + '.tmp'
        fs.writeFileSync(tmp, data, 'utf8')
        fs.renameSync(tmp, allowed)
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

// `readWorkspaceRoots` stays exported for the existing bridge test; the parser
// itself lives in workspace-scope.js and is the same function as loadRoots.
module.exports = { drain, readWorkspaceRoots: loadRoots, ALLOWED_OPS }
