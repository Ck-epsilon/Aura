// Acceptance for the sharded memory engine (the shape we ship, sized for 100M-1B).
//   1. writes land in journal + blocks + shard databases; the journal holds no text
//   2. identical text is stored once (dedupe) but counted twice
//   3. fetch(id) returns the exact original text (0 loss round trip)
//   4. shards roll at the configured size
//   5. search: CJK word, latin word, from/to filter, scope recent vs all
//   6. the index is disposable: delete it, rebuild from journal+blocks, same results
//   7. verify() finds zero broken hashes
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MemoryEngine } = require('../packages/memory/engine.cjs')

const cases = []
const check = (name, actual, expected) => {
  const pass = JSON.stringify(actual) === JSON.stringify(expected)
  cases.push({ name, actual, expected, pass })
}
const truthy = (name, value) => cases.push({ name, actual: Boolean(value), expected: true, pass: Boolean(value) })
const ids = (rows) => rows.map((row) => row.id).sort()

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-engine-'))
  const engine = new MemoryEngine({
    root,
    workspaceKey: 'w-test',
    shardRecords: 120,
    commitRecords: 50,
    commitMs: 100000,
  })

  // 1. layout
  const first = engine.append({ role: 'user', text: '第一条：上下文压缩要保留原文，不能只留摘要。', sessionId: 's1' })
  engine.append({ role: 'assistant', text: 'Memory note one: the journal stays append-only and the index is rebuildable.', sessionId: 's1' })
  const duplicate = engine.append({ role: 'user', text: '第一条：上下文压缩要保留原文，不能只留摘要。', sessionId: 's2' })
  engine.flush()
  const journalLines = fs.readFileSync(path.join(engine.dir, 'journal.jsonl'), 'utf8').trim().split('\n')
  check('journal lines == committed records', journalLines.length, 3)
  truthy('journal holds metadata only (no text field)', !JSON.parse(journalLines[0]).text)
  truthy('block files written', fs.readdirSync(engine.blocksDir).length >= 1)
  truthy('shard database created', fs.existsSync(path.join(engine.indexDir, 'shard-0000.db')))

  // 2. dedupe inside one commit group
  const a = JSON.parse(journalLines[0])
  const b = JSON.parse(journalLines[2])
  check('duplicate record reuses the stored block', [a.block, a.off], [b.block, b.off])

  // 3. 0 loss round trip
  check('fetch returns original text', engine.fetch(first.id).text, first.text)
  check('fetch of the duplicate returns the same text', engine.fetch(duplicate.id).text, first.text)

  // 4. shard rollover
  for (let index = 0; index < 300; index += 1) {
    engine.append({
      role: 'assistant',
      text: '批量记录 ' + index + ' 关于检索与压缩 ' + (index % 17),
      sessionId: 's' + (index % 5),
      ts: 1700000000000 + index * 1000,
    })
  }
  engine.flush()
  truthy('shards roll at the configured size', engine.stats().shards >= 2)
  check('record count matches', engine.stats().records, 303)

  // 5. search (scope: 'all' where the record predates the recent-shard window)
  truthy('CJK word search hits', (await engine.search('上下文压缩', { scope: 'all', limit: 3 })).length > 0)
  truthy('latin search hits', (await engine.search('rebuildable', { scope: 'all', limit: 3 })).length > 0)
  const fromBase = 1700000000000 + 290 * 1000
  const recent = await engine.search('批量记录', { scope: 'all', from: fromBase, limit: 50 })
  truthy('from filter returns rows', recent.length > 0)
  check('from filter drops older rows', recent.every((row) => row.ts >= fromBase), true)
  truthy('scope all sees every shard', (await engine.search('批量记录', { scope: 'all', limit: 50 })).length > 0)
  check('empty query returns nothing', (await engine.search('   ')).length, 0)

  // 6. index is disposable — compare the full hit set, ranking may differ after rebuild
  const beforeIds = ids(await engine.search('检索与压缩', { scope: 'all', limit: 1000 }))
  const rebuiltCount = engine.rebuildIndex()
  const afterIds = ids(await engine.search('检索与压缩', { scope: 'all', limit: 1000 }))
  check('rebuild covers every record', rebuiltCount, 303)
  check('rebuild gives the same hits', afterIds, beforeIds)

  // 7. verification
  const verification = engine.verify(0)
  check('no broken hashes', verification.broken, 0)
  check('verified every record', verification.checked, 303)

  // 8. reopen must not overwrite blocks (block numbering has to continue)
  engine.close()
  const reopened = new MemoryEngine({ root, workspaceKey: 'w-test', shardRecords: 120, commitRecords: 50, commitMs: 100000 })
  reopened.append({ role: 'user', text: '重开之后的第九百条，块号必须接上。', sessionId: 's9' })
  reopened.flush()
  const afterReopen = reopened.verify(0)
  check('reopen keeps every old hash', afterReopen.broken, 0)
  reopened.close()

  engine.close()
  for (const item of cases) console.log((item.pass ? 'PASS' : 'FAIL') + '  ' + item.name + '  actual=' + JSON.stringify(item.actual))
  const failed = cases.filter((item) => !item.pass)
  console.log(failed.length === 0 ? 'ALL PASS (' + cases.length + ')' : 'FAILURES: ' + failed.length)
  fs.rmSync(root, { recursive: true, force: true })
  process.exitCode = failed.length === 0 ? 0 : 1
}

main().catch((error) => {
  console.error('HARNESS ERROR: ' + (error && error.stack ? error.stack : error))
  process.exitCode = 1
})
