'use strict'
/**
 * Workspace organizer test: classification, the ownership boundary, recursion
 * depth, project-directory/hidden/symlink skips, collision suffixes, apply ->
 * undo round trips (root and nested), manifest shape, the conflict stop, and the
 * 500-file / wall-clock scan caps.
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
const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-organize-project-'))

function write(root, name, text) {
  fs.writeFileSync(path.join(root, name), text)
}

function mkdir(root, ...parts) {
  fs.mkdirSync(path.join(root, ...parts), { recursive: true })
}

function run(roots, op, payload) {
  return drain([{ id: 'test', op, ...payload }], { roots })[0]
}

function fileLabel(file) {
  const directory = String((file && file.sourceDir) || '')
  return directory ? directory + '/' + file.name : file.name
}

function fileLabels(scanData) {
  const out = {}
  for (const group of scanData.groups) {
    out[group.key] = group.files.map(fileLabel).sort()
  }
  return out
}

function skippedNames(scanData) {
  return scanData.skipped.map((entry) => entry.name)
}

function skippedMap(scanData) {
  const out = {}
  for (const entry of scanData.skipped) out[entry.name] = entry.reason
  return out
}

const report = { pass: true }

try {
  // ── fixtures: one file per group, nested trees, and everything to ignore ──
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

  mkdir(dir, '.git')
  write(path.join(dir, '.git'), 'config', 'git-config')
  mkdir(dir, '.aurafolio')
  write(path.join(dir, '.aurafolio'), 'dossier.md', 'dossier')
  mkdir(dir, 'node_modules')
  write(path.join(dir, 'node_modules'), 'x.js', 'module')

  // depth 1, 2 and 3 files; a fourth-level directory must not be entered.
  mkdir(dir, 'src')
  write(path.join(dir, 'src'), 'nested.js', 'nested')
  mkdir(dir, 'src', '.cache')
  write(path.join(dir, 'src', '.cache'), 'inside.txt', 'hidden-nested')
  mkdir(dir, 'src', 'node_modules')
  write(path.join(dir, 'src', 'node_modules'), 'x.js', 'nested-module')
  mkdir(dir, 'src', 'app')
  write(path.join(dir, 'src', 'app'), 'package.json', '{}')
  write(path.join(dir, 'src', 'app'), 'main.js', 'project-source')
  mkdir(dir, 'nested', 'deeper', 'deepest', 'beyond')
  write(path.join(dir, 'nested', 'deeper'), 'report.md', 'nested-report')
  write(path.join(dir, 'nested', 'deeper', 'deepest'), 'photo.png', 'deep-photo')
  write(path.join(dir, 'nested', 'deeper', 'deepest'), 'deep.txt', 'depth-three')
  write(path.join(dir, 'nested', 'deeper', 'deepest', 'beyond'), 'far.txt', 'too-deep')

  // A project directory is not entered, whichever marker it carries.
  for (const marker of ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod']) {
    const name = 'proj-' + marker.replace(/\W/g, '')
    mkdir(dir, name)
    write(path.join(dir, name), marker, '{}')
    write(path.join(dir, name), 'inside.txt', 'project-file')
  }
  mkdir(dir, 'proj-git')
  mkdir(dir, 'proj-git', '.git')
  write(path.join(dir, 'proj-git'), 'inside.txt', 'git-project-file')

  mkdir(dir, '.hidden-dir')
  write(path.join(dir, '.hidden-dir'), 'inside.txt', 'hidden-dir')

  let linked = false
  try {
    fs.symlinkSync(outside, path.join(dir, 'linked'), 'junction')
    linked = true
  } catch (_noSymlink) {
    // Creating symlinks may need a privilege this machine does not have; the
    // code path is still covered by the reserved-directory assertions.
  }

  // ── scan: recursion, classification, skipped list, sourceDir/nested ───────
  const scan = run([dir], 'organize-scan', { root: dir })
  assert.strictEqual(scan.ok, true, 'scan should succeed for a registered root')
  const groups = fileLabels(scan.data)
  assert.deepStrictEqual(groups.images, ['nested/deeper/deepest/photo.png', 'photo.PNG'], 'nested PNG classifies as 图片')
  assert.deepStrictEqual(
    groups.documents,
    ['loose.txt', 'nested/deeper/deepest/deep.txt', 'nested/deeper/report.md', 'notes.md'],
    'root and nested documents classify together',
  )
  assert.deepStrictEqual(groups.sheets, ['table.csv'], 'csv classifies as 表格')
  assert.deepStrictEqual(groups.slides, ['deck.pptx'], 'pptx classifies as 演示')
  assert.deepStrictEqual(groups.audio, ['song.mp3'], 'mp3 classifies as 音频')
  assert.deepStrictEqual(groups.video, ['clip.mp4'], 'mp4 classifies as 视频')
  assert.deepStrictEqual(groups.archives, ['bundle.zip'], 'zip classifies as 压缩包')
  assert.deepStrictEqual(groups.code, ['script.js', 'src/nested.js'], 'nested js classifies as 代码与配置')
  assert.deepStrictEqual(groups.installers, ['setup.exe'], 'exe classifies as 安装包')
  assert.deepStrictEqual(groups.other, ['LICENSE'], 'no extension falls back to 其他')

  const allFiles = scan.data.groups.flatMap((group) => group.files)
  const photo = allFiles.find((file) => file.name === 'photo.PNG')
  assert.strictEqual(photo.ext, '.png', 'the extension is lower-cased, with the dot')
  assert.strictEqual(photo.size, Buffer.byteLength('png-bytes', 'utf8'), 'size comes from stat')
  assert.strictEqual(photo.sourceDir, '', 'a root file has an empty sourceDir')
  assert.strictEqual(photo.nested, false, 'a root file is not nested')

  const nestedReport = allFiles.find((file) => file.name === 'report.md')
  assert.strictEqual(nestedReport.sourceDir, 'nested/deeper', 'a nested file records its relative directory')
  assert.strictEqual(nestedReport.nested, true, 'a nested file is marked nested')
  const depthThree = allFiles.find((file) => file.name === 'deep.txt')
  assert.strictEqual(depthThree.sourceDir, 'nested/deeper/deepest', 'a depth-3 file is scanned')
  assert.strictEqual(depthThree.nested, true, 'a depth-3 file is nested')

  const skipped = skippedNames(scan.data)
  const reasons = skippedMap(scan.data)
  for (const name of [
    '.secret.txt',
    '.git',
    '.aurafolio',
    'node_modules',
    '.hidden-dir',
    'src/.cache',
    'src/node_modules',
    'src/app',
    'proj-packagejson',
    'proj-pyprojecttoml',
    'proj-Cargotoml',
    'proj-gomod',
    'proj-git',
    'nested/deeper/deepest/beyond',
  ]) {
    assert.ok(skipped.includes(name), 'scan should skip ' + name)
  }
  assert.strictEqual(skipped.includes('src'), false, 'the scanner now enters an ordinary src/')
  assert.match(reasons['.secret.txt'], /隐藏/, 'a hidden file is reported as hidden')
  assert.match(reasons['.hidden-dir'], /隐藏/, 'a hidden directory is reported as hidden')
  assert.match(reasons['src/node_modules'], /保留/, 'a nested reserved directory is reported as reserved')
  assert.match(reasons['nested/deeper/deepest/beyond'], /递归深度/, 'a fourth-level directory is stopped by depth')
  for (const name of ['proj-packagejson', 'proj-pyprojecttoml', 'proj-Cargotoml', 'proj-gomod', 'proj-git', 'src/app']) {
    assert.strictEqual(reasons[name], '项目目录', 'a project directory is skipped: ' + name)
  }
  if (linked) assert.match(reasons.linked, /符号链接/, 'scan should skip a symlink/junction')
  assert.strictEqual(allFiles.some((file) => file.name === 'far.txt'), false, 'the scanner must not enter a fourth level')
  assert.strictEqual(allFiles.some((file) => file.name === 'inside.txt'), false, 'files under skipped directories are not offered')
  assert.strictEqual(scan.data.capped, false, 'a small root is not capped')
  assert.strictEqual(scan.data.truncated, false, 'a complete scan is not truncated')

  // The workspace root itself is exempt from the project-directory rule.
  write(projectRoot, 'package.json', '{}')
  write(projectRoot, 'README.txt', 'project-root-file')
  const rootScan = run([projectRoot], 'organize-scan', { root: projectRoot })
  assert.strictEqual(rootScan.ok, true, 'a project root still scans')
  assert.deepStrictEqual(fileLabels(rootScan.data).code, ['package.json'], 'the root marker does not suppress root files')
  assert.deepStrictEqual(fileLabels(rootScan.data).documents, ['README.txt'], 'root files next to a marker are offered')
  assert.strictEqual(skippedNames(rootScan.data).includes(path.basename(projectRoot)), false, 'the root is never skipped')

  // ── apply: a taken destination gets " (1)", never overwritten ─────────────
  mkdir(dir, '文档')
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

  // ── nested apply -> undo returns the file to its original subdirectory ────
  const nestedSource = path.join(dir, 'nested', 'deeper', 'report.md')
  const nestedApply = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: nestedSource, to: path.join(dir, '文档', 'report.md') }],
  })
  assert.strictEqual(nestedApply.ok, true, 'a nested source may be applied')
  assert.strictEqual(nestedApply.data.moved[0].from, nestedSource, 'the move reports the nested source')
  const nestedManifest = JSON.parse(fs.readFileSync(nestedApply.data.manifest, 'utf8'))
  assert.strictEqual(nestedManifest[0].from, nestedSource, 'the manifest keeps the original absolute nested path')
  assert.strictEqual(fs.existsSync(nestedSource), false, 'the nested source is gone after apply')
  const nestedUndo = run([dir], 'organize-undo', { root: dir, manifest: nestedApply.data.manifest })
  assert.strictEqual(nestedUndo.data.ok, true, 'nested undo reports ok')
  assert.strictEqual(fs.readFileSync(nestedSource, 'utf8'), 'nested-report', 'nested undo restores the original path')
  assert.strictEqual(fs.existsSync(path.join(dir, '文档', 'report.md')), false, 'the nested category copy is gone after undo')

  // ── depth-4 source and project-dir source are refused ─────────────────────
  const deepMove = run([dir], 'organize-apply', {
    root: dir,
    moves: [
      {
        from: path.join(dir, 'nested', 'deeper', 'deepest', 'beyond', 'far.txt'),
        to: path.join(dir, '文档', 'far.txt'),
      },
    ],
  })
  assert.strictEqual(deepMove.ok, false, 'a source deeper than 3 levels is refused')
  assert.match(deepMove.error, /nested deeper than the organizer limit/, 'the refusal names the depth rule')

  const projectMove = run([dir], 'organize-apply', {
    root: dir,
    moves: [{ from: path.join(dir, 'proj-packagejson', 'inside.txt'), to: path.join(dir, '文档', 'inside.txt') }],
  })
  assert.strictEqual(projectMove.ok, false, 'a source inside a project directory is refused')
  assert.match(projectMove.error, /project directory/, 'the refusal names the project-directory rule')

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

  // ── caps: 500 files per scan/apply ────────────────────────────────────────
  for (let index = 0; index < 501; index += 1) {
    write(capDir, 'cap-' + String(index).padStart(3, '0') + '.txt', 'x')
  }
  const capScan = run([capDir], 'organize-scan', { root: capDir })
  assert.strictEqual(capScan.ok, true, 'a large root still scans')
  const capCount = capScan.data.groups.reduce((sum, group) => sum + group.files.length, 0)
  assert.strictEqual(capCount, 500, 'the scan returns at most 500 files')
  assert.strictEqual(capScan.data.capped, true, 'the scan says it was capped')
  assert.strictEqual(capScan.data.truncated, false, 'the file cap is not a timeout')
  const capMoves = []
  for (let index = 0; index < 501; index += 1) {
    capMoves.push({
      from: path.join(capDir, 'cap-' + String(index).padStart(3, '0') + '.txt'),
      to: path.join(capDir, '文档', 'cap-' + String(index).padStart(3, '0') + '.txt'),
    })
  }
  const capApply = run([capDir], 'organize-apply', { root: capDir, moves: capMoves })
  assert.strictEqual(capApply.ok, false, 'an apply with 501 moves is refused')
  assert.match(capApply.error, /too many moves/, 'the refusal names the cap')
  assert.strictEqual(fs.existsSync(path.join(capDir, 'cap-000.txt')), true, 'a capped apply moves nothing')

  // ── scan time budget: a fake clock forces a deterministic partial result ──
  const realNow = Date.now
  let fakeNow = realNow()
  let limitedScan = null
  try {
    Date.now = () => {
      fakeNow += 3
      return fakeNow
    }
    limitedScan = run([capDir], 'organize-scan', { root: capDir, timeLimitMs: 20 })
  } finally {
    Date.now = realNow
  }
  assert.strictEqual(limitedScan.ok, true, 'a timed scan still answers ok')
  assert.strictEqual(limitedScan.data.truncated, true, 'a timed scan sets truncated')
  const limitedCount = limitedScan.data.groups.reduce((sum, group) => sum + group.files.length, 0)
  assert.ok(limitedCount > 0, 'a timed scan returns the part it completed')
  assert.ok(limitedCount < 500, 'a timed scan stops before the file cap')
  assert.strictEqual(limitedScan.data.capped, false, 'a timeout is not a file cap')

  Object.assign(report, {
    classified: true,
    recursive: groups.images.includes('nested/deeper/deepest/photo.png'),
    recursiveDepth: depthThree.sourceDir === 'nested/deeper/deepest' && depthThree.nested === true,
    sourceDirFields: photo.sourceDir === '' && photo.nested === false && nestedReport.sourceDir === 'nested/deeper',
    skippedReserved: skipped.includes('.git') && skipped.includes('.aurafolio') && skipped.includes('node_modules'),
    hiddenSkipped: skipped.includes('.hidden-dir') && skipped.includes('.secret.txt'),
    projectDirsSkipped: ['proj-packagejson', 'proj-pyprojecttoml', 'proj-Cargotoml', 'proj-gomod', 'proj-git', 'src/app'].every(
      (name) => reasons[name] === '项目目录',
    ),
    depthLimited: allFiles.some((file) => file.name === 'far.txt') === false && /递归深度/.test(reasons['nested/deeper/deepest/beyond']),
    rootMarkerExempt: rootScan.ok === true && fileLabels(rootScan.data).code.includes('package.json'),
    collisionSuffix: path.basename(movedTo),
    manifestEntries: manifest.length,
    manifestDir: path.relative(dir, path.dirname(apply.data.manifest)).split(path.sep).join('/'),
    roundTrip: fs.readFileSync(path.join(dir, 'notes.md'), 'utf8') === 'notes' && fs.existsSync(movedTo) === false,
    nestedRoundTrip:
      fs.readFileSync(nestedSource, 'utf8') === 'nested-report' &&
      fs.existsSync(path.join(dir, '文档', 'report.md')) === false &&
      nestedManifest[0].from === nestedSource,
    deepSourceRefused: deepMove.ok === false,
    projectSourceRefused: projectMove.ok === false,
    undoConflictStopped: undo2.data.ok === false && undo2.data.conflicts.length === 1,
    outsideRefused: outsideScan.ok === false && outsideMove.ok === false,
    skippedRefused: skippedMove.ok === false,
    failClosed: noRoots.ok === false && emptyOptions.ok === false,
    capEnforced: capCount === 500 && capScan.data.capped === true && capApply.ok === false,
    scanTruncated: limitedScan.data.truncated === true && limitedCount > 0 && limitedCount < 500,
    symlinkSkipped: linked ? /符号链接/.test(reasons.linked) : 'skipped (no symlink privilege)',
  })
  console.log(JSON.stringify(report))
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
  fs.rmSync(capDir, { recursive: true, force: true })
  fs.rmSync(projectRoot, { recursive: true, force: true })
}
