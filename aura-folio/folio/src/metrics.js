/**
 * Read-only projections over Folio's copies of official DSH session events.
 *
 * Token/cache/first-token/speed definitions follow the installed official
 * rc4 packages: dsh-llm TokenUsage, dsh-llm assistantStreamFirstTokenTime,
 * and the experimental client stats fold/usage/aggregate projections.
 * Compaction transactions follow dsh-compaction's start/summary/end log-only
 * events. Nothing here mutates an official session or recreates agent state.
 */

const TOKEN_FIELDS = [
  'inputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'outputTokens', 'reasoningTokens', 'totalTokens',
]

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
const tokenCount = value => isFiniteNumber(value) && value >= 0 ? value : null
const objectValue = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Official TokenUsage semantics: inputTokens already excludes cache reads/writes. */
function projectUsage(events) {
  const totals = Object.fromEntries(TOKEN_FIELDS.map(field => [field, null]))
  const fieldReports = Object.fromEntries(TOKEN_FIELDS.map(field => [field, 0]))
  let assistantMessages = 0
  let usageReports = 0
  let cacheReadCalls = 0
  let cacheSampledCalls = 0
  let cacheReadSum = 0
  let cachePromptSum = 0

  for (const event of events) {
    if (event.type !== 'assistant/message' || !objectValue(event.data)) continue
    assistantMessages += 1
    const usage = event.data.usage
    if (!objectValue(usage)) continue
    usageReports += 1
    for (const field of TOKEN_FIELDS) {
      const value = tokenCount(usage[field])
      if (value === null) continue
      fieldReports[field] += 1
      totals[field] = (totals[field] ?? 0) + value
    }

    // stats-usage.ts: cacheReadTokens is unavailable unless the provider reported it.
    // Do not turn that absence into a zero-hit cache observation.
    const cacheRead = tokenCount(usage.cacheReadTokens)
    if (cacheRead === null) continue
    cacheReadCalls += 1
    const parts = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens'].map(field => tokenCount(usage[field]))
    const context = parts.some(value => value !== null) ? parts.reduce((sum, value) => sum + (value ?? 0), 0) : null
    if (context === null) continue
    cacheSampledCalls += 1
    cacheReadSum += cacheRead
    cachePromptSum += context
  }

  return {
    assistantMessages,
    usageReports,
    totals,
    fieldReports,
    cache: {
      hitRate: cacheSampledCalls > 0 && cachePromptSum > 0 ? Math.min(1, cacheReadSum / cachePromptSum) : null,
      readTokens: cacheSampledCalls > 0 ? cacheReadSum : null,
      promptTokens: cacheSampledCalls > 0 ? cachePromptSum : null,
      sampledCalls: cacheSampledCalls,
      cacheReadReportedCalls: cacheReadCalls,
      totalResponses: assistantMessages,
    },
  }
}

// Official isTokenDelta in stats-fold.ts. Reasoning and tool-call first deltas count too.
function isTokenDelta(chunk) {
  if (!objectValue(chunk)) return false
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
    return typeof chunk.text === 'string' && chunk.text !== ''
  }
  if (chunk.type === 'tool-call-delta') {
    return (typeof chunk.argumentsDelta === 'string' && chunk.argumentsDelta !== '') || chunk.name !== undefined
  }
  return false
}

/**
 * Equivalent of official assistantStreamFirstTokenTime over already received
 * stream records (raw chunks and the three packed delta record forms).
 */
export function firstTokenTimeFromStream(stream) {
  if (!Array.isArray(stream)) return null
  for (const record of stream) {
    if (!objectValue(record)) continue
    if (record.type === 'chunk') {
      if (isTokenDelta(record.chunk) && isFiniteNumber(record.time)) return record.time
      continue
    }
    if (!isFiniteNumber(record.time0)) continue
    let time = record.time0
    if (record.type === 'tool-call-chunks') {
      if (!Array.isArray(record.args) || !Array.isArray(record.dt)) continue
      if (record.name !== undefined) return time
      for (let index = 0; index < record.args.length; index += 1) {
        if (index > 0) {
          if (!isFiniteNumber(record.dt[index - 1])) break
          time += record.dt[index - 1]
        }
        if (typeof record.args[index] === 'string' && record.args[index] !== '') return time
      }
      continue
    }
    if (record.type === 'text-chunks' || record.type === 'reasoning-chunks') {
      if (!Array.isArray(record.texts) || !Array.isArray(record.dt)) continue
      for (let index = 0; index < record.texts.length; index += 1) {
        if (index > 0) {
          if (!isFiniteNumber(record.dt[index - 1])) break
          time += record.dt[index - 1]
        }
        if (typeof record.texts[index] === 'string' && record.texts[index] !== '') return time
      }
    }
  }
  return null
}

function stepKey(turn, step) {
  return isFiniteNumber(turn) && isFiniteNumber(step) ? `${turn}:${step}` : null
}

/**
 * Per-response timing. TTFT is step/start -> first generated token delta.
 * Decode is first generated token delta -> assistant/message event time.
 * Session output speed is total timed output / total decode seconds, not a mean of rates.
 */
