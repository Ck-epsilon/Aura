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

const ALLOWED_OPS = new Set(['read', 'write', 'stat', 'organize-scan', 'organize-apply', 'organize-undo'])

// Memory is project-scoped. The page may write a *registered* workspace's
// `.aurafolio/` sidecar (dossier, journal, ledger, assets) and exactly one file
// outside it: `<root>/AGENTS.md`, the silent memory protocol. Nothing else.
// "Registered" means the dsh workspace registry, never a path the page names.
const MEMORY_DIR = '.aurafolio'
const MEMORY_EXT = new Set(['.md', '.json', '.jsonl', '.txt'])
const PROTOCOL_FILE = 'AGENTS.md'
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

/**
 * Resolve `<registered root>/AGENTS.md`, the single writable file outside the
 * `.aurafolio/` sidecar. Only the workspace root qualifies: a nested
 * `sub/AGENTS.md` would subscribe DSH instructions for somebody else's tree.
 * @param {string} target
 * @param {string[]} roots
 * @returns {string|null}
 */
function protocolTarget(target, roots) {
  const resolved = path.resolve(String(target))
  if (path.basename(resolved).toLowerCase() !== PROTOCOL_FILE.toLowerCase()) return null
  const parent = path.dirname(resolved)
  if (!roots.some((root) => comparablePath(root) === comparablePath(parent))) return null
  try {
    if (!fs.statSync(parent).isDirectory()) return null
  } catch (_noRoot) {
    return null
  }
  return resolved
}

