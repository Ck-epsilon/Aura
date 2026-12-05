// Recall benchmark: "不降低推理" needs a measurable precondition — a question phrased
// the way a person asks later must reach the planted original text through
// memory_search, not through a summary. This measures that, plus latency.
//
// It does not and cannot measure model answer quality; that needs a live session A/B
// (documented in docs/MEMORY.md). What it proves is the mechanical half: the right
// original is retrievable in the top 3 with a paraphrase.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MemoryEngine } = require('../packages/memory/engine.cjs')

const ROOT = path.resolve(__dirname, '..')

// [planted original, the question a person would ask later, the substring that must
//  appear in the retrieved text]
const FACTS = [
  ['生产发布固定在周四 21:30，避开周五。', '我们之前定的生产发布窗口是哪天？', '周四 21:30'],
  ['本地代理端口定为 1847，不要再改。', '代理端口最后用的是哪个？', '1847'],
  ['密钥轮换周期是 45 天，责任人 epsilon。', '上次说的密钥多少天轮换一次？', '45 天'],
  ['巡检脚本叫 probe-nightly.sh。', '那个巡检脚本叫什么名字？', 'probe-nightly.sh'],
  ['数据库分片键采用 workspaceKey 的 sha1 前 12 位。', '分片键之前是怎么定的？', 'sha1 前 12'],
  ['磁盘告警阈值设为 85%。', '磁盘告警阈值是多少？', '85%'],
  ['会话命名格式是 aura-xxxx。', '会话命名规范是什么格式？', 'aura-xxxx'],
  ['回滚流程：先停 host，再恢复上一版 dist。', '回滚流程之前定的是怎样的？', '上一版 dist'],
  ['手机配对 cookie 有效期 365 天。', '手机配对有效期多久？', '365 天'],
  ['循环最短间隔是 60 秒。', '循环的最短间隔是多少？', '60 秒'],
]

function filler() {
  const files = [path.join(ROOT, '.aurafolio', 'plan.md'), path.join(ROOT, 'docs', 'STATUS.md')]
  for (const name of fs.readdirSync(path.join(ROOT, 'docs'))) if (name.endsWith('.md')) files.push(path.join(ROOT, 'docs', name))
  let raw = ''
  for (const file of files) raw += fs.readFileSync(file, 'utf8') + '\n\n'
  return raw.split(/\n\s*\n/).filter((p) => p.trim() !== '')
}

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auraf-bench-'))
  const engine = new MemoryEngine({ root, workspaceKey: 'bench', shardRecords: 5000, commitRecords: 200 })
  const paragraphs = filler()
  const plantedIds = []
  // Filler first, then facts interleaved (a long session: facts are not at the tail).
  for (let index = 0; index < 1000; index += 1) {
    engine.append({ role: index % 2 === 0 ? 'user' : 'assistant', text: paragraphs[index % paragraphs.length] + '\n\n第 ' + index + ' 段。', sessionId: 's' + (index % 5) })
    if (index === 200) for (const [text] of FACTS) plantedIds.push(engine.append({ role: 'assistant', text, sessionId: 's0' }).id)
  }
  engine.flush()

  const results = []
  const latency = []
  for (const [original, question, expected] of FACTS) {
    const started = process.hrtime.bigint()
    const hits = engine.syncSearch(question, { scope: 'all', limit: 3 })
    latency.push(Number(process.hrtime.bigint() - started) / 1e6)
    const texts = hits.map((hit) => {
      const record = engine.fetch(hit.id)
      return record ? record.text : ''
    })
    results.push({ question, expected, top3: texts.length, hit: texts.some((text) => text.includes(expected)) })
  }
  latency.sort((a, b) => a - b)
  const passed = results.filter((row) => row.hit).length
  const report = {
    records: 1000 + FACTS.length,
    questions: FACTS.length,
    recallAt3: Number((passed / FACTS.length).toFixed(2)),
    passed,
    latencyMs: { med: Number(latency[Math.floor(latency.length / 2)].toFixed(2)), p95: Number(latency[Math.floor(latency.length * 0.95)].toFixed(2)) },
    misses: results.filter((row) => !row.hit).map((row) => row.question),
  }
  engine.close()
  fs.mkdirSync(path.join(ROOT, 'evidence'), { recursive: true })
  const out = path.join(ROOT, 'evidence', 'memory-recall-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json')
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  console.log('written: ' + out)
  fs.rmSync(root, { recursive: true, force: true })
  process.exitCode = report.recallAt3 >= 0.9 ? 0 : 1
}

main()
