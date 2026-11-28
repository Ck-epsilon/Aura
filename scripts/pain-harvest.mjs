#!/usr/bin/env node
/**
 * pain-harvest — deterministic, incremental collector for the "agent criticism"
 * corpus. It talks to APIs (no web_search), classifies each item with a fixed
 * keyword table, dedups by URL and by normalized title, and writes three layers:
 *
 *   evidence/pain-corpus/raw-<date>.jsonl   every item, append-only
 *   evidence/pain-corpus/issues-<date>.json canonical issues + counts
 *   stdout                                  one-line summary per failure mode
 *
 * Three gates run before a row is kept (a topic match alone is not a complaint):
 *   1. relevance — a product name or a coding-agent phrase, not just "AI agent";
 *   2. complaint  — a negative signal (bug, fail, worse, leak, hang, ...);
 *   3. failure mode — one of MODES, or `uncategorized` (kept, but not ranked).
 *
 * It is a CANDIDATE procedure: it only becomes a skill after it survives a few
 * runs and its promotion rules prove useful (see docs/PAIN-BACKLOG.md).
 *
 * Usage: node scripts/pain-harvest.mjs [--days 120]
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const DAYS = Number(arg('days', '120'))
const OUT = path.resolve('evidence/pain-corpus')
const STAMP = new Date().toISOString().slice(0, 10)
const CUTOFF = Math.floor(Date.now() / 1000) - DAYS * 86400

const PRODUCT_WORDS = ['claude', 'codex', 'cursor', 'cline', 'copilot', 'gemini', 'opencode', 'aider', 'openhands', 'dsh']
const PHRASE_WORDS = ['coding agent', 'ai coding', 'agentic coding', 'vibe coding', 'agent memory', 'agent context', 'agent permission', 'coding assistant']
const COMPLAINT_WORDS = [
  'fail', 'broke', 'worse', 'worst', 'unusable', 'ignor', 'silent', 'leak', 'bug', 'complain',
  'frustrat', 'limit', 'expensive', 'cost', 'lost', 'regress', 'debat', 'concern', 'warn', 'critic',
  'dismiss', 'problem', 'wrong', 'incorrect', 'confus', 'slow', 'hang', 'crash', 'denied', 'deny',
  'refus', 'stuck', 'lazy', 'dumb', 'hallucin', 'fabricat', 'missing', 'drop', 'corrupt', 'burn',
  'waste', 'risk', 'unsafe', 'vulnerab', 'not work', "doesn't work", "can't", 'cannot', 'annoying',
  'lie', 'lying', 'sabotag', 'false positive', 'false-positive', 'truncat', 'timeout', 'freeze',
]

/** Failure-mode table: the vocabulary the backlog and the routing use. */
const MODES = [
  { id: 'data-exposure', words: ['leak', 'privacy', 'secret', 'credential', 'breach', 'pii', 'sensitive'], severity: 5, surface: 'permissions', leverage: 'ours' },
  { id: 'silent-tool-failure', words: ['silent', 'hallucinat', 'fabricat', 'pretend', 'claims it ran', 'false success', 'lying', 'sabotag', 'no output'], severity: 5, surface: 'receipts', leverage: 'ours' },
  { id: 'approval-fatigue', words: ['approval', 'approve', 'permission', 'consent', 're-prompt', 'asks again', 'don\'t ask again'], severity: 4, surface: 'permissions', leverage: 'ours' },
  { id: 'truncation', words: ['truncat', 'cut to', 'output limit', 'token limit', 'max tokens'], severity: 3, surface: 'receipts', leverage: 'ours' },
  { id: 'context-loss', words: ['context', 'compact', 'memory', 'forgot', 'forget', 'loses track', 'window'], severity: 4, surface: 'context', leverage: 'shared' },
  { id: 'reliability', words: ['hang', 'hung', 'crash', 'freeze', 'stuck', 'reconnect', 'timeout', 'never returns', 'fails'], severity: 4, surface: 'agent-loop', leverage: 'shared' },
  { id: 'safety-false-positive', words: ['false positive', 'false-positive', 'safety interruption', 'blocked by', 'refusal'], severity: 3, surface: 'permissions', leverage: 'shared' },
  { id: 'quality-regression', words: ['dumber', 'lazier', 'worse', 'regress', 'degrad', 'unusable', 'quality'], severity: 4, surface: 'agent-loop', leverage: 'shared' },
  { id: 'visibility', words: ['diff', 'review', 'audit', 'transparent', 'what changed', 'observab', 'inspect'], severity: 3, surface: 'visibility', leverage: 'ours' },
  { id: 'cost', words: ['cost', 'expensive', 'budget', 'billing', 'price', 'spend', 'charge'], severity: 3, surface: 'cost', leverage: 'vendor' },
  { id: 'usage-limits', words: ['rate limit', 'usage limit', 'weekly limit', 'quota', 'out of credits', 'limit reached'], severity: 3, surface: 'cost', leverage: 'vendor' },
  { id: 'tech-debt', words: ['debt', 'rewrite', 'spaghetti', 'maintain', 'cleanup'], severity: 3, surface: 'delivery', leverage: 'vendor' },
  { id: 'orchestration', words: ['multi-agent', 'subagent', 'orchestrat', 'swarm', 'handoff'], severity: 3, surface: 'orchestration', leverage: 'dsh' },
]