// ── workspace file organizer ────────────────────────────────────────────────
// Moving a user's files is the one bridge operation that can lose something, so
// the rules are deliberately narrow and enforced here, not in the page:
//   * only ordinary files under a *registered* workspace root, recursively down
//     to three directory levels (root files are depth 0);
//   * skip .git, .aurafolio, node_modules, hidden entries and symlinks;
//   * do not enter a project directory (package.json, pyproject.toml,
//     Cargo.toml, go.mod or .git inside it) — the workspace root itself is the
//     one exception, since every project root has such a marker;
//   * never delete and never overwrite — a taken name gets " (1)";
//   * at most 500 entries per scan / apply, and a scan stops after 8 seconds
//     returning the part it finished plus `truncated:true`;
//   * every successful run writes .aurafolio/organize/<ts>.json for undo, with
//     each `from` the original absolute path (nested source included).
const ORGANIZE_SIDECAR = '.aurafolio'
const ORGANIZE_MANIFEST_DIR = 'organize'
const ORGANIZE_RESERVED = new Set(['.git', '.aurafolio', 'node_modules'])
const ORGANIZE_LIMIT = 500
const ORGANIZE_SKIPPED_LIMIT = 500
const ORGANIZE_MAX_DEPTH = 3
const ORGANIZE_SCAN_BUDGET_MS = 8000
const ORGANIZE_PROJECT_MARKERS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', '.git']
// Order is the panel's order; the label doubles as the destination folder name.
const ORGANIZE_GROUPS = [
  {
    key: 'documents',
    label: '文档',
    extensions: ['.md', '.txt', '.pdf', '.doc', '.docx', '.rtf', '.odt', '.epub', '.pages'],
  },
  { key: 'sheets', label: '表格', extensions: ['.csv', '.tsv', '.xls', '.xlsx', '.ods'] },
  { key: 'slides', label: '演示', extensions: ['.ppt', '.pptx', '.key', '.odp'] },
  {
    key: 'images',
    label: '图片',
    extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif', '.heic', '.tif', '.tiff'],
  },
  { key: 'audio', label: '音频', extensions: ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'] },
  { key: 'video', label: '视频', extensions: ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.wmv', '.m4v'] },
  {
    key: 'archives',
    label: '压缩包',
    extensions: ['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.zst'],
  },
  {
    key: 'code',
    label: '代码与配置',
    extensions: [
      '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.json', '.yml', '.yaml', '.toml', '.ini',
      '.py', '.rs', '.go', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.sh', '.ps1', '.bat',
      '.cmd', '.html', '.htm', '.css', '.scss', '.less', '.sql', '.xml',
    ],
  },
  {
    key: 'installers',
    label: '安装包',
    extensions: ['.exe', '.msi', '.msix', '.appx', '.dmg', '.pkg', '.deb', '.rpm', '.apk'],
  },
  { key: 'other', label: '其他', extensions: [] },
]
const ORGANIZE_GROUP_BY_EXT = new Map()
for (const group of ORGANIZE_GROUPS) {
  for (const extension of group.extensions) ORGANIZE_GROUP_BY_EXT.set(extension, group)
}
const ORGANIZE_OTHER_GROUP = ORGANIZE_GROUPS[ORGANIZE_GROUPS.length - 1]

/** Compare paths the way the platform's filesystem does. */
function comparablePath(value) {
  return process.platform === 'win32' ? String(value).toLowerCase() : String(value)
}

/** Why an entry name is invisible to the organizer, or '' when it is not. */
function organizeSkipReason(name) {
  if (ORGANIZE_RESERVED.has(String(name).toLowerCase())) return '保留名称'
  if (String(name).startsWith('.')) return '隐藏项'
  return ''
}

/**
 * A directory that carries a project marker is somebody's code tree, so the
 * organizer never descends into it. `.git` is both a marker and a reserved name;
 * checking it here makes a checkout without package.json still protected.
 */
function isProjectDirectory(directory) {
  for (const marker of ORGANIZE_PROJECT_MARKERS) {
    try {
      fs.lstatSync(path.join(directory, marker))
      return true
    } catch (_missing) {}
  }
  return false
}

/**
 * `target` relative to `root`, or null when it escapes. Unlike `withinRoot` this
 * is used for validation messages that must never treat the root itself as a file.
 */
function relativeInside(root, target) {
  const relative = path.relative(root, target)
  if (relative === '') return ''
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null
  return relative
}

/** Reject a destination whose existing ancestors are symlinks or non-directories. */
function checkSafeDirectory(root, directory) {
  const relative = relativeInside(root, directory)
  if (relative === null) return 'destination escapes the workspace root'
  if (relative === '') return ''
  let current = root
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    let stat = null
    try {
      stat = fs.lstatSync(current)
    } catch (_missing) {
      // A missing ancestor means no deeper component exists either.
      break
    }
    if (stat.isSymbolicLink()) return 'destination crosses a symbolic link: ' + current
    if (!stat.isDirectory()) return 'destination path is not a directory: ' + current
  }
  return ''
}

/** Create the destination folders, refusing to walk through a symlink. */
function ensureSafeDirectory(root, directory) {
  const relative = relativeInside(root, directory)
  if (relative === null) throw new Error('destination escapes the workspace root')
  if (relative === '') return
  let current = root
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    let stat = null
    try {
      stat = fs.lstatSync(current)
    } catch (_missing) {
      stat = null
    }
    if (!stat) {
      fs.mkdirSync(current)
      continue
    }
    if (stat.isSymbolicLink()) throw new Error('destination crosses a symbolic link: ' + current)
    if (!stat.isDirectory()) throw new Error('destination path is not a directory: ' + current)
  }
}

/**
 * Structural half of a source check: a file inside the root, no deeper than the
 * recursion limit, whose existing ancestors are real directories outside a
 * project tree. The file itself is checked only when applying, so the same shape
 * can validate an undo manifest entry whose file is currently gone. A missing
 * ancestor is allowed for undo: the rename will then fail into the conflict path
 * instead of the manifest being rejected wholesale.
 */
function sourcePath(root, input) {
  if (typeof input !== 'string' || input === '') return { error: 'from is required' }
  const resolved = path.resolve(input)
  const relative = relativeInside(root, resolved)
  if (relative === null || relative === '') return { error: 'from must be a file inside the workspace root' }
  const parts = relative.split(path.sep)
  if (parts.length > ORGANIZE_MAX_DEPTH + 1) {
    return { error: 'from is nested deeper than the organizer limit (' + ORGANIZE_MAX_DEPTH + ' levels): ' + resolved }
  }
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return { error: 'from is not a normal path: ' + resolved }
    const reason = organizeSkipReason(part)
    if (reason) return { error: 'from is a skipped entry (' + reason + '): ' + part }
  }
  let current = root
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part)
    let stat = null
    try {
      stat = fs.lstatSync(current)
    } catch (_missing) {
      break
    }
    if (stat.isSymbolicLink()) return { error: 'from crosses a symbolic link: ' + current }
    if (!stat.isDirectory()) return { error: 'from path is not a directory: ' + current }
    if (isProjectDirectory(current)) return { error: 'from enters a project directory: ' + current }
  }
  return { path: resolved }
}

