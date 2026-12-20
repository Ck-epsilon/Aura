import { isDeepStrictEqual } from 'node:util'

import { fail, requireText } from './errors.js'
import { DSH_PORT_PROTOCOL } from './kernel.js'

/**
 * A deliberately small, replay-only translation slice. It reads the persisted
 * rc4 session schema captured by the probe runner; it is not a live Host
 * subscription, a dispatcher, or a production NativeDshAdapter.
 */
export const RC4_REPLAY_ADAPTER = 'rc4-persisted-replay/0'
export const RC4_PERSISTED_SESSION_VERSION = 4

const MAX_EVENTS = 100_000
const MAX_BINDINGS = 64

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_INPUT', `${field} must be an object`)
  }
  return value
}

function optionalString(value, max = 300) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null
}

function sourceMatches(actual, expected) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  return Object.keys(expected).every(
    key => Object.hasOwn(actual, key) && isDeepStrictEqual(actual[key], expected[key]),
  )
}

function normalizeBindings(bindings) {
  if (!Array.isArray(bindings)) fail('INVALID_INPUT', 'bindings must be an array')
  if (bindings.length > MAX_BINDINGS) fail('INVALID_INPUT', `bindings is longer than ${MAX_BINDINGS} entries`)
  const byMessage = new Map()
  const intents = new Set()
  for (const [index, candidate] of bindings.entries()) {
    const binding = object(candidate, `bindings[${index}]`)
    const intentId = requireText(binding.intentId, `bindings[${index}].intentId`, 200)
    const messageId = requireText(binding.messageId, `bindings[${index}].messageId`, 200)
    const source = object(binding.source, `bindings[${index}].source`)
    const kind = requireText(source.kind, `bindings[${index}].source.kind`, 100)
    if (kind === 'user') {
      fail(
        'RC4_NONHUMAN_SOURCE_REQUIRED',
        'An rc4 dispatch binding cannot use the CLI user source; automatic work needs a native non-user source',
      )
    }
    if (byMessage.has(messageId) || intents.has(intentId)) {
      fail('RC4_DUPLICATE_BINDING', 'Each intent and dispatch message may have only one rc4 binding')
    }
    intents.add(intentId)
    byMessage.set(messageId, { intentId, messageId, source: { ...source } })
  }
  return byMessage
}

function incomplete(diagnostic) {
  return {
    adapter: RC4_REPLAY_ADAPTER,
    protocol: DSH_PORT_PROTOCOL,
    sessionId: diagnostic.sessionId,
    source: diagnostic.source,
    events: [],
    observations: { runs: [] },
    withheld: [],
    diagnostics: [diagnostic],
  }
}

/**
 * Translate one complete persisted rc4 v4 event stream. Only a turn start plus
 * the exact, source-matched native dispatch message can produce a canonical
 * execution.claimed event. Token counts and tool/turn flags are observations,
 * never invented money or a passed check.
 */