function hasAny(text, words) {
  for (const w of words) if (text.includes(w)) return true
  return false
}

function classify(text) {
  const t = String(text || '').toLowerCase()
  if (!hasAny(t, PRODUCT_WORDS) && !hasAny(t, PHRASE_WORDS)) return null // gate 1
  if (!hasAny(t, COMPLAINT_WORDS)) return null // gate 2
  for (const mode of MODES) if (hasAny(t, mode.words)) return mode
  return { id: 'uncategorized', words: [], severity: 2, surface: 'agent-loop', leverage: 'shared' }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'aurafolio-pain-harvest/0.1', ...headers },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

const HN_QUERIES = [
  'claude code', 'openai codex', 'cursor ai', 'coding agent', 'ai coding',
  'agent memory', 'vibe coding', 'copilot', 'claude', 'codex',
]

const GH_QUERIES = [
  'repo:anthropics/claude-code is:issue',
  'repo:openai/codex is:issue',
  'repo:cline/cline is:issue',
  'repo:Aider-AI/aider is:issue',
  '"coding agent" is:issue',
  '"agent memory" is:issue',
]

function normTitle(t) {
  return String(t || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim()
}

async function collectHn(items, query) {
  const url =
    'https://hn.algolia.com/api/v1/search?query=' + encodeURIComponent(query) +
    '&tags=story&hitsPerPage=40&numericFilters=created_at_i>' + CUTOFF
  const json = await getJson(url)
  for (const hit of json.hits || []) {
    if (!hit.title || (hit.points || 0) < 10) continue
    const mode = classify(hit.title)
    if (!mode) continue
    items.push({
      id: 'hn:' + hit.objectID,
      source_class: 'hn',
      query,
      product: productOf(hit.title),
      url: 'https://news.ycombinator.com/item?id=' + hit.objectID,
      title: hit.title,
      published_at: hit.created_at,
      points: hit.points || 0,
      comments: hit.num_comments || 0,
      excerpt: hit.title,
      ...pick(mode),
      title_hit: true,
      evidence_class: 'meta',
    })
  }
}

async function collectGh(items, query) {
  const url =
    'https://api.github.com/search/issues?q=' + encodeURIComponent(query + ' created:>' + isoDay(CUTOFF)) +
    '&sort=created&order=desc&per_page=30'
  const json = await getJson(url, { Accept: 'application/vnd.github+json' })
  for (const issue of json.items || []) {
    // Title first (precise), body only as a fallback. `title_hit` records which
    // one fired, so curation can trust title-only rows and sample the rest.
    const titleMode = classify(issue.title || '')
    const mode = titleMode || classify((issue.title || '') + ' ' + String(issue.body || '').slice(0, 400))
    if (!mode) continue
    items.push({
      id: 'gh:' + issue.id,
      source_class: 'github',
      query,
      product: productOf(issue.repository_url || ''),
      url: issue.html_url,
      title: issue.title,
      published_at: issue.created_at,
      points: issue.reactions ? issue.reactions.total_count : 0,
      comments: issue.comments || 0,
      excerpt: String(issue.body || '').replace(/\s+/g, ' ').slice(0, 300),
      ...pick(mode),
      title_hit: titleMode !== null,
      evidence_class: 'primary',
    })
  }
}

function isoDay(epochSeconds) {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 10)
}

