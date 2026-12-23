'use strict'
/**
 * Registered-workspace path helpers for the legacy Electron window.
 *
 * This module no longer authorizes writes: the old memory write scopes and
 * AGENTS.md protocol are removed, and bridge.js is read-only. `withinRoot` is
 * still used by the file-open guard for existing workspace artifacts.
 */
const fs = require('node:fs')
const path = require('node:path')

const WORKSPACE_UNIT = 'workspace'
const WORKSPACE_VERSION = 2

/**
 * A path is fully qualified on this platform, not merely rooted at the current
 * Windows drive. Mirrors dsh-workspace's fullyQualifiedWorkspacePath.
 */
function fullyQualified(candidate) {
  if (typeof candidate !== 'string' || candidate === '') return false
  if (process.platform !== 'win32') return path.isAbsolute(candidate)
  const root = path.win32.parse(candidate).root
  return path.win32.isAbsolute(candidate) && root !== '\\' && root !== '/'
}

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

function relativeWithin(root, target) {
  const relative = path.relative(root, target)
  if (relative === '') return ''
  if (relative === '..' || relative.startsWith('..' + path.sep)) return null
  if (path.isAbsolute(relative)) return null
  return relative
}

function withinRoot(roots, target) {
  if (typeof target !== 'string' || target === '') return false
  const resolved = path.resolve(target)
  for (const root of normalizeRoots(roots)) {
    if (relativeWithin(root, resolved) !== null) return true
  }
  return false
}

/** Read roots from dsh's persisted workspace registry; malformed input throws. */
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

module.exports = { loadRoots, normalizeRoots, withinRoot }
