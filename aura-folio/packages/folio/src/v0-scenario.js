import {
  FolioKernel,
  MOCK_DSH_CONTEXT_SOURCE,
  V0_RUNTIME,
} from './kernel.js'
import { MockAckLost, MockDshProvider } from './mock-dsh-provider.js'

/**
 * The synthetic workspace shown by the V0 bench. A later native adapter will
 * supply the same shape from DSH; nothing in this file reads a real workspace.
 */
export const V0_WORKSPACE = Object.freeze({
  id: 'ws_mock_aurafolio',
  name: 'AuraRepo',
  path: 'aura-folio',
})

/**
 * The complete environment descriptor this mock DSH exposes to an executor.
 * It is deliberately data, not a capability probe: no real OS, shell or tool
 * is inspected or invoked when a story uses it.
 */
export const V0_ENVIRONMENT = Object.freeze({
  platform: 'windows',
  arch: 'x64',
  shell: 'pwsh',
  tools: Object.freeze(['read', 'write', 'pwsh']),
})

const DEFINITIONS = [
  {
    id: 'happy',
    label: '已通过',
    tone: 'verified',
    title: '确认升级后原有数据还在',
    description: '一次正常的升级检查：结果通过，费用也回来了。',
    taskTitle: '核对 Windows 升级路径',
    request: '检查 Windows 升级路径，确认升级后原有项目数据还在。',
    why: '升级可以重试，原有数据不能靠猜。',
    acceptance: [
      'mock 检查报告原有项目数据仍然保留。',
      '检查结果与实际费用分别记录。',
    ],
    resultSummary: 'mock 检查报告：原有项目数据仍然保留。',
  },
  {
    id: 'lost-ack',
    label: '待核对',
    tone: 'unknown',
    title: '后台没回执，先不重复提交',
    description: '对方可能已经收到，但回执丢了。留在待核对，不自动重做。',
    taskTitle: '核对后台任务是否已收到',
    request: '确认后台核对任务是否收到；没有回执时不要重复提交。',
    why: '没有回执不代表没有发生，重复提交可能做两次。',
    acceptance: [
      '提交状态记为待核对，不能写成成功或没发生。',
      '核对完成前不发起新一次提交，也不释放相关费用。',
    ],
    resultSummary: 'mock 检查报告：后台核对任务已经收到。',
  },
  {
    id: 'late-receipt',
    label: '已通过',
    tone: 'verified',
    title: '接上迟到的后台回执',
    description: '同一次提交先没有回执，后来收到领取确认；不新开任务，不重复扣费。',
    taskTitle: '核对后台任务与迟到回执',
    request: '确认后台是否收到核对任务；迟到的回执也要接在同一次提交上。',
    why: '迟到的确认仍然属于原来那次工作。',
    acceptance: [
      '迟到的领取确认接到原来的提交上。',
      '结果只出现一次，费用只结算一次。',
    ],
    resultSummary: 'mock 检查报告：后台核对任务已经完成。',
  },
  {
    id: 'failed-check',
    label: '未通过',
    tone: 'failed',
    title: '升级后原有数据没保住',
    description: 'mock 检查明确报告未通过；结果与费用都记录，不会写成完成。',
    taskTitle: '检查升级后的数据保留',
    request: '检查升级后的项目数据是否完整保留，若有缺失请如实给出结果。',
    why: '失败也是结果，不能写成已完成。',
    acceptance: [
      '检查未通过时必须如实报告。',
      '失败检查的实际费用也要单独记下。',
    ],
    resultSummary: 'mock 检查报告：原有项目数据没有完整保留。',
  },
  {
    id: 'missing-usage',
    label: '结果已出',
    tone: 'waiting',
    title: '检查已完成，费用还没回来',
    description: '结果和凭据已经到达；费用记录未到，不猜金额。',
    taskTitle: '核对升级后的数据保留',
    request: '检查升级后的项目数据，并核对这次检查产生了多少费用。',
    why: '有结果不等于已经知道花了多少。',
    acceptance: [
      '检查结果可以使用，但费用未到时不写一个猜测的金额。',
      '结果、凭据与费用各自有记录。',
    ],
    resultSummary: 'mock 检查报告：原有项目数据仍然保留。',
  },
  {
    id: 'duplicate',
    label: '已通过',
    tone: 'verified',
    title: '同一条完成通知来了两次',
    description: '领取、结果和费用各重放一次；只记一次结果和一次费用。',
    taskTitle: '核对重复到达的完成通知',
    request: '确认同一条完成通知重复到达时，只记录一次结果和一次费用。',
    why: '重复的通知不该变成两份结果或两笔费用。',
    acceptance: [
      '重复的领取、结果和费用通知不重复生效。',
      '最终结果与正常一次检查一致。',
    ],
    resultSummary: 'mock 检查报告：重复通知已被正确忽略。',
  },
  {
    id: 'cancel',
    label: '已取消',
    tone: 'quiet',
    title: '开始检查前就取消',
    description: '尚未交给执行者就取消，不产生费用。',
    taskTitle: '取消尚未开始的安装检查',
    request: '在安装检查开始前取消这次操作。',
    why: '还没开始的事情，应当能干净地停下。',
    acceptance: ['取消后没有交给执行者，也没有产生费用。'],
    resultSummary: null,
  },
]

export const V0_STORIES = Object.freeze(
  Object.fromEntries(DEFINITIONS.map((story) => {
    Object.freeze(story.acceptance)
    return [story.id, Object.freeze(story)]
  })),
)

