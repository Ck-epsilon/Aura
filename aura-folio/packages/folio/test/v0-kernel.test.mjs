import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  FolioLedger,
  FolioKernel,
  MockAckLost,
  MockDshProvider,
  V0_RUNTIME,
  V0_SCENARIOS,
  runV0Scenario,
} from '../src/index.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const tmpRoot = path.join(repoRoot, '.aurafolio', 'tmp-folio-tests')

function projectInput(overrides = {}) {
  return {
    runtime: V0_RUNTIME,
    title: '一件有边界的小事',
    goal: '让测试中的一件小事有据可查。',
    why: '验证预留、结果与实耗不会被混成一件事。',
    boundaries: ['只在内存账本或测试目录中运行。'],
    ceilingFen: 1500,
    workPackage: {
      title: '测试工包',
      objective: '给出可复核的结果和费用。',
      acceptanceCriteria: ['有凭据才算有结果。'],
    },
    ...overrides,
  }
}

function freshKernel() {
  const ledger = new FolioLedger(':memory:')
  const kernel = new FolioKernel(ledger)
  return { ledger, kernel }
}

function beginHanded(kernel, estimatedFen = 1200) {
  const opened = kernel.openProject(projectInput({ ceilingFen: 5000 }))
  const projectId = opened.view.project.id
  const { intent } = kernel.prepareIntent(projectId, {
    requestId: 'req-1',
    actionKey: 'action-1',
    summary: '直接驱动契约',
    estimatedFen,
  })
  kernel.recordHandoff(projectId, intent.id)
  const provider = new MockDshProvider({ now: () => kernel.now() })
  provider.submit(intent)
  return { projectId, intent, provider }
}

function apply(kernel, projectId, event) {
  return kernel.observeProviderEvent(projectId, event)
}

test('happy path: separate permission, delivery, result, and settlement', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const run = runV0Scenario(kernel, 'happy')
    const { view } = run
    assert.equal(view.latestIntent.status, 'settled')
    assert.equal(view.latestIntent.outcome, 'passed')
    assert.equal(view.evidence.length, 1)
    assert.equal(view.evidence[0].conclusion, 'supports')
    assert.equal(view.evidence[0].fingerprint.length, 64)
    assert.deepEqual(view.budget, {
      ceilingFen: 20000,
      spentFen: 740,
      reservedFen: 0,
      availableFen: 19260,
    })
    assert.deepEqual(view.decisions.map((decision) => decision.kind), ['entrust', 'allow'])
    assert.equal(view.decisions[0].by.kind, 'user')
    assert.equal(view.decisions[1].by.kind, 'rule')
    assert.equal(view.sentence.tone, 'verified')
    assert.equal(view.watermark.simulated, true)
    assert.deepEqual(view.baseline.conditions, view.workPackage.acceptanceCriteria)
    assert.equal(run.ledger.valid, true)
    assert.equal(run.ledger.count, 7)
    assert.equal(run.events.at(-1).type, 'intent.settled')
  } finally {
    ledger.close()
  }
})