/** Structural check for a destination: inside a category folder, no skipped segment. */
function destinationPath(root, input) {
  if (typeof input !== 'string' || input === '') return { error: 'to is required' }
  const resolved = path.resolve(input)
  const relative = relativeInside(root, resolved)
  if (relative === null || relative === '') return { error: 'to must be inside the workspace root' }
  const parts = relative.split(path.sep)
  if (parts.length < 2) return { error: 'to must live inside a category folder: ' + resolved }
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return { error: 'to is not a normal path: ' + resolved }
  }
  for (const part of parts.slice(0, -1)) {
    const reason = organizeSkipReason(part)
    if (reason) return { error: 'to enters a skipped folder (' + reason + '): ' + part }
  }
  const name = parts[parts.length - 1]
  const reason = organizeSkipReason(name)
  if (reason) return { error: 'to ends in a skipped name (' + reason + '): ' + name }
  return { path: resolved, directory: path.dirname(resolved) }
}

function destinationTaken(candidate, reserved) {
  if (reserved.has(comparablePath(candidate))) return true
  try {
    fs.lstatSync(candidate)
    return true
  } catch (_missing) {
    return false
  }
}

/** Never overwrite: a taken name becomes "name (1).ext", "name (2).ext", … */
function unusedDestination(target, reserved) {
  if (!destinationTaken(target, reserved)) return target
  const extension = path.extname(target)
  const stem = extension === '' ? target : target.slice(0, -extension.length)
  for (let index = 1; index <= 999; index += 1) {
    const candidate = stem + ' (' + index + ')' + extension
    if (!destinationTaken(candidate, reserved)) return candidate
  }
  throw new Error('no free destination name for ' + path.basename(target))
}

/** Require `root` to be exactly one of the registry's cached roots (fail-closed). */
function requireRegisteredRoot(input, roots) {
  if (!Array.isArray(roots) || roots.length === 0) {
    throw new Error('organize refused: no registered workspace roots (fail-closed)')
  }
  if (typeof input !== 'string' || input === '' || !fullyQualified(input)) {
    throw new Error('organize refused: root must be an absolute workspace path')
  }
  const resolved = path.resolve(input)
  const registered = roots.some((root) => comparablePath(root) === comparablePath(resolved))
  if (!registered) throw new Error('organize refused: root is not a registered workspace')
  let stat = null
  try {
    stat = fs.lstatSync(resolved)
  } catch (_missing) {}
  if (!stat) throw new Error('organize refused: workspace root is missing')
  if (stat.isSymbolicLink()) throw new Error('organize refused: workspace root is a symbolic link')
  if (!stat.isDirectory()) throw new Error('organize refused: workspace root is not a directory')
  return resolved
}

function organizeManifestDirectory(root) {
  return path.join(root, ORGANIZE_SIDECAR, ORGANIZE_MANIFEST_DIR)
}

/**
 * Write `[{from,to}]` under `<root>/.aurafolio/organize/`. The timestamp spelling
 * avoids ':' (illegal in Windows names); a same-millisecond second run gets a
 * numeric suffix instead of overwriting the first manifest.
 */
function writeOrganizeManifest(root, entries) {
  const directory = organizeManifestDirectory(root)
  ensureSafeDirectory(root, directory)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = path.join(directory, stamp)
  let file = base + '.json'
  for (let index = 1; fs.existsSync(file); index += 1) {
    file = base + '-' + index + '.json'
  }
  const payload = entries.map((entry) => ({ from: entry.from, to: entry.to }))
  // Write-then-rename: a crash must not leave a truncated manifest, because the
  // manifest is the only record of where a file went.
  const temporary = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  fs.renameSync(temporary, file)
  return file
}

/**
 * Read an undo manifest from a path (the normal case) or accept an array (for a
 * caller that kept the entries in memory). Both are validated against the root
 * before a single file is touched.
 */