export const V0_SCENARIOS = Object.freeze(DEFINITIONS.map((story) => story.id))

/**
 * UI navigation data only. It deliberately contains no raw ledger mechanics;
 * the selected session still reads every current fact through presentationOf.
 */
export const V0_SESSION_CATALOG = Object.freeze(
  DEFINITIONS.map(({ id, label, title, description, tone }) =>
    Object.freeze({ id, label, title, description, tone })),
)

function contextFor(story) {
  return {
    source: MOCK_DSH_CONTEXT_SOURCE,
    workspace: V0_WORKSPACE,
    session: { id: `ses_mock_${story.id}`, title: story.title },
    environment: V0_ENVIRONMENT,
    policy: { environmentInfo: 'full', permissions: 'full' },
  }
}

/**
 * Deterministic V0 bench stories. All of them run the real in-memory SQLite
 * ledger and MockDshProvider; only the outside world is simulated. The inherited
 * workspace/session snapshot and the full-access policy are mock data too.
 * Nothing here is a production scheduler or a native dispatch path.
 */
export function runV0Scenario(kernel, scenario, { provider } = {}) {
  if (!(kernel instanceof FolioKernel)) throw new TypeError('runV0Scenario needs a FolioKernel')
  if (!V0_SCENARIOS.includes(scenario)) throw new TypeError(`Unknown V0 scenario: ${scenario}`)
  const story = V0_STORIES[scenario]
  const mock =
    provider ??
    new MockDshProvider({
      installationId: V0_RUNTIME.installationId,
      now: () => kernel.now(),
    })
  const trace = []
  let ignored = 0
  const opened = kernel.openProject({
    runtime: V0_RUNTIME,
    title: story.title,
    goal: story.request,
    why: story.why,
    boundaries: [
      '只在 Folio V0 试验台里模拟，不读取或修改真实工作区。',
      '检查结果、费用和继承的工作区与会话都是 mock 数据，不是现实结论。',
    ],
    ceilingFen: 20000,
    inheritedContext: contextFor(story),
    workPackage: {
      title: story.taskTitle,
      objective: story.request,
      acceptanceCriteria: story.acceptance,
    },
  })
  const projectId = opened.view.project.id
  const prepared = kernel.prepareIntent(projectId, {
    requestId: `v0:${scenario}:request`,
    actionKey: `v0:${scenario}:one-small-thing`,
    summary:
      scenario === 'failed-check'
        ? '执行一次 mock 检查，并如实报告未通过'
        : `执行“${story.taskTitle}”，留下可复查的结果与费用`,
    estimatedFen: 1200,
  })
  const intent = prepared.intent
  trace.push('本次工作与验收依据已入账')

  if (scenario === 'cancel') {
    kernel.cancelIntent(projectId, intent.id)
    trace.push('在交出前收回，预留释放')
    return finish(kernel, projectId, scenario, trace, ignored)
  }

  kernel.recordHandoff(projectId, intent.id)
  trace.push('先写下「已交出」，再调用 mock')
  const losesAck = scenario === 'lost-ack' || scenario === 'late-receipt'
  try {
    mock.submit(intent, { loseAck: losesAck })
    trace.push('mock 接收并回了执')
  } catch (error) {
    if (!(error instanceof MockAckLost)) throw error
    kernel.markUnknown(projectId, intent.id, {
      reason: '提交调用没有拿到回执；不能据此断定对方没有收到。',
      code: error.code,
    })
    trace.push('回执丢了：记未知，预留冻结，不自动重发')
    if (scenario === 'lost-ack') {
      return finish(kernel, projectId, scenario, trace, ignored)
    }
    trace.push('之后核对到对方其实已经接收')
  }

  const apply = (event) => {
    const result = kernel.observeProviderEvent(projectId, event)
    if (result.ignored) {
      ignored += 1
      trace.push(`重复的 ${event.type} 被忽略`)
    }
    return result
  }

  const claimed = mock.claim(intent.id)
  apply(claimed)
  if (scenario === 'duplicate') apply(claimed)
  trace.push(scenario === 'late-receipt' ? '迟到的领取回执把未知接上了' : 'mock 提供者已领取')

  if (scenario === 'missing-usage') {
    const result = mock.result(intent.id, { summary: story.resultSummary })
    apply(result)
    if (scenario === 'duplicate') apply(result)
    trace.push('结果已核实；用量没到，预留仍然冻结')
    return finish(kernel, projectId, scenario, trace, ignored)
  }

  // The usage-before-result path exists in the contract as well. The bench's
  // ordinary stories keep the more common claimed → result → usage order.
  const result = mock.result(
    intent.id,
    scenario === 'failed-check'
      ? { outcome: 'failed', summary: story.resultSummary }
      : { summary: story.resultSummary },
  )
  apply(result)
  if (scenario === 'duplicate') apply(result)
  trace.push(
    scenario === 'failed-check'
      ? '结果已核实为失败；失败仍应结清真实占用'
      : '结果与凭据已进入账本',
  )

  const usage = scenario === 'failed-check' ? mock.usage(intent.id, { amountFen: 480 }) : mock.usage(intent.id)
  apply(usage)
  if (scenario === 'duplicate') apply(usage)
  trace.push('真实用量到达，预留结算为实耗')
  return finish(kernel, projectId, scenario, trace, ignored)
}

function finish(kernel, projectId, scenario, trace, ignored) {
  const snapshot = kernel.snapshot(projectId)
  return { ...snapshot, scenario, trace, ignored }
}
