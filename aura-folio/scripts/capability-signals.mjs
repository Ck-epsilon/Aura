#!/usr/bin/env node
/**
 * capability-signals — collect DEMAND signals, not defects.
 *
 * A demand signal is one of:
 *   - a feature request (GitHub label:enhancement) whose title names a capability;
 *   - a workaround sentence in an HN comment ("I wrote a script…", "I keep a
 *     notes file…") — the workaround is the capability the product is missing.
 *
 * Output:
 *   evidence/capability-signals/raw-<date>.jsonl
 *   evidence/capability-signals/signals-<date>.json
 *   stdout: per-capability counts and sample workaround quotes
 *
 * Usage: node scripts/capability-signals.mjs [--days 365]
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const DAYS = Number(arg('days', '365'))
const OUT = path.resolve('evidence/capability-signals')
const STAMP = new Date().toISOString().slice(0, 10)
const CUTOFF = Math.floor(Date.now() / 1000) - DAYS * 86400

/**
 * F1..F6 map to docs/CAPABILITY-BACKLOG.md. Order is specific -> broad so a
 * title that says "cost budget" lands in F6 before "context" pulls it to F1.
 */
const CAPS = [
  { id: 'F6', words: ['cost', 'budget', 'usage limit', 'token spend', 'status line', 'observab', 'progress indicator'] },
  { id: 'F5', words: ['skill', 'reusable', 'template', 'procedure', 'macro', 'repeat the same'] },
  { id: 'F4', words: ['plan mode', 'plan first', 'review before', 'dry run', 'approve plan', 'checklist'] },
  { id: 'F3', words: ['permission', 'approval', 'approve', 'allowlist', 'sandbox', 'trust', 'auto-approve', 'consent'] },
  { id: 'F2', words: ['evidence', 'proof', 'verify', 'verification', 'receipt', 'audit', 'diff', 'trace'] },
  { id: 'F1', words: ['memory', 'context', 'resume', 'session', 'remember', 'continuity', 'handoff', 'agents.md'] },
]

const REQUEST_WORDS = [
  'feature', 'request', 'please add', 'would be', 'would love', 'is there a way', 'how can i',
  'suggest', 'proposal', 'enhancement', 'should', 'wish', 'need a way', 'support', 'allow',
  'any way to', 'make it possible', 'add ',
]

const WORKAROUND_PHRASES = [
  'i wrote a script', 'i keep a notes', 'i keep a', 'i paste the', 'i always ask',
  'i switched to', 'i copy the', 'manually copy', 'i maintain a', 'by hand',
]

function hasAny(text, words) {
  for (const w of words) if (text.includes(w)) return true
  return false
}

/** Title first (precise), body only as a fallback. */
function classifyCap(title, body = '') {
  const t = String(title || '').toLowerCase()
  for (const cap of CAPS) if (hasAny(t, cap.words)) return cap.id
  const b = String(body || '').toLowerCase().slice(0, 1500)
  for (const cap of CAPS) if (hasAny(b, cap.words)) return cap.id
  return null
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'aurafolio-capability-signals/0.1', ...headers },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

const GH_DEMAND = [
  'repo:anthropics/claude-code is:issue label:enhancement',
  'repo:openai/codex is:issue label:enhancement',
  'repo:cline/cline is:issue label:enhancement',
  'repo:google-gemini/gemini-cli is:issue label:enhancement',
  'repo:RooCodeInc/Roo-Code is:issue label:enhancement',
  'repo:continuedev/continue is:issue label:enhancement',
]

const HN_WORKAROUND = [
  'I wrote a script agent',
  'I keep a notes file agent',
  'I paste the context claude',
  'I always ask it to plan',
  'I switched to agent context',
]

function stripHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

async function collectGh(items, query) {
  const url =
    'https://api.github.com/search/issues?q=' + encodeURIComponent(query + ' created:>' + isoDay(CUTOFF)) +
    '&sort=reactions&order=desc&per_page=30'
  const json = await getJson(url, { Accept: 'application/vnd.github+json' })
  for (const issue of json.items || []) {
    const title = issue.title || ''
    if (!hasAny(title.toLowerCase(), REQUEST_WORDS)) continue
    const cap = classifyCap(title, issue.body)
    if (!cap) continue
    items.push({
      id: 'gh:' + issue.id,
      kind: 'demand',
      query,
      cap,
      product: productOf(issue.repository_url || ''),
      url: issue.html_url,
      title,
      reactions: issue.reactions ? issue.reactions.total_count : 0,
      comments: issue.comments || 0,
      excerpt: String(issue.body || '').replace(/\s+/g, ' ').slice(0, 300),
      published_at: issue.created_at,
    })
  }
}