function readOrganizeManifest(root, manifest) {
  let entries = null
  let source = null
  if (Array.isArray(manifest)) {
    entries = manifest
  } else if (typeof manifest === 'string' && manifest !== '') {
    const resolved = path.resolve(manifest)
    const directory = organizeManifestDirectory(root)
    const relative = relativeInside(directory, resolved)
    if (relative === null || relative === '' || relative.includes(path.sep)) {
      throw new Error('manifest must be a file directly under <root>/.aurafolio/organize')
    }
    if (path.extname(resolved).toLowerCase() !== '.json') throw new Error('manifest must be a .json file')
    const directoryError = checkSafeDirectory(root, directory)
    if (directoryError) throw new Error(directoryError)
    let stat = null
    try {
      stat = fs.lstatSync(resolved)
    } catch (_missing) {}
    if (!stat) throw new Error('manifest not found: ' + resolved)
    if (stat.isSymbolicLink()) throw new Error('manifest must not be a symbolic link')
    if (!stat.isFile()) throw new Error('manifest is not a regular file: ' + resolved)
    if (stat.size > 4 * 1024 * 1024) throw new Error('manifest is too large')
    try {
      entries = JSON.parse(fs.readFileSync(resolved, 'utf8'))
    } catch (error) {
      throw new Error('manifest is not valid JSON: ' + ((error && error.message) || error))
    }
    source = resolved
  } else {
    throw new Error('manifest must be a path or an array')
  }
  if (!Array.isArray(entries)) throw new Error('manifest must be an array of {from,to}')
  if (entries.length > ORGANIZE_LIMIT) throw new Error('manifest has too many entries (max ' + ORGANIZE_LIMIT + ')')
  const normalized = []
  for (const entry of entries) {
    if (!entry || typeof entry.from !== 'string' || typeof entry.to !== 'string') {
      throw new Error('manifest entries need string from/to')
    }
    const from = sourcePath(root, entry.from)
    if (from.error) throw new Error('manifest entry from invalid: ' + from.error)
    const to = destinationPath(root, entry.to)
    if (to.error) throw new Error('manifest entry to invalid: ' + to.error)
    normalized.push({ from: from.path, to: to.path })
  }
  return { entries: normalized, source }
}

/**
 * The default scan budget bounds one call's wall time. The optional
 * `timeLimitMs` lets a caller (the test, or a future panel setting) use a
 * shorter budget; it can only lower the default, never extend it.
 */
function organizeScanBudget(item) {
  const raw = item && item.timeLimitMs
  if (raw === undefined || raw === null || raw === '') return ORGANIZE_SCAN_BUDGET_MS
  const value = Number(raw)
  if (!Number.isFinite(value)) return ORGANIZE_SCAN_BUDGET_MS
  return Math.max(0, Math.min(ORGANIZE_SCAN_BUDGET_MS, Math.floor(value)))
}

/**
 * Scan: group ordinary files under the root by extension, walking at most
 * `ORGANIZE_MAX_DEPTH` directory levels. `skipped` says what the safety rules
 * ignored (root-relative names once nested), so the panel can explain why a
 * file is not offered. Reaching the file limit sets `capped` (collection stops,
 * skip accounting continues); a stop at the wall-clock deadline sets
 * `truncated` and returns whatever was collected.
 */