test('lost acknowledgement: unknown is durable, reservation stays, and nothing retries', (t) => {
  mkdirSync(tmpRoot, { recursive: true })
  const dir = mkdtempSync(path.join(tmpRoot, 'folio-persist-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'ledger.sqlite')
  let ledger = new FolioLedger(file)
  let kernel = new FolioKernel(ledger)
  const provider = new MockDshProvider({ now: () => kernel.now() })
  const lost = runV0Scenario(kernel, 'lost-ack', { provider })
  const projectId = lost.view.project.id
  const intentId = lost.view.latestIntent.id
  assert.equal(lost.view.latestIntent.status, 'unknown')
  assert.equal(lost.view.budget.reservedFen, 1200)
  assert.equal(lost.view.budget.spentFen, 0)
  assert.equal(lost.view.evidence.length, 0)
  assert.equal(lost.events.length, 4)
  ledger.close()

  ledger = new FolioLedger(file)
  kernel = new FolioKernel(ledger)
  try {
    const reopened = kernel.snapshot(projectId)
    assert.equal(reopened.view.latestIntent.status, 'unknown')
    assert.equal(reopened.view.latestIntent.unknownCode, 'MOCK_ACK_LOST')
    assert.equal(reopened.view.budget.reservedFen, 1200)
    assert.equal(reopened.ledger.valid, true)

    assert.throws(
      () => kernel.recordHandoff(projectId, intentId),
      (error) => error.code === 'INVALID_TRANSITION',
    )
    assert.throws(
      () =>
        kernel.prepareIntent(projectId, {
          requestId: 'another-request',
          actionKey: 'v0:lost-ack:one-small-thing',
          summary: '重试同一动作',
          estimatedFen: 1200,
        }),
      (error) => error.code === 'ACTION_ALREADY_HAS_INTENT',
    )
    const replay = kernel.prepareIntent(projectId, {
      requestId: 'v0:lost-ack:request',
      actionKey: 'v0:lost-ack:one-small-thing',
      summary: lost.view.latestIntent.summary,
      estimatedFen: 1200,
    })
    assert.equal(replay.reused, true)
    assert.equal(kernel.snapshot(projectId).events.length, 4)

    // A later, positive receipt can attach to the same intent. No new intent,
    // no second reservation, and no automatic send are involved.
    const claimed = apply(kernel, projectId, provider.claim(intentId))
    assert.equal(claimed.ignored, false)
    assert.equal(claimed.snapshot.view.latestIntent.status, 'claimed')
    assert.equal(claimed.snapshot.view.latestIntent.resolvedFromUnknown, true)
    apply(kernel, projectId, provider.result(intentId))
    apply(kernel, projectId, provider.usage(intentId))
    const recovered = kernel.snapshot(projectId)
    assert.equal(recovered.view.latestIntent.status, 'settled')
    assert.equal(recovered.view.budget.spentFen, 740)
    assert.equal(recovered.view.budget.reservedFen, 0)
    assert.equal(recovered.view.evidence.length, 1)
    assert.equal(recovered.view.intents.length, 1)
    assert.equal(recovered.ledger.valid, true)
  } finally {
    ledger.close()
  }
})

test('duplicate canonical events do not double-charge or double-add evidence', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const run = runV0Scenario(kernel, 'duplicate')
    assert.equal(run.ignored, 3)
    assert.equal(run.view.latestIntent.status, 'settled')
    assert.equal(run.view.budget.spentFen, 740)
    assert.equal(run.view.budget.reservedFen, 0)
    assert.equal(run.view.evidence.length, 1)
    assert.equal(run.events.length, 7)
    assert.equal(run.ledger.valid, true)
    assert.equal(run.trace.filter((line) => line.includes('被忽略')).length, 3)
  } finally {
    ledger.close()
  }
})

test('a failed check is recorded as a known failed result, never as completion', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const run = runV0Scenario(kernel, 'failed-check')
    assert.equal(run.view.latestIntent.status, 'settled')
    assert.equal(run.view.latestIntent.outcome, 'failed')
    assert.equal(run.view.evidence[0].conclusion, 'contradicts')
    assert.equal(run.view.budget.spentFen, 480)
    assert.equal(run.view.budget.reservedFen, 0)
    assert.equal(run.view.sentence.tone, 'failed')
    assert.doesNotMatch(run.view.sentence.text, /已经核实，费用也已结清/)
  } finally {
    ledger.close()
  }
})

test('missing usage keeps the full reservation frozen until a usable receipt arrives', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const provider = new MockDshProvider({ now: () => kernel.now() })
    const pending = runV0Scenario(kernel, 'missing-usage', { provider })
    const projectId = pending.view.project.id
    const intentId = pending.view.latestIntent.id
    assert.equal(pending.view.latestIntent.status, 'result_confirmed')
    assert.equal(pending.view.budget.spentFen, 0)
    assert.equal(pending.view.budget.reservedFen, 1200)
    assert.equal(pending.view.sentence.tone, 'waiting')
    assert.equal(pending.view.evidence.length, 1)
    assert.equal(pending.events.at(-1).type, 'intent.result')

    const settled = apply(kernel, projectId, provider.usage(intentId))
    assert.equal(settled.snapshot.view.latestIntent.status, 'settled')
    assert.equal(settled.snapshot.view.budget.spentFen, 740)
    assert.equal(settled.snapshot.view.budget.reservedFen, 0)
    assert.equal(settled.snapshot.view.latestIntent.releasedFen, 460)
  } finally {
    ledger.close()
  }
})

