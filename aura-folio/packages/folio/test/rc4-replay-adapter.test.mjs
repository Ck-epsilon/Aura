import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { DSH_PORT_PROTOCOL } from '../src/kernel.js'
import {
  RC4_PERSISTED_SESSION_VERSION,
  RC4_REPLAY_ADAPTER,
  translateRc4Persisted,
} from '../src/rc4-replay-adapter.js'

function fixture(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/rc4/${name}`, import.meta.url), 'utf8'))
}

const native = fixture('native-nonhuman.v4.excerpt.json')
const writeDenied = fixture('write-denied.v4.excerpt.json')
const pwshExitOne = fixture('pwsh-exit1-flag-false.v4.excerpt.json')

function dispatchOf(recording) {
  return recording.events.find(
    event =>
      event.type === 'user/message' &&
      event.data?.role === 'user' &&
      Array.isArray(event.data.content) &&
      event.data.source?.kind === 'folio-probe',
  ).data
}

function bindingFor(recording, intentId = 'intent-native-1') {
  const message = dispatchOf(recording)
  return { intentId, messageId: message.id, source: message.source }
}

function translate(recording, bindings = [bindingFor(recording)], installationId = 'fixture-installation') {
  return translateRc4Persisted(recording, { installationId, bindings })
}

test('a real rc4-shaped persisted record yields one canonical claim and no rc4 event leaks', () => {
  const result = translate(native)
  assert.equal(result.adapter, RC4_REPLAY_ADAPTER)
  assert.equal(result.protocol, DSH_PORT_PROTOCOL)
  assert.equal(result.sessionId, native.meta.id)
  assert.deepEqual(result.source, { kind: 'native', installationId: 'fixture-installation' })
  assert.equal(result.events.length, 1)
  const [event] = result.events
  assert.deepEqual(Object.keys(event).sort(), ['at', 'data', 'id', 'intentId', 'protocol', 'source', 'type'])
  assert.equal(event.type, 'execution.claimed')
  assert.equal(event.protocol, DSH_PORT_PROTOCOL)
  assert.equal(event.intentId, 'intent-native-1')
  assert.deepEqual(event.source, result.source)
  assert.equal(event.data.runId, `rc4:${native.meta.id}:turn:1`)
  assert.equal(event.data.receiptId, undefined)
  assert.equal(event.at, new Date(dispatchOf(native) && native.events.find(item => item.seq === 8).time).toISOString())
  assert.deepEqual(result.diagnostics, [])

  assert.equal(result.observations.runs.length, 1)
  const [run] = result.observations.runs
  assert.equal(run.turn, 1)
  assert.equal(run.turnStartSeq, 4)
  assert.equal(run.dispatchSeq, 8)
  assert.equal(run.turnEnded, true)
  assert.equal(run.turnEndReason, 'completed')
  assert.deepEqual(run.tokenUsage, {
    assistantMessages: 1,
    messagesWithUsage: 1,
    inputTokens: 11,
    outputTokens: 5,
  })
  assert.deepEqual(
    result.withheld.map(({ type, reason }) => [type, reason]),
    [
      ['execution.result', 'CHECKER_REQUIRED'],
      ['execution.usage', 'NO_MONEY_TARIFF'],
    ],
  )
})

test('replaying the same persisted events, even reversed on input, has stable canonical ids', () => {
  const options = { installationId: 'fixture-installation', bindings: [bindingFor(native, 'intent-stable')] }
  const first = translateRc4Persisted(native, options)
  const reversed = translateRc4Persisted({ ...native, events: [...native.events].reverse() }, options)
  assert.deepEqual(reversed, first)
  assert.equal(reversed.events[0].id, first.events[0].id)
})

test('no binding means no claim, even when a drive-by probe message exists in the raw session', () => {
  const result = translate(native, [])
  assert.deepEqual(result.events, [])
  assert.deepEqual(result.observations.runs, [])
  assert.deepEqual(result.withheld, [])
  assert.deepEqual(result.diagnostics, [])
})

test('an automatic dispatch binding cannot opt into the CLI user source', () => {
  assert.throws(
    () =>
      translateRc4Persisted(native, {
        installationId: 'fixture-installation',
        bindings: [{ intentId: 'intent-user', messageId: 'message-id', source: { kind: 'user' } }],
      }),
    error => error.code === 'RC4_NONHUMAN_SOURCE_REQUIRED',
  )
})

test('message id alone is not enough: a missing source claim or wider package grant fails closed', () => {
  for (const alter of [
    raw => {
      raw.events.find(event => event.type === 'user/message' && event.data?.id === dispatchOf(raw).id).data.source.kind = 'user'
    },
    raw => {
      raw.events.find(event => event.type === 'user/message' && event.data?.id === dispatchOf(raw).id).data.source.workPackageId = 'another-package'
    },
  ]) {
    const altered = structuredClone(native)
    alter(altered)
    const result = translateRc4Persisted(altered, {
      installationId: 'fixture-installation',
      bindings: [bindingFor(native)],
    })
    assert.deepEqual(result.events, [])
    assert.deepEqual(result.observations.runs, [])
    assert.deepEqual(result.withheld, [])
    assert.equal(result.diagnostics.length, 1)
    assert.equal(result.diagnostics[0].code, 'RC4_DISPATCH_SOURCE_MISMATCH')
    assert.equal(result.diagnostics[0].messageId, dispatchOf(native).id)
  }
})

test('a turn start plus the exact dispatch is required; a bare message id does not claim', () => {
  const altered = structuredClone(native)
  altered.events.find(event => event.type === 'turn/start' && event.seq === 4).type = 'fixture/no-turn-start'
  altered.events.find(event => event.type === 'turn/end' && event.seq === 16).type = 'fixture/no-turn-end'
  const result = translate(altered)
  assert.deepEqual(result.events, [])
  assert.deepEqual(result.withheld, [])
  assert.deepEqual(result.diagnostics.map(item => item.code), ['RC4_DISPATCH_NOT_OBSERVED'])
})

test('an ambiguous turn with two matched dispatches claims neither intent', () => {
  const altered = structuredClone(native)
  altered.events.find(event => event.seq === 9).type = 'user/message'
  altered.events.find(event => event.seq === 9).data = {
    id: 'second-dispatch',
    role: 'user',
    source: dispatchOf(native).source,
    content: [{ type: 'text', text: 'second dispatch in one native turn' }],
  }
  const second = { ...bindingFor(altered, 'intent-native-2'), messageId: 'second-dispatch' }
  const result = translate(altered, [bindingFor(altered), second])
  assert.deepEqual(result.events, [])
  assert.deepEqual(result.observations.runs, [])
  assert.deepEqual(result.withheld, [])
  assert.equal(result.diagnostics.length, 1)
  assert.equal(result.diagnostics[0].code, 'RC4_AMBIGUOUS_TURN_BINDING')
  assert.deepEqual(result.diagnostics[0].intentIds, ['intent-native-1', 'intent-native-2'])
})

test('gaps or duplicate sequences fail closed instead of guessing a turn or duration', () => {
  const missing = structuredClone(native)
  missing.events.splice(5, 1)
  const missingResult = translate(missing)
  assert.deepEqual(missingResult.events, [])
  assert.equal(missingResult.diagnostics[0].code, 'RC4_INCOMPLETE_EVENT_STREAM')
  assert.equal(missingResult.diagnostics[0].reason, 'missing_sequence')
  assert.equal(missingResult.diagnostics[0].missingCount, 1)

  const duplicate = structuredClone(native)
  duplicate.events.splice(5, 0, structuredClone(duplicate.events[4]))
  const duplicateResult = translate(duplicate)
  assert.deepEqual(duplicateResult.events, [])
  assert.equal(duplicateResult.diagnostics[0].code, 'RC4_INCOMPLETE_EVENT_STREAM')
  assert.equal(duplicateResult.diagnostics[0].reason, 'duplicate_sequence')
})

test('the persisted-schema gate rejects other versions and the headless stdout projection', () => {
  const otherVersion = structuredClone(native)
  otherVersion.meta.version = RC4_PERSISTED_SESSION_VERSION + 1
  assert.throws(
    () => translate(otherVersion),
    error => error.code === 'RC4_UNRECOGNIZED_SESSION',
  )
  assert.throws(
    () => translateRc4Persisted([{ type: 'status', phase: 'turn_end', reason: { kind: 'completed' } }], { installationId: 'fixture' }),
    error => error.code === 'INVALID_INPUT',
  )
})

test('a denied write with turn completed stays a tool observation, not a failed Folio result', () => {
  const result = translate(writeDenied)
  assert.deepEqual(result.events.map(event => event.type), ['execution.claimed'])
  assert.equal(result.events.some(event => event.type === 'execution.result'), false)
  const [run] = result.observations.runs
  assert.equal(run.turnEnded, true)
  assert.equal(run.turnEndReason, 'completed')
  assert.deepEqual(run.toolResults, [
    {
      seq: 19,
      callId: 'folio-probe-write-103151ec-1999-4f72-8263-c64aa5018f4d',
      name: 'write',
      messageIsError: true,
      errorCode: 'FS_SANDBOX_DENIED',
    },
  ])
  assert.equal(run.tokenUsage.inputTokens, 26)
  assert.equal(run.tokenUsage.outputTokens, 8)
  assert.equal(result.withheld.find(item => item.type === 'execution.result').reason, 'CHECKER_REQUIRED')
})

test('a completed shell tool result with exit code 1 and isError:false is still not a passed check', () => {
  const result = translate(pwshExitOne)
  assert.deepEqual(result.events.map(event => event.type), ['execution.claimed'])
  assert.equal(result.events.some(event => event.type === 'execution.result'), false)
  assert.equal(result.events.some(event => event.type === 'execution.usage'), false)
  const [run] = result.observations.runs
  assert.equal(run.turnEnded, true)
  assert.equal(run.turnEndReason, 'completed')
  assert.equal(run.toolResults.length, 1)
  assert.equal(run.toolResults[0].name, 'pwsh')
  assert.equal(run.toolResults[0].messageIsError, false)
  assert.equal(run.toolResults[0].errorCode, null)
  assert.equal(run.tokenUsage.inputTokens, 26)
  assert.equal(run.tokenUsage.outputTokens, 8)
  assert.deepEqual(
    result.withheld.map(({ type, reason }) => [type, reason]),
    [
      ['execution.result', 'CHECKER_REQUIRED'],
      ['execution.usage', 'NO_MONEY_TARIFF'],
    ],
  )
})