function organizeScan(item, roots) {
  const root = requireRegisteredRoot(item && item.root, roots)
  const deadline = Date.now() + organizeScanBudget(item)
  const groups = new Map(ORGANIZE_GROUPS.map((group) => [group.key, { key: group.key, label: group.label, files: [] }]))
  const skipped = []
  let skippedCapped = false
  let capped = false
  let truncated = false
  let count = 0
  const skip = (name, reason) => {
    if (skipped.length < ORGANIZE_SKIPPED_LIMIT) skipped.push({ name, reason })
    else skippedCapped = true
  }
  const outOfTime = () => {
    if (Date.now() > deadline) {
      truncated = true
      return true
    }
    return false
  }
  const walk = (directory, depth, prefix) => {
    if (truncated || outOfTime()) return
    let dirents = []
    try {
      dirents = fs.readdirSync(directory, { withFileTypes: true })
    } catch (error) {
      if (depth === 0) {
        throw new Error('could not read workspace root: ' + ((error && error.message) || error))
      }
      skip(prefix, '读取失败')
      return
    }
    dirents.sort((left, right) => String(left.name).localeCompare(String(right.name)))
    if (outOfTime()) return
    const subdirectories = []
    for (const dirent of dirents) {
      if (truncated || outOfTime()) return
      const name = String(dirent.name)
      const relative = prefix === '' ? name : prefix + '/' + name
      const reason = organizeSkipReason(name)
      if (reason) {
        skip(relative, reason)
        continue
      }
      if (dirent.isSymbolicLink()) {
        skip(relative, '符号链接')
        continue
      }
      if (dirent.isDirectory()) {
        subdirectories.push({ name, relative })
        continue
      }
      if (!dirent.isFile()) {
        skip(relative, '不是普通文件')
        continue
      }
      if (count >= ORGANIZE_LIMIT) {
        // Keep walking (cheaply) after the file cap so `skipped` still explains
        // the directories the rules rejected; no further file is stat'ed.
        capped = true
        continue
      }
      let stat = null
      try {
        stat = fs.statSync(path.join(directory, name))
      } catch (_unreadable) {
        skip(relative, '读取失败')
        continue
      }
      const extension = path.extname(name).toLowerCase()
      const group = ORGANIZE_GROUP_BY_EXT.get(extension) || ORGANIZE_OTHER_GROUP
      groups.get(group.key).files.push({ name, size: stat.size, ext: extension, sourceDir: prefix, nested: depth > 0 })
      count += 1
    }
    for (const entry of subdirectories) {
      if (truncated || outOfTime()) return
      if (depth + 1 > ORGANIZE_MAX_DEPTH) {
        skip(entry.relative, '超出递归深度（' + ORGANIZE_MAX_DEPTH + ' 层）')
        continue
      }
      const child = path.join(directory, entry.name)
      if (isProjectDirectory(child)) {
        skip(entry.relative, '项目目录')
        continue
      }
      walk(child, depth + 1, entry.relative)
    }
  }
  walk(root, 0, '')
  return {
    groups: ORGANIZE_GROUPS.map((group) => groups.get(group.key)).filter((group) => group.files.length > 0),
    skipped,
    capped,
    truncated,
    skippedCapped,
  }
}

/**
 * Apply: validate every move before touching anything, then rename one by one.
 * A failure mid-run rolls back what this run already moved, so a failed apply
 * does not leave a half-sorted root. Success writes one manifest per run.
 */
function organizeApply(item, roots) {
  const root = requireRegisteredRoot(item && item.root, roots)
  const moves = item && item.moves
  if (!Array.isArray(moves)) throw new Error('moves must be an array')
  if (moves.length > ORGANIZE_LIMIT) throw new Error('too many moves (max ' + ORGANIZE_LIMIT + ' per run)')
  if (moves.length === 0) return { moved: [], manifest: null }

  const planned = []
  const seen = new Set()
  for (const move of moves) {
    const source = sourcePath(root, move && move.from)
    if (source.error) throw new Error(source.error)
    const key = comparablePath(source.path)
    if (seen.has(key)) throw new Error('duplicate from: ' + source.path)
    seen.add(key)
    const target = destinationPath(root, move && move.to)
    if (target.error) throw new Error(target.error)
    const directoryError = checkSafeDirectory(root, target.directory)
    if (directoryError) throw new Error(directoryError)
    let stat = null
    try {
      stat = fs.lstatSync(source.path)
    } catch (_missing) {}
    if (!stat) throw new Error('from does not exist: ' + source.path)
    if (stat.isSymbolicLink()) throw new Error('from is a symbolic link: ' + source.path)
    if (!stat.isFile()) throw new Error('from is not a regular file: ' + source.path)
    planned.push({ from: source.path, to: target.path, directory: target.directory })
  }

  const moved = []
  const reserved = new Set()
  try {
    for (const move of planned) {
      ensureSafeDirectory(root, move.directory)
      const target = unusedDestination(move.to, reserved)
      reserved.add(comparablePath(target))
      fs.renameSync(move.from, target)
      moved.push({ from: move.from, to: target })
    }
    return { moved, manifest: writeOrganizeManifest(root, moved) }
  } catch (error) {
    const message = String((error && error.message) || error)
    // Roll back this run's moves, newest first. A clean rollback means nothing
    // changed; an unclean one keeps the moved files undoable via a manifest.
    const stuck = []
    for (let index = moved.length - 1; index >= 0; index -= 1) {
      const entry = moved[index]
      try {
        fs.renameSync(entry.to, entry.from)
      } catch (_rollbackFailed) {
        stuck.push(entry)
      }
    }
    if (stuck.length === 0) throw new Error('organize failed, nothing moved: ' + message)
    let manifest = null
    try {
      manifest = writeOrganizeManifest(root, stuck)
    } catch (_manifestFailed) {}
    throw new Error(
      'organize failed after ' + moved.length + ' move(s); ' + stuck.length + ' could not be rolled back' +
        (manifest ? '; manifest: ' + manifest : '') + ': ' + message,
    )
  }
}

