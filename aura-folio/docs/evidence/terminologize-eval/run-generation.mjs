// Runtime-only benchmark runner for the pre-registered comparison.
// It talks to an isolated DSH Host and an isolated Chromium over CDP; it is not
// part of the AuraFolio product and does not read credentials.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
const splitArg = args.split ?? 'dev'
const model = args.model ?? 'deepseek-flash'
const repeat = Number(args.repeat ?? 1)
const concurrency = Number(args.concurrency ?? 2)
const onlyCase = args.case ?? null
const roundDir = resolve(args.roundDir ?? join(here, 'runs', 'round-01'))
if (!['dev', 'holdout', 'all'].includes(splitArg)) throw new Error('--split must be dev, holdout, or all')
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 2) throw new Error('--repeat must be 1 or 2 per preregistration')
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('--concurrency must be 1..4')

const casesDoc = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
const baseline = JSON.parse(readFileSync(join(here, 'baseline-prompts.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'))
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')

// Refuse to score a drifting candidate, dataset, prompt, or judge definition.
function assertFrozen() {
  if (sha(readFileSync(join(here, 'cases.json'))) !== manifest.dataset.sha256) throw new Error('cases.json differs from frozen manifest')
  if (sha(readFileSync(join(here, 'judge-system.txt'))) !== manifest.judge.systemSha256) throw new Error('judge-system.txt differs from frozen manifest')
  if (sha(readFileSync(join(here, 'baseline-prompts.json'))) !== manifest.baseline.promptTemplates.sha256) throw new Error('baseline prompts differ from frozen manifest')
  for (const [rel, record] of Object.entries(manifest.candidate.files)) {
    const actual = sha(readFileSync(resolve(here, record.path)))
    if (actual !== record.sha256) throw new Error(`candidate source drift: ${rel}`)
  }
}
assertFrozen()

const selected = casesDoc.cases.filter((c) => (splitArg === 'all' || c.split === splitArg) && (!onlyCase || c.id === onlyCase))
if (selected.length === 0) throw new Error('no matching cases')

const targetDir = roundDir
mkdirSync(targetDir, { recursive: true })
const outFile = join(targetDir, `generation-${model}-${splitArg}${onlyCase ? `-${onlyCase}` : ''}-r${repeat}.jsonl`)
const metaFile = join(targetDir, `generation-${model}-${splitArg}${onlyCase ? `-${onlyCase}` : ''}-r${repeat}.meta.json`)
writeFileSync(metaFile, JSON.stringify({
  schema: 1,
  model, split: splitArg, repeat, concurrency, onlyCase,
  candidate: { indexSha256: manifest.candidate.files['index.js'].sha256, promptsSha256: manifest.candidate.files['prompts.js'].sha256 },
  casesSha256: manifest.dataset.sha256,
  baselineSha256: manifest.baseline.promptTemplates.sha256,
  judgeSystemSha256: manifest.judge.systemSha256,
  note: 'Only this run meta records runtime conditions. Do not edit a scored JSONL after the run.',
}, null, 2) + '\n')

// Minimal CDP client, kept here so the evidence does not depend on a runtime script.
export async function connect(port = 9555) {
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

async function pageJson(url, payload, timeoutMs = 300000) {
  const serialized = JSON.stringify(JSON.stringify(payload))
  const expression = `(async()=>{try{const r=await fetch(${JSON.stringify(url)},{method:"POST",headers:{"content-type":"application/json"},body:${serialized},signal:AbortSignal.timeout(${timeoutMs})});const text=await r.text();return {http:r.status,text}}catch(e){return {http:null,error:String(e),text:""}}})()`
  const raw = await cdp.evaluate(expression)
  if (raw.http === null) return { ...raw, transportError: raw.error }
  let json
  try { json = JSON.parse(raw.text) } catch { json = null }
  return { ...raw, json }
}

async function callEvalLlm(system, user, id, explicitModel) {
  const payload = { id, system, user }
  if (explicitModel) payload.model = explicitModel
  const r = await pageJson('/auraf-eval-llm', payload)
  if (!r.json) throw new Error(`eval helper returned HTTP ${r.http}: ${(r.text ?? '').slice(0, 200)}`)
  if (!r.json.ok) throw new Error(r.json.error || 'eval helper error')
  return r.json
}

// Verify that the Host default actually is the generation model this run names.
const probe = await callEvalLlm('You are a concise assistant.', 'Return exactly MODEL_PROBE_OK', 'generation-model-probe')
if (probe.model !== model) throw new Error(`Host default is ${probe.model}, expected ${model}`)
if (probe.reasoningEffort !== 'max') throw new Error(`Host reasoning effort is ${probe.reasoningEffort}, expected max`)
console.log(JSON.stringify({ probe: { model: probe.model, reasoningEffort: probe.reasoningEffort, elapsedMs: probe.elapsedMs }, outFile, selected: selected.length }))

function filled(template, draft, reframed) {
  let value = template
  value = value.split('⟦DRAFT_JSON_VALUE⟧').join(draft)
  if (reframed !== undefined) value = value.split('⟦REFRAMED_TEXT⟧').join(reframed)
  return value
}

function markedValue(raw, open, close) {
  if (typeof raw !== 'string') throw new Error('模型没有返回文本')
  const openCount = raw.split(open).length - 1
  const closeCount = raw.split(close).length - 1
  if (openCount !== 1 || closeCount !== 1) throw new Error(`模型输出标记不是恰好一对（open=${openCount}, close=${closeCount}）`)
  const start = raw.indexOf(open)
  const end = raw.indexOf(close, start + open.length)
  if (end < start + open.length) throw new Error('模型输出标记顺序错误')
  const value = raw.slice(start + open.length, end).trim()
  if (!value) throw new Error('模型返回的最终稿为空')
  const strictOutside = raw.slice(0, start).trim() === '' && raw.slice(end + close.length).trim() === ''
  return { value, strictOutside }
}

function parseCandidate(body) {
  const events = []
  for (const line of String(body).split(/\r?\n/)) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { return { events, error: '候选 NDJSON 包含无法解析的行', text: null } }
    events.push(event)
  }
  const phases = events.filter((e) => e?.type === 'phase').map((e) => e.phase)
  const results = events.filter((e) => e?.type === 'result')
  const errors = events.filter((e) => e?.type === 'error')
  if (errors.length) return { events, phases, error: errors.map((e) => e.message).join('; '), text: null }
  if (results.length !== 1) return { events, phases, error: `result 事件数量为 ${results.length}`, text: null }
  if (!phases.includes('reframe') || !phases.includes('sharpen')) return { events, phases, error: `缺阶段事件: ${JSON.stringify(phases)}`, text: null }
  if (phases.indexOf('reframe') > phases.indexOf('sharpen')) return { events, phases, error: '阶段顺序错误', text: null }
  const text = results[0].text
  if (typeof text !== 'string' || !text.trim()) return { events, phases, error: 'result 文本为空', text: null }
  return { events, phases, text, error: null }
}

async function runCandidate(c, trialId) {
  const t0 = Date.now()
  const r = await pageJson('/auraf-terminologize', { text: c.draft })
  const elapsedMs = Date.now() - t0
  if (r.transportError) return { delivery: 'failure', elapsedMs, error: r.transportError, phases: [], events: [], protocolCompliant: false }
  if (r.http !== 200) return { delivery: 'failure', elapsedMs, error: `HTTP ${r.http}`, phases: [], events: [], rawResponse: r.text, protocolCompliant: false }
  const parsed = parseCandidate(r.text)
  if (parsed.error) return { delivery: 'failure', elapsedMs, error: parsed.error, phases: parsed.phases ?? [], events: parsed.events ?? [], rawResponse: r.text, protocolCompliant: false }
  return { delivery: 'ok', elapsedMs, error: null, phases: parsed.phases, events: parsed.events, finalText: parsed.text, protocolCompliant: true }
}

async function runBaseline(c, trialId) {
  const t0 = Date.now()
  const reframeUser = filled(baseline.reframe.userTemplate, c.draft)
  let reframeResponse
  try {
    reframeResponse = await callEvalLlm(baseline.reframe.system, reframeUser, `${trialId}|reframe`)
  } catch (e) {
    return { delivery: 'failure', elapsedMs: Date.now() - t0, error: `reframe call: ${e.message}`, stage: 'reframe' }
  }
  let reframe
  try {
    const extracted = markedValue(reframeResponse.text, baseline.markers.reframeOpen, baseline.markers.reframeClose)
    reframe = extracted.value
    var reframeStrict = extracted.strictOutside
  } catch (e) {
    return { delivery: 'failure', elapsedMs: Date.now() - t0, error: `reframe parse: ${e.message}`, stage: 'reframe', stage1Raw: reframeResponse.text, protocolCompliant: false }
  }
  const sharpenUser = filled(baseline.sharpen.userTemplate, c.draft, reframe)
  let sharpenResponse
  try {
    sharpenResponse = await callEvalLlm(baseline.sharpen.system, sharpenUser, `${trialId}|sharpen`)
  } catch (e) {
    return { delivery: 'failure', elapsedMs: Date.now() - t0, error: `sharpen call: ${e.message}`, stage: 'sharpen', stage1Text: reframe, stage1StrictOutside: reframeStrict, protocolCompliant: false }
  }
  try {
    const extracted = markedValue(sharpenResponse.text, baseline.markers.sharpenOpen, baseline.markers.sharpenClose)
    return {
      delivery: 'ok', elapsedMs: Date.now() - t0, error: null,
      finalText: extracted.value, stage1Text: reframe,
      stage1StrictOutside: reframeStrict, stage2StrictOutside: extracted.strictOutside,
      protocolCompliant: reframeStrict && extracted.strictOutside,
      stage2Raw: sharpenResponse.text,
    }
  } catch (e) {
    return { delivery: 'failure', elapsedMs: Date.now() - t0, error: `sharpen parse: ${e.message}`, stage: 'sharpen', stage1Text: reframe, stage1StrictOutside: reframeStrict, stage2Raw: sharpenResponse?.text, protocolCompliant: false }
  }
}

function contentChecks(c, text) {
  if (typeof text !== 'string') return { literalExact: (c.literalExact ?? []).map((s) => ({ s, hit: false })), literalRecall: 0, forbiddenHits: [], protocolLeak: false }
  const literalExact = (c.literalExact ?? []).map((s) => ({ s, hit: text.includes(s) }))
  return {
    literalExact,
    literalRecall: literalExact.length ? literalExact.filter((x) => x.hit).length / literalExact.length : null,
    forbiddenHits: (c.forbiddenExact ?? []).filter((s) => text.includes(s)),
    protocolLeak: /<<<AURAF_|AURAF_TERMINOLOGIZE|(?:^|[^a-z])(?:reframe|sharpen)\s*(?:阶段|stage)|(?:阶段|stage)\s*[：:]?\s*(?:reframe|sharpen)/i.test(text),
  }
}

function readDone() {
  const done = new Set()
  if (existsSync(outFile)) {
    for (const line of readFileSync(outFile, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try { const row = JSON.parse(line); if (row.trialId) done.add(row.trialId) } catch { /* incomplete tail from an interrupted write is retried, not silently scored */ }
    }
  }
  return done
}

const done = readDone()
let next = 0
let completed = 0
const startedAt = new Date().toISOString()

function isInfrastructureFailure(result) {
  if (result.delivery === 'ok') return false
  const message = String(result.error ?? '')
  return /DeepSeek Messages transport failed|stream idle timeout|rate.?limit|too many requests|(?:HTTP|status)[^0-9]{0,8}(?:429|5\d\d)|econn(?:reset|refused|aborted)|etimedout|fetch failed|failed to fetch|socket hang up/i.test(message)
}

async function oneTrial(c, system) {
  const trialId = `${c.id}|${model}|r${repeat}|${system}`
  const base = { schema: 1, trialId, caseId: c.id, split: c.split, kind: c.kind, language: c.language, generationModel: model, repetition: repeat, system }
  const infraAttempts = []
  let result
  let totalElapsedMs = 0
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    result = system === 'auraf-builtin' ? await runCandidate(c, trialId) : await runBaseline(c, trialId)
    totalElapsedMs += result.elapsedMs
    infraAttempts.push({
      attempt, delivery: result.delivery, elapsedMs: result.elapsedMs,
      error: result.error ?? null,
      ...(result.rawResponse ? { rawResponse: result.rawResponse } : {}),
    })
    if (!isInfrastructureFailure(result) || attempt === 3) break
    // The preregistration permits up to two retries for transient provider or
    // transport errors, with every attempt retained. Product/protocol failures
    // (bad markers, refusals, empty text, max tokens) are not retried here.
    const backoffMs = 1000 * attempt
    infraAttempts.at(-1).backoffMs = backoffMs
    totalElapsedMs += backoffMs
    await new Promise((resolve) => setTimeout(resolve, backoffMs))
  }
  result = { ...result, elapsedMs: totalElapsedMs }
  const row = { ...base, finishedAt: new Date().toISOString(), ...result, infraAttempts }
  if (row.finalText) Object.assign(row, contentChecks(c, row.finalText))
  appendFileSync(outFile, JSON.stringify(row) + '\n')
  completed += 1
  console.log(JSON.stringify({ progress: completed, trialId, delivery: row.delivery, attempts: infraAttempts.length, elapsedMs: row.elapsedMs, error: row.error ?? null, finalChars: row.finalText?.length ?? null }))
}

async function worker() {
  while (true) {
    const i = next++
    if (i >= selected.length) return
    const c = selected[i]
    const systems = ['auraf-builtin', 'pstack-0.6.0'].filter((system) => !done.has(`${c.id}|${model}|r${repeat}|${system}`))
    await Promise.all(systems.map((system) => oneTrial(c, system)))
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()))

const finishedAt = new Date().toISOString()
writeFileSync(join(targetDir, `generation-${model}-${splitArg}${onlyCase ? `-${onlyCase}` : ''}-r${repeat}.done.json`), JSON.stringify({
  schema: 1, startedAt, finishedAt, model, split: splitArg, repeat, concurrency,
  requestedCases: selected.map((c) => c.id), outFile, rows: readDone().size,
}, null, 2) + '\n')
cdp.close()
console.log(JSON.stringify({ done: true, outFile, completedThisProcess: completed, rowsInFile: readDone().size }))
