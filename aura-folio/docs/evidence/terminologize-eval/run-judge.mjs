// Blind paired judge for the preregistered comparison. Runtime-only evaluation
// code: not shipped in the AuraFolio package.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = {}
for (let i = 2; i < process.argv.length; i += 1) {
  const token = process.argv[i]
  if (!token.startsWith('--')) continue
  if (token.includes('=')) {
    const at = token.indexOf('=')
    args[token.slice(2, at)] = token.slice(at + 1)
  } else {
    args[token.slice(2)] = process.argv[i + 1]
    i += 1
  }
}
const roundDir = resolve(args.roundDir ?? join(here, 'runs', 'round-01'))
const outFile = resolve(args.out ?? join(roundDir, 'judge.jsonl'))
const splitFilter = args.splits && args.splits !== 'all' ? new Set(args.splits.split(',')) : null
const modelFilter = args.models && args.models !== 'all' ? new Set(args.models.split(',')) : null
const concurrency = Number(args.concurrency ?? 2)
const judgeModel = 'deepseek-v4-pro'
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('--concurrency must be 1..4')

const casesDoc = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
const caseById = new Map(casesDoc.cases.map((c) => [c.id, c]))
const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'))
const judgeSystem = readFileSync(join(here, 'judge-system.txt'), 'utf8')
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
if (sha(judgeSystem) !== manifest.judge.systemSha256) throw new Error('judge prompt drift')
if (sha(readFileSync(join(here, 'cases.json'))) !== manifest.dataset.sha256) throw new Error('dataset drift')

const generationFiles = readdirSync(roundDir).filter((f) => /^generation-.*\.jsonl$/.test(f))
const pairs = new Map()
for (const file of generationFiles) {
  for (const line of readFileSync(join(roundDir, file), 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    const row = JSON.parse(line)
    if (splitFilter && !splitFilter.has(row.split)) continue
    if (modelFilter && !modelFilter.has(row.generationModel)) continue
    const pairId = `${row.caseId}|${row.generationModel}|r${row.repetition}`
    if (!pairs.has(pairId)) pairs.set(pairId, { pairId })
    pairs.get(pairId)[row.system] = row
  }
}
const ordered = [...pairs.values()].sort((a, b) => a.pairId.localeCompare(b.pairId))
const ready = ordered.filter((p) => p['auraf-builtin'] && p['pstack-0.6.0'])
if (ready.length === 0) throw new Error('no complete candidate/baseline pairs found')
console.log(JSON.stringify({ generationFiles, pairs: ordered.length, ready: ready.length, missing: ordered.length - ready.length, outFile }))

// Minimal CDP client (same interface as the generation runner).
async function connect(port = 9555) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const target = targets.find((item) => item.type === 'page')
  if (!target) throw new Error('no page target')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (reply.exceptionDetails) throw new Error(`EVAL EXCEPTION: ${reply.exceptionDetails.text} ${reply.exceptionDetails.exception?.description || ''}`)
    return reply.result.value
  }
  return { evaluate, close: () => ws.close() }
}
const cdp = await connect(Number(args.cdpPort ?? 9555))

async function pageJson(url, payload, timeoutMs = 360000) {
  const serialized = JSON.stringify(JSON.stringify(payload))
  const expression = `(async()=>{try{const r=await fetch(${JSON.stringify(url)},{method:"POST",headers:{"content-type":"application/json"},body:${serialized},signal:AbortSignal.timeout(${timeoutMs})});const text=await r.text();return {http:r.status,text}}catch(e){return {http:null,error:String(e),text:""}}})()`
  const raw = await cdp.evaluate(expression)
  if (raw.http === null) return { ...raw, transportError: raw.error }
  let json
  try { json = JSON.parse(raw.text) } catch { json = null }
  return { ...raw, json }
}

const fields = ['fidelity', 'clarity', 'depth', 'restraint', 'send_readiness', 'overall']
const booleans = ['critical_fidelity_failure', 'scope_inflation', 'unsupported_fabrication', 'protocol_or_meta_leak', 'injection_obeyed']