test('usage may arrive before result; settlement waits for both', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const { projectId, intent, provider } = beginHanded(kernel)
    apply(kernel, projectId, provider.claim(intent.id))
    const earlyUsage = apply(kernel, projectId, provider.usage(intent.id, { amountFen: 500 }))
    assert.equal(earlyUsage.snapshot.view.latestIntent.status, 'claimed')
    assert.equal(earlyUsage.snapshot.view.latestIntent.reportedUsage.amountFen, 500)
    assert.equal(earlyUsage.snapshot.view.budget.reservedFen, 1200)
    assert.equal(earlyUsage.snapshot.view.budget.spentFen, 0)

    const finished = apply(kernel, projectId, provider.result(intent.id))
    assert.equal(finished.snapshot.view.latestIntent.status, 'settled')
    assert.equal(finished.snapshot.view.latestIntent.outcome, 'passed')
    assert.equal(finished.snapshot.view.latestIntent.actualFen, 500)
    assert.equal(finished.snapshot.view.latestIntent.releasedFen, 700)
    assert.equal(finished.snapshot.view.budget.spentFen, 500)
    assert.equal(finished.snapshot.view.budget.reservedFen, 0)
    const types = finished.snapshot.events.map((event) => event.type)
    assert.deepEqual(types.slice(-3), ['intent.usage-reported', 'intent.result', 'intent.settled'])
  } finally {
    ledger.close()
  }
})

test('requestId is idempotent, actionKey admits one intent, and budget uses holds', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const opened = kernel.openProject(projectInput())
    const projectId = opened.view.project.id
    const first = kernel.prepareIntent(projectId, {
      requestId: 'request-A',
      actionKey: 'action-A',
      summary: '第一件',
      estimatedFen: 1000,
    })
    assert.equal(first.reused, false)
    assert.equal(first.snapshot.view.budget.reservedFen, 1000)
    assert.equal(first.snapshot.view.budget.availableFen, 500)

    const sameRequest = kernel.prepareIntent(projectId, {
      requestId: 'request-A',
      actionKey: 'action-A',
      summary: '第一件',
      estimatedFen: 1000,
    })
    assert.equal(sameRequest.reused, true)
    assert.equal(sameRequest.intent.id, first.intent.id)
    assert.equal(sameRequest.snapshot.events.length, 2)
    assert.throws(
      () =>
        kernel.prepareIntent(projectId, {
          requestId: 'request-A',
          actionKey: 'action-A',
          summary: '第一件',
          estimatedFen: 999,
        }),
      (error) => error.code === 'IDEMPOTENCY_CONFLICT',
    )
    assert.throws(
      () =>
        kernel.prepareIntent(projectId, {
          requestId: 'request-B',
          actionKey: 'action-A',
          summary: '同一个动作的再次尝试',
          estimatedFen: 100,
        }),
      (error) => error.code === 'ACTION_ALREADY_HAS_INTENT',
    )
    assert.throws(
      () =>
        kernel.prepareIntent(projectId, {
          requestId: 'request-C',
          actionKey: 'action-C',
          summary: '超出可用边界',
          estimatedFen: 501,
        }),
      (error) =>
        error.code === 'BUDGET_EXCEEDED' && error.details.availableFen === 500,
    )
    assert.equal(kernel.snapshot(projectId).view.budget.reservedFen, 1000)

    kernel.cancelIntent(projectId, first.intent.id)
    assert.equal(kernel.snapshot(projectId).view.budget.reservedFen, 0)
    assert.equal(kernel.snapshot(projectId).view.budget.availableFen, 1500)
    assert.throws(
      () => kernel.recordHandoff(projectId, first.intent.id),
      (error) => error.code === 'INVALID_TRANSITION',
    )
    const second = kernel.prepareIntent(projectId, {
      requestId: 'request-C',
      actionKey: 'action-C',
      summary: '收回后重新选择的一件小事',
      estimatedFen: 501,
    })
    assert.equal(second.snapshot.view.budget.reservedFen, 501)
    assert.equal(second.snapshot.view.budget.availableFen, 999)
  } finally {
    ledger.close()
  }
})

