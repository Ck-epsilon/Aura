#!/usr/bin/env node
/**
 * Boundary + regression tests for scripts/import-history.mjs.
 *
 * Everything happens in an isolated temp tree: a fake `$DSH_HOME`, a workspace
 * whose path contains a space and CJK characters (to exercise `~XXXX`
 * encoding), and 120 fake sessions. The real `~/.dsh` is never touched.
 *
 * Covered: encoding round-trips, pagination + `truncated`, time-budget
 * truncation, `--since`, batch creation, append-only ledger, cross-batch
 * idempotency, rollback (ledger + file only), dossier `--apply` (block format,
 * backup, ledger hashes), idempotent apply refusal, duplicate-source skipping,
 * `--unapply` byte-identical restore (created and existing section), invalid
 * extraction refusals, duplicate/traversal/usage refusals, missing projection
 * cache, workspace without sessions, and a hash check proving the fake session
 * store is byte-identical afterwards.
 *
 * Usage: node scripts/test-import-history.mjs [--keep]
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { decodeSegment, encodeSegment, projectKey } from './import-history.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, 'import-history.mjs')
const KEEP = process.argv.includes('--keep')
const FAILURES = []
let checks = 0

function check(name, fn) {
  checks++
  try {
    fn()
    process.stdout.write(`ok ${checks} - ${name}\n`)
  } catch (error) {
    FAILURES.push({ name, error })
    process.stdout.write(`not ok ${checks} - ${name}\n    ${String(error.message).split('\n').join('\n    ')}\n`)
  }
}

const digest = (data) => crypto.createHash('sha256').update(data).digest('hex')
const sha256 = (file) => digest(fs.readFileSync(file))

function listFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else out.push(full)
    }
  }
  if (fs.existsSync(root)) walk(root)
  return out.sort()
}

function run(args, { expectStatus = 0 } = {}) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (expectStatus !== 0) throw new Error(`expected exit ${expectStatus}, got 0\nstdout: ${stdout}`)
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    const status = typeof error.status === 'number' ? error.status : 1
    const stdout = String(error.stdout ?? '')
    const stderr = String(error.stderr ?? '')
    if (expectStatus !== status) {
      throw new Error(`expected exit ${expectStatus}, got ${status}\nstdout: ${stdout}\nstderr: ${stderr}`)
    }
    let json = null
    try { json = JSON.parse(stderr) } catch {}
    return { status, stdout, stderr, json }
  }
}

function readBatch(workspace, batchId) {
  return JSON.parse(fs.readFileSync(path.join(workspace, '.aurafolio', 'imports', `${batchId}.json`), 'utf8'))
}

function readLedger(workspace) {
  const file = path.join(workspace, '.aurafolio', 'imports.jsonl')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
}

function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aurafolio-import-test-'))
  const dshHome = path.join(tmpRoot, 'dsh-home')
  const workspace = path.join(tmpRoot, '记忆 workspace')
  const key = projectKey(workspace)
  const sessionsRoot = path.join(dshHome, 'sessions', key)
  const cacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')
  fs.mkdirSync(sessionsRoot, { recursive: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.mkdirSync(workspace, { recursive: true })

  const BASE = Date.parse('2026-09-01T00:00:00.000Z')
  const HOUR = 3_600_000
  const normalCount = 117
  const baseArgs = ['--workspace', workspace, '--dsh-home', dshHome]
  const preview = (args = [], ws = workspace) => JSON.parse(run(['--workspace', ws, '--dsh-home', dshHome, ...args]).stdout)
  const batch = (args) => JSON.parse(run([...baseArgs, ...args]).stdout)
  const rollback = (id) => JSON.parse(run([...baseArgs, '--rollback', id]).stdout)

  function writeSession(id, mtimeMs, { generation = 4 } = {}) {
    const dir = path.join(sessionsRoot, encodeSegment(id))
    fs.mkdirSync(dir, { recursive: true })
    const header = { type: 'session', version: generation, id, cwd: workspace, createdAt: mtimeMs - 1000 }
    const file = path.join(dir, `session.v${generation}.jsonl.zstd`)
    fs.writeFileSync(file, zlib.zstdCompressSync(`${JSON.stringify(header)}\n`))
    fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000)
    return file
  }

  function writeCache(id, rows) {
    const record = {
      version: 7,
      record: { identity: { formatVersion: 4, createdAt: BASE, cwd: workspace }, rows },
    }
    fs.writeFileSync(path.join(cacheDir, `${encodeSegment(id)}.json`), JSON.stringify(record))
  }

  const normalIds = []
  for (let i = 0; i < normalCount; i++) {
    const id = `session-${i}`
    normalIds.push(id)
    const mtime = BASE + i * HOUR
    writeSession(id, mtime)
    writeCache(id, {
      title: { ver: 1, seq: 1, val: `Session ${i}` },
      sessionStats: { ver: 1, seq: 1, val: { turns: i + 1 } },
      titleInput: { ver: 3, seq: 1, val: { count: i + 1, first: { seq: 1, text: `first prompt ${i}` } } },
      sessionListMetadata: { ver: 1, seq: 1, val: { blank: false, lastPromptAt: mtime } },
    })
  }

  const blankId = 'blank-session'
  const blankMtime = BASE + 200 * HOUR
  writeSession(blankId, blankMtime)
  writeCache(blankId, {
    sessionStats: { ver: 1, seq: 1, val: { turns: 0 } },
    titleInput: { ver: 3, seq: 1, val: { count: 0 } },
    sessionListMetadata: { ver: 1, seq: 1, val: { blank: true } },
  })

  const weirdId = 'agent a~b'
  const weirdMtime = BASE - 24 * HOUR
  writeSession(weirdId, weirdMtime, { generation: 3 })
  writeCache(weirdId, {
    sessionStats: { ver: 1, seq: 1, val: { turns: 2 } },
    titleInput: { ver: 3, seq: 1, val: { count: 2, first: { seq: 1, text: 'Weird ID session\nsecond line' } } },
    sessionListMetadata: { ver: 1, seq: 1, val: { blank: false, lastPromptAt: weirdMtime } },
  })

  // A session directory that also carries an older generation: v4 must win.
  const multiId = 'session-multi'
  const multiMtime = BASE + 300 * HOUR
  writeSession(multiId, BASE + 10 * HOUR, { generation: 3 })
  writeSession(multiId, multiMtime, { generation: 4 })
  writeCache(multiId, {
    title: { ver: 1, seq: 1, val: 'Multi generation' },
    sessionStats: { ver: 1, seq: 1, val: { turns: 4 } },
    sessionListMetadata: { ver: 1, seq: 1, val: { blank: false, lastPromptAt: multiMtime } },
  })

  // An unregistered workspace with sessions but no projection cache: the
  // listing must degrade to file mtimes and null titles instead of failing.
  const plainWs = path.join(tmpRoot, 'plain workspace')
  const plainDir = path.join(dshHome, 'sessions', projectKey(plainWs))
  fs.mkdirSync(plainDir, { recursive: true })
  fs.mkdirSync(plainWs, { recursive: true })
  for (const id of ['plain-1', 'plain-2']) {
    const dir = path.join(plainDir, id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync('{}\n'))
  }

  const sourceBefore = new Map(listFiles(dshHome).map((file) => [file, sha256(file)]))
  const total = normalCount + 3 // normal + blank + weird + multi

  try {
    check('DSH path encoding matches the observed store layout', () => {
      assert.equal(projectKey('E:\\workspaces\\deepseekharness'), '--E-workspaces-deepseekharness--')
      assert.equal(projectKey('C:\\Users\\cxk'), '--C-Users-cxk--')
      assert.equal(projectKey('E:\\work space\\x'), '--E-work~0020space-x--')
      assert.equal(projectKey('E:\\~tmp'), '--E-~007Etmp--')
      assert.equal(key, projectKey(workspace))
    })

    check('session id segments round-trip', () => {
      for (const id of ['agent a~b', '数据', '..', 'a.b', 'session-14374591-72ee-4e88-a420-f8a0ae0cf4f6']) {
        assert.equal(decodeSegment(encodeSegment(id)), id)
      }
      assert.equal(encodeSegment('..'), '~002E~002E')
    })

    check('preview is read-only, paginates, and plans batches', () => {
      const result = preview(['--preview'])
      assert.equal(result.total, total)
      assert.equal(result.sessions.length, 50)
      assert.equal(result.pagination.pageCount, 3)
      assert.equal(result.truncated, true)
      assert.equal(result.truncatedBy, 'limit')
      assert.deepEqual(result.batches.map((b) => b.count), [50, 50, total - 1 - 100])
      assert.equal(result.counts.onDisk, total)
      assert.equal(result.counts.blank, 1)
      assert.equal(result.counts.eligible, total - 1)
      assert.equal(result.scan.complete, true)
      assert.equal(fs.existsSync(path.join(workspace, '.aurafolio')), false)
    })

    check('listing is sorted newest first and latest/earliest span the store', () => {
      const result = preview(['--limit', String(total)])
      assert.equal(result.sessions.length, total)
      assert.equal(result.sessions[0].id, multiId)
      assert.equal(result.sessions[1].id, blankId)
      assert.equal(result.sessions[2].id, 'session-116')
      assert.equal(result.sessions.at(-1).id, weirdId)
      assert.equal(result.earliest, new Date(weirdMtime).toISOString())
      assert.equal(result.latest, new Date(multiMtime).toISOString())
      assert.equal(result.truncatedBy, null)
    })

    check('third page is short, not truncated, and decodes ids / fallback titles', () => {
      const result = preview(['--page', '3'])
      assert.equal(result.sessions.length, total - 100)
      assert.equal(result.truncatedBy, null)
      const last = result.sessions.at(-1)
      assert.equal(last.id, weirdId)
      assert.equal(last.title, 'Weird ID session')
      assert.equal(last.titleSource, 'first-prompt')
      assert.equal(last.approxMessages, 4)
    })

    check('--since filters by local date', () => {
      const result = preview(['--since', '2026-09-03', '--limit', String(total)])
      assert.ok(result.total > 0 && result.total < total)
      for (const session of result.sessions) assert.ok(session.date >= '2026-09-03')
      assert.equal(result.since, '2026-09-03')
    })

    check('time budget truncates the scan instead of hanging', () => {
      const result = preview(['--time-budget-ms', '0'])
      assert.equal(result.truncated, true)
      assert.equal(result.truncatedBy, 'time')
      assert.equal(result.scan.complete, false)
      assert.equal(result.total, 0)
    })

    check('batch refuses an incomplete scan', () => {
      const result = run([...baseArgs, '--batch', 'too-slow', '--time-budget-ms', '0'], { expectStatus: 3 })
      assert.equal(result.json.error.code, 'scan-incomplete')
      assert.equal(fs.existsSync(path.join(workspace, '.aurafolio', 'imports', 'too-slow.json')), false)
    })

    const first = batch(['--batch', 'b1'])
    const firstBatch = readBatch(workspace, 'b1')

    check('batch writes candidates and one ledger line', () => {
      assert.equal(first.created, true)
      assert.equal(first.sessionCount, 50)
      assert.equal(first.eligibleRemaining, total - 1 - 50)
      assert.equal(firstBatch.stage, 1)
      assert.equal(firstBatch.sessions.length, 50)
      assert.equal(firstBatch.sessions[0].sessionId, multiId)
      assert.equal(firstBatch.sessions[1].sessionId, 'session-116')
      assert.equal(firstBatch.sessions[0].sourceGeneration, 4)
      assert.equal(firstBatch.sessions[0].sourceFile, 'session.v4.jsonl.zstd')
      for (const session of firstBatch.sessions) {
        assert.equal(session.extraction, null)
        assert.equal(session.extractionStatus, 'pending')
        assert.match(session.date, /^\d{4}-\d{2}-\d{2}$/)
        assert.equal(typeof session.approxMessages, 'number')
      }
      const ledger = readLedger(workspace)
      assert.equal(ledger.length, 1)
      assert.equal(ledger[0].batchId, 'b1')
      assert.equal(ledger[0].sessionIds.length, 50)
      assert.equal(ledger[0].file, '.aurafolio/imports/b1.json')
    })

    check('preview marks imported sessions and shrinks the plan', () => {
      const result = preview(['--preview'])
      assert.equal(result.counts.imported, 50)
      assert.equal(result.counts.eligible, total - 1 - 50)
      assert.equal(result.batches.reduce((sum, b) => sum + b.count, 0), total - 1 - 50)
      assert.deepEqual(result.existingBatches.map((b) => b.batchId), ['b1'])
    })

    check('second batch skips sessions already recorded (idempotency)', () => {
      const second = batch(['--batch', 'b2', '--limit', '30'])
      assert.equal(second.sessionCount, 30)
      const secondBatch = readBatch(workspace, 'b2')
      assert.equal(secondBatch.sessions[0].sessionId, 'session-67')
      const firstIds = new Set(firstBatch.sessions.map((s) => s.sessionId))
      assert.equal(secondBatch.sessions.filter((s) => firstIds.has(s.sessionId)).length, 0)
      assert.deepEqual(readLedger(workspace).map((r) => r.batchId), ['b1', 'b2'])
    })

    check('duplicate batch id is refused', () => {
      const result = run([...baseArgs, '--batch', 'b2'], { expectStatus: 3 })
      assert.equal(result.json.error.code, 'batch-exists')
    })

    check('rollback removes one ledger line and one batch file', () => {
      const result = rollback('b1')
      assert.equal(result.removed.ledgerRecords, 1)
      assert.equal(result.removed.batchFiles, 1)
      assert.equal(result.removed.sessionIds, 50)
      assert.equal(result.remaining.batches, 1)
      assert.equal(result.remaining.sessions, 30)
      assert.equal(fs.existsSync(path.join(workspace, '.aurafolio', 'imports', 'b1.json')), false)
      assert.deepEqual(readLedger(workspace).map((r) => r.batchId), ['b2'])
    })

    check('rollback restores the rolled-back sessions to the eligible pool', () => {
      const result = preview(['--preview'])
      assert.equal(result.counts.imported, 30)
      assert.equal(result.counts.eligible, total - 1 - 30)
      const third = batch(['--batch', 'b3'])
      assert.equal(third.sessionCount, 50)
      const thirdBatch = readBatch(workspace, 'b3')
      const firstIds = new Set(firstBatch.sessions.map((s) => s.sessionId))
      const regained = thirdBatch.sessions.filter((s) => firstIds.has(s.sessionId)).length
      assert.equal(regained, 50)
    })

    check('rollback of an unknown batch changes nothing', () => {
      const before = fs.readFileSync(path.join(workspace, '.aurafolio', 'imports.jsonl'), 'utf8')
      const result = run([...baseArgs, '--rollback', 'nope'], { expectStatus: 3 })
      assert.equal(result.json.error.code, 'batch-not-found')
      assert.equal(fs.readFileSync(path.join(workspace, '.aurafolio', 'imports.jsonl'), 'utf8'), before)
    })

    /* ---------------------------------------------------------------- */
    /* P21 phase 2: dossier write-back                                  */
    /* ---------------------------------------------------------------- */

    const dossierWs = path.join(tmpRoot, 'dossier workspace')
    const dossierDir = path.join(dossierWs, '.aurafolio')
    const dossierFile = path.join(dossierDir, 'dossier.md')
    fs.mkdirSync(dossierDir, { recursive: true })
    const initialDossier = '# 试点 · 项目档案\n\n## 约定\n\n- 已有约定。\n\n## 未决\n\n- 一个未决问题。\n'
    fs.writeFileSync(dossierFile, initialDossier)
    const initialHash = digest(initialDossier)
    const applyArgs = (batchId, extraction) => ['--workspace', dossierWs, '--apply', '--batch', batchId, '--extraction', extraction]
    const unapplyArgs = (batchId) => ['--workspace', dossierWs, '--unapply', batchId]
    const writeExtraction = (name, data) => {
      const file = path.join(tmpRoot, name)
      fs.writeFileSync(file, JSON.stringify(data, null, 2))
      return file
    }
    const localToday = () => {
      const date = new Date()
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }
    const extraction1 = writeExtraction('extraction-1.json', {
      batchId: 'apply-1',
      entries: [
        { sessionId: 'session-alpha', decisions: ['决定一'], openQuestions: [], conclusions: ['结论 A', '结论 B'], files: ['scripts/import-history.mjs'] },
        { sessionId: 'session-beta', decisions: [], openQuestions: ['未决 B'], conclusions: [], files: [] },
      ],
    })

    check('apply appends one marked block to a newly created section', () => {
      const result = JSON.parse(run(applyArgs('apply-1', extraction1)).stdout)
      assert.equal(result.command, 'apply')
      assert.equal(result.entries, 2)
      assert.equal(result.skipped, 0)
      assert.equal(result.sectionCreated, true)
      assert.equal(result.dossierBefore, initialHash)
      const after = fs.readFileSync(dossierFile, 'utf8')
      assert.equal(result.dossierAfter, digest(after))
      assert.match(after, /^## 历史（导入）$/m)
      assert.match(after, /^<!-- import:apply-1 -->$/m)
      assert.match(after, /^<!-- \/import:apply-1 -->$/m)
      assert.ok(after.includes(`- 结论 A；结论 B\n  来源: session-alpha · ${localToday()}`))
      assert.ok(after.includes(`- 未决 B\n  来源: session-beta · ${localToday()}`))
      assert.ok(after.indexOf('## 历史（导入）') > after.indexOf('## 未决'))
    })

    check('apply records hashes in the ledger and writes a dossier backup', () => {
      const applied = readLedger(dossierWs).find((record) => record.type === 'aurafolio.history-import-applied' && record.batchId === 'apply-1')
      assert.equal(applied.entries, 2)
      assert.equal(applied.dossierBefore, initialHash)
      assert.equal(applied.dossierAfter, digest(fs.readFileSync(dossierFile)))
      const backupsDir = path.join(dossierDir, 'backups')
      const backups = fs.readdirSync(backupsDir).filter((name) => /^dossier-\d{4}-\d{2}-\d{2}T[\d-]+\.md$/.test(name))
      assert.equal(backups.length, 1)
      assert.equal(fs.readFileSync(path.join(backupsDir, backups[0]), 'utf8'), initialDossier)
    })

    const afterApply1 = digest(fs.readFileSync(dossierFile))

    check('a second apply of the same batch is refused without writes', () => {
      const before = fs.readFileSync(dossierFile)
      const result = run(applyArgs('apply-1', extraction1), { expectStatus: 3 })
      assert.equal(result.json.error.code, 'batch-already-applied')
      assert.deepEqual(fs.readFileSync(dossierFile), before)
    })

    const extraction2 = writeExtraction('extraction-2.json', {
      batchId: 'apply-2',
      entries: [
        { sessionId: 'session-alpha', decisions: [], openQuestions: [], conclusions: ['重复结论'], files: [] },
        { sessionId: 'session-gamma', decisions: ['决定 G'], openQuestions: [], conclusions: [], files: [] },
      ],
    })

    check('entries whose 来源 line already exists are skipped', () => {
      const result = JSON.parse(run(applyArgs('apply-2', extraction2)).stdout)
      assert.equal(result.entries, 1)
      assert.equal(result.skipped, 1)
      assert.deepEqual(result.skippedSessionIds, ['session-alpha'])
      assert.equal(result.dossierBefore, afterApply1)
      const after = fs.readFileSync(dossierFile, 'utf8')
      assert.equal(result.dossierAfter, digest(after))
      assert.equal((after.match(/来源: session-alpha/g) ?? []).length, 1)
      assert.equal(after.includes('来源: session-gamma'), true)
      const applied = readLedger(dossierWs).find((record) => record.type === 'aurafolio.history-import-applied' && record.batchId === 'apply-2')
      assert.equal(applied.entries, 1)
    })

    check('unapply restores the exact bytes of the newer block', () => {
      const before = fs.readFileSync(dossierFile)
      const result = JSON.parse(run(unapplyArgs('apply-2')).stdout)
      assert.equal(result.restored, true)
      assert.equal(result.dossierAfter, afterApply1)
      assert.equal(digest(fs.readFileSync(dossierFile)), afterApply1)
      const after = fs.readFileSync(dossierFile, 'utf8')
      assert.equal(after.includes('<!-- import:apply-2 -->'), false)
      assert.equal(after.includes('<!-- import:apply-1 -->'), true)
      assert.equal(fs.existsSync(result.backup), true)
      assert.deepEqual(fs.readFileSync(result.backup), before)
      const unapplied = readLedger(dossierWs).find((record) => record.type === 'aurafolio.history-import-unapplied' && record.batchId === 'apply-2')
      assert.equal(unapplied.dossierAfter, afterApply1)
      const again = run(unapplyArgs('apply-2'), { expectStatus: 3 })
      assert.equal(again.json.error.code, 'batch-already-unapplied')
    })

    check('unapply refuses and writes nothing when the hash cannot be restored', () => {
      const intact = fs.readFileSync(dossierFile, 'utf8')
      const tampered = `${intact}\n外部改动。\n`
      fs.writeFileSync(dossierFile, tampered)
      const ledgerBefore = fs.readFileSync(path.join(dossierDir, 'imports.jsonl'), 'utf8')
      const result = run(unapplyArgs('apply-1'), { expectStatus: 3 })
      assert.equal(result.json.error.code, 'hash-mismatch')
      assert.equal(fs.readFileSync(dossierFile, 'utf8'), tampered)
      assert.equal(fs.readFileSync(path.join(dossierDir, 'imports.jsonl'), 'utf8'), ledgerBefore)
      fs.writeFileSync(dossierFile, intact)
    })

    check('unapply removes a section created by apply and restores the original hash', () => {
      const result = JSON.parse(run(unapplyArgs('apply-1')).stdout)
      assert.equal(result.restored, true)
      assert.equal(result.dossierAfter, initialHash)
      assert.equal(fs.readFileSync(dossierFile, 'utf8'), initialDossier)
      assert.equal(fs.readFileSync(dossierFile, 'utf8').includes('## 历史（导入）'), false)
    })

    const sectionWs = path.join(tmpRoot, 'section workspace')
    const sectionDossier = path.join(sectionWs, '.aurafolio', 'dossier.md')
    fs.mkdirSync(path.dirname(sectionDossier), { recursive: true })
    const sectionDossierText = '# 已有档案\n\n## 历史（导入）\n\n- 旧结论。\n  来源: session-old · 2026-01-02\n\n## 其他\n\n- 保留。\n'
    fs.writeFileSync(sectionDossier, sectionDossierText)
    const sectionExtraction = writeExtraction('extraction-3.json', {
      batchId: 'apply-3',
      entries: [{ sessionId: 'session-new', decisions: [], openQuestions: [], conclusions: ['新结论'], files: [] }],
    })

    check('apply appends inside an existing section without touching old entries', () => {
      const result = JSON.parse(run(['--workspace', sectionWs, '--apply', '--batch', 'apply-3', '--extraction', sectionExtraction]).stdout)
      assert.equal(result.sectionCreated, false)
      const after = fs.readFileSync(sectionDossier, 'utf8')
      assert.ok(after.includes('- 旧结论。\n  来源: session-old · 2026-01-02'))
      assert.ok(after.indexOf('<!-- import:apply-3 -->') > after.indexOf('来源: session-old'))
      assert.ok(after.indexOf('<!-- import:apply-3 -->') < after.indexOf('## 其他'))
      assert.equal(after.includes('- 新结论'), true)
      const restored = JSON.parse(run(['--workspace', sectionWs, '--unapply', 'apply-3']).stdout)
      assert.equal(restored.restored, true)
      assert.equal(fs.readFileSync(sectionDossier, 'utf8'), sectionDossierText)
    })

    check('invalid extractions are refused without touching dossier or ledger', () => {
      const baseline = fs.readFileSync(dossierFile, 'utf8')
      const ledgerBefore = fs.readFileSync(path.join(dossierDir, 'imports.jsonl'), 'utf8')
      const cases = [
        { name: 'bad-json.json', raw: '{ not json', code: 'extraction-invalid' },
        { name: 'no-batch.json', data: { entries: [] }, code: 'extraction-invalid' },
        { name: 'mismatch.json', data: { batchId: 'other', entries: [] }, code: 'extraction-batch-mismatch' },
        { name: 'entries-object.json', data: { batchId: 'apply-bad', entries: {} }, code: 'extraction-invalid' },
        { name: 'bad-field.json', data: { batchId: 'apply-bad', entries: [{ sessionId: 's', decisions: 'x', openQuestions: [], conclusions: [], files: [] }] }, code: 'extraction-invalid' },
        { name: 'empty-entry.json', data: { batchId: 'apply-bad', entries: [{ sessionId: 's', decisions: [], openQuestions: [], conclusions: [], files: ['a'] }] }, code: 'extraction-empty-entry' },
        { name: 'dup-session.json', data: { batchId: 'apply-bad', entries: [{ sessionId: 's', decisions: [], openQuestions: [], conclusions: ['x'], files: [] }, { sessionId: 's', decisions: [], openQuestions: [], conclusions: ['y'], files: [] }] }, code: 'extraction-duplicate-session' },
      ]
      for (const item of cases) {
        const file = path.join(tmpRoot, item.name)
        fs.writeFileSync(file, item.raw ?? JSON.stringify(item.data))
        const result = run(applyArgs('apply-bad', file), { expectStatus: 2 })
        assert.equal(result.json.error.code, item.code, item.name)
      }
      const missing = run(applyArgs('apply-bad', path.join(tmpRoot, 'does-not-exist.json')), { expectStatus: 2 })
      assert.equal(missing.json.error.code, 'extraction-invalid')
      assert.equal(fs.readFileSync(dossierFile, 'utf8'), baseline)
      assert.equal(fs.readFileSync(path.join(dossierDir, 'imports.jsonl'), 'utf8'), ledgerBefore)
    })

    check('apply/unapply argument conflicts are usage errors', () => {
      const conflict = run([...applyArgs('x', extraction1), '--preview'], { expectStatus: 2 })
      assert.equal(conflict.json.error.code, 'usage')
      const missingExtraction = run(['--workspace', dossierWs, '--apply', '--batch', 'x'], { expectStatus: 2 })
      assert.equal(missingExtraction.json.error.code, 'usage')
      const unapplyUnknown = run(unapplyArgs('never-applied'), { expectStatus: 3 })
      assert.equal(unapplyUnknown.json.error.code, 'batch-not-applied')
    })


    check('path traversal and read-only conflicts are refused', () => {
      const traversal = run([...baseArgs, '--batch', '../evil'], { expectStatus: 2 })
      assert.equal(traversal.json.error.code, 'usage')
      assert.equal(fs.existsSync(path.join(workspace, '.aurafolio', 'evil.json')), false)
      assert.equal(fs.existsSync(path.join(tmpRoot, 'evil.json')), false)
      const conflict = run([...baseArgs, '--preview', '--batch', 'b4'], { expectStatus: 2 })
      assert.equal(conflict.json.error.code, 'usage')
      const badSince = run([...baseArgs, '--since', '2026-13-01'], { expectStatus: 2 })
      assert.equal(badSince.json.error.code, 'usage')
      const badLimit = run([...baseArgs, '--limit', '0'], { expectStatus: 2 })
      assert.equal(badLimit.json.error.code, 'usage')
      const badRollback = run([...baseArgs, '--rollback', 'b3', '--since', '2026-09-01'], { expectStatus: 2 })
      assert.equal(badRollback.json.error.code, 'usage')
      const pageWithBatch = run([...baseArgs, '--page', '2', '--batch', 'b5'], { expectStatus: 2 })
      assert.equal(pageWithBatch.json.error.code, 'usage')
      assert.equal(fs.existsSync(path.join(workspace, '.aurafolio', 'imports', 'b5.json')), false)
      const missing = run(['--workspace', path.join(tmpRoot, 'nope'), '--dsh-home', dshHome], { expectStatus: 3 })
      assert.equal(missing.json.error.code, 'workspace-not-found')
    })

    check('workspace without a projection cache still lists', () => {
      const result = preview(['--preview'], plainWs)
      assert.equal(result.total, 2)
      assert.equal(result.counts.withoutTitle, 2)
      assert.equal(result.counts.withoutCount, 2)
      assert.equal(result.sessions.every((s) => s.title === null), true)
    })

    check('workspace with no session directory lists zero and warns', () => {
      const emptyWs = path.join(tmpRoot, 'empty workspace')
      fs.mkdirSync(emptyWs, { recursive: true })
      const result = preview(['--preview'], emptyWs)
      assert.equal(result.total, 0)
      assert.equal(result.source.exists, false)
      assert.equal(result.earliest, null)
      assert.equal(result.latest, null)
      assert.ok(result.warnings.some((warning) => warning.includes('no DSH sessions directory')))
    })

    check('help exits zero with usage text', () => {
      const result = run(['--help'])
      assert.match(result.stdout, /import-history/)
      assert.match(result.stdout, /--rollback/)
    })

    check('the fake DSH store is byte-identical after every operation', () => {
      const after = new Map(listFiles(dshHome).map((file) => [file, sha256(file)]))
      assert.deepEqual([...after.keys()], [...sourceBefore.keys()])
      for (const [file, hash] of sourceBefore) assert.equal(after.get(file), hash, `changed: ${file}`)
    })
  } finally {
    if (KEEP) {
      process.stdout.write(`kept temp tree: ${tmpRoot}\n`)
    } else {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }

  process.stdout.write(`\n${checks - FAILURES.length}/${checks} checks passed\n`)
  if (FAILURES.length > 0) process.exitCode = 1
}

main()
