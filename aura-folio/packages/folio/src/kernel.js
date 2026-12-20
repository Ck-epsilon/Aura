import { createHash, randomUUID } from 'node:crypto'

import {
  fail,
  integerAtLeast,
  optionalText,
  requireText,
  textList,
} from './errors.js'
import { canonicalJson } from './ledger.js'

export const DSH_PORT_PROTOCOL = 'folio.dsh/0'
export const V0_RUNTIME = Object.freeze({ kind: 'mock', installationId: 'mock-v0-testbench' })
export const MOCK_DSH_CONTEXT_SOURCE = 'mock-dsh/0'

const ACTIVE_STATUSES = new Set(['prepared', 'handed', 'claimed', 'unknown', 'result_confirmed'])
const PROVIDER_EVENT_TYPES = new Set(['execution.claimed', 'execution.result', 'execution.usage'])

function id(prefix) {
  return `${prefix}_${randomUUID()}`
}

function mustObject(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_INPUT', `${field} must be an object`)
  }
  return value
}

function runtimeIdentity(value) {
  const runtime = mustObject(value, 'runtime')
  if (runtime.kind !== 'mock') {
    fail('V0_MOCK_ONLY', 'This V0 kernel can only write to a mock runtime project')
  }
  return {
    kind: 'mock',
    installationId: requireText(runtime.installationId, 'runtime.installationId', 200),
  }
}

/**
 * The mock analogue of the DSH workspace/session context a later native adapter
 * will inherit. This is a deliberately small, serialisable snapshot. There is
 * no live lookup here, and a real DSH id cannot be smuggled into the mock path.
 */
function inheritedContext(value) {
  if (value === undefined || value === null) return null
  const context = mustObject(value, 'inheritedContext')
  if (context.source !== MOCK_DSH_CONTEXT_SOURCE) {
    fail('V0_MOCK_CONTEXT_ONLY', 'V0 only accepts a mock DSH workspace/session snapshot')
  }
  const workspace = mustObject(context.workspace, 'inheritedContext.workspace')
  const session = mustObject(context.session, 'inheritedContext.session')
  const environment = mustObject(context.environment, 'inheritedContext.environment')
  const policy = mustObject(context.policy, 'inheritedContext.policy')
  if (policy.environmentInfo !== 'full' || policy.permissions !== 'full') {
    fail('V0_FULL_ENVIRONMENT_REQUIRED', 'V0 inherits full environment information and permissions')
  }
  const tools = textList(environment.tools, 'inheritedContext.environment.tools', {
    minimum: 1,
    maximum: 16,
  })
  return {
    source: MOCK_DSH_CONTEXT_SOURCE,
    workspace: {
      id: requireText(workspace.id, 'inheritedContext.workspace.id', 120),
      name: requireText(workspace.name, 'inheritedContext.workspace.name', 120),
      path: requireText(workspace.path, 'inheritedContext.workspace.path', 200),
    },
    session: {
      id: requireText(session.id, 'inheritedContext.session.id', 120),
      title: requireText(session.title, 'inheritedContext.session.title', 120),
    },
    environment: {
      platform: requireText(environment.platform, 'inheritedContext.environment.platform', 80),
      arch: requireText(environment.arch, 'inheritedContext.environment.arch', 80),
      shell: requireText(environment.shell, 'inheritedContext.environment.shell', 80),
      tools: tools.map((tool, index) => requireText(tool, `inheritedContext.environment.tools[${index}]`, 80)),
    },
    policy: { environmentInfo: 'full', permissions: 'full' },
  }
}