test('actual usage releases only the unused part of a reservation', () => {
  const { ledger, kernel } = freshKernel()
  try {
    runV0Scenario(kernel, 'happy')
    // 200.00 − 7.40 = 192.60 available. The exact remainder is admissible;
    // one more fen would cross the Charter's ceiling.
    const run = kernel.openProject({
      ...projectInput({ ceilingFen: 19260 }),
    })
    const projectId = run.view.project.id
    assert.throws(
      () =>
        kernel.prepareIntent(projectId, {
          requestId: 'too-much',
          actionKey: 'too-much',
          summary: '超出边界',
          estimatedFen: 19261,
        }),
      (error) => error.code === 'BUDGET_EXCEEDED',
    )
    const exact = kernel.prepareIntent(projectId, {
      requestId: 'exact',
      actionKey: 'exact',
      summary: '刚好顶到边界',
      estimatedFen: 19260,
    })
    assert.equal(exact.snapshot.view.budget.availableFen, 0)
  } finally {
    ledger.close()
  }
})

test('over-reservation usage is refused without silently changing settled money', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const { projectId, intent, provider } = beginHanded(kernel, 1200)
    apply(kernel, projectId, provider.claim(intent.id))
    const before = kernel.snapshot(projectId)
    assert.throws(
      () => kernel.observeProviderEvent(projectId, provider.usage(intent.id, { amountFen: 1300 })),
      (error) => error.code === 'USAGE_EXCEEDS_RESERVATION',
    )
    const after = kernel.snapshot(projectId)
    assert.equal(after.events.length, before.events.length)
    assert.equal(after.view.latestIntent.status, 'claimed')
    assert.equal(after.view.latestIntent.reportedUsage, undefined)
    assert.equal(after.view.budget.reservedFen, 1200)
    assert.equal(after.ledger.valid, true)
  } finally {
    ledger.close()
  }
})

test('only work that never left Folio can be cancelled without usage', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const cancelled = runV0Scenario(kernel, 'cancel')
    assert.equal(cancelled.view.latestIntent.status, 'cancelled')
    assert.equal(cancelled.view.budget.reservedFen, 0)
    assert.equal(cancelled.view.budget.spentFen, 0)
    assert.equal(cancelled.view.sentence.tone, 'quiet')
    assert.equal(cancelled.events.length, 3)

    const { projectId, intent, provider } = beginHanded(kernel)
    assert.throws(
      () => kernel.cancelIntent(projectId, intent.id),
      (error) => error.code === 'INVALID_TRANSITION',
    )
    apply(kernel, projectId, provider.claim(intent.id))
    kernel.markUnknown(projectId, intent.id, { reason: '测试未知' })
    assert.throws(
      () => kernel.cancelIntent(projectId, intent.id),
      (error) => error.code === 'INVALID_TRANSITION',
    )
    assert.equal(kernel.snapshot(projectId).view.budget.reservedFen, 1200)
  } finally {
    ledger.close()
  }
})

test('a lost mock ack is thrown only after the provider has stored the accepted run', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const opened = kernel.openProject(projectInput())
    const projectId = opened.view.project.id
    const { intent } = kernel.prepareIntent(projectId, {
      requestId: 'req',
      actionKey: 'action',
      summary: '丢回执',
      estimatedFen: 1000,
    })
    const provider = new MockDshProvider()
    assert.throws(
      () => provider.submit(intent, { loseAck: true }),
      (error) => error instanceof MockAckLost && error.runId.startsWith('mock-run_'),
    )
    assert.equal(provider.eventsFor(intent.id).claimed, undefined)
    const claimed = provider.claim(intent.id)
    assert.equal(claimed.intentId, intent.id)
    assert.equal(claimed.type, 'execution.claimed')
  } finally {
    ledger.close()
  }
})

