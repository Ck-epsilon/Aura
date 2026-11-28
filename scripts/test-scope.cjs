'use strict'
/**
 * Workspace write-scope matrix.
 *
 * These cases are the contract launcher/workspace-scope.js enforces for both the
 * page's memory writes (`memory`) and the organizer's workspace operations
 * (`workspace`). They run against temp directories: no Electron, no page, no
 * app restart. The existing feature tests (test-bridge.cjs, test-organize.cjs)
 * still prove the accept/refuse sets did not move; this file pins the shared
 * mechanism itself, including the cases those features never spell out
 * (cross-drive, assets extensions, foreign registry versions).
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert')
const { assertScope, loadRoots, normalizeRoots, withinRoot } = require('../launcher/workspace-scope.js')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-scope-root-'))
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-scope-outside-'))
const missing = path.join(os.tmpdir(), 'auraf-scope-missing-' + process.pid)
const fileRoot = path.join(os.tmpdir(), 'auraf-scope-file-' + process.pid + '.txt')
const roots = [root]
const matrix = []
let linkToOutside = ''
let rootAlias = ''

function decide(label, request) {
  const decision = assertScope(request)
  matrix.push({ label, ok: decision.ok, code: decision.ok ? 'allowed' : decision.code })
  return decision
}

function allows(label, request) {
  const decision = decide(label, request)
  assert.strictEqual(decision.ok, true, label + ': expected allowed, got ' + JSON.stringify(decision))
  return decision
}

function refuses(label, request, code, pattern) {
  const decision = decide(label, request)
  assert.strictEqual(decision.ok, false, label + ': expected refused, got ' + JSON.stringify(decision))
  assert.strictEqual(decision.code, code, label + ': expected code ' + code + ', got ' + decision.code)
  assert.match(decision.message, pattern, label + ': unexpected message: ' + decision.message)
  return decision
}

const memory = (target, extra) => ({ roots, scope: 'memory', target, ...extra })
const workspace = (target, extra) => ({ roots, root, scope: 'workspace', target, ...extra })

try {
  // ── fixtures ──────────────────────────────────────────────────────────────
  fs.mkdirSync(path.join(root, '.aurafolio', 'assets', 'nested'), { recursive: true })
  fs.mkdirSync(path.join(root, 'sub', '.aurafolio'), { recursive: true })
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, '.git'), { recursive: true })
  fs.mkdirSync(path.join(outside, '.aurafolio'), { recursive: true })
  fs.writeFileSync(path.join(root, 'README.md'), 'root file\n')
  fs.writeFileSync(fileRoot, 'not a directory\n')

  let symlinksReady = false
  try {
    linkToOutside = path.join(root, 'link-outside')
    fs.symlinkSync(outside, linkToOutside, 'junction')
    rootAlias = path.join(os.tmpdir(), 'auraf-scope-alias-' + process.pid)
    fs.symlinkSync(root, rootAlias, 'junction')
    symlinksReady = true
  } catch (_noSymlink) {
    // Junction creation can be refused; the symlink rows are then skipped, the
    // rest of the matrix still runs.
  }

  // ── memory scope: allowed set ─────────────────────────────────────────────
  for (const name of ['dossier.md', 'state.json', 'imports.jsonl', 'notes.txt', 'UPPER.MD']) {
    allows('memory ' + name, memory(path.join(root, '.aurafolio', name)))
  }
  allows('memory asset png', memory(path.join(root, '.aurafolio', 'assets', 'logo.png')))
  allows('memory asset nested arbitrary extension', memory(path.join(root, '.aurafolio', 'assets', 'nested', 'raw.bin')))
  allows('memory asset executable extension', memory(path.join(root, '.aurafolio', 'assets', 'blob.exe')))
  allows('memory sidecar in a subdirectory', memory(path.join(root, 'sub', '.aurafolio', 'notes.md')))
  allows('memory normalises .. that stays inside', memory(path.join(root, '.aurafolio', '..', '.aurafolio', 'state.json')))
  allows('protocol AGENTS.md at root', memory(path.join(root, 'AGENTS.md')))
  allows('protocol AGENTS.md case-insensitive', memory(path.join(root, 'agents.Md')))
  allows('memory with an explicit registered root', memory(path.join(root, '.aurafolio', 'state.json'), { root }))

  // ── memory scope: refused set ─────────────────────────────────────────────
  for (const name of ['tool.exe', 'README', 'skills.md.bak']) {
    refuses('memory extension ' + name, memory(path.join(root, '.aurafolio', name)), 'outside-scope', /memory scope/)
  }
  refuses('memory assets directory alone', memory(path.join(root, '.aurafolio', 'assets')), 'outside-scope', /memory scope/)
  refuses('memory sidecar directory itself', memory(path.join(root, '.aurafolio')), 'outside-scope', /memory scope/)
  refuses('memory root file', memory(path.join(root, 'README.md')), 'outside-scope', /memory scope/)
  refuses('protocol nested AGENTS.md', memory(path.join(root, 'sub', 'AGENTS.md')), 'outside-scope', /memory scope/)
  refuses('memory unregistered sidecar', memory(path.join(outside, '.aurafolio', 'evil.md')), 'outside-scope', /memory scope/)
  refuses('memory .. escape', memory(path.join(root, '.aurafolio', '..', '..', path.basename(outside), '.aurafolio', 'evil.md')), 'outside-scope', /memory scope/)
  refuses('memory explicit root mismatch', memory(path.join(outside, '.aurafolio', 'evil.md'), { root }), 'outside-scope', /inside the workspace root/)
  refuses('memory empty target', memory(''), 'outside-scope', /non-empty path/)
  refuses('memory no roots', memory(path.join(root, '.aurafolio', 'dossier.md'), { roots: [] }), 'no-roots', /fail-closed/)
  refuses('memory missing roots key', { scope: 'memory', target: path.join(root, '.aurafolio', 'dossier.md') }, 'no-roots', /fail-closed/)

  // ── workspace scope: allowed set ──────────────────────────────────────────
  allows('workspace root anchor', workspace(root))
  allows('workspace ordinary file', workspace(path.join(root, 'README.md')))
  allows('workspace new destination', workspace(path.join(root, '文档', 'notes.md')))
  allows('workspace existing subdirectory file', workspace(path.join(root, 'src', 'main.js')))
  allows('workspace normalises .. that stays inside', workspace(path.join(root, 'src', '..', 'README.md')))

  // ── workspace scope: refused set ──────────────────────────────────────────
  refuses('workspace target outside root', workspace(path.join(outside, 'x.txt')), 'outside-scope', /inside the workspace root/)
  refuses('workspace .. escape', workspace(path.join(root, '..', path.basename(outside), 'x.txt')), 'outside-scope', /inside the workspace root/)
  refuses('workspace reserved .git', workspace(path.join(root, '.git', 'config')), 'outside-scope', /reserved directory/)
  refuses('workspace reserved .aurafolio', workspace(path.join(root, '.aurafolio', 'dossier.md')), 'outside-scope', /reserved directory/)
  refuses('workspace reserved node_modules', workspace(path.join(root, 'node_modules', 'x.js')), 'outside-scope', /reserved directory/)
  refuses('workspace unregistered root', { roots, root: outside, scope: 'workspace', target: path.join(outside, 'x.txt') }, 'outside-scope', /not a registered workspace/)
  refuses('workspace relative root', { roots, root: 'relative/root', scope: 'workspace', target: root }, 'outside-scope', /absolute workspace path/)
  refuses('workspace explicit root required', { roots, scope: 'workspace', target: path.join(root, 'x.txt') }, 'outside-scope', /explicit root/)
  refuses('workspace empty target', workspace(''), 'outside-scope', /non-empty path/)
  refuses('workspace unsupported scope', { roots, root, scope: 'global', target: root }, 'outside-scope', /unsupported workspace scope/)
  refuses('workspace no roots', { roots: [], root, scope: 'workspace', target: root }, 'no-roots', /fail-closed/)

  // A root that is registered but gone / a file / a symlink is still refused.
  refuses('workspace missing root', { roots: [missing], root: missing, scope: 'workspace', target: path.join(missing, 'x.txt') }, 'outside-scope', /workspace root is missing/)
  refuses('workspace file root', { roots: [fileRoot], root: fileRoot, scope: 'workspace', target: fileRoot }, 'outside-scope', /not a directory/)
  if (symlinksReady) {
    refuses('workspace symlink root', { roots: [rootAlias], root: rootAlias, scope: 'workspace', target: path.join(rootAlias, 'x.txt') }, 'outside-scope', /workspace root is a symbolic link/)
    refuses('workspace symlink inside root', workspace(path.join(linkToOutside, 'x.txt')), 'outside-scope', /symbolic link/)
  }

  // ── cross-drive: the lexical boundary, not a real directory, refuses it ───
  let crossDriveChecked = false
  if (process.platform === 'win32') {
    const otherDrive = (root[0].toUpperCase() === 'C' ? 'D' : 'C') + ':\\auraf-scope-elsewhere'
    assert.strictEqual(withinRoot(roots, path.join(otherDrive, 'x.txt')), false, 'another drive is never inside a root')
    refuses('memory cross-drive target', memory(path.join(otherDrive, '.aurafolio', 'x.md')), 'outside-scope', /memory scope/)
    refuses('workspace cross-drive target', workspace(path.join(otherDrive, 'x.txt')), 'outside-scope', /inside the workspace root/)
    crossDriveChecked = true
  }

  // ── withinRoot itself ─────────────────────────────────────────────────────
  assert.strictEqual(withinRoot(roots, root), true, 'a root contains itself')
  assert.strictEqual(withinRoot(roots, path.join(root, 'a', 'b', 'c.txt')), true, 'a descendant is inside')
  assert.strictEqual(withinRoot(roots, outside), false, 'a sibling directory is outside')
  assert.strictEqual(withinRoot(roots, path.join(outside, '..', path.basename(root), 'x.txt')), true, 'a .. that resolves back inside is inside')
  assert.strictEqual(withinRoot(roots, path.join(root, '..', path.basename(root) + '-sibling', 'x.txt')), false, 'a prefix-sharing sibling is outside')
  assert.strictEqual(withinRoot([], root), false, 'no roots means inside nothing')
  assert.strictEqual(withinRoot(root, path.join(root, 'x.txt')), false, 'a bare root string is not a root list')
  assert.deepStrictEqual(normalizeRoots([root, root, 'relative', '', null]), [path.resolve(root)], 'normalizeRoots drops duplicates and non-absolute entries')

  // ── registry parser: domain / version / shape gates ───────────────────────
  const store = path.join(root, 'scope-workspace.json')
  const registry = (unit, table) => {
    fs.writeFileSync(store, JSON.stringify({ unit, tables: { workspaces: table } }))
  }
  registry({ name: 'workspace', version: 2 }, {
    w1: { path: root },
    w2: { path: outside },
    w3: { path: root },
    w4: { path: 'relative/not-a-root' },
  })
  assert.deepStrictEqual(loadRoots(store), [path.resolve(root), path.resolve(outside)], 'roots come from tables.workspaces, deduplicated, in order')
  registry({ name: 'workspace', version: 2 }, {})
  assert.deepStrictEqual(loadRoots(store), [], 'an empty registry yields no roots')
  assert.throws(() => {
    registry({ name: 'session_projcache', version: 2 }, {})
    loadRoots(store)
  }, /foreign unit header/, 'a foreign domain is not trusted')
  assert.throws(() => {
    registry({ name: 'workspace', version: 1 }, {})
    loadRoots(store)
  }, /unsupported version/, 'an older schema version is refused (fail-closed)')
  assert.throws(() => {
    registry({ name: 'workspace' }, {})
    loadRoots(store)
  }, /unsupported version/, 'a missing schema version is refused')
  assert.throws(() => {
    fs.writeFileSync(store, JSON.stringify({ unit: { name: 'workspace', version: 2 }, tables: {} }))
    loadRoots(store)
  }, /no workspaces table/, 'a store without the workspaces table is refused')
  assert.throws(() => {
    fs.writeFileSync(store, JSON.stringify([]))
    loadRoots(store)
  }, /not an object/, 'an array document is refused')
  assert.throws(() => loadRoots(path.join(root, 'does-not-exist.json')), /ENOENT/, 'a missing registry throws instead of returning roots')

  const refusedRows = matrix.filter((row) => !row.ok)
  const allowedRows = matrix.filter((row) => row.ok)
  console.log(
    JSON.stringify({
      pass: true,
      cases: matrix.length,
      allowed: allowedRows.length,
      refused: refusedRows.length,
      noRootsFailClosed:
        matrix.some((row) => row.code === 'no-roots' && /no roots|missing roots/.test(row.label)),
      traversalRefused: matrix.filter((row) => /\.\. escape/.test(row.label)).every((row) => row.code === 'outside-scope'),
      assetsExtensions:
        matrix.some((row) => row.label === 'memory asset executable extension' && row.ok) &&
        matrix.some((row) => row.label === 'memory extension tool.exe' && !row.ok),
      reservedRefused: matrix.filter((row) => /reserved /.test(row.label)).every((row) => !row.ok),
      crossDrive: crossDriveChecked ? 'checked' : 'skipped (not win32)',
      symlinks: symlinksReady ? 'checked' : 'skipped (no symlink privilege)',
      registry: 'domain+version+shape',
      withinRoot: 'checked',
    }),
  )
} finally {
  for (const link of [linkToOutside, rootAlias]) {
    if (link) {
      try {
        fs.unlinkSync(link)
      } catch (_absent) {}
    }
  }
  try {
    fs.unlinkSync(fileRoot)
  } catch (_absent) {}
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
}