async function collectHnWorkaround(items, query) {
  const url =
    'https://hn.algolia.com/api/v1/search?query=' + encodeURIComponent(query) +
    '&tags=comment&hitsPerPage=50&numericFilters=created_at_i>' + CUTOFF
  const json = await getJson(url)
  for (const hit of json.hits || []) {
    const text = stripHtml(hit.comment_text || '')
    if (!text) continue
    const lower = text.toLowerCase()
    if (!hasAny(lower, ['agent', 'claude', 'codex', 'cursor', 'copilot', 'llm'])) continue
    const phrase = WORKAROUND_PHRASES.find((p) => lower.includes(p))
    if (!phrase) continue
    const cap = classifyCap('', text)
    if (!cap) continue
    items.push({
      id: 'hnc:' + hit.objectID,
      kind: 'workaround',
      query,
      cap,
      product: productOf(text),
      url: 'https://news.ycombinator.com/item?id=' + hit.objectID,
      title: text.slice(0, 120),
      reactions: hit.points || 0,
      comments: 0,
      excerpt: text.slice(0, 400),
      workaround: phrase,
      published_at: hit.created_at,
    })
  }
}

function isoDay(epochSeconds) {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 10)
}

function productOf(text) {
  const t = String(text).toLowerCase()
  for (const p of ['claude-code', 'claude', 'codex', 'cursor', 'cline', 'copilot', 'gemini', 'opencode', 'aider', 'openhands', 'goose', 'roo', 'qwen', 'dsh']) {
    if (t.includes(p)) return p
  }
  return 'generic'
}

async function scanPainCorpus() {
  const found = []
  const dir = path.resolve('evidence/pain-corpus')
  let files = []
  try { files = (await fs.readdir(dir)).filter((f) => f.startsWith('raw-') && f.endsWith('.jsonl')) } catch { return found }
  for (const file of files) {
    const text = await fs.readFile(path.join(dir, file), 'utf8')
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      let item
      try { item = JSON.parse(line) } catch { continue }
      const hay = ((item.title || '') + ' ' + (item.excerpt || '') + ' ' + (item.comment_excerpt || '')).toLowerCase()
      const phrase = WORKAROUND_PHRASES.find((p) => hay.includes(p))
      if (!phrase) continue
      const cap = classifyCap(item.title || '', hay)
      if (!cap) continue
      found.push({ id: item.id, cap, product: item.product, url: item.url, title: item.title, phrase, source: 'pain-corpus' })
    }
  }
  return found
}

async function main() {
  await fs.mkdir(OUT, { recursive: true })
  const rawPath = path.join(OUT, `raw-${STAMP}.jsonl`)
  const signalsPath = path.join(OUT, `signals-${STAMP}.json`)

  const items = []
  for (const q of GH_DEMAND) {
    try { await collectGh(items, q) } catch (e) { console.error('gh fail:', q, e.message) }
    await sleep(7000)
  }
  for (const q of HN_WORKAROUND) {
    try { await collectHnWorkaround(items, q) } catch (e) { console.error('hn fail:', q, e.message) }
    await sleep(400)
  }

  const seen = new Set()
  const unique = []
  for (const item of items) {
    if (seen.has(item.url)) continue
    seen.add(item.url)
    unique.push(item)
  }

  const fromCorpus = await scanPainCorpus()
  await fs.writeFile(rawPath, unique.map((i) => JSON.stringify(i)).join('\n') + '\n', 'utf8')

  const byCap = {}
  for (const item of unique) {
    byCap[item.cap] = byCap[item.cap] || { demand: 0, workaround: 0, examples: [], quotes: [] }
    byCap[item.cap][item.kind] += 1
    if (byCap[item.cap].examples.length < 6) {
      byCap[item.cap].examples.push({ url: item.url, title: item.title, product: item.product, reactions: item.reactions })
    }
    if (item.kind === 'workaround' && byCap[item.cap].quotes.length < 4) {
      byCap[item.cap].quotes.push({ url: item.url, quote: item.excerpt.slice(0, 220) })
    }
  }

  await fs.writeFile(
    signalsPath,
    JSON.stringify({
      generated_at: new Date().toISOString(),
      days: DAYS,
      github_demand: unique.filter((i) => i.kind === 'demand').length,
      hn_workarounds: unique.filter((i) => i.kind === 'workaround').length,
      corpus_workarounds: fromCorpus.length,
      by_capability: byCap,
    }, null, 2),
    'utf8',
  )

  console.log(`github_demand=${unique.filter((i) => i.kind === 'demand').length} hn_workarounds=${unique.filter((i) => i.kind === 'workaround').length} corpus_workarounds=${fromCorpus.length}`)
  for (const cap of CAPS) {
    const row = byCap[cap.id] || { demand: 0, workaround: 0 }
    console.log(`${cap.id} demand=${String(row.demand).padStart(3)} workaround=${String(row.workaround).padStart(3)}`)
  }
  for (const cap of CAPS) {
    const row = byCap[cap.id]
    if (!row || row.quotes.length === 0) continue
    console.log(`\n${cap.id} quotes:`)
    for (const q of row.quotes) console.log('  -', q.quote.slice(0, 160), '|', q.url)
  }
}

main().catch((e) => {
  console.error('FATAL', e.message)
  process.exit(1)
})
