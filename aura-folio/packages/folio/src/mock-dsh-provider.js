import { randomUUID } from 'node:crypto'

import { fail, integerAtLeast, requireText } from './errors.js'
import { DSH_PORT_PROTOCOL, inheritedContextDigest } from './kernel.js'

export class MockAckLost extends Error {
  constructor(intentId, runId) {
    super('The mock accepted the work, but the acknowledgement was lost')
    this.name = 'MockAckLost'
    this.code = 'MOCK_ACK_LOST'
    this.intentId = intentId
    this.runId = runId
  }
}

/**
 * A stateful, in-process stand-in for the native side. It emits only canonical
 * folio.dsh/0 events. It does not register with DSH, touch a real workspace,
 * or make any retry decision. Replaying the same returned event object is the
 * supported way to simulate a duplicate delivery.
 */
export class MockDshProvider {
  constructor({ installationId = 'mock-v0-testbench', now = () => new Date().toISOString() } = {}) {
    this.installationId = requireText(installationId, 'installationId', 200)
    this.now = now
    this.runs = new Map()
  }

  get source() {
    return { kind: 'mock', installationId: this.installationId }
  }

  #nextId(prefix) {
    return `${prefix}_${randomUUID()}`
  }

  #requireRun(intentId) {
    const id = requireText(intentId, 'intentId', 200)
    const run = this.runs.get(id)
    if (!run) fail('MOCK_UNKNOWN_RUN', 'The mock provider has no run for this intent')
    return run
  }

  /**
   * Store an accepted run. With loseAck, the run is still stored before the
   * receipt is made unavailable to the caller, modelling a real lost reply.
   */
  submit(intent, { loseAck = false } = {}) {
    const id = requireText(intent?.id, 'intent.id', 200)
    if (this.runs.has(id)) {
      fail('MOCK_DUPLICATE_SUBMIT', 'This intent already has a mock run; submit was not repeated')
    }
    if (!Number.isSafeInteger(intent.estimatedFen) || intent.estimatedFen <= 0) {
      fail('INVALID_INPUT', 'intent.estimatedFen must be a positive integer')
    }
    const inheritedContext = intent.inheritedContext ?? null
    const digest = inheritedContextDigest(inheritedContext)
    if (digest !== (intent.inheritedContextDigest ?? null)) {
      fail('MOCK_CONTEXT_MISMATCH', 'The inherited snapshot does not match the intent that carries it')
    }
    if (inheritedContext !== null && inheritedContext.source !== 'mock-dsh/0') {
      fail('V0_MOCK_CONTEXT_ONLY', 'The mock provider only accepts a mock DSH inherited snapshot')
    }
    const now = this.now()
    const run = {
      intentId: id,
      runId: this.#nextId('mock-run'),
      receiptId: this.#nextId('mock-receipt'),
      state: 'accepted',
      submittedAt: now,
      events: {},
      inheritedContext: inheritedContext === null ? null : structuredClone(inheritedContext),
      inheritedContextDigest: digest,
    }
    this.runs.set(id, run)
    if (loseAck) throw new MockAckLost(id, run.runId)
    return {
      protocol: DSH_PORT_PROTOCOL,
      id: run.receiptId,
      intentId: id,
      source: this.source,
      at: now,
      accepted: true,
      runId: run.runId,
    }
  }

  claim(intentId) {
    const run = this.#requireRun(intentId)
    if (run.events.claimed) return run.events.claimed
    if (run.state !== 'accepted') {
      fail('MOCK_INVALID_STATE', `Cannot claim a mock run in state ${run.state}`)
    }
    const event = {
      protocol: DSH_PORT_PROTOCOL,
      id: this.#nextId('mock-event'),
      type: 'execution.claimed',
      intentId: run.intentId,
      source: this.source,
      at: this.now(),
      data: { runId: run.runId, receiptId: run.receiptId },
    }
    run.events.claimed = event
    run.state = 'claimed'
    return event
  }

  result(
    intentId,
    {
      outcome = 'passed',
      summary = '模拟检查返回成功；这只证明 mock 事件走到了账本。',
    } = {},
  ) {
    const run = this.#requireRun(intentId)
    if (run.events.result) return run.events.result
    if (run.state !== 'claimed') {
      fail('MOCK_INVALID_STATE', 'The mock run must be claimed before a result is emitted')
    }
    if (outcome !== 'passed' && outcome !== 'failed') {
      fail('INVALID_INPUT', 'outcome must be passed or failed')
    }
    const event = {
      protocol: DSH_PORT_PROTOCOL,
      id: this.#nextId('mock-event'),
      type: 'execution.result',
      intentId: run.intentId,
      source: this.source,
      at: this.now(),
      data: {
        runId: run.runId,
        outcome,
        summary: requireText(summary, 'summary', 2000),
        evidence: {
          method: 'mock://controlled-check/v0',
          scope: '试验台的模拟工作包；不接触真实 Host、工作区或工具',
          summary:
            outcome === 'passed'
              ? 'mock 提供者报告通过；这份凭据只用于演示账本对结果与证据的区分。'
              : 'mock 提供者报告失败；失败事实仍然进入凭据，但不被写成完成。',
          conclusion: outcome === 'passed' ? 'supports' : 'contradicts',
        },
      },
    }
    run.events.result = event
    run.state = 'completed'
    return event
  }

  usage(intentId, { amountFen = 740, basis = 'exact' } = {}) {
    const run = this.#requireRun(intentId)
    if (run.events.usage) return run.events.usage
    if (run.state !== 'claimed' && run.state !== 'completed') {
      fail('MOCK_INVALID_STATE', 'The mock run must be claimed before usage is reported')
    }
    integerAtLeast(amountFen, 'amountFen', 0)
    if (basis !== 'exact' && basis !== 'conservative') {
      fail('INVALID_INPUT', 'basis must be exact or conservative')
    }
    const event = {
      protocol: DSH_PORT_PROTOCOL,
      id: this.#nextId('mock-event'),
      type: 'execution.usage',
      intentId: run.intentId,
      source: this.source,
      at: this.now(),
      data: {
        runId: run.runId,
        amountFen,
        basis,
        usageRef: `mock-usage:${run.runId}`,
      },
    }
    run.events.usage = event
    return event
  }

  eventsFor(intentId) {
    const run = this.#requireRun(intentId)
    return { ...run.events }
  }

  /**
   * The exact inherited environment this mock executor received, including
   * for a run whose acknowledgement was lost. A copy keeps the provider's
   * observation independent from the caller's later mutations.
   */
  inheritedContextFor(intentId) {
    const run = this.#requireRun(intentId)
    return run.inheritedContext === null ? null : structuredClone(run.inheritedContext)
  }
}
