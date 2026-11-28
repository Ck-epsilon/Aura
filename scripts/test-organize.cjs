'use strict'
/**
 * Workspace organizer test: classification, the ownership boundary, collision
 * suffixes, apply -> undo round trip, manifest shape, and the conflict stop.
 *
 * The operations live in launcher/bridge.js and take a temp directory as a
 * registered root, so this runs with no Electron, no page and no restart.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert')
const { drain } = require('../launcher/bridge.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-organize-'))
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-organize-outside-'))
const capDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-organize-cap-'))

function write(root, name, text) {
  fs.writeFileSync(path.join(root, name), text)
}

function run(roots, op, payload) {
  return drain([{ id: 'test', op, ...payload }], { roots })[0]
}

function groupNames(scanData) {
  const out = {}
  for (const group of scanData.groups) out[group.key] = group.files.map((file) => file.name).sort()
  return out
}

function skippedNames(scanData) {
  return scanData.skipped.map((entry) => entry.name)
}

const report = { pass: true }

try {
  // ── fixtures: one file per group, plus everything the scanner must ignore ──
  write(dir, 'photo.PNG', 'png-bytes')
  write(dir, 'notes.md', 'notes')
  write(dir, 'table.csv', 'a,b\n1,2\n')
  write(dir, 'deck.pptx', 'pptx-bytes')
  write(dir, 'song.mp3', 'mp3-bytes')
  write(dir, 'clip.mp4', 'mp4-bytes')
  write(dir, 'bundle.zip', 'zip-bytes')
  write(dir, 'script.js', 'console.log(1)\n')
  write(dir, 'setup.exe', 'exe-bytes')
  write(dir, 'LICENSE', 'license')
  write(dir, 'loose.txt', 'loose')
  write(dir, '.secret.txt', 'secret')
  fs.mkdirSync(path.join(dir, '.git'))
  write(path.join(dir, '.git'), 'config', 'git-config')
  fs.mkdirSync(path.join(dir, '.aurafolio'))
  write(path.join(dir, '.aurafolio'), 'dossier.md', 'dossier')
  fs.mkdirSync(path.join(dir, 'node_modules'))
  write(path.join(dir, 'node_modules'), 'x.js', 'module')
  fs.mkdirSync(path.join(dir, 'src'))
  write(path.join(dir, 'src'), 'nested.js', 'nested')
  let linked = false
  try {
    fs.symlinkSync(outside, path.join(dir, 'linked'), 'junction')
    linked = true
  } catch (_noSymlink) {
    // Creating symlinks may need a privilege this machine does not have; the
    // code path is still covered by the reserved-directory assertions.
  }

  // ── scan: classification, skipped list, non-recursion ──────────────────────
  const scan = run([dir], 'organize-scan', { root: dir })
  assert.strictEqual(scan.ok, true, 'scan should succeed for a registered root')
  const groups = groupNames(scan.data)
  assert.deepStrictEqual(groups.images, ['photo.PNG'], 'PNG classifies as 图片')
  assert.deepStrictEqual(groups.documents, ['loose.txt', 'notes.md'], 'markdown and text classify as 文档')
  assert.deepStrictEqual(groups.sheets, ['table.csv'], 'csv classifies as 表格')
  assert.deepStrictEqual(groups.slides, ['deck.pptx'], 'pptx classifies as 演示')
  assert.deepStrictEqual(groups.audio, ['song.mp3'], 'mp3 classifies as 音频')
  assert.deepStrictEqual(groups.video, ['clip.mp4'], 'mp4 classifies as 视频')
  assert.deepStrictEqual(groups.archives, ['bundle.zip'], 'zip classifies as 压缩包')
  assert.deepStrictEqual(groups.code, ['script.js'], 'js classifies as 代码与配置')
  assert.deepStrictEqual(groups.installers, ['setup.exe'], 'exe classifies as 安装包')
  assert.deepStrictEqual(groups.other, ['LICENSE'], 'no extension falls back to 其他')
  const photo = scan.data.groups.find((group) => group.key === 'images').files[0]
  assert.strictEqual(photo.ext, '.png', 'the extension is lower-cased, with the dot')
  assert.strictEqual(photo.size, Buffer.byteLength('png-bytes', 'utf8'), 'size comes from stat')
  assert.strictEqual(scan.data.capped, false, 'a small root is not capped')

  const skipped = skippedNames(scan.data)
  for (const name of ['.secret.txt', '.git', '.aurafolio', 'node_modules', 'src']) {
    assert.ok(skipped.includes(name), 'scan should skip ' + name)
  }
  if (linked) assert.ok(skipped.includes('linked'), 'scan should skip a symlink/junction')
  assert.strictEqual(groups.other.includes('nested.js'), false, 'the scanner must not recurse into src/')

  // ── apply: a taken destination gets " (1)", never overwritten ─────────────
  fs.mkdirSync(path.join(dir, '文档'))
  write(path.join(dir, '文档'), 'notes.md', 'already here')
  const apply = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: path.join(dir, 'notes.md'), to: path.join(dir, '文档', 'notes.md') }],
  })
  assert.strictEqual(apply.ok, true, 'apply should succeed')
  assert.strictEqual(apply.data.moved.length, 1, 'one file should move')
  const movedTo = apply.data.moved[0].to
  assert.strictEqual(movedTo, path.join(dir, '文档', 'notes (1).md'), 'collision gets the (1) suffix')
  assert.strictEqual(fs.readFileSync(path.join(dir, '文档', 'notes.md'), 'utf8'), 'already here', 'existing file must be untouched')
  assert.strictEqual(fs.readFileSync(movedTo, 'utf8'), 'notes', 'moved file content must survive')
  assert.strictEqual(fs.existsSync(path.join(dir, 'notes.md')), false, 'source should be gone after a move')

  // ── manifest: shape and location ───────────────────────────────────────────
  assert.ok(apply.data.manifest, 'apply should return the manifest path')
  assert.ok(
    apply.data.manifest.startsWith(path.join(dir, '.aurafolio', 'organize')),
    'manifest must live under <root>/.aurafolio/organize',
  )
  assert.match(path.basename(apply.data.manifest), /^\d{4}-\d{2}-\d{2}T[\d-]+Z(-\d+)?\.json$/, 'manifest name is timestamped')
  const manifest = JSON.parse(fs.readFileSync(apply.data.manifest, 'utf8'))
  assert.ok(Array.isArray(manifest), 'manifest is an array')
  assert.strictEqual(manifest.length, 1, 'one move yields one manifest entry')
  assert.deepStrictEqual(Object.keys(manifest[0]).sort(), ['from', 'to'], 'manifest entries have exactly from/to')
  assert.strictEqual(manifest[0].from, path.join(dir, 'notes.md'), 'manifest from is the absolute source')
  assert.strictEqual(manifest[0].to, movedTo, 'manifest to is the destination that actually happened')

  // ── apply -> undo round trip ───────────────────────────────────────────────
  const undo = run([dir], 'organize-undo', { root: dir, manifest: apply.data.manifest })
  assert.strictEqual(undo.ok, true, 'undo should succeed')
  assert.strictEqual(undo.data.ok, true, 'a conflict-free undo reports ok')
  assert.strictEqual(undo.data.restored.length, 1, 'undo restores the manifest entry')
  assert.strictEqual(fs.readFileSync(path.join(dir, 'notes.md'), 'utf8'), 'notes', 'content returns to the root')
  assert.strictEqual(fs.existsSync(movedTo), false, 'the category copy is gone after undo')
  assert.strictEqual(
    fs.readFileSync(path.join(dir, '文档', 'notes.md'), 'utf8'),
    'already here',
    'a pre-existing same-name file stays untouched through undo',
  )

  // ── undo conflict: stop at the blocker, keep the drop until it is resolved ─
  const apply2 = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: path.join(dir, 'loose.txt'), to: path.join(dir, '文档', 'loose.txt') }],
  })
  assert.strictEqual(apply2.ok, true, 'second apply should succeed')
  write(dir, 'loose.txt', 'new occupant')
  const undo2 = run([dir], 'organize-undo', { root: dir, manifest: apply2.data.manifest })
  assert.strictEqual(undo2.ok, true, 'the op itself answered (the conflict is structured data)')
  assert.strictEqual(undo2.data.ok, false, 'an undo conflict is data.ok:false')
  assert.strictEqual(undo2.data.conflicts.length, 1, 'one conflict is reported')
  assert.strictEqual(undo2.data.conflicts[0].from, path.join(dir, 'loose.txt'), 'the conflict names the blocked source')
  assert.match(undo2.data.conflicts[0].reason, /同名/, 'the conflict explains the name collision')
  assert.strictEqual(undo2.data.restored.length, 0, 'nothing was restored before the conflict')
  assert.ok(undo2.data.remainingManifest, 'unrestored entries get a remainder manifest')
  assert.strictEqual(fs.readFileSync(path.join(dir, 'loose.txt'), 'utf8'), 'new occupant', 'the occupant is untouched')
  assert.strictEqual(fs.readFileSync(path.join(dir, '文档', 'loose.txt'), 'utf8'), 'loose', 'the moved file stays put')

  fs.rmSync(path.join(dir, 'loose.txt'))
  const undo3 = run([dir], 'organize-undo', { root: dir, manifest: undo2.data.remainingManifest })
  assert.strictEqual(undo3.data.ok, true, 'retrying with the remainder manifest succeeds')
  assert.strictEqual(fs.readFileSync(path.join(dir, 'loose.txt'), 'utf8'), 'loose', 'remainder undo restores the file')

  // ── ownership boundary, traversal, skipped names, fail-closed ──────────────
  const outsideScan = run([dir], 'organize-scan', { root: outside })
  assert.strictEqual(outsideScan.ok, false, 'a root outside the registry is refused')
  assert.match(outsideScan.error, /not a registered workspace/, 'the refusal names the registry')

  const outsideMove = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: path.join(dir, 'photo.PNG'), to: path.join(outside, 'photo.PNG') }],
  })
  assert.strictEqual(outsideMove.ok, false, 'a destination outside the root is refused')
  assert.match(outsideMove.error, /inside the workspace root/, 'the refusal names the boundary')
  assert.strictEqual(fs.existsSync(path.join(dir, 'photo.PNG')), true, 'a refused move must not touch the source')

  const nestedMove = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: path.join(dir, 'src', 'nested.js'), to: path.join(dir, '代码与配置', 'nested.js') }],
  })
  assert.strictEqual(nestedMove.ok, false, 'a nested source is refused (non-recursive)')
  assert.match(nestedMove.error, /directly under the workspace root/, 'the refusal names the non-recursive rule')

  const skippedMove = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: path.join(dir, '.secret.txt'), to: path.join(dir, '文档', '.secret.txt') }],
  })
  assert.strictEqual(skippedMove.ok, false, 'a hidden source is refused')
  assert.match(skippedMove.error, /skipped entry/, 'the refusal names the skip rule')

  const noRoots = run([], 'organize-scan', { root: dir })
  assert.strictEqual(noRoots.ok, false, 'no registry roots is fail-closed')
  assert.match(noRoots.error, /fail-closed/, 'the refusal says fail-closed')
  const emptyOptions = drain([{ id: 'x', op: 'organize-scan', root: dir }], {})[0]
  assert.strictEqual(emptyOptions.ok, false, 'an empty options object is fail-closed too')

  const outsideManifest = run([dir], 'organize-undo', { root: dir, manifest: path.join(outside, 'evil.json') })
  assert.strictEqual(outsideManifest.ok, false, 'an undo manifest outside the sidecar is refused')
  assert.match(outsideManifest.error, /manifest must be a file directly under/, 'the refusal names the manifest rule')

  // ── caps: 200 files per scan/apply ────────────────────────────────────────
  for (let index = 0; index < 201; index += 1) {
    write(capDir, 'cap-' + String(index).padStart(3, '0') + '.txt', 'x')
  }
  const capScan = run([capDir], 'organize-scan', { root: capDir })
  assert.strictEqual(capScan.ok, true, 'a large root still scans')
  const capCount = capScan.data.groups.reduce((sum, group) => sum + group.files.length, 0)
  assert.strictEqual(capCount, 200, 'the scan returns at most 200 files')
  assert.strictEqual(capScan.data.capped, true, 'the scan says it was capped')
  const capMoves = []
  for (let index = 0; index < 201; index += 1) {
    capMoves.push({
      from: path.join(capDir, 'cap-' + String(index).padStart(3, '0') + '.txt'),
      to: path.join(capDir, '文档', 'cap-' + String(index).padStart(3, '0') + '.txt'),
    })
  }
  const capApply = run([capDir], 'organize-apply', { root: capDir, moves: capMoves })
  assert.strictEqual(capApply.ok, false, 'an apply with 201 moves is refused')
  assert.match(capApply.error, /too many moves/, 'the refusal names the cap')
  assert.strictEqual(fs.existsSync(path.join(capDir, 'cap-000.txt')), true, 'a capped apply moves nothing')

  Object.assign(report, {
    classified: true,
    skippedReserved: skipped.includes('.git') && skipped.includes('.aurafolio') && skipped.includes('node_modules'),
    nonRecursive: groups.other.includes('nested.js') === false,
    collisionSuffix: path.basename(movedTo),
    manifestEntries: manifest.length,
    manifestDir: path.relative(dir, path.dirname(apply.data.manifest)).split(path.sep).join('/'),
    roundTrip: fs.readFileSync(path.join(dir, 'notes.md'), 'utf8') === 'notes' && fs.existsSync(movedTo) === false,
    undoConflictStopped: undo2.data.ok === false && undo2.data.conflicts.length === 1,
    outsideRefused: outsideScan.ok === false && outsideMove.ok === false,
    traversalRefused: nestedMove.ok === false,
    skippedRefused: skippedMove.ok === false,
    failClosed: noRoots.ok === false && emptyOptions.ok === false,
    capEnforced: capCount === 200 && capApply.ok === false,
    symlinkSkipped: linked ? skipped.includes('linked') : 'skipped (no symlink privilege)',
  })
  console.log(JSON.stringify(report))
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
  fs.rmSync(capDir, { recursive: true, force: true })
}
