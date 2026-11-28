'use strict'
/**
 * Round-trip test for the shell bridge: write, read, stat, and the ownership
 * boundary. A `.aurafolio` directory is only writable when its parent is a
 * registered workspace root; a path that merely *looks* like one is refused.
 * Runs against temp directories — no app start, no page, no restart needed.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert')
const { drain, readWorkspaceRoots } = require('../launcher/bridge.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-bridge-'))
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-not-a-workspace-'))
const dossier = path.join(dir, '.aurafolio', 'dossier.md')
const outsideDossier = path.join(outside, '.aurafolio', 'evil.md')
const text = '# 项目档案\n\n## 约定\n- 工具输出优先\n'
const roots = [dir]

try {
  // The old spelling-only check would accept this: the parent exists and the
  // path contains a `.aurafolio` segment, but the root was never registered.
  fs.mkdirSync(path.join(outside, '.aurafolio'), { recursive: true })

  const writeResults = drain([{ id: 'w1', op: 'write', path: dossier, data: text }], { roots })
  assert.strictEqual(writeResults[0].ok, true, 'write inside a registered root should succeed')
  assert.strictEqual(fs.readFileSync(dossier, 'utf8'), text, 'file content must round-trip')

  const readResults = drain([{ id: 'r1', op: 'read', path: dossier }])
  assert.strictEqual(readResults[0].ok, true, 'read should succeed')
  assert.strictEqual(readResults[0].data, text, 'read must return what was written')

  const statResults = drain([{ id: 's1', op: 'stat', path: dossier }])
  assert.strictEqual(statResults[0].data.exists, true)
  assert.strictEqual(statResults[0].data.bytes, Buffer.byteLength(text, 'utf8'))

  const missing = drain([{ id: 'r2', op: 'read', path: path.join(dir, 'nope.md') }])
  assert.strictEqual(missing[0].ok, false, 'reading a missing file must fail, not fabricate')

  const refused = drain([{ id: 'x1', op: 'exec', path: dossier }])
  assert.strictEqual(refused[0].ok, false, 'unknown op must be refused')

  // A `.aurafolio` tree outside every registered root: ownership refuses it even
  // though the parent directory exists.
  const outsideWrite = drain([{ id: 'w2', op: 'write', path: outsideDossier, data: 'x' }], { roots })
  assert.strictEqual(outsideWrite[0].ok, false, 'a .aurafolio tree outside the registered roots must be refused')
  assert.strictEqual(fs.existsSync(outsideDossier), false, 'a refused write must not create the file')

  // `..` resolves out of the registered root and lands in that same unowned tree.
  const escapedPath = path.join(dir, '.aurafolio', '..', '..', path.basename(outside), '.aurafolio', 'evil.md')
  const traversal = drain([{ id: 'w3', op: 'write', path: escapedPath, data: 'x' }], { roots })
  assert.strictEqual(traversal[0].ok, false, 'a .. escape must be refused even when the destination has .aurafolio')
  assert.strictEqual(fs.existsSync(outsideDossier), false, 'a traversal must not create a file outside the root')

  // No roots at all is fail-closed for every write.
  const noRoots = drain([{ id: 'w4', op: 'write', path: dossier, data: 'x' }], { roots: [] })
  assert.strictEqual(noRoots[0].ok, false, 'a write without any registered roots must be refused')
  const emptyOptions = drain([{ id: 'w5', op: 'write', path: dossier, data: 'x' }], {})
  assert.strictEqual(emptyOptions[0].ok, false, 'options without roots must refuse too')
  assert.strictEqual(fs.readFileSync(dossier, 'utf8'), text, 'refused writes must leave the file untouched')

  // The legacy no-options path derives roots from dsh's registry; a temp path is
  // not registered there, so it is still refused rather than treated as a grant.
  const legacy = drain([{ id: 'w6', op: 'write', path: outsideDossier, data: 'x' }])
  assert.strictEqual(legacy[0].ok, false, 'the legacy path still needs a registered workspace')

  const asset = drain([{ id: 'w7', op: 'write', path: path.join(dir, '.aurafolio', 'assets', 'logo.png'), data: 'png' }], { roots })
  assert.strictEqual(asset[0].ok, true, 'assets under a registered .aurafolio are allowed')

  // The silent memory protocol is the one file outside `.aurafolio/` the page may
  // write, and only at the registered workspace root.
  const agents = path.join(dir, 'AGENTS.md')
  const agentsText = '# 项目记忆\n\n<!-- aurafolio:memory -->\n'
  const agentsWrite = drain([{ id: 'w9', op: 'write', path: agents, data: agentsText }], { roots })
  assert.strictEqual(agentsWrite[0].ok, true, 'AGENTS.md at a registered root should be writable')
  assert.strictEqual(fs.readFileSync(agents, 'utf8'), agentsText, 'AGENTS.md content must round-trip')

  const nestedAgents = path.join(dir, 'sub', 'AGENTS.md')
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
  const nestedWrite = drain([{ id: 'w10', op: 'write', path: nestedAgents, data: 'x' }], { roots })
  assert.strictEqual(nestedWrite[0].ok, false, 'AGENTS.md below the workspace root must be refused')
  assert.strictEqual(fs.existsSync(nestedAgents), false, 'a refused nested AGENTS.md must not be created')

  const otherRootFile = path.join(dir, 'README.md')
  const otherWrite = drain([{ id: 'w11', op: 'write', path: otherRootFile, data: 'x' }], { roots })
  assert.strictEqual(otherWrite[0].ok, false, 'other workspace-root files must stay refused')

  const outsideAgents = path.join(outside, 'AGENTS.md')
  const outsideAgentsWrite = drain([{ id: 'w12', op: 'write', path: outsideAgents, data: 'x' }], { roots })
  assert.strictEqual(outsideAgentsWrite[0].ok, false, 'AGENTS.md outside every registered root must be refused')
  assert.strictEqual(fs.existsSync(outsideAgents), false, 'a refused outside AGENTS.md must not be created')

  // Registry parser: the same file shape dsh writes at
  // <DSH_HOME>/storages/workspace.json. Relative entries are not roots.
  const storePath = path.join(dir, 'workspace.json')
  fs.writeFileSync(
    storePath,
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, workspaceIds: ['w1'], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: {
        workspaces: {
          w1: {
            path: dir,
            title: 'bridge-test',
            sessionIds: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          w2: { path: 'relative/not-a-root', title: 'bad', sessionIds: [], createdAt: '', updatedAt: '' },
        },
      },
    }),
  )
  assert.deepStrictEqual(readWorkspaceRoots(storePath), [path.resolve(dir)], 'registry paths are the only roots')
  fs.writeFileSync(storePath, JSON.stringify({ unit: { name: 'workspace', version: 2 }, tables: { workspaces: {} } }))
  assert.deepStrictEqual(readWorkspaceRoots(storePath), [], 'an empty registry yields no roots')
  const emptyRegistry = drain([{ id: 'w8', op: 'write', path: dossier, data: 'x' }], { roots: readWorkspaceRoots(storePath) })
  assert.strictEqual(emptyRegistry[0].ok, false, 'an empty registry must refuse every write')
  fs.writeFileSync(storePath, JSON.stringify({ unit: { name: 'session_projcache', version: 2 }, tables: {} }))

  assert.throws(() => readWorkspaceRoots(storePath), /foreign unit header/, 'a foreign store must not be trusted')

  console.log(
    JSON.stringify({
      pass: true,
      writes: writeResults[0].ok,
      readRoundTrip: readResults[0].data === text,
      statBytes: statResults[0].data.bytes,
      missingRefused: missing[0].ok === false,
      unknownOpRefused: refused[0].ok === false,
      outsideRefused: outsideWrite[0].ok === false,
      traversalRefused: traversal[0].ok === false,
      noRootsRefused: noRoots[0].ok === false,
      emptyOptionsRefused: emptyOptions[0].ok === false,
      legacyOutsideRefused: legacy[0].ok === false,
      emptyRegistryRefused: emptyRegistry[0].ok === false,
      assetAllowed: asset[0].ok === true,
      agentsAllowed: agentsWrite[0].ok === true,
      nestedAgentsRefused: nestedWrite[0].ok === false,
      otherRootFileRefused: otherWrite[0].ok === false,
      outsideAgentsRefused: outsideAgentsWrite[0].ok === false,
      storeParsed: true,

    }),
  )
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
}