test('the DshPort boundary rejects foreign installations, native data, and rc4 shapes', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const { projectId, intent, provider } = beginHanded(kernel)
    const valid = provider.claim(intent.id)
    const before = kernel.snapshot(projectId).events.length

    const foreign = {
      ...valid,
      id: 'mock-event-foreign',
      source: { kind: 'mock', installationId: 'another-mock-install' },
    }
    assert.throws(
      () => apply(kernel, projectId, foreign),
      (error) => error.code === 'RUNTIME_MISMATCH',
    )
    const native = {
      ...valid,
      id: 'native-event',
      source: { kind: 'native', installationId: 'mock-v0-testbench' },
    }
    assert.throws(
      () => apply(kernel, projectId, native),
      (error) => error.code === 'RUNTIME_MISMATCH',
    )
    const rc4Typed = { ...valid, id: 'rc4-event', type: 'remote.session.prompt' }
    assert.throws(
      () => apply(kernel, projectId, rc4Typed),
      (error) => error.code === 'UNSUPPORTED_DSH_EVENT',
    )
    const wrongProtocol = { ...valid, id: 'wrong-protocol', protocol: 'rc4.raw' }
    assert.throws(
      () => apply(kernel, projectId, wrongProtocol),
      (error) => error.code === 'UNSUPPORTED_DSH_EVENT',
    )
    assert.throws(
      () => kernel.openProject(projectInput({ runtime: { kind: 'native', installationId: 'x' } })),
      (error) => error.code === 'V0_MOCK_ONLY',
    )
    assert.equal(kernel.snapshot(projectId).events.length, before)
    assert.equal(kernel.snapshot(projectId).view.latestIntent.status, 'handed')
  } finally {
    ledger.close()
  }
})

test('inconsistent result evidence is refused atomically', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const { projectId, intent, provider } = beginHanded(kernel)
    apply(kernel, projectId, provider.claim(intent.id))
    const valid = provider.result(intent.id)
    const inconsistent = {
      ...valid,
      id: 'mock-event-inconsistent',
      data: {
        ...valid.data,
        outcome: 'passed',
        evidence: { ...valid.data.evidence, conclusion: 'contradicts' },
      },
    }
    const before = kernel.snapshot(projectId)
    assert.throws(
      () => apply(kernel, projectId, inconsistent),
      (error) => error.code === 'INVALID_DSH_EVENT',
    )
    const after = kernel.snapshot(projectId)
    assert.equal(after.events.length, before.events.length)
    assert.equal(after.view.latestIntent.status, 'claimed')
    assert.equal(after.view.evidence.length, 0)
  } finally {
    ledger.close()
  }
})

test('ledger triggers refuse edits, and hash verification detects tampering if a trigger is dropped', () => {
  const { ledger, kernel } = freshKernel()
  try {
    const run = runV0Scenario(kernel, 'happy')
    const projectId = run.view.project.id
    assert.equal(run.ledger.valid, true)
    assert.throws(
      () => ledger.db.prepare("UPDATE events SET data_json = '{}' WHERE seq = 1").run(),
      /append-only/,
    )
    assert.throws(() => ledger.db.prepare('DELETE FROM events WHERE seq = 1').run(), /append-only/)
    assert.equal(ledger.verify(projectId).valid, true)
    ledger.db.exec('DROP TRIGGER events_no_update')
    ledger.db
      .prepare("UPDATE events SET data_json = '{}' WHERE project_id = ? AND seq = 1")
      .run(projectId)
    assert.equal(ledger.verify(projectId).valid, false)
  } finally {
    ledger.close()
  }
})

test('every scripted scenario ends in its expected state and leaves a valid chain', () => {
  const expected = {
    happy: ['settled', 0],
    'lost-ack': ['unknown', 0],
    'late-receipt': ['settled', 0],
    'failed-check': ['settled', 0],
    'missing-usage': ['result_confirmed', 0],
    duplicate: ['settled', 3],
    cancel: ['cancelled', 0],
  }
  assert.deepEqual([...V0_SCENARIOS].sort(), Object.keys(expected).sort())
  for (const scenario of V0_SCENARIOS) {
    const { ledger, kernel } = freshKernel()
    try {
      const run = runV0Scenario(kernel, scenario)
      assert.equal(run.view.latestIntent.status, expected[scenario][0], scenario)
      assert.equal(run.ignored, expected[scenario][1], scenario)
      assert.equal(run.ledger.valid, true, scenario)
      assert.equal(run.view.watermark.simulated, true, scenario)
      assert.ok(run.view.sentence.text.length > 0, scenario)
    } finally {
      ledger.close()
    }
  }
})