/**
 * Undo: walk the manifest backwards. Stop at the first conflict and report it;
 * the entries not yet restored are written to a remainder manifest so retrying
 * after the conflict is resolved does not ask the user to remember anything.
 */
function organizeUndo(item, roots) {
  const root = requireRegisteredRoot(item && item.root, roots)
  const loaded = readOrganizeManifest(root, item && item.manifest)
  const entries = loaded.entries
  const restored = []
  let conflict = null
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    const directoryError = checkSafeDirectory(root, path.dirname(entry.to))
    if (directoryError) {
      conflict = { from: entry.from, to: entry.to, reason: directoryError }
      break
    }
    const sourceDirectoryError = checkSafeDirectory(root, path.dirname(entry.from))
    if (sourceDirectoryError) {
      conflict = { from: entry.from, to: entry.to, reason: sourceDirectoryError }
      break
    }
    let toStat = null
    try {
      toStat = fs.lstatSync(entry.to)
    } catch (_missing) {}
    if (!toStat) {
      conflict = { from: entry.from, to: entry.to, reason: '待移回的文件已不在' }
      break
    }
    if (toStat.isSymbolicLink()) {
      conflict = { from: entry.from, to: entry.to, reason: '待移回的是符号链接' }
      break
    }
    if (!toStat.isFile()) {
      conflict = { from: entry.from, to: entry.to, reason: '待移回的不是普通文件' }
      break
    }
    let fromStat = null
    try {
      fromStat = fs.lstatSync(entry.from)
    } catch (_missing) {}
    if (fromStat) {
      conflict = { from: entry.from, to: entry.to, reason: '原位置已有同名文件' }
      break
    }
    try {
      fs.renameSync(entry.to, entry.from)
      restored.push({ from: entry.from, to: entry.to })
    } catch (error) {
      conflict = { from: entry.from, to: entry.to, reason: String((error && error.message) || error) }
      break
    }
  }
  if (!conflict) {
    return { ok: true, restored, remaining: 0, remainingManifest: null, manifest: loaded.source }
  }
  const remainingEntries = entries.slice(0, entries.length - restored.length)
  let remainingManifest = null
  if (remainingEntries.length > 0) {
    try {
      remainingManifest = writeOrganizeManifest(root, remainingEntries)
    } catch (_writeFailed) {}
  }
  return {
    ok: false,
    conflicts: [conflict],
    restored,
    remaining: remainingEntries.length,
    remainingManifest,
    manifest: loaded.source,
  }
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
      // Organizer operations name a `root`, not a single `path`: validate the
      // whole batch before touching anything, then answer with structured data.
      if (op === 'organize-scan' || op === 'organize-apply' || op === 'organize-undo') {
        const data =
          op === 'organize-scan'
            ? organizeScan(item, roots)
            : op === 'organize-apply'
              ? organizeApply(item, roots)
              : organizeUndo(item, roots)
        out.push({ id, ok: true, data })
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
        const allowed = memoryTarget(target, roots) || protocolTarget(target, roots)
        if (!allowed) {
          out.push({
            id,
            ok: false,
            error:
              roots.length === 0
                ? 'write refused: no registered workspace roots (fail-closed)'
                : 'path not allowed: only <registered workspace>/.aurafolio memory files or <workspace>/AGENTS.md',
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
