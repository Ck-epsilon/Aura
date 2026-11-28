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

// Memory is project-scoped. The page may write a workspace's `.aurafolio/`
// sidecar (dossier, journal, skills, ledger, assets) — nothing else. "Cross-session"
// means "cross-session for this project", not "any path a plugin names".
const MEMORY_DIR = '.aurafolio'
const MEMORY_EXT = new Set(['.md', '.json', '.jsonl', '.txt'])
const MAX_WRITE_BYTES = 4 * 1024 * 1024

/**
 * Resolve a write target to an allowed memory file, or null.
 * `path.resolve` normalises `..`, so a traversal either lands in a `.aurafolio`
 * directory (allowed) or outside one (refused) — there is no bypass by spelling.
 */
function memoryTarget(target) {
  const resolved = path.resolve(String(target))
  const parts = resolved.split(path.sep)
  const index = parts.lastIndexOf(MEMORY_DIR)
  if (index < 0) return null
  const root = parts.slice(0, index).join(path.sep)
  if (root === '') return null
  try {
    if (!fs.statSync(root).isDirectory()) return null
  } catch (_noRoot) {
    return null
  }
  const rest = parts.slice(index + 1)
  if (rest.length === 0) return null
  const isAsset = rest[0] === 'assets' && rest.length > 1
  if (!isAsset && !MEMORY_EXT.has(path.extname(resolved).toLowerCase())) return null
  return resolved
}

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
        const allowed = memoryTarget(target)
        if (!allowed) {
          out.push({ id, ok: false, error: 'path not allowed: only <workspace>/.aurafolio memory files' })
          continue
        }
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

module.exports = { drain, ALLOWED_OPS }
