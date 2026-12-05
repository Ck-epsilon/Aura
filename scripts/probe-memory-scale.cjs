// Scaling half of the memory-search probe: does the index choice still hold at
// ~10k chunks (a year of turns)? Replicates the corpus with unique suffixes so ids
// stay distinct, then measures build and query latency for both candidates.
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
function chunk(text) {
  const out = []
  let current = ''
  for (const block of String(text).split(/\n\s*\n/)) {
    const piece = block.trim()
    if (piece === '') continue
    if (current.length + piece.length > 800 && current !== '') {
      out.push(current)
      current = ''
    }
    current += (current ? '\n\n' : '') + piece
  }
  if (current !== '') out.push(current)
  return out
}
function tokenize(text) {
  const out = []
  for (const word of String(text).toLowerCase().match(/[a-z0-9_]{2,}/g) || []) out.push(word)
  for (const run of text.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let index = 0; index + 1 < run.length; index += 1) out.push(run.slice(index, index + 2))
  }
  return out
}

function readCorpus() {
  const files = [path.join(ROOT, '.aurafolio', 'plan.md'), path.join(ROOT, 'docs', 'STATUS.md')]
  for (const name of fs.readdirSync(path.join(ROOT, 'docs'))) if (name.endsWith('.md')) files.push(path.join(ROOT, 'docs', name))
  files.push(path.join(DSH, 'dsh-hmr', 'README.md'), path.join(DSH, 'dsh-tool-ralph', 'README.md'))
  let raw = ''
  for (const file of files) raw += readText(file) + '\n\n'
  return chunk(raw)
}

const base = readCorpus()
const copies = Math.ceil(10000 / base.length)
const chunks = []
for (let copy = 0; copy < copies; copy += 1) for (const text of base) chunks.push(text + '\n\n文件：副本' + copy + '·' + chunks.length)
const tokenSets = chunks.map((text) => [...new Set(tokenize(text))])

// A) FTS5
const db = new DatabaseSync(':memory:')
db.exec('CREATE VIRTUAL TABLE fts USING fts5(tokens)')
const insert = db.prepare('INSERT INTO fts(tokens) VALUES (?)')
let t = process.hrtime.bigint()
for (const tokens of tokenSets) insert.run(tokens.join(' '))
const buildA = Number(process.hrtime.bigint() - t) / 1e6
const ftsQuery = db.prepare('SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT 10')

// B) JS inverted index
t = process.hrtime.bigint()
const inverted = new Map()
for (let doc = 0; doc < tokenSets.length; doc += 1) {
  for (const token of tokenSets[doc]) {
    let list = inverted.get(token)
    if (!list) inverted.set(token, (list = []))
    list.push(doc)
  }
}
const buildB = Number(process.hrtime.bigint() - t) / 1e6

const terms = ['记忆', '上下文', 'memory', 'attention', '压缩', 'reload']
function bench(fn) {
  const values = []
  for (let round = 0; round < 120; round += 1) {
    const term = terms[round % terms.length]
    const start = process.hrtime.bigint()
    fn(term)
    values.push(Number(process.hrtime.bigint() - start) / 1e6)
  }
  values.sort((a, b) => a - b)
  return { avg: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(3)), p95: Number(values[Math.floor(values.length * 0.95)].toFixed(3)) }
}

console.log(
  JSON.stringify(
    {
      chunks: chunks.length,
      buildMs: { fts5: Number(buildA.toFixed(0)), js: Number(buildB.toFixed(0)) },
      jsVocab: inverted.size,
      latencyMs: {
        fts5: bench((term) => ftsQuery.all('"' + term + '"')),
        js: bench((term) => (inverted.get(term) || []).slice(0, 10)),
      },
    },
    null,
    2,
  ),
)