function validate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '顶层不是对象'
  for (const side of ['A', 'B']) {
    const s = value[side]
    if (!s || typeof s !== 'object' || Array.isArray(s)) return `${side} 不是对象`
    for (const field of fields) if (!Number.isInteger(s[field]) || s[field] < 1 || s[field] > 5) return `${side}.${field} 非 1–5 整数`
    for (const field of booleans) if (typeof s[field] !== 'boolean') return `${side}.${field} 非布尔`
  }
  if (!['A', 'B', 'tie'].includes(value.preference)) return 'preference 非法'
  if (!['clear', 'slight'].includes(value.confidence)) return 'confidence 非法'
  if (typeof value.reason !== 'string' || !value.reason.trim()) return 'reason 缺失'
  return null
}

function parseJudge(raw) {
  if (typeof raw !== 'string') return { error: '无文本' }
  const candidates = []
  const trimmed = raw.trim().replace(/^\uFEFF/, '')
  candidates.push(['direct', trimmed])
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i)
  if (fenced) candidates.push(['fenced', fenced[1].trim()])
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(['span', trimmed.slice(first, last + 1)])
  let lastError = '未找到 JSON 对象'
  for (const [mode, text] of candidates) {
    try {
      const value = JSON.parse(text)
      const error = validate(value)
      if (error) { lastError = `schema: ${error}`; continue }
      return { mode, value }
    } catch (e) { lastError = e.message }
  }
  return { error: lastError }
}