export function translateRc4Persisted(recording, options = {}) {
  const input = object(recording, 'recording')
  const meta = object(input.meta, 'recording.meta')
  if (meta.type !== 'session' || meta.version !== RC4_PERSISTED_SESSION_VERSION) {
    fail(
      'RC4_UNRECOGNIZED_SESSION',
      `Expected a persisted rc4 session schema version ${RC4_PERSISTED_SESSION_VERSION}`,
      { type: meta.type ?? null, version: meta.version ?? null },
    )
  }
  const sessionId = requireText(meta.id, 'recording.meta.id', 300)
  const installationId = requireText(options.installationId, 'installationId', 200)
  const bindings = normalizeBindings(options.bindings ?? [])
  const rawEvents = input.events
  if (!Array.isArray(rawEvents)) fail('INVALID_INPUT', 'recording.events must be an array')
  if (rawEvents.length > MAX_EVENTS) fail('INVALID_INPUT', `recording.events is longer than ${MAX_EVENTS} entries`)

  const source = { kind: 'native', installationId }
  const seenSequences = new Set()
  const events = rawEvents.map((candidate, index) => {
    const event = object(candidate, `recording.events[${index}]`)
    requireText(event.type, `recording.events[${index}].type`, 160)
    if (!Number.isSafeInteger(event.seq) || event.seq < 0) {
      fail('RC4_INVALID_RECORD', 'A persisted rc4 event must have a non-negative integer seq')
    }
    if (seenSequences.has(event.seq)) {
      return { invalid: 'duplicate_sequence', seq: event.seq }
    }
    seenSequences.add(event.seq)
    return event
  })
  if (events.some(event => event.invalid)) {
    return incomplete({
      code: 'RC4_INCOMPLETE_EVENT_STREAM',
      reason: 'duplicate_sequence',
      sessionId,
      source,
    })
  }
  events.sort((left, right) => left.seq - right.seq)
  if (events.length === 0 || events.some((event, index) => event.seq !== index)) {
    const expected = events.length === 0 ? 0 : events.at(-1).seq + 1
    return incomplete({
      code: 'RC4_INCOMPLETE_EVENT_STREAM',
      reason: 'missing_sequence',
      sessionId,
      source,
      observed: events.length,
      expectedThroughSeq: expected,
      missingCount: expected - events.length,
    })
  }

  const turns = []
  let current = null
  for (const event of events) {
    if (event.type === 'turn/start') {
      const data = object(event.data, `event[${event.seq}].data`)
      if (!Number.isSafeInteger(data.turn) || data.turn < 1) {
        fail('RC4_INVALID_TURN_SEQUENCE', 'turn/start must carry a positive integer turn')
      }
      // A missing earlier turn/end leaves that earlier turn visibly open. The
      // next turn/start is still a trustworthy boundary for the new turn.
      current = {
        turn: data.turn,
        startSeq: event.seq,
        events: [],
        end: null,
      }
      turns.push(current)
      current.events.push(event)
      continue
    }
    if (event.type === 'turn/end') {
      const data = object(event.data, `event[${event.seq}].data`)
      if (!current || data.turn !== current.turn) {
        fail('RC4_INVALID_TURN_SEQUENCE', 'turn/end does not match the currently open rc4 turn')
      }
      current.events.push(event)
      current.end = {
        seq: event.seq,
        reasonKind: optionalString(data.reason?.kind, 100),
      }
      current = null
      continue
    }
    if (current) current.events.push(event)
  }

  const result = {
    adapter: RC4_REPLAY_ADAPTER,
    protocol: DSH_PORT_PROTOCOL,
    sessionId,
    source,
    events: [],
    observations: { runs: [] },
    withheld: [],
    diagnostics: [],
  }
  const matchedMessageIds = new Set()
  const reportedMismatches = new Set()

  for (const turn of turns) {
    const candidates = []
    for (const event of turn.events) {
      if (event.type !== 'user/message') continue
      const data = object(event.data, `event[${event.seq}].data`)
      const binding = typeof data.id === 'string' ? bindings.get(data.id) : undefined
      if (!binding) continue
      if (matchedMessageIds.has(binding.messageId)) {
        fail('RC4_DUPLICATE_DISPATCH_MESSAGE', 'The bound dispatch message appears more than once in the persisted stream')
      }
      const isUserMessage = data.role === 'user' && Array.isArray(data.content)
      if (!isUserMessage) {
        reportedMismatches.add(binding.messageId)
        result.diagnostics.push({
          code: 'RC4_DISPATCH_NOT_USER_MESSAGE',
          intentId: binding.intentId,
          messageId: binding.messageId,
          seq: event.seq,
        })
        continue
      }
      if (!sourceMatches(data.source, binding.source)) {
        reportedMismatches.add(binding.messageId)
        result.diagnostics.push({
          code: 'RC4_DISPATCH_SOURCE_MISMATCH',
          intentId: binding.intentId,
          messageId: binding.messageId,
          seq: event.seq,
          actualKind: optionalString(data.source?.kind, 100),
        })
        continue
      }
      matchedMessageIds.add(binding.messageId)
      candidates.push({ binding, message: event })
    }

    if (candidates.length === 0) continue
    if (candidates.length > 1) {
      result.diagnostics.push({
        code: 'RC4_AMBIGUOUS_TURN_BINDING',
        turn: turn.turn,
        intentIds: candidates.map(candidate => candidate.binding.intentId),
        messageIds: candidates.map(candidate => candidate.message.data.id),
      })
      continue
    }

    const { binding, message } = candidates[0]
    const messageTime = new Date(message.time)
    if (!Number.isFinite(message.time) || Number.isNaN(messageTime.getTime())) {
      fail('RC4_INVALID_RECORD', 'The matched dispatch message has no valid persisted timestamp')
    }
    const runId = `rc4:${sessionId}:turn:${turn.turn}`
    const eventId = `rc4:claimed:${sessionId}:turn-${turn.turn}:${binding.messageId}`
    if (eventId.length > 300) fail('RC4_INVALID_RECORD', 'The translated provider event id would exceed 300 characters')
    result.events.push({
      protocol: DSH_PORT_PROTOCOL,
      id: eventId,
      type: 'execution.claimed',
      intentId: binding.intentId,
      source,
      at: messageTime.toISOString(),
      // receiptId is absent: the native message id is a dispatch handle, not a
      // provider-issued acknowledgement. It is still part of the stable event id.
      data: { runId },
    })

    const toolCalls = []
    const nameByCall = new Map()
    for (const event of turn.events.filter(entry => entry.type === 'tool/call')) {
      const data = object(event.data, `event[${event.seq}].data`)
      const callId = optionalString(data.callId, 300)
      const name = optionalString(data.name, 100)
      toolCalls.push({ seq: event.seq, callId, name })
      if (callId !== null) nameByCall.set(callId, name)
    }
    const toolResults = []
    for (const event of turn.events.filter(entry => entry.type === 'tool/result')) {
      const data = object(event.data, `event[${event.seq}].data`)
      const callId = optionalString(data.message?.toolCallId ?? data.toolCallId, 300)
      toolResults.push({
        seq: event.seq,
        callId,
        name: callId === null ? null : nameByCall.get(callId) ?? null,
        // These are the raw flags only. In particular, isError:false and an
        // outer completed status do not establish that a command succeeded.
        messageIsError: typeof data.message?.isError === 'boolean' ? data.message.isError : null,
        errorCode: optionalString(data.error?.code, 120),
      })
    }

    let assistantMessages = 0
    let messagesWithUsage = 0
    let inputTokens = 0
    let outputTokens = 0
    for (const event of turn.events.filter(entry => entry.type === 'assistant/message')) {
      assistantMessages += 1
      const usage = event.data?.usage
      if (
        usage &&
        typeof usage === 'object' &&
        Number.isSafeInteger(usage.inputTokens) &&
        usage.inputTokens >= 0 &&
        Number.isSafeInteger(usage.outputTokens) &&
        usage.outputTokens >= 0
      ) {
        messagesWithUsage += 1
        inputTokens += usage.inputTokens
        outputTokens += usage.outputTokens
      }
    }

    result.observations.runs.push({
      intentId: binding.intentId,
      runId,
      turn: turn.turn,
      turnStartSeq: turn.startSeq,
      dispatchSeq: message.seq,
      turnEnded: turn.end !== null,
      turnEndReason: turn.end?.reasonKind ?? null,
      toolCalls,
      toolResults,
      tokenUsage: {
        assistantMessages,
        messagesWithUsage,
        inputTokens: messagesWithUsage > 0 ? inputTokens : null,
        outputTokens: messagesWithUsage > 0 ? outputTokens : null,
      },
    })
    result.withheld.push({
      intentId: binding.intentId,
      runId,
      type: 'execution.result',
      reason: 'CHECKER_REQUIRED',
    })
    if (messagesWithUsage > 0) {
      result.withheld.push({
        intentId: binding.intentId,
        runId,
        type: 'execution.usage',
        reason: 'NO_MONEY_TARIFF',
      })
    }
  }

  for (const binding of bindings.values()) {
    if (matchedMessageIds.has(binding.messageId) || reportedMismatches.has(binding.messageId)) continue
    result.diagnostics.push({
      code: 'RC4_DISPATCH_NOT_OBSERVED',
      intentId: binding.intentId,
      messageId: binding.messageId,
    })
  }
  return result
}