function productOf(text) {
  const t = String(text).toLowerCase()
  for (const p of ['claude-code', 'claude', 'codex', 'cursor', 'cline', 'copilot', 'gemini', 'opencode', 'aider', 'openhands', 'dsh']) {
    if (t.includes(p)) return p
  }
  return 'generic'
}

function pick(mode) {
  return { failure_mode: mode.id, surface: mode.surface, leverage: mode.leverage, severity: mode.severity }
}

async function main() {
  await fs.mkdir(OUT, { recursive: true })
  const rawPath = path.join(OUT, `raw-${STAMP}.jsonl`)
  const issuesPath = path.join(OUT, `issues-${STAMP}.json`)

  let existing = []
  try {
    const text = await fs.readFile(rawPath, 'utf8')
    existing = text.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
  } catch {}
  const seenUrl = new Set(existing.map((i) => i.url))
  const seenTitle = new Set(existing.map((i) => normTitle(i.title)))

  const items = []
  for (const q of HN_QUERIES) {
    try { await collectHn(items, q) } catch (e) { console.error('hn fail:', q, e.message) }
    await sleep(250)
  }
  for (const q of GH_QUERIES) {
    try { await collectGh(items, q) } catch (e) { console.error('gh fail:', q, e.message) }
    await sleep(7000) // unauthenticated search: 10 requests / minute
  }

  const fresh = []
  for (const item of items) {
    const key = normTitle(item.title)
    if (seenUrl.has(item.url) || seenTitle.has(key)) continue
    seenUrl.add(item.url)
    seenTitle.add(key)
    fresh.push(item)
  }
  const all = existing.concat(fresh)
  await fs.writeFile(rawPath, all.map((i) => JSON.stringify(i)).join('\n') + '\n', 'utf8')

  const groups = new Map()
  for (const item of all) {
    if (!groups.has(item.failure_mode)) groups.set(item.failure_mode, [])
    groups.get(item.failure_mode).push(item)
  }
  const canonical = [...groups.entries()]
    .map(([mode, list]) => ({
      mode,
      surface: list[0].surface,
      leverage: list[0].leverage,
      severity: list[0].severity,
      count: list.length,
      products: [...new Set(list.map((i) => i.product))],
      examples: list
        .slice()
        .sort((a, b) => (b.points + b.comments * 2) - (a.points + a.comments * 2))
        .slice(0, 5)
        .map((i) => ({ url: i.url, title: i.title, product: i.product, evidence_class: i.evidence_class })),
    }))
    .sort((a, b) => b.count - a.count)

  await fs.writeFile(
    issuesPath,
    JSON.stringify({ generated_at: new Date().toISOString(), days: DAYS, total: all.length, canonical }, null, 2),
    'utf8',
  )

  console.log(`raw=${rawPath} total=${all.length} fresh=${fresh.length} canonical=${canonical.length}`)
  for (const c of canonical) {
    console.log(`${c.mode.padEnd(22)} count=${String(c.count).padStart(3)} leverage=${c.leverage.padEnd(6)} products=${c.products.slice(0, 4).join(',')}`)
  }
}

main().catch((e) => {
  console.error('FATAL', e.message)
  process.exit(1)
})
