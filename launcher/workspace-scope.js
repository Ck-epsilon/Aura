'use strict'
/**
 * Workspace write scopes: the one place that decides whether a desktop feature
 * may touch a path.
 *
 * Two features used to carry their own copies of this rule — the bridge's
 * `.aurafolio/` memory writer and the organizer's root check — and their refusal
 * wording drifted. Both now ask `assertScope`; the registry parser, the lexical
 * boundary and the refusal text live here, so a third writing feature inherits
 * the same contract instead of copying a fourth variant.
 *
 * Scopes:
 *   memory     `<registered root>/.aurafolio/**` (md/json/jsonl/txt, or any file
 *              under `.aurafolio/assets/`) plus the single protocol file
 *              `<registered root>/AGENTS.md`. This is what the page may write.
 *   workspace  ordinary paths under an explicitly named registered root. The
 *              organizer uses it for scan/apply/undo; reserved directories,
 *              symlinks and `..` escapes are refused, but the feature's own
 *              rules (depth, hidden entries, project directories) stay with the
 *              feature.
 *
 * Everything is fail-closed: no readable roots, an unregistered root, or a
 * malformed registry refuses the write. Roots come only from dsh's persisted
 * workspace registry, never from a path the page names.
 *
 * @see docs/WRITE-SCOPES.md
 */
const fs = require('node:fs')
const path = require('node:path')

const WORKSPACE_UNIT = 'workspace'
// dsh's storage-json schema version for the workspace unit (tables.workspaces).
const WORKSPACE_VERSION = 2
const MEMORY_DIR = '.aurafolio'
const MEMORY_ASSETS = 'assets'
const MEMORY_EXT = new Set(['.md', '.json', '.jsonl', '.txt'])
const PROTOCOL_FILE = 'AGENTS.md'
// Directories no workspace-scope write may cross. The organizer also skips
// these; keeping the list here means a future feature cannot forget them.
const RESERVED_SEGMENTS = new Set(['.git', '.aurafolio', 'node_modules'])

const MEMORY_HINT =
  'only <registered workspace>/.aurafolio/** (md, json, jsonl, txt or assets) and <workspace>/AGENTS.md are writable'
const NO_ROOTS_MESSAGE = 'no registered workspace roots (fail-closed)'

/** The refusal shape every caller can branch on. */
function fail(code, message) {
  return { ok: false, code, message }
}

/** The acceptance shape: the effective registered root plus the resolved target. */
function allow(root, target) {
  return { ok: true, root, target }
}

/** Compare paths the way the platform's filesystem does. */
function comparablePath(value) {
  return process.platform === 'win32' ? String(value).toLowerCase() : String(value)
}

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
 * `target` relative to `root`, or null when it escapes. Unlike a bare
 * `path.relative` check this treats an absolute relative result (another drive)
 * as an escape too, and returns '' for the root itself.
 * @param {string} root absolute path
 * @param {string} target absolute path
 * @returns {string|null}
 */
function relativeWithin(root, target) {
  const relative = path.relative(root, target)
  if (relative === '') return ''
  if (relative === '..' || relative.startsWith('..' + path.sep)) return null
  if (path.isAbsolute(relative)) return null
  return relative
}

/**
 * Does any registered root contain `target`? Lexical only: `path.relative` is
 * the same check the write itself will use, and a `..` escape or another drive
 * yields a relative path that is empty/absolute or begins with `..`.
 * @param {unknown} roots
 * @param {unknown} target
 * @returns {boolean}
 */
function withinRoot(roots, target) {
  if (typeof target !== 'string' || target === '') return false
  const resolved = path.resolve(target)
  for (const root of normalizeRoots(roots)) {
    if (relativeWithin(root, resolved) !== null) return true
  }
  return false
}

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
function loadRoots(storePath) {
  const document = JSON.parse(fs.readFileSync(storePath, 'utf8'))
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('workspace store is not an object')
  }
  const unit = document.unit
  if (!unit || typeof unit !== 'object' || unit.name !== WORKSPACE_UNIT) {
    throw new Error('workspace store has a foreign unit header')
  }
  if (unit.version !== WORKSPACE_VERSION) {
    throw new Error('workspace store has an unsupported version: ' + String(unit.version))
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

/** @param {string} candidate @returns {boolean} */
function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory()
  } catch (_missing) {
    return false
  }
}

/**
 * Validate the root a `workspace`-scope request names: absolute, exactly one of
 * the registry entries, existing, a real directory (not a symlink). This is the
 * old `requireRegisteredRoot` rule, now shared.
 * @param {unknown} input
 * @param {string[]} roots
 * @returns {{ok: true, root: string}|{ok: false, code: string, message: string}}
 */
function resolveRoot(input, roots) {
  if (typeof input !== 'string' || input === '' || !fullyQualified(input)) {
    return fail('outside-scope', 'root must be an absolute workspace path')
  }
  const resolved = path.resolve(input)
  if (!roots.some((root) => comparablePath(root) === comparablePath(resolved))) {
    return fail('outside-scope', 'root is not a registered workspace')
  }
  let stat = null
  try {
    stat = fs.lstatSync(resolved)
  } catch (_missing) {}
  if (!stat) return fail('outside-scope', 'workspace root is missing')
  if (stat.isSymbolicLink()) return fail('outside-scope', 'workspace root is a symbolic link')
  if (!stat.isDirectory()) return fail('outside-scope', 'workspace root is not a directory')
  return { ok: true, root: resolved }
}