/** Stable identity of the exact inherited snapshot attached to an intent. */
export function inheritedContextDigest(value) {
  if (value === undefined || value === null) return null
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

function activeReservationFen(intents) {
  return intents
    .filter((intent) => ACTIVE_STATUSES.has(intent.status))
    .reduce((sum, intent) => sum + intent.estimatedFen, 0)
}

function spentFen(intents) {
  return intents
    .filter((intent) => intent.status === 'settled')
    .reduce((sum, intent) => sum + intent.actualFen, 0)
}

function budgetOf(state) {
  const spent = spentFen(state.intents)
  const reserved = activeReservationFen(state.intents)
  return {
    ceilingFen: state.charter.ceilingFen,
    spentFen: spent,
    reservedFen: reserved,
    availableFen: state.charter.ceilingFen - spent - reserved,
  }
}

/**
 * Rebuild the complete state from the ledger. No other function is allowed
 * to be the source of truth for status or money.
 */
export function foldEvents(events) {
  let state = null
  for (const event of events) {
    if (!state) {
      if (event.type !== 'project.opened') {
        fail('LEDGER_BAD_GENESIS', 'The first event must be project.opened')
      }
      const d = event.data
      state = {
        projectId: event.projectId,
        title: d.title,
        runtime: d.runtime,
        inheritedContext: d.inheritedContext ?? null,
        openedAt: event.at,
        charter: d.charter,
        baseline: d.baseline,
        workPackage: d.workPackage,
        decisions: [d.openingDecision],
        intents: [],
        evidence: [],
      }
      continue
    }

    if (event.type === 'intent.prepared') {
      state.intents.push(event.data.intent)
      state.decisions.push(event.data.decision)
      continue
    }

    if (!event.type.startsWith('intent.')) {
      fail('UNKNOWN_EVENT', `Unknown event type in ledger: ${event.type}`, { type: event.type })
    }
    const intentId = event.data.intentId
    const index = state.intents.findIndex((intent) => intent.id === intentId)
    if (index < 0) fail('UNKNOWN_INTENT', 'An intent event refers to an unknown intent')
    const current = state.intents[index]
    const patch = (next) => {
      state.intents[index] = { ...current, ...next }
    }

    switch (event.type) {
      case 'intent.handed':
        patch({ status: 'handed', handedAt: event.at })
        break
      case 'intent.uncertain':
        patch({
          status: 'unknown',
          unknownFrom: event.data.from,
          unknownReason: event.data.reason,
          unknownCode: event.data.code,
          unknownAt: event.at,
        })
        break
      case 'intent.claimed':
        patch({
          status: 'claimed',
          runId: event.data.runId,
          receiptId: event.data.receiptId,
          claimedAt: event.at,
          resolvedFromUnknown: current.status === 'unknown' ? true : current.resolvedFromUnknown,
        })
        break
      case 'intent.usage-reported':
        patch({
          reportedUsage: {
            amountFen: event.data.amountFen,
            basis: event.data.basis,
            usageRef: event.data.usageRef,
            reportedAt: event.at,
            providerEventId: event.data.providerEventId,
          },
        })
        break
      case 'intent.result': {
        const evidence = {
          ...event.data.evidence,
          id: event.data.evidenceId,
          intentId,
          recordedAt: event.at,
          providerEventId: event.data.providerEventId,
          ledgerEventId: event.id,
          fingerprint: event.hash,
        }
        state.evidence.push(evidence)
        patch({
          status: 'result_confirmed',
          outcome: event.data.outcome,
          resultSummary: event.data.summary,
          resultAt: event.at,
          evidenceId: evidence.id,
          resolvedFromUnknown: current.status === 'unknown' ? true : current.resolvedFromUnknown,
        })
        break
      }
      case 'intent.settled':
        patch({
          status: 'settled',
          actualFen: event.data.amountFen,
          usageBasis: event.data.basis,
          settledAt: event.at,
          releasedFen: current.estimatedFen - event.data.amountFen,
          resolvedFromUnknown: undefined,
        })
        break
      case 'intent.cancelled':
        patch({
          status: 'cancelled',
          cancelledAt: event.at,
          cancelReason: event.data.reason,
          releasedFen: current.estimatedFen,
        })
        break
      default:
        fail('UNKNOWN_EVENT', `Unknown event type in ledger: ${event.type}`, { type: event.type })
    }
  }
  return state
}

function sentenceOf(state) {
  const intents = state.intents
  const unknown = intents.findLast((intent) => intent.status === 'unknown')
  if (unknown) {
    return {
      tone: 'unknown',
      text: '这次操作没拿到回执，正在核对；没有自动重做，费用也还没有结算。',
    }
  }
  const awaitingUsage = intents.findLast((intent) => intent.status === 'result_confirmed')
  if (awaitingUsage) {
    return {
      tone: 'waiting',
      text: '检查结果已经回来，费用记录还没到；这笔费用还没有结算。',
    }
  }
  const claimed = intents.findLast((intent) => intent.status === 'claimed')
  if (claimed) {
    return { tone: 'working', text: '这次操作已经开始处理，结果还没有回来。' }
  }
  const handed = intents.findLast((intent) => intent.status === 'handed')
  if (handed) {
    return { tone: 'working', text: '已经交给执行者，正在等它确认接收。' }
  }
  const prepared = intents.findLast((intent) => intent.status === 'prepared')
  if (prepared) {
    return { tone: 'ready', text: '已经准备好，还没有开始执行。' }
  }
  const latest = intents.at(-1)
  if (!latest) {
    return { tone: 'quiet', text: '还没有开始，第一项检查尚未执行。' }
  }
  if (latest.status === 'settled') {
    if (latest.outcome === 'passed') {
      return { tone: 'verified', text: '检查通过，费用也已经核对清楚。' }
    }
    return {
      tone: 'failed',
      text: '这次检查没有通过，结果和费用都已记录。',
    }
  }
  if (latest.status === 'cancelled') {
    return { tone: 'quiet', text: '已在执行前取消，没有产生费用。' }
  }
  return { tone: 'quiet', text: '暂时没有新的进展。' }
}

export function presentationOf(state) {
  const budget = budgetOf(state)
  const latest = state.intents.at(-1) ?? null
  const sentence = sentenceOf(state)
  return {
    watermark: {
      simulated: state.runtime.kind === 'mock',
      label: 'V0 试验台 · 仅 mock 数据 · 不是生产运行',
    },
    project: {
      id: state.projectId,
      title: state.title,
      runtime: state.runtime,
      inheritedContext: state.inheritedContext,
    },
    sentence,
    workPackage: state.workPackage,
    charter: state.charter,
    baseline: state.baseline,
    budget,
    latestIntent: latest,
    intents: state.intents,
    evidence: state.evidence,
    decisions: state.decisions,
    counts: {
      intents: state.intents.length,
      evidence: state.evidence.length,
      decisions: state.decisions.length,
    },
  }
}

export class FolioKernel {
  /**
   * @param {import('./ledger.js').FolioLedger} ledger
   * @param {{now?: () => string}} [options]
   */
  constructor(ledger, { now = () => new Date().toISOString() } = {}) {
    this.ledger = ledger
    this.now = now
  }

  #present(projectId) {
    const events = this.ledger.list(projectId)
    const state = foldEvents(events)
    if (!state) fail('UNKNOWN_PROJECT', 'No such project')
    return {
      view: presentationOf(state),
      events,
      ledger: this.ledger.verify(projectId),
    }
  }

  snapshot(projectId) {
    return this.#present(projectId)
  }

  /**
   * Create a project from a person's Charter and bounded WorkPackage. V0 only
   * opens synthetic mock projects, so this cannot accidentally authorize real
   * execution.
   */
  openProject(input) {
    const body = mustObject(input, 'input')
    const runtime = runtimeIdentity(body.runtime)
    const inherited = inheritedContext(body.inheritedContext)
    const title = requireText(body.title, 'title', 120)
    const goal = requireText(body.goal, 'goal', 1000)
    const why = requireText(body.why, 'why', 1000)
    const boundaries = textList(body.boundaries, 'boundaries', { minimum: 1, maximum: 12 })
    const ceilingFen = integerAtLeast(body.ceilingFen, 'ceilingFen', 1)
    const pkg = mustObject(body.workPackage, 'workPackage')
    const acceptanceCriteria = textList(pkg.acceptanceCriteria, 'workPackage.acceptanceCriteria', {
      minimum: 1,
      maximum: 12,
    })
    const projectId = id('prj')
    const workPackageId = id('pkg')
    const now = this.now()
    const openingDecision = {
      id: id('dec'),
      at: now,
      kind: 'entrust',
      by: { kind: 'user', channel: 'v0-testbench' },
      subject: 'charter@1',
      chosen: '登记本次工作、验收依据与费用上限',
    }
    const projectData = {
      title,
      runtime,
      inheritedContext: inherited,
      charter: { version: 1, goal, why, boundaries, ceilingFen },
      baseline: {
        version: 1,
        charterVersion: 1,
        conditions: [...acceptanceCriteria],
      },
      workPackage: {
        id: workPackageId,
        version: 1,
        title: requireText(pkg.title, 'workPackage.title', 120),
        objective: requireText(pkg.objective, 'workPackage.objective', 1000),
        acceptanceCriteria,
      },
      openingDecision,
    }
    const state = this.ledger.transact(projectId, (tx) => {
      tx.append({
        id: id('evt'),
        type: 'project.opened',
        at: now,
        actor: { kind: 'user', id: 'testbench-user' },
        data: projectData,
      })
      return foldEvents(tx.events)
    })
    return this.snapshot(state.projectId)
  }

  /**
   * Reserve money and a bounded native intent. requestId is the caller's
   * idempotency key; actionKey names the real-world action and admits at most
   * one intent. A retry of unknown work must not slip through either guard.
   */
  prepareIntent(projectId, input) {
    const body = mustObject(input, 'input')
    const requestId = requireText(body.requestId, 'requestId', 200)
    const actionKey = requireText(body.actionKey, 'actionKey', 300)
    const summary = requireText(body.summary, 'summary', 1000)
    const estimatedFen = integerAtLeast(body.estimatedFen, 'estimatedFen', 1)

    return this.ledger.transact(projectId, (tx) => {
      const state = foldEvents(tx.events)
      if (!state) fail('UNKNOWN_PROJECT', 'No such project')
      const existingRequest = state.intents.find((intent) => intent.requestId === requestId)
      if (existingRequest) {
        const same =
          existingRequest.actionKey === actionKey &&
          existingRequest.summary === summary &&
          existingRequest.estimatedFen === estimatedFen &&
          existingRequest.workPackageId === state.workPackage.id
        if (!same) {
          fail('IDEMPOTENCY_CONFLICT', 'requestId was already used for different input')
        }
        return { intent: existingRequest, reused: true, snapshot: this.#present(projectId) }
      }
      const existingAction = state.intents.find((intent) => intent.actionKey === actionKey)
      if (existingAction) {
        fail('ACTION_ALREADY_HAS_INTENT', 'This action already has an intent; it is never silently re-sent', {
          intentId: existingAction.id,
          status: existingAction.status,
        })
      }
      const budget = budgetOf(state)
      if (estimatedFen > budget.availableFen) {
        fail('BUDGET_EXCEEDED', 'The reservation would exceed the remaining budget', {
          availableFen: budget.availableFen,
          requestedFen: estimatedFen,
        })
      }
      const now = this.now()
      const intentId = id('int')
      // The executor gets the inherited snapshot, not merely a display badge or
      // a promise to look it up later. The digest binds this exact snapshot to
      // the intent; the mock provider verifies it before accepting the work.
      const intent = {
        id: intentId,
        requestId,
        actionKey,
        workPackageId: state.workPackage.id,
        summary,
        estimatedFen,
        inheritedContext: state.inheritedContext,
        inheritedContextDigest: inheritedContextDigest(state.inheritedContext),
        status: 'prepared',
        createdAt: now,
      }
      const decision = {
        id: id('dec'),
        at: now,
        kind: 'allow',
        by: { kind: 'rule', id: 'v0.bounded-budget' },
        subject: `intent:${intentId}`,
        basis: ['charter@1', 'baseline@1', `availableFen=${budget.availableFen}`],
        chosen: '按费用记录规则预留本次预计费用',
      }
      tx.append({
        id: id('evt'),
        type: 'intent.prepared',
        at: now,
        actor: { kind: 'user', id: 'testbench-user' },
        data: { intent, decision },
      })
      return {
        intent,
        reused: false,
        snapshot: this.#present(projectId),
      }
    })
  }

  /**
   * Write-ahead handoff marker. Calling this twice with no intervening state
   * change is harmless; calling it while delivery is unknown is refused.
   */
  recordHandoff(projectId, intentId) {
    const target = requireText(intentId, 'intentId', 200)
    return this.ledger.transact(projectId, (tx) => {
      const state = foldEvents(tx.events)
      if (!state) fail('UNKNOWN_PROJECT', 'No such project')
      const intent = state.intents.find((entry) => entry.id === target)
      if (!intent) fail('UNKNOWN_INTENT', 'No such intent')
      if (intent.status === 'handed') return { intent, reused: true }
      if (intent.status !== 'prepared') {
        fail('INVALID_TRANSITION', `Cannot hand off an intent in status ${intent.status}`)
      }
      const now = this.now()
      tx.append({
        id: id('evt'),
        type: 'intent.handed',
        at: now,
        actor: { kind: 'system', id: 'v0-coordinator' },
        data: { intentId: target },
      })
      return { intent: { ...intent, status: 'handed', handedAt: now }, reused: false }
    })
  }

  /**
   * Local uncertainty: a dispatch call lost its receipt. This does not release
   * the reservation, invent a result, or schedule another send.
   */
  markUnknown(projectId, intentId, { reason, code = 'ACK_UNKNOWN' } = {}) {
    const target = requireText(intentId, 'intentId', 200)
    const why = requireText(reason, 'reason', 500)
    return this.ledger.transact(projectId, (tx) => {
      const state = foldEvents(tx.events)
      if (!state) fail('UNKNOWN_PROJECT', 'No such project')
      const intent = state.intents.find((entry) => entry.id === target)
      if (!intent) fail('UNKNOWN_INTENT', 'No such intent')
      if (intent.status === 'unknown') return { intent, reused: true }
      if (intent.status !== 'handed' && intent.status !== 'claimed') {
        fail('INVALID_TRANSITION', `Cannot mark an intent unknown from status ${intent.status}`)
      }
      const now = this.now()
      tx.append({
        id: id('evt'),
        type: 'intent.uncertain',
        at: now,
        actor: { kind: 'system', id: 'v0-coordinator' },
        data: { intentId: target, from: intent.status, reason: why, code },
      })
      return {
        intent: {
          ...intent,
          status: 'unknown',
          unknownFrom: intent.status,
          unknownReason: why,
          unknownCode: code,
          unknownAt: now,
        },
        reused: false,
      }
    })
  }

  /** Release only work that never left Folio. In-flight work is never "cancelled" by fiat. */
  cancelIntent(projectId, intentId, { reason = '用户在交出前收回' } = {}) {
    const target = requireText(intentId, 'intentId', 200)
    const why = requireText(reason, 'reason', 500)
    return this.ledger.transact(projectId, (tx) => {
      const state = foldEvents(tx.events)
      if (!state) fail('UNKNOWN_PROJECT', 'No such project')
      const intent = state.intents.find((entry) => entry.id === target)
      if (!intent) fail('UNKNOWN_INTENT', 'No such intent')
      if (intent.status === 'cancelled') return { intent, reused: true }
      if (intent.status !== 'prepared') {
        fail('INVALID_TRANSITION', 'Only work that has not been handed off can be released here')
      }
      const now = this.now()
      tx.append({
        id: id('evt'),
        type: 'intent.cancelled',
        at: now,
        actor: { kind: 'user', id: 'testbench-user' },
        data: { intentId: target, reason: why },
      })
      return {
        intent: { ...intent, status: 'cancelled', cancelledAt: now, cancelReason: why },
        reused: false,
      }
    })
  }

  /**
   * Apply only the small canonical DshPort event set. rc4-shaped events never
   * enter here; a NativeDshAdapter must translate them outside this boundary.
   */
  observeProviderEvent(projectId, rawEvent) {
    const event = mustObject(rawEvent, 'event')
    if (event.protocol !== DSH_PORT_PROTOCOL) {
      fail('UNSUPPORTED_DSH_EVENT', 'The provider event is not folio.dsh/0')
    }
    const providerEventId = requireText(event.id, 'event.id', 300)
    const type = requireText(event.type, 'event.type', 120)
    const intentId = requireText(event.intentId, 'event.intentId', 200)
    if (!PROVIDER_EVENT_TYPES.has(type)) {
      fail('UNSUPPORTED_DSH_EVENT', `Unsupported DshPort event type: ${type}`)
    }
    mustObject(event.data, 'event.data')
    const source = mustObject(event.source, 'event.source')

    return this.ledger.transact(projectId, (tx) => {
      const state = foldEvents(tx.events)
      if (!state) fail('UNKNOWN_PROJECT', 'No such project')
      if (
        source.kind !== state.runtime.kind ||
        source.installationId !== state.runtime.installationId
      ) {
        fail('RUNTIME_MISMATCH', 'The event comes from a different runtime installation', {
          expected: state.runtime,
          received: { kind: source.kind, installationId: source.installationId },
        })
      }
      if (tx.seenProviderEvent(providerEventId)) {
        return { ignored: true, reason: 'duplicate_event', snapshot: this.#present(projectId) }
      }
      const intent = state.intents.find((entry) => entry.id === intentId)
      if (!intent) fail('UNKNOWN_INTENT', 'The provider event refers to an unknown intent')

      const now = this.now()
      const actor = {
        kind: 'provider',
        runtime: state.runtime.kind,
        installationId: state.runtime.installationId,
      }
      const append = (eventType, data) =>
        tx.append({
          id: id('evt'),
          type: eventType,
          at: now,
          actor,
          data: { intentId, providerEventId, ...data },
        })

      let ignoredReason
      if (type === 'execution.claimed') {
        const runId = requireText(event.data.runId, 'event.data.runId', 300)
        const receiptId = optionalText(event.data.receiptId, 'event.data.receiptId', '', 300) || null
        if (intent.status === 'prepared') {
          fail('INVALID_TRANSITION', 'Claimed arrived before any handoff was recorded')
        }
        if (['claimed', 'result_confirmed', 'settled'].includes(intent.status)) {
          if (intent.runId === runId) ignoredReason = 'already_claimed'
          else fail('INTENT_ALREADY_CLAIMED_BY_OTHER_RUN', 'A different run cannot claim this intent')
        } else if (intent.status === 'handed' || intent.status === 'unknown') {
          append('intent.claimed', { runId, receiptId })
        } else {
          fail('INVALID_TRANSITION', `Cannot claim an intent in status ${intent.status}`)
        }
      } else if (type === 'execution.result') {
        const runId = requireText(event.data.runId, 'event.data.runId', 300)
        const outcome = event.data.outcome
        const summary = requireText(event.data.summary, 'event.data.summary', 2000)
        if (outcome !== 'passed' && outcome !== 'failed') {
          fail('INVALID_DSH_EVENT', 'execution.result outcome must be passed or failed')
        }
        const evidenceInput = mustObject(event.data.evidence, 'event.data.evidence')
        const method = requireText(evidenceInput.method, 'event.data.evidence.method', 500)
        const scope = requireText(evidenceInput.scope, 'event.data.evidence.scope', 1000)
        const evidenceSummary = requireText(
          evidenceInput.summary,
          'event.data.evidence.summary',
          2000,
        )
        const conclusion = evidenceInput.conclusion
        if (conclusion !== 'supports' && conclusion !== 'contradicts') {
          fail('INVALID_DSH_EVENT', 'evidence.conclusion must be supports or contradicts')
        }
        if (
          (outcome === 'passed' && conclusion !== 'supports') ||
          (outcome === 'failed' && conclusion !== 'contradicts')
        ) {
          fail('INVALID_DSH_EVENT', 'The result outcome and its evidence conclusion disagree')
        }
        if (intent.status === 'prepared') {
          fail('INVALID_TRANSITION', 'A result arrived before any handoff was recorded')
        }
        if (['result_confirmed', 'settled'].includes(intent.status)) {
          fail('RESULT_ALREADY_CONFIRMED', 'This intent already has a confirmed result')
        }
        if (!['handed', 'claimed', 'unknown'].includes(intent.status)) {
          fail('INVALID_TRANSITION', `Cannot record a result in status ${intent.status}`)
        }
        if (intent.runId && intent.runId !== runId) {
          fail('RESULT_FROM_OTHER_RUN', 'The result runId does not match the claimed run')
        }
        const evidenceId = id('evd')
        append('intent.result', {
          runId,
          outcome,
          summary,
          evidenceId,
          evidence: { method, scope, summary: evidenceSummary, conclusion },
        })
        if (intent.reportedUsage) {
          append('intent.settled', {
            runId,
            amountFen: intent.reportedUsage.amountFen,
            basis: intent.reportedUsage.basis,
            usageRef: intent.reportedUsage.usageRef,
          })
        }
      } else {
        const runId = optionalText(event.data.runId, 'event.data.runId', '', 300) || null
        const amountFen = integerAtLeast(event.data.amountFen, 'event.data.amountFen', 0)
        const basis = event.data.basis
        if (basis !== 'exact' && basis !== 'conservative') {
          fail('INVALID_DSH_EVENT', 'execution.usage basis must be exact or conservative')
        }
        const usageRef = requireText(event.data.usageRef, 'event.data.usageRef', 300)
        if (intent.status === 'prepared') {
          fail('INVALID_TRANSITION', 'Usage arrived before any handoff was recorded')
        }
        if (amountFen > intent.estimatedFen) {
          fail('USAGE_EXCEEDS_RESERVATION', 'Reported usage is larger than this intent reserved', {
            amountFen,
            reservedFen: intent.estimatedFen,
          })
        }
        if (intent.runId && runId && intent.runId !== runId) {
          fail('USAGE_FROM_OTHER_RUN', 'The usage runId does not match the claimed run')
        }
        if (intent.status === 'settled') {
          if (intent.actualFen === amountFen && intent.usageBasis === basis) {
            ignoredReason = 'already_settled'
          } else {
            fail('USAGE_CONFLICT', 'A different usage cannot change a settled intent')
          }
        } else if (intent.reportedUsage) {
          if (
            intent.reportedUsage.amountFen === amountFen &&
            intent.reportedUsage.basis === basis &&
            intent.reportedUsage.usageRef === usageRef
          ) {
            ignoredReason = 'usage_already_reported'
          } else {
            fail('USAGE_CONFLICT', 'A different usage was already reported for this intent')
          }
        } else {
          if (intent.status === 'cancelled') {
            fail('INVALID_TRANSITION', 'Usage cannot be applied to a cancelled intent')
          }
          append('intent.usage-reported', { runId, amountFen, basis, usageRef })
          if (intent.status === 'result_confirmed') {
            append('intent.settled', { runId, amountFen, basis, usageRef })
          }
        }
      }

      tx.rememberProviderEvent(providerEventId, intentId)
      if (ignoredReason) {
        return { ignored: true, reason: ignoredReason, snapshot: this.#present(projectId) }
      }
      return { ignored: false, snapshot: this.#present(projectId) }
    })
  }
}
