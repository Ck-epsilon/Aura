// Scale acceptance for the memory engine: one tenth of the 1M target, measured, then
// extrapolated to 100M and 1B so the product budget is arithmetic, not hope.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MemoryEngine } = require('../packages/memory/engine.cjs')
const { execSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const N = Number(process.argv[2] || 100000)

function corpus() {
  const files = [path.join(ROOT, '.aurafolio', 'plan.md'), path.join(ROOT, 'docs', 'STATUS.md')]
  for (const name of fs.readdirSync(path.join(ROOT, 'docs'))) if (name.endsWith('.md')) files.push(path.join(ROOT, 'docs', name))
  let raw = ''
  // .aurafolio/plan.md is a local working note, not a tracked input; a clean
  // checkout must still be able to run the scale probe over docs/.
  for (const file of files) {
    if (!fs.existsSync(file)) continue
    raw += fs.readFileSync(file, 'utf8') + '\n\n'
  }
  return raw.split(/\n\s*\n/).filter((p) => p.trim() !== '')
}

function dirBytes(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) total += dirBytes(full)
    else total += fs.statSync(full).size
  }
  return total
}

async function main() {
  const entries = corpus()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-scale-'))
  const engine = new MemoryEngine({ root, workspaceKey: 'scale', shardRecords: 50000, commitRecords: 500 })
  const startedAt = Date.now()
  let lastReport = Date.now()
  for (let index = 0; index < N; index += 1) {
    const base = entries[index % entries.length]
    engine.append({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: base + '\n\n记录 ' + index + ' 会话 session-' + (index % 200) + ' turn ' + index,
      sessionId: 'session-' + (index % 200),
      ts: 1765000000000 + index * 1000,
    })
    if (Date.now() - lastReport > 5000) {
      lastReport = Date.now()
      console.log('progress ' + index + '/' + N + ' (' + Math.round((Date.now() - startedAt) / 1000) + 's)')
    }
  }
  engine.flush()
  const writeMs = Date.now() - startedAt

  const queries = ['上下文压缩', '记忆检索', 'memory', 'attention', '策略', '分片']
  const measure = async (scope, rounds) => {
    const values = []
    for (let round = 0; round < rounds; round += 1) {
      const term = queries[round % queries.length]
      const start = process.hrtime.bigint()
      await engine.search(term, { limit: 10, scope })
      values.push(Number(process.hrtime.bigint() - start) / 1e6)
    }
    values.sort((a, b) => a - b)
    return {
      med: Number(values[Math.floor(values.length / 2)].toFixed(2)),
      p95: Number(values[Math.floor(values.length * 0.95)].toFixed(2)),
    }
  }
  const recent = await measure('recent', 60)
  const all = await measure('all', 60)
  const fetchProbe = (await engine.search('记录 9999', { limit: 1 }))[0]
  const fetchStart = process.hrtime.bigint()
  const fetched = fetchProbe ? engine.fetch(fetchProbe.id) : null
  const fetchMs = Number(process.hrtime.bigint() - fetchStart) / 1e6

  const stats = engine.stats()
  const bytes = dirBytes(engine.dir)
  const report = {
    records: N,
    writeMs,
    writePerRecordMs: Number((writeMs / N).toFixed(3)),
    shards: stats.shards,
    bytes,
    bytesPerRecord: Math.round(bytes / N),
    recordBytes: Math.round(
      entries.reduce((sum, entry) => sum + Buffer.byteLength(entry, 'utf8'), 0) / entries.length,
    ),
    query: { recent, all },
    fetchMs: Number(fetchMs.toFixed(2)),
    fetchedBytes: fetched ? Buffer.byteLength(fetched.text, 'utf8') : 0,
    extrapolation: {
      m100: { bytesGb: Number(((bytes / N) * 1e8 / 1e9).toFixed(1)) },
      b1: { bytesGb: Number(((bytes / N) * 1e9 / 1e9).toFixed(1)), shards: Math.ceil(1e9 / engine.shardRecords) },
    },
  }
  engine.close()
const outDir = path.join(ROOT, '.aurafolio')
fs.mkdirSync(outDir, { recursive: true })
const out = path.join(outDir, 'memory-scale-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json')
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  console.log('written: ' + out)
  fs.rmSync(root, { recursive: true, force: true })
}

main().catch((error) => {
  console.error('SCALE FAILED: ' + (error && error.stack ? error.stack : error))
  process.exitCode = 1
})