function projectPerformance(events) {
  const starts = new Map()
  const calls = []
  let ttftSumMs = 0
  let ttftMeasuredCalls = 0
  let speedMeasuredCalls = 0
  let decodeSumMs = 0
  let timedOutputTokens = 0

  for (const event of events) {
    if (event.type === 'step/start' && objectValue(event.data) && isFiniteNumber(event.time)) {
      const key = stepKey(event.data.turn, event.data.step)
      if (key !== null) starts.set(key, event.time)
      continue
    }
    if (event.type !== 'assistant/message' || !objectValue(event.data)) continue
    const { turn = null, step = null, stream = null, usage = null } = event.data
    const key = stepKey(turn, step)
    const startTime = key !== null && starts.has(key) ? starts.get(key) : null
    const firstTokenTime = firstTokenTimeFromStream(stream)
    const messageTime = isFiniteNumber(event.time) ? event.time : null
    const ttftMs = startTime !== null && firstTokenTime !== null ? Math.max(0, firstTokenTime - startTime) : null
    const decodeMs = firstTokenTime !== null && messageTime !== null ? Math.max(0, messageTime - firstTokenTime) : null
    const outputTokens = objectValue(usage) ? tokenCount(usage.outputTokens) : null
    const tps = decodeMs !== null && decodeMs > 0 && outputTokens !== null && outputTokens > 0
      ? outputTokens / (decodeMs / 1000)
      : null
    if (ttftMs !== null) {
      ttftSumMs += ttftMs
      ttftMeasuredCalls += 1
    }
    if (tps !== null) {
      speedMeasuredCalls += 1
      decodeSumMs += decodeMs
      timedOutputTokens += outputTokens
    }
    calls.push({
      seq: event.seq,
      turn, step,
      startTime, firstTokenTime, messageTime,
      ttftMs, decodeMs, outputTokens, tps,
    })
  }

  return {
    responses: calls.length,
    ttft: { sumMs: ttftMeasuredCalls > 0 ? ttftSumMs : null, measuredCalls: ttftMeasuredCalls, missingCalls: calls.length - ttftMeasuredCalls },
    outputSpeed: {
      tps: speedMeasuredCalls > 0 ? timedOutputTokens / (decodeSumMs / 1000) : null,
      measuredCalls: speedMeasuredCalls,
      missingCalls: calls.length - speedMeasuredCalls,
      generationMs: speedMeasuredCalls > 0 ? decodeSumMs : null,
      outputTokens: speedMeasuredCalls > 0 ? timedOutputTokens : null,
    },
    calls,
  }
}

/**
 * One compaction attempt is identified by its official compactionId.
 * A successful summary requires start + summary + end with no error.
 * Missing end is unclosed, not proof of a currently running transaction.
 * compaction/prune is model-free tool-result pruning and is counted separately.
 */
function projectCompaction(events) {
  const transactions = new Map()
  let anomalies = 0
  let modelFreePrunes = 0
  let malformedEvents = 0

  const transaction = (id, seq) => {
    if (!transactions.has(id)) {
      transactions.set(id, { compactionId: id, start: null, summary: null, end: null, firstSeq: seq })
    }
    return transactions.get(id)
  }
  for (const event of events) {
    if (event.type === 'compaction/prune') {
      modelFreePrunes += 1
      continue
    }
    if (!['compaction/start', 'compaction/summary', 'compaction/end'].includes(event.type)) continue
    const data = objectValue(event.data) ? event.data : {}
    if (typeof data.compactionId !== 'string' || data.compactionId.length === 0) {
      malformedEvents += 1
      continue
    }
    const item = transaction(data.compactionId, event.seq)
    if (event.type === 'compaction/start') {
      if (item.start !== null) anomalies += 1
      else item.start = { seq: event.seq, turn: isFiniteNumber(data.turn) ? data.turn : null }
    } else if (event.type === 'compaction/summary') {
      if (item.summary !== null) anomalies += 1
      else item.summary = { seq: event.seq }
    } else if (item.end !== null) {
      anomalies += 1
    } else {
      const error = data.error === undefined || data.error === null ? null : String(data.error)
      item.end = { seq: event.seq, error }
    }
  }

  const items = [...transactions.values()]
    .sort((a, b) => a.firstSeq - b.firstSeq)
    .map((item) => {
      let status
      if (item.start === null) status = 'unmatched'
      else if (item.end === null) status = 'unclosed'
      else if (item.end.error !== null) status = 'failed'
      else if (item.summary === null) status = 'closed_without_summary'
      else status = 'completed'
      return {
        compactionId: item.compactionId,
        status,
        turn: item.start?.turn ?? null,
        startSeq: item.start?.seq ?? null,
        summarySeq: item.summary?.seq ?? null,
        endSeq: item.end?.seq ?? null,
        error: item.end?.error ?? null,
      }
    })
  const count = status => items.filter(item => item.status === status).length
  return {
    started: items.filter(item => item.startSeq !== null).length,
    completed: count('completed'),
    failed: count('failed'),
    unclosed: count('unclosed'),
    closedWithoutSummary: count('closed_without_summary'),
    unmatched: count('unmatched'),
    anomalies,
    malformedEvents,
    modelFreePrunes,
    items,
  }
}

export function projectSessionStats(sessionId, inputEvents) {
  const events = [...inputEvents].sort((a, b) => a.seq - b.seq)
  const lastSeq = events.at(-1)?.seq ?? null
  const present = new Set(events.map(event => event.seq))
  let missingInPrefix = 0
  if (lastSeq !== null) {
    for (let seq = 0; seq <= lastSeq; seq += 1) if (!present.has(seq)) missingInPrefix += 1
  }
  return {
    sessionId,
    throughSeq: lastSeq,
    coverage: events.length === 0 ? 'no-receipts' : missingInPrefix === 0 ? 'continuous-prefix' : 'incomplete',
    missingInPrefix,
    usage: projectUsage(events),
    performance: projectPerformance(events),
    compaction: projectCompaction(events),
  }
}