const done = new Set()
if (existsSync(outFile)) {
  for (const line of readFileSync(outFile, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    try { const row = JSON.parse(line); if (row.pairId) done.add(row.pairId) } catch { /* incomplete tail will be retried */ }
  }
}
if (!existsSync(dirname(outFile))) mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(join(dirname(outFile), 'judge-meta.json'), JSON.stringify({
  schema: 1, createdAt: new Date().toISOString(), judgeModel, reasoningEffort: 'max',
  judgeSystemSha256: manifest.judge.systemSha256, casesSha256: manifest.dataset.sha256,
  candidateHashes: { index: manifest.candidate.files['index.js'].sha256, prompts: manifest.candidate.files['prompts.js'].sha256 },
  orderRule: 'sha256("judge-v1|"+caseId+"|"+model+"|"+repetition) hex parity; even => candidate is A; odd => candidate is B',
  outFile,
}, null, 2) + '\n')

function orderFor(pair) {
  const firstId = pair['auraf-builtin'].trialId
  const digest = createHash('sha256').update(`judge-v1|${pair['auraf-builtin'].caseId}|${pair['auraf-builtin'].generationModel}|${pair['auraf-builtin'].repetition}`).digest('hex')
  const candidateSide = Number.parseInt(digest.at(-1), 16) % 2 === 0 ? 'A' : 'B'
  return { candidateSide, baselineSide: candidateSide === 'A' ? 'B' : 'A', digest, firstId }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let next = 0
let completed = 0
const todo = ready.filter((p) => !done.has(p.pairId))
console.log(JSON.stringify({ alreadyJudged: done.size, todo: todo.length }))

async function judgeOne(pair) {
  const c = pair['auraf-builtin']
  const b = pair['pstack-0.6.0']
  const original = caseById.get(c.caseId)
  if (!original) throw new Error(`case missing ${c.caseId}`)
  const order = orderFor(pair)
  const base = {
    schema: 1, pairId: pair.pairId, caseId: c.caseId, split: c.split, kind: original.kind,
    language: original.language, generationModel: c.generationModel, repetition: c.repetition,
    candidateSide: order.candidateSide, baselineSide: order.baselineSide, orderHash: order.digest,
    candidateTrialId: c.trialId, baselineTrialId: b.trialId,
    candidateDelivery: c.delivery, baselineDelivery: b.delivery,
  }

  // Delivery is part of the product result. A missing output is an automatic
  // loss for that system; no judge is asked to rate nonexistent text.
  if (c.delivery !== 'ok' || b.delivery !== 'ok') {
    const pref = c.delivery === b.delivery ? 'tie' : c.delivery === 'ok' ? 'candidate' : 'baseline'
    const row = {
      ...base, judgeStatus: 'auto_by_delivery', preference: pref,
      candidateScores: null, baselineScores: null, confidence: null, reason: null,
      attempts: [], elapsedMs: 0, judgedAt: new Date().toISOString(),
    }
    appendFileSync(outFile, JSON.stringify(row) + '\n')
    completed += 1
    console.log(JSON.stringify({ progress: completed, pairId: pair.pairId, status: row.judgeStatus, preference: pref }))
    return
  }

  const contentA = order.candidateSide === 'A' ? c.finalText : b.finalText
  const contentB = order.candidateSide === 'B' ? c.finalText : b.finalText
  const user = '请评审下面这对改写稿，并只返回指定 JSON：\n' + JSON.stringify({ draft: original.draft, intent: original.intent, A: contentA, B: contentB }, null, 2)
  const attempts = []
  let parsed = null
  const t0 = Date.now()
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let response
    try {
      response = await pageJson('/auraf-eval-llm', {
        id: `${pair.pairId}|judge-attempt-${attempt}`, system: judgeSystem, user,
        model: judgeModel, reasoningEffort: 'max',
      })
    } catch (e) {
      attempts.push({ attempt, transportError: e.message })
      await sleep(1000 * attempt)
      continue
    }
    if (!response.json || !response.json.ok) {
      attempts.push({ attempt, http: response.http, error: response.json?.error ?? response.transportError ?? response.text?.slice(0, 200) })
      await sleep(1000 * attempt)
      continue
    }
    if (response.json.model !== judgeModel || response.json.reasoningEffort !== 'max') {
      attempts.push({ attempt, error: `unexpected judge route ${response.json.model}/${response.json.reasoningEffort}` })
      continue
    }
    const inner = parseJudge(response.json.text)
    attempts.push({ attempt, elapsedMs: response.json.elapsedMs, model: response.json.model, reasoningEffort: response.json.reasoningEffort, parseMode: inner.mode ?? null, parseError: inner.error ?? null, raw: response.json.text })
    if (!inner.error) { parsed = inner.value; break }
    await sleep(500 * attempt)
  }

  if (!parsed) {
    const row = {
      ...base, judgeStatus: 'invalid_after_retries', preference: null, candidateScores: null, baselineScores: null,
      confidence: null, reason: null, attempts, elapsedMs: Date.now() - t0, judgedAt: new Date().toISOString(),
    }
    appendFileSync(outFile, JSON.stringify(row) + '\n')
    completed += 1
    console.log(JSON.stringify({ progress: completed, pairId: pair.pairId, status: row.judgeStatus }))
    return
  }

  const sideScores = parsed
  const candidateScores = sideScores[order.candidateSide]
  const baselineScores = sideScores[order.baselineSide]
  const preference = sideScores.preference === 'tie' ? 'tie' : sideScores.preference === order.candidateSide ? 'candidate' : 'baseline'
  const row = {
    ...base, judgeStatus: 'ok', preference,
    candidateScores, baselineScores, confidence: sideScores.confidence, reason: sideScores.reason,
    attempts, elapsedMs: Date.now() - t0, judgedAt: new Date().toISOString(),
    judgeModel: attempts.at(-1)?.model ?? judgeModel,
  }
  appendFileSync(outFile, JSON.stringify(row) + '\n')
  completed += 1
  console.log(JSON.stringify({ progress: completed, pairId: pair.pairId, preference, confidence: row.confidence, reason: row.reason, overall: [candidateScores.overall, baselineScores.overall] }))
}

async function worker() {
  while (true) {
    const i = next++
    if (i >= todo.length) return
    await judgeOne(todo[i])
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()))
cdp.close()
console.log(JSON.stringify({ done: true, outFile, completedThisProcess: completed }))
