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

const ALLOWED_OPS = new Set(['read', 'write', 'stat'])

// Memory is project-scoped. The page may write a *registered* workspace's
// `.aurafolio/` sidecar (dossier, journal, skills, ledger, assets) — nothing else.
// "Registered" means the dsh workspace registry, never a path the page names.
const MEMORY_DIR = '.aurafolio'
const MEMORY_EXT = new Set(['.md', '.json', '.jsonl', '.txt'])
const MAX_WRITE_BYTES = 4 * 1024 * 1024

/**
 * A path is fully qualified on this platform, not merely "rooted" at the current
 * Windows drive. Mirrors dsh-workspace's `fullyQualifiedWorkspacePath` so a root
 * read from the registry means the same thing here.
 * @param {unknown} candidate
 * @returns {boolean}
 */
function fullyQualified(candidate) {
  if (typeof candidate !== 'string' || candidate === '') return false
  if (process.platform !== 'win32') return path.isAbsolute(candidate)
  const root = path.win32.parse(candidate).root
  return path.win32.isAbsolute(candidate) && root !== '\\' && root !== '/'
}

/**
 * Normalise an allow-list of absolute roots. Blank, relative, or drive-relative
 * entries are dropped; duplicates collapse.
 * @param {unknown} roots
 * @returns {string[]}
 */
function normalizeRoots(roots) {
  if (!Array.isArray(roots)) return []
  const out = []
  for (const root of roots) {
    if (!fullyQualified(root)) continue
    const resolved = path.resolve(root)
    if (!out.includes(resolved)) out.push(resolved)
  }
  return out
}

/**
 * Is `target` the same directory as `root` or below it?
 * `path.relative` is the lexical check the write itself will use: a `..` escape
 * yields a relative path beginning with `..` (or an absolute path on another
 * drive), never a plain sub-path.
 * @param {string} target absolute path
 * @param {string} root absolute path
 * @returns {boolean}
 */
function withinRoot(target, root) {
  const relative = path.relative(root, target)
  if (relative === '') return true
  if (relative === '..') return false
  if (relative.startsWith('..' + path.sep)) return false
  return !path.isAbsolute(relative)
}

/**
 * @param {string} target
 * @param {string[]} roots
 * @returns {boolean}
 */
function withinAnyRoot(target, roots) {
  for (const root of roots) {
    if (withinRoot(target, root)) return true
  }
  return false
}

/**
 * Resolve a write target to an allowed memory file, or null.
 * `path.resolve` normalises `..`, so a traversal either lands in a `.aurafolio`
 * directory (checked) or outside one (refused) — there is no bypass by spelling.
 * The `.aurafolio` parent must itself equal or sit below a registered root: that
 * ancestor check is what makes the write belong to a workspace instead of merely
 * looking like one.
 * @param {string} target
 * @param {string[]} roots
 * @returns {string|null}
 */
function memoryTarget(target, roots) {
  const resolved = path.resolve(String(target))
  const parts = resolved.split(path.sep)
  const index = parts.lastIndexOf(MEMORY_DIR)
  if (index < 0) return null
  const root = parts.slice(0, index).join(path.sep)
  if (root === '' || !path.isAbsolute(root)) return null
  if (!withinAnyRoot(root, roots)) return null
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

const WORKSPACE_UNIT = 'workspace'

/**
 * Read the writable roots out of dsh's own workspace registry.
 *
 * dsh persists the registry as the `workspace` storage-json unit (schema v2):
 * `<DSH_HOME>/storages/workspace.json`, with records under `tables.workspaces`.
 * The paths there are the `fs.realpath` canon stamped by dsh-workspace at create
 * time, so they are absolute and already normalised. A missing, foreign, or
 * malformed store throws — the caller treats that as "no trusted roots" and
 * refuses writes (fail-closed).
 *
 * @param {string} storePath absolute path to workspace.json
 * @returns {string[]} absolute root paths, deduplicated, in registry order
 */
function readWorkspaceRoots(storePath) {
  const document = JSON.parse(fs.readFileSync(storePath, 'utf8'))
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('workspace store is not an object')
  }
  const unit = document.unit
  if (!unit || typeof unit !== 'object' || unit.name !== WORKSPACE_UNIT) {
    throw new Error('workspace store has a foreign unit header')
  }
  const table = document.tables && document.tables.workspaces
  if (!table || typeof table !== 'object' || Array.isArray(table)) {
    throw new Error('workspace store has no workspaces table')
  }
  const roots = []
  for (const record of Object.values(table)) {
    const candidate = record && record.path
    if (!fullyQualified(candidate)) continue
    const resolved = path.resolve(candidate)
    if (!roots.includes(resolved)) roots.push(resolved)
  }
  return roots
}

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
    return readWorkspaceRoots(path.join(home, 'storages', 'workspace.json'))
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
        const allowed = memoryTarget(target, roots)
        if (!allowed) {
          out.push({
            id,
            ok: false,
            error:
              roots.length === 0
                ? 'write refused: no registered workspace roots (fail-closed)'
                : 'path not allowed: only <registered workspace>/.aurafolio memory files',
          })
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

module.exports = { drain, readWorkspaceRoots, ALLOWED_OPS }
