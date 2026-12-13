// Design at 10 million records: measure what actually blows up.
// Three questions:
//   1. Is Intl.Segmenter available (zero dependency) and does Chinese word splitting
//      beat character bigrams on token count?
//   2. What does an FTS5 database cost per 2KB record (the only candidate that is
//      disk-based and therefore does not need a boot rebuild at 10M)?
//   3. What is the per-query latency at a size we can build here, so the 10M estimate
//      is an extrapolation from measurement rather than a guess?
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const ROOT = path.resolve(__dirname, '..')
const DSH = 'E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (_missing) {
    return ''
  }
}
function corpus() {
  const files = [path.join(ROOT, '.aurafolio', 'plan.md'), path.join(ROOT, 'docs', 'STATUS.md')]
  for (const name of fs.readdirSync(path.join(ROOT, 'docs'))) if (name.endsWith('.md')) files.push(path.join(ROOT, 'docs', name))
  files.push(path.join(DSH, 'dsh-hmr', 'README.md'), path.join(DSH, 'dsh-tool-ralph', 'README.md'))
  let raw = ''
  for (const file of files) raw += readText(file) + '\n\n'
  return raw
}

const N = 20000
const entries = corpus().split(/\n\s*\n/).filter((p) => p.trim() !== '')
const records = []
for (let index = 0; index < N; index += 1) {
  records.push(entries[index % entries.length] + '\n\n记录 ' + index + ' 会话 session-' + (index % 200) + ' ' + '2026-12-06T0' + (index % 9) + ':00:00Z')
}

const report = { node: process.version, records: N, rawBytes: 0 }

// 1. tokenizers
const segmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null
report.intlSegmenter = Boolean(segmenter)

function bigramTokens(text) {
  const out = []
  for (const word of String(text).toLowerCase().match(/[a-z0-9_]{2,}/g) || []) out.push(word)
  for (const run of String(text).match(/[\u4e00-\u9fff]+/g) || []) {
    for (let index = 0; index + 1 < run.length; index += 1) out.push(run.slice(index, index + 2))
  }
  return out
}
function wordTokens(text) {
  const out = []
  const source = String(text)
  for (const word of source.toLowerCase().match(/[a-z0-9_]{2,}/g) || []) out.push(word)
  if (segmenter) {
    for (const piece of segmenter.segment(source)) {
      if (!piece.isWordLike) continue
      const value = piece.segment.trim()
      if (value.length >= 2 && /[\u4e00-\u9fff]/.test(value)) out.push(value)
    }
  } else {
    out.push(...bigramTokens(source))
  }
  return out
}

let bigramCount = 0
let wordCount = 0
for (const record of records) {
  report.rawBytes += Buffer.byteLength(record, 'utf8')
  bigramCount += bigramTokens(record).length
  wordCount += wordTokens(record).length
}
report.tokens = { bigram: bigramCount, word: wordCount, bigramRatio: Number((bigramCount / wordCount).toFixed(2)) }
report.bytesPerRecord = Math.round(report.rawBytes / N)

// 2. FTS5 cost with word tokens (bigrams only for comparison on a sample of 2000)
function buildDb(tokenizerName, tokenizer, limit) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE VIRTUAL TABLE fts USING fts5(tokens)')
  const insert = db.prepare('INSERT INTO fts(tokens) VALUES (?)')
  const started = process.hrtime.bigint()
  for (let index = 0; index < limit; index += 1) insert.run(tokenizer(records[index]).join(' '))
  const buildMs = Number(process.hrtime.bigint() - started) / 1e6
  const pageCount = db.prepare('PRAGMA page_count').get()
  const pageSize = db.prepare('PRAGMA page_size').get()
  const bytes = Number(pageCount.page_count) * Number(pageSize.page_size)
  return { db, buildMs, bytes, tokenizerName }
}

const wordDb = buildDb('word', wordTokens, N)
const bigramSample = 2000
const bigramDb = buildDb('bigram', bigramTokens, bigramSample)
report.fts5 = {
  word: { buildMs: Number(wordDb.buildMs.toFixed(0)), bytesPerRecord: Math.round(wordDb.bytes / N) },
  bigram: { sample: bigramSample, bytesPerRecord: Math.round(bigramDb.bytes / bigramSample) },
}

// 3. query latency at this size
const probeWords = ['记忆', '上下文', '压缩', 'memory', 'attention', '策略']
const q = wordDb.db.prepare('SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT 10')
const times = []
for (let round = 0; round < 120; round += 1) {
  const term = probeWords[round % probeWords.length]
  const started = process.hrtime.bigint()
  q.all('"' + term + '"')
  times.push(Number(process.hrtime.bigint() - started) / 1e6)
}
times.sort((a, b) => a - b)
report.query = {
  medMs: Number(times[Math.floor(times.length / 2)].toFixed(3)),
  p95Ms: Number(times[Math.floor(times.length * 0.95)].toFixed(3)),
}

// 4. extrapolation to 10M
const tenM = 10000000
report.extrapolation10M = {
  rawTextGb: Number(((report.rawBytes / N) * tenM / 1e9).toFixed(1)),
  ftsIndexGb: Number(((wordDb.bytes / N) * tenM / 1e9).toFixed(1)),
  perMonthRecords: Math.round(tenM / 24),
  note: '24 个月分片，每片约 ' + Math.round(tenM / 24 / 1000) + 'k 条',
}

fs.mkdirSync(path.join(ROOT, 'evidence'), { recursive: true })
const out = path.join(ROOT, 'evidence', 'memory-10m-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json')
fs.writeFileSync(out, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
console.log('written: ' + out)