/**
 * Memory scope: the page writes a registered workspace's `.aurafolio/` sidecar
 * and one file outside it (`<root>/AGENTS.md`). The sidecar may itself sit in a
 * subdirectory of the registered root (`root/sub/.aurafolio/x.md`), matching the
 * pre-migration rule; the directory before `.aurafolio` must exist and be a real
 * directory. The protocol file must be directly at a registered root.
 * @param {{roots: string[], root: string|null, target: string}} request
 */
function assertMemory(request) {
  const resolved = path.resolve(request.target)
  if (request.root && relativeWithin(request.root, resolved) === null) {
    return fail('outside-scope', 'target is not inside the workspace root')
  }
  const parts = resolved.split(path.sep)
  const index = parts.lastIndexOf(MEMORY_DIR)
  if (index >= 0) {
    const base = parts.slice(0, index).join(path.sep)
    const rest = parts.slice(index + 1)
    const underRoot = base !== '' && path.isAbsolute(base) && withinRoot(request.roots, base)
    if (underRoot && rest.length > 0 && isDirectory(base)) {
      const isAsset = rest[0] === MEMORY_ASSETS && rest.length > 1
      if (isAsset || MEMORY_EXT.has(path.extname(resolved).toLowerCase())) {
        const owner =
          request.roots.find((root) => comparablePath(root) === comparablePath(base)) ||
          request.roots.find((root) => relativeWithin(root, base) !== null)
        return allow(owner || base, resolved)
      }
    }
  }
  const parent = path.dirname(resolved)
  if (path.basename(resolved).toLowerCase() === PROTOCOL_FILE.toLowerCase()) {
    if (request.roots.some((root) => comparablePath(root) === comparablePath(parent)) && isDirectory(parent)) {
      return allow(parent, resolved)
    }
  }
  return fail('outside-scope', 'path is outside the memory scope: ' + MEMORY_HINT)
}

/**
 * Workspace scope: any ordinary path under an explicitly named registered root.
 * Reserved directories (`.git`, `.aurafolio`, `node_modules`), existing symlink
 * ancestors and `..`/other-drive escapes are refused. The root itself is allowed
 * as the scope anchor (the organizer scans the root); the feature above this
 * layer still decides depth, hidden entries and file-vs-directory.
 * @param {{roots: string[], root: string, target: string}} request
 */
function assertWorkspace(request) {
  const anchor = resolveRoot(request.root, request.roots)
  if (!anchor.ok) return anchor
  const resolved = path.resolve(request.target)
  const relative = relativeWithin(anchor.root, resolved)
  if (relative === null) {
    return fail('outside-scope', 'target is not inside the workspace root')
  }
  const segments = relative === '' ? [] : relative.split(path.sep)
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return fail('outside-scope', 'target is not a normal path: ' + resolved)
    }
    if (RESERVED_SEGMENTS.has(segment.toLowerCase())) {
      return fail('outside-scope', 'target crosses a reserved directory: ' + segment)
    }
  }
  let current = anchor.root
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index])
    let stat = null
    try {
      stat = fs.lstatSync(current)
    } catch (_missing) {
      // A missing component means nothing deeper exists; the write itself will
      // create the directory once the boundary has been accepted.
      break
    }
    if (stat.isSymbolicLink()) {
      return fail('outside-scope', 'target crosses a symbolic link: ' + current)
    }
    if (index < segments.length - 1 && !stat.isDirectory()) {
      return fail('outside-scope', 'target path is not a directory: ' + current)
    }
  }
  return allow(anchor.root, resolved)
}

/**
 * Decide whether `target` is inside the requested scope.
 *
 * `root` is required for `workspace` (the organizer names the root it acts on)
 * and optional for `memory` (the bridge only names a path; the owning registered
 * root is derived). When `memory` receives a root, the target must also be
 * inside it.
 *
 * @param {{roots?: unknown, root?: unknown, scope?: unknown, target?: unknown}} request
 * @returns {{ok: true, root: string, target: string}|{ok: false, code: 'outside-scope'|'no-roots', message: string}}
 */
function assertScope(request) {
  const roots = normalizeRoots(request && request.roots)
  if (roots.length === 0) return fail('no-roots', NO_ROOTS_MESSAGE)
  const scope = String((request && request.scope) || '')
  if (scope !== 'memory' && scope !== 'workspace') {
    return fail('outside-scope', 'unsupported workspace scope: ' + (scope || '(missing)'))
  }
  const target = request && request.target
  if (typeof target !== 'string' || target === '') {
    return fail('outside-scope', 'target must be a non-empty path')
  }
  if (scope === 'memory') {
    let root = null
    const rawRoot = request && request.root
    if (rawRoot !== undefined && rawRoot !== null && rawRoot !== '') {
      const anchor = resolveRoot(rawRoot, roots)
      if (!anchor.ok) return anchor
      root = anchor.root
    }
    return assertMemory({ roots, root, target })
  }
  const rawRoot = request && request.root
  if (rawRoot === undefined || rawRoot === null || rawRoot === '') {
    return fail('outside-scope', 'workspace scope needs an explicit root')
  }
  return assertWorkspace({ roots, root: rawRoot, target })
}

module.exports = { loadRoots, normalizeRoots, withinRoot, assertScope }
