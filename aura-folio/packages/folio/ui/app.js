const $ = (selector) => document.querySelector(selector)

const ui = {
  benchPanel: $('#benchPanel'),
  scenarioList: $('#scenarioList'),
  benchActive: $('#benchActive'),
  benchError: $('#benchError'),
  stage: $('.stage'),
  tailDock: $('#tailDock'),
  tail: $('#folioTail'),
  hint: $('#tailHint'),
  note: $('#folioNote'),
  noteClose: $('#noteClose'),
  noteSentence: $('#noteSentence'),
  noteContext: $('#noteContext'),
  noteWorkspace: $('#noteWorkspace'),
  noteAccess: $('#noteAccess'),
  noteResult: $('#noteResult'),
  openSheet: $('#openSheet'),
  sheetLayer: $('#sheetLayer'),
  sheetBackdrop: $('#sheetBackdrop'),
  sheet: $('#folioSheet'),
  sheetClose: $('#sheetClose'),
  sheetScroll: $('#sheetScroll'),
  sheetProjectTitle: $('#sheetProjectTitle'),
  sheetSentence: $('#sheetSentence'),
  statusBadge: $('#sheetStatusBadge'),
  sheetInherited: $('#sheetInherited'),
  railWorkspace: $('#railWorkspace'),
  railCount: $('#railCount'),
  railInherited: $('#railInherited'),
  sessionList: $('#sessionList'),
  sessionRequest: $('#sessionRequest'),
  sessionProgress: $('#sessionProgress'),
  sessionNext: $('#sessionNext'),
  detailsToggle: $('#detailsToggle'),
  detailsDrawer: $('#detailsDrawer'),
  sheetCeiling: $('#sheetCeiling'),
  budgetSpent: $('#budgetSpent'),
  budgetReserved: $('#budgetReserved'),
  budgetFree: $('#budgetFree'),
  budgetLegend: $('#sheetBudgetLegend'),
  sheetTabs: $('#sheetTabs'),
  sheetBody: $('#sheetBody'),
  ledgerStatus: $('#ledgerStatus'),
  panels: {
    overview: $('#panel-overview'),
    map: $('#panel-map'),
    history: $('#panel-history'),
    evidence: $('#panel-evidence'),
    trust: $('#panel-trust'),
  },
}

const STATUS_LABELS = {
  prepared: '已准备 · 尚未开始',
  handed: '已交出 · 等确认',
  claimed: '处理中',
  unknown: '待核对',
  result_confirmed: '结果已记下 · 等费用核对',
  settled: '已结算',
  cancelled: '执行前已取消',
}

const BASIS_LABELS = {
  exact: '精确用量回执',
  conservative: '提供者确认的保守结算值',
}

let state = null
let catalog = []
let activeTab = 'overview'
let noteOpen = false
let sheetOpen = false
let detailsOpen = false
let busy = false
let lastFocusBeforeSheet = null

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]
  })
}

function money(fen) {
  return `¥${(Number(fen || 0) / 100).toFixed(2)}`
}

function shortTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso || '')
  return date.toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function shortId(value) {
  const text = String(value || '')
  return text.length > 18 ? `${text.slice(0, 18)}…` : text
}

function latest(view) {
  return view.latestIntent || null
}

function statusLabel(status) {
  return STATUS_LABELS[status] || status || '还没有开始'
}

function showError(message) {
  ui.benchError.textContent = message
  ui.benchError.hidden = false
}

function clearError() {
  ui.benchError.hidden = true
  ui.benchError.textContent = ''
}

function setScenarioButtonsBusy(value) {
  // Keep the pressed control focusable while its scenario loads. Native
  // `disabled` drops focus to <body>, outside the open modal; the click
  // handlers already ignore requests while busy, and aria-disabled reports it.
  for (const button of [...ui.scenarioList.querySelectorAll('button'), ...ui.sessionList.querySelectorAll('button')]) {
    if (value) {
      button.setAttribute('aria-disabled', 'true')
    } else {
      button.removeAttribute('aria-disabled')
    }
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options)
  let payload = null
  try {
    payload = await response.json()
  } catch {
    // The visible error below is intentionally plain; no parser detail needed.
  }
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || `请求没有完成（${response.status}）`)
  }
  return payload
}

function setupScenarios(stories) {
  for (const scenario of stories) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'scenario'
    button.dataset.scenario = scenario.id
    button.dataset.tone = scenario.tone
    button.textContent = scenario.title
    button.title = scenario.description
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => runScenario(scenario.id))
    ui.scenarioList.append(button)

    const session = document.createElement('button')
    session.type = 'button'
    session.className = 'session-button'
    session.dataset.scenario = scenario.id
    session.dataset.tone = scenario.tone
    session.title = scenario.description
    session.setAttribute('aria-current', 'false')
    session.innerHTML = `
      <span class="session-title">${esc(scenario.title)}</span>
      <span class="session-state"><span class="session-tone" aria-hidden="true"></span>${esc(scenario.label)}</span>`
    session.addEventListener('click', () => runScenario(scenario.id))
    ui.sessionList.append(session)
  }
  ui.railCount.textContent = `${stories.length} 个`
}

async function runScenario(scenarioId) {
  if (busy) return
  if (scenarioId === state?.scenario) return
  busy = true
  setScenarioButtonsBusy(true)
  ui.scenarioList.setAttribute('aria-busy', 'true')
  ui.sessionList.setAttribute('aria-busy', 'true')
  clearError()
  try {
    const next = await requestJson('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Folio-Bench': '1' },
      body: JSON.stringify({ scenario: scenarioId }),
    })
    state = next
    if (!catalog.length && Array.isArray(next.catalog)) {
      catalog = next.catalog
      setupScenarios(catalog)
    }
    render()
    if (!sheetOpen && !noteOpen) openNote({ moveFocus: false })
  } catch (error) {
    showError(`没有切到这个会话状态：${error.message}`)
  } finally {
    busy = false
    setScenarioButtonsBusy(false)
    ui.scenarioList.removeAttribute('aria-busy')
    ui.sessionList.removeAttribute('aria-busy')
  }
}

async function loadInitialState() {
  setScenarioButtonsBusy(true)
  ui.benchActive.textContent = '正在读取模拟工作区与会话…'
  try {
    state = await requestJson('/api/state')
    catalog = Array.isArray(state.catalog) ? state.catalog : []
    setupScenarios(catalog)
    clearError()
    render()
    // Folio opens on the familiar workspace/session view. Closing it reveals
    // the quiet whale-tail entry; its note and advanced records stay optional.
    openSheet({ restoreTo: ui.tail })
  } catch (error) {
    showError(`试验台没有回应：${error.message}`)
    ui.benchActive.textContent = '这个地址连不到本机的 V0 试验台。'
  } finally {
    setScenarioButtonsBusy(false)
  }
}

function render() {
  if (!state?.view) return
  const { view } = state
  document.title = `Folio · ${view.sentence.text}`
  renderScenarios(state.scenario)
  renderTail(view)
  renderNote(view)
  renderSheet(view, state.events || [], state.ledger || { valid: false, count: 0 })
}

function renderScenarios(scenarioId) {
  for (const button of ui.scenarioList.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.scenario === scenarioId))
  }
  for (const button of ui.sessionList.querySelectorAll('button')) {
    button.setAttribute('aria-current', button.dataset.scenario === scenarioId ? 'page' : 'false')
  }
  const active = catalog.find((scenario) => scenario.id === scenarioId)
  ui.benchActive.textContent = active
    ? active.description
    : '选一个会话状态，看同一份账本怎样留下痕迹。'
}

function updateTailLabel() {
  const sentence = state?.view?.sentence?.text || ''
  ui.tail.setAttribute(
    'aria-label',
    noteOpen ? '收起当前会话便笺' : `打开当前会话便笺。${sentence}`,
  )
}

function renderTail(view) {
  ui.hint.textContent = view.sentence.text
  updateTailLabel()
}

function renderNote(view) {
  const context = inheritedOf(view)
  const current = primaryState(view)
  ui.noteSentence.textContent = view.sentence.text
  ui.noteContext.textContent = `当前会话：${context.session.title}`
  ui.noteWorkspace.textContent = context.workspace.name
  ui.noteWorkspace.title = `${context.workspace.name} / ${context.workspace.path}`
  ui.noteAccess.textContent = accessLabel(context)
  ui.noteResult.textContent = current.label
}

function inheritedOf(view) {
  return view.project.inheritedContext
}

function accessLabel(context) {
  return context.policy.permissions === 'full' ? '完全访问' : '见核对记录'
}

function primaryState(view) {
  const item = latest(view)
  if (!item) {
    return {
      tone: 'quiet',
      label: '尚未开始',
      progress: '还没有开始，第一项检查尚未执行。',
      next: '等待开始；目前不需要你操作。',
    }
  }
  switch (item.status) {
    case 'unknown':
      return {
        tone: 'unknown',
        label: '待核对',
        progress: '没有拿到回执，不能当成成功，也不能当成没有发生；不会自动重做。',
        next: '等待回执核对；目前不需要你操作。',
      }
    case 'result_confirmed':
      return {
        tone: 'waiting',
        label: '结果已出',
        progress: `${item.resultSummary || '检查已经完成。'}费用记录还没到，这里不填猜测的金额。`,
        next: '等待费用记录；目前不需要你操作。',
      }
    case 'claimed':
      return {
        tone: 'working',
        label: '处理中',
        progress: '已经交给执行者处理，结果还没有回来。',
        next: '等待结果；目前不需要你操作。',
      }
    case 'handed':
      return {
        tone: 'working',
        label: '等待接收',
        progress: '已经交给执行者，正在等它确认接收。',
        next: '等待确认；目前不需要你操作。',
      }
    case 'prepared':
      return {
        tone: 'ready',
        label: '准备中',
        progress: '开始前的准备已经就绪，还没有交给执行者。',
        next: '等待开始；目前不需要你操作。',
      }
    case 'cancelled':
      return {
        tone: 'quiet',
        label: '已取消',
        progress: '这次检查在执行前取消了，没有交给执行者，也没有产生费用。',
        next: '无需操作。',
      }
    case 'settled': {
      const passed = item.outcome === 'passed'
      return {
        tone: passed ? 'verified' : 'failed',
        label: passed ? '已通过' : '未通过',
        progress: passed
          ? `${item.resultSummary || '检查已经完成。'}结果和费用都已记下。`
          : `${item.resultSummary || '检查已经完成。'}这次检查没有通过；结果和费用都已记下。`,
        next: passed
          ? '无需操作。想核对依据，可以展开下面的记录。'
          : '回到 DSH 会话查看原因并决定下一步。',
      }
    }
    default:
      return {
        tone: 'quiet',
        label: '处理中',
        progress: view.sentence.text,
        next: '等待这次会话的下一步。',
      }
  }
}

function inheritedItems(context) {
  return `
    <div><dt>工作区</dt><dd>${esc(context.workspace.name)} <span>/ ${esc(context.workspace.path)}</span></dd></div>
    <div><dt>会话 ID</dt><dd class="context-id">${esc(context.session.id)}</dd></div>
    <div><dt>环境信息</dt><dd>${context.policy.environmentInfo === 'full' ? '完整' : '见记录'}</dd></div>
    <div><dt>权限</dt><dd>${esc(accessLabel(context))}</dd></div>`
}

function environmentItems(context) {
  const environment = context.environment
  const toolLabels = { read: '读取文件', write: '写入文件', pwsh: '运行 PowerShell' }
  const tools = environment.tools.map((tool) => toolLabels[tool] ?? tool).join('、')
  return `
    <div><dt>运行环境</dt><dd>${esc(environment.platform === 'windows' ? 'Windows' : environment.platform)} · ${esc(environment.arch)}</dd></div>
    <div><dt>终端</dt><dd>${esc(environment.shell === 'pwsh' ? 'PowerShell' : environment.shell)} <span>· ${esc(environment.shell)}</span></dd></div>
    <div><dt>可用工具</dt><dd>${esc(tools)} <span>· ${environment.tools.length} 项</span></dd></div>
    <div><dt>使用方式</dt><dd>随任务直接使用 <span>· 不逐次审批</span></dd></div>`
}

function renderSheet(view, events, ledger) {
  const context = inheritedOf(view)
  const current = primaryState(view)
  ui.sheetProjectTitle.textContent = context.session.title
  ui.sheetSentence.textContent = view.sentence.text
  ui.statusBadge.dataset.tone = current.tone
  ui.statusBadge.innerHTML = `<span class="status-tone" aria-hidden="true"></span>${esc(current.label)}`
  ui.sessionRequest.textContent = view.charter.goal
  ui.sessionProgress.textContent = current.progress
  ui.sessionNext.textContent = current.next

  ui.railWorkspace.innerHTML = `
    <span class="workspace-glyph" aria-hidden="true"></span>
    <span>
      <strong>${esc(context.workspace.name)}</strong>
      <small>${esc(context.workspace.path)}</small>
    </span>`
  ui.railInherited.innerHTML = inheritedItems(context)
  ui.sheetInherited.innerHTML = inheritedItems(context)

  ui.sheetCeiling.textContent = money(view.budget.ceilingFen)

  const ceiling = Math.max(1, view.budget.ceilingFen)
  const spentPercent = Math.min(100, (view.budget.spentFen / ceiling) * 100)
  const reservedPercent = Math.min(100 - spentPercent, (view.budget.reservedFen / ceiling) * 100)
  ui.budgetSpent.style.width = `${spentPercent}%`
  ui.budgetReserved.style.width = `${reservedPercent}%`
  ui.budgetFree.style.width = `${Math.max(0, 100 - spentPercent - reservedPercent)}%`
  ui.budgetSpent.style.display = view.budget.spentFen > 0 ? 'block' : 'none'
  ui.budgetReserved.style.display = view.budget.reservedFen > 0 ? 'block' : 'none'
  ui.budgetLegend.textContent = `已用 ${money(view.budget.spentFen)} · 预留 ${money(view.budget.reservedFen)} · 可用 ${money(view.budget.availableFen)}`

  if (ledger.valid) {
    ui.ledgerStatus.textContent = `记录核对通过 · ${ledger.count} 条 · 仅 mock`
    ui.ledgerStatus.className = ''
  } else {
    ui.ledgerStatus.textContent = `账本链校验失败：${ledger.reason || '链路不完整'}`
    ui.ledgerStatus.className = 'is-bad'
  }

  ui.panels.overview.innerHTML = renderOverview(view)
  ui.panels.map.innerHTML = renderMap(view)
  ui.panels.history.innerHTML = renderHistory(view, events)
  ui.panels.evidence.innerHTML = renderEvidence(view)
  ui.panels.trust.innerHTML = renderTrust(view)
  activateTab(activeTab, { moveFocus: false, animate: false })
  setDetails(detailsOpen)
}

function renderOverview(view) {
  const item = latest(view)
  const wp = view.workPackage
  const criteria = wp.acceptanceCriteria
    .map((criterion) => `<li>${esc(criterion)}</li>`)
    .join('')
  let banner = ''
  if (item?.status === 'unknown') {
    banner = `
      <div class="result-banner is-unknown">
        <span class="result-mark" aria-hidden="true">?</span>
        <div class="result-copy">
          <strong>这里不能写成成功，也不能写成没发生</strong>
          <p>${esc(item.unknownReason || '没有拿到回执。')} 这笔动作没有被自动重发，${money(item.estimatedFen)} 仍是冻结的预留。</p>
        </div>
      </div>`
  } else if (item?.resultAt && item?.outcome) {
    const passed = item.outcome === 'passed'
    const waiting = item.status === 'result_confirmed'
    const title = waiting
      ? passed
        ? '结果已记下；费用还待核对'
        : '失败已记下；费用还待核对'
      : passed
        ? '最近结果：检查通过'
        : '最近结果：检查没有通过'
    const copy = waiting
      ? '有凭据但没有可核对的用量回执，预留先冻结，不凭猜测结算。'
      : passed
        ? '账本记下了一份支持结论的 mock 凭据；这不是生产环境的真实检验。'
        : '账本记下了一份反驳结论的 mock 凭据；失败没有被写成完成。'
    banner = `
      <div class="result-banner ${passed ? '' : 'is-failed'}">
        <span class="result-mark" aria-hidden="true">${passed ? '✓' : '!'}</span>
        <div class="result-copy">
          <strong>${esc(title)}</strong>
          <p>${esc(copy)}</p>
        </div>
      </div>`
  } else if (item?.status === 'cancelled') {
    banner = `
      <div class="result-banner is-quiet">
        <span class="result-mark" aria-hidden="true">↩</span>
        <div class="result-copy">
          <strong>这次没有交给执行者</strong>
          <p>${esc(item.cancelReason || '在交出前收回。')} 预留已经全额释放，没有发生会产生费用的动作。</p>
        </div>
      </div>`
  }
  return `
    <section class="paper-section">
      <div class="section-head"><span class="section-index">01</span><h3>这一件小事</h3></div>
      <h4 class="work-title">${esc(wp.title)}</h4>
      <p class="paper-copy">${esc(wp.objective)}</p>
      <ul class="criteria">${criteria}</ul>
      ${banner}
    </section>
    <hr class="rule" />
    <section class="paper-section">
      <div class="section-head"><span class="section-index">02</span><h3>钱没有被混在一起</h3></div>
      <div class="money-strip" aria-label="预算的三个位置">
        <div class="money-cell"><span>已结算的实耗</span><strong>${money(view.budget.spentFen)}</strong></div>
        <div class="money-cell"><span>仍在冻结的预留</span><strong>${money(view.budget.reservedFen)}</strong></div>
        <div class="money-cell"><span>Charter 内仍可用</span><strong>${money(view.budget.availableFen)}</strong></div>
      </div>
      <p class="quiet-note">预留不是花费。只有结果之外的用量回执到达，账本才把预留的一部分记为实耗，并释放未用部分。</p>
    </section>`
}

function intentMapState(item) {
  if (!item) return 'quiet'
  if (item.status === 'unknown') return 'unknown'
  if (item.status === 'settled') return item.outcome === 'failed' ? 'failed' : 'verified'
  if (item.status === 'cancelled') return 'quiet'
  return 'working'
}

function renderMap(view) {
  const item = latest(view)
  const evidence = view.evidence.at(-1)
  const evidenceConclusion = evidence
    ? evidence.conclusion === 'supports'
      ? '最近一份支持结论；只供试验台演示。'
      : '最近一份反驳结论；失败已被记下。'
    : '还没有凭据。空白不是通过。'
  const itemTitle = item ? statusLabel(item.status) : '还没有意图'
  const itemDetail = item
    ? `预留 ${money(item.estimatedFen)}${item.runId ? ' · 已有领取回执' : ''}${item.resultAt ? (item.outcome === 'passed' ? ' · 结果通过' : ' · 结果失败') : ''}${item.actualFen !== undefined ? ' · 已结清' : ''}`
    : '账本里还没有一件被许可的小事。'
  return `
    <p class="map-intro">这张图只连接账本里已经写下的事实。箭头表示归属与引用，不表示系统会在无人发话时自动向前走。</p>
    <ol class="map-flow" aria-label="托付到凭据的关系图">
      <li class="map-node" data-state="verified">
        <span class="map-kind">CHARTER</span>
        <strong>托付</strong>
        <p>charter@${view.charter.version} · 上限 ${money(view.budget.ceilingFen)} · ${view.charter.boundaries.length} 条边界</p>
      </li>
      <li class="map-node" data-state="verified">
        <span class="map-kind">BASELINE</span>
        <strong>怎样算数</strong>
        <p>baseline@${view.baseline.version} · ${view.baseline.conditions.length} 条验收条件</p>
      </li>
      <li class="map-node" data-state="working">
        <span class="map-kind">WORK PACKAGE</span>
        <strong>${esc(view.workPackage.title)}</strong>
        <p>有界工包 v${view.workPackage.version} · 不越过 Charter</p>
      </li>
      <li class="map-node" data-state="${intentMapState(item)}">
        <span class="map-kind">ONE SMALL THING</span>
        <strong>${esc(itemTitle)}</strong>
        <p>${esc(itemDetail)}</p>
      </li>
      <li class="map-node" data-state="${evidence ? (evidence.conclusion === 'supports' ? 'verified' : 'failed') : 'quiet'}">
        <span class="map-kind">EVIDENCE</span>
        <strong>${view.evidence.length} 份凭据</strong>
        <p>${esc(evidenceConclusion)}</p>
      </li>
    </ol>
    <p class="map-foot">结果、凭据、费用各在账本里。它们相关，但不能互相代替。</p>`
}

function describeHistoryEvent(event, previousType, view, hadEarlierResult) {
  const data = event.data || {}
  switch (event.type) {
    case 'project.opened':
      return {
        title: '立下托付',
        detail: `Charter v${data.charter.version} 与 Baseline v${data.baseline.version} 一起写进账本；上限 ${money(data.charter.ceilingFen)}。`,
        tone: 'quiet',
      }
    case 'intent.prepared':
      return {
        title: '预留并许可了一件有界小事',
        detail: `${data.intent.summary} · 从可用边界中预留 ${money(data.intent.estimatedFen)}。`,
        tone: 'working',
      }
    case 'intent.handed':
      return {
        title: '先记下已交出，再调用 mock 入口',
        detail: '本次入口由 mock 扮演。这个顺序让「没拿到回执」不会被误写成「没有发生」。',
        tone: 'working',
      }
    case 'intent.uncertain':
      return {
        title: '回执没到，记为未知',
        detail: `${data.reason || '没有拿到回执。'} 预留继续冻结，没有自动重发。`,
        tone: 'unknown',
      }
    case 'intent.claimed':
      return {
        title: 'mock 提供者确认领取',
        detail: previousType === 'intent.uncertain'
          ? '迟到的领取回执接上了此前记为未知的同一个意图；没有新开意图。'
          : '对方回了可识别的接收回执。领取本身还不是结果。',
        tone: 'provider',
      }
    case 'intent.result':
      return {
        title: `记下一条结果：${data.outcome === 'passed' ? '通过' : '未通过'}`,
        detail: `${data.summary} 凭据已经进入账本；结果与实际费用仍分开记录。`,
        tone: data.outcome === 'passed' ? 'provider' : 'failed',
      }
    case 'intent.usage-reported':
      return {
        title: '用量回执到达',
        detail: `${money(data.amountFen)} · ${BASIS_LABELS[data.basis] || data.basis}。${hadEarlierResult ? '结果已在账本里，所以这笔在同一个事务中结算。' : '结果还没到，先记下、不结算。'}`,
        tone: 'provider',
      }
    case 'intent.settled': {
      const intent = view.intents.find((entry) => entry.id === data.intentId)
      const released = intent ? intent.estimatedFen - data.amountFen : 0
      return {
        title: '预留结算为实耗',
        detail: `实耗 ${money(data.amountFen)}，原来多预留的 ${money(released)} 被释放。`,
        tone: 'settled',
      }
    }
    case 'intent.cancelled':
      return {
        title: '在交出前收回',
        detail: `${data.reason || '还没有交给执行者。'} 这笔预留全额释放。`,
        tone: 'quiet',
      }
    default:
      return { title: event.type, detail: '一条尚未映射成自然语言的账本记录。', tone: 'quiet' }
  }
}

function renderHistory(view, events) {
  const rows = []
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    const previousType = index > 0 ? events[index - 1].type : ''
    const hadEarlierResult = event.type === 'intent.usage-reported' && events
      .slice(0, index)
      .some((earlier) => earlier.type === 'intent.result' && earlier.data?.intentId === event.data?.intentId)
    const description = describeHistoryEvent(event, previousType, view, hadEarlierResult)
    rows.push(`
      <li class="history-item" data-tone="${esc(description.tone)}">
        <span class="history-dot" aria-hidden="true"></span>
        <div class="history-main">
          <strong>${esc(description.title)}</strong>
          <p>${esc(description.detail)}</p>
        </div>
        <time class="history-time" datetime="${esc(event.at)}">${esc(shortTime(event.at))}</time>
      </li>`)
  }
  return `
    <p class="history-intro">这是账本里的全部经过，从最早到最近。每次刷新都从这些事件重算，没有另一张独立的状态表。</p>
    <ol class="history-list">${rows.join('')}</ol>`
}

function renderEvidence(view) {
  if (view.evidence.length === 0) {
    return `
      <p class="evidence-intro">凭据是受约束的观察，不是一句「我觉得可以」。这里没有任何真实世界的检查，只有 mock 试验台的数据。</p>
      <div class="empty-state">
        <strong>还没有凭据。</strong>
        <p>空白不是通过。失败、未知、尚未检查，都不能被写成「已核实」。</p>
      </div>`
  }
  const cards = view.evidence.map((evidence) => {
    const supports = evidence.conclusion === 'supports'
    return `
      <article class="evidence-card">
        <div class="evidence-top">
          <span class="conclusion-pill ${supports ? 'supports' : 'contradicts'}">${supports ? '支持结论' : '反驳结论'}</span>
          <span class="evidence-intent">${esc(view.workPackage.title)} · mock 凭据</span>
        </div>
        <p class="evidence-summary">${esc(evidence.summary)}</p>
        <dl class="evidence-meta">
          <dt>方法</dt><dd>${esc(evidence.method)}</dd>
          <dt>范围</dt><dd>${esc(evidence.scope)}</dd>
          <dt>来源</dt><dd>${esc(view.project.runtime.kind)} / ${esc(view.project.runtime.installationId)}</dd>
          <dt>账本指纹</dt><dd class="fingerprint">${esc(evidence.fingerprint)}</dd>
        </dl>
      </article>`
  })
  return `
    <p class="evidence-intro">凭据是受约束的观察，不是一句「我觉得可以」。以下每一份都来自 mock，只用于演示账本怎样保存证据；它们不是现实检查结果。</p>
    ${cards.join('')}`
}

function renderTrust(view) {
  const context = inheritedOf(view)
  const boundaries = view.charter.boundaries.map((boundary) => `<li>${esc(boundary)}</li>`).join('')
  const conditions = view.baseline.conditions.map((condition) => `<li>${esc(condition)}</li>`).join('')
  const decisions = view.decisions.map((decision) => {
    const user = decision.by?.kind === 'user'
    let title = decision.chosen
    let detail = `对象：${decision.subject || '未注明'}`
    if (decision.kind === 'entrust') {
      title = '登记这次工作与验收依据'
      detail = `记下目标、完成条件与费用上限；内部记录版本 ${view.charter.version}。`
    } else if (decision.kind === 'allow') {
      title = '为这次执行预留费用'
      detail = `${decision.chosen}。依据：${(decision.basis || []).join('、')}。`
    }
    return `
      <li class="decision-item">
        <span class="decision-who">${user ? '你' : `规则 · ${esc(decision.by?.id || decision.by?.name || 'rule')}`}</span>
        <div class="decision-what">
          <strong>${esc(title)}</strong>
          <p>${esc(detail)}</p>
          <p class="decision-id">记录 ${esc(decision.id)}</p>
        </div>
      </li>`
  })
  return `
    <section class="paper-section">
      <div class="section-head"><span class="section-index">01</span><h3>从 DSH 继承的上下文</h3></div>
      <p class="quiet-note">这是 mock 快照，用来演示 Folio 将从 DSH 带入什么。目前没有读取或连接真实 DSH；同一份快照也会随任务一起交给模拟执行者。</p>
      <dl class="inherited-detail">${inheritedItems(context)}</dl>
      <p class="criteria-title">模拟执行者收到的环境与访问</p>
      <dl class="inherited-detail inherited-environment">${environmentItems(context)}</dl>
      <p class="quiet-note">默认继承完整环境信息和完全访问权限，随任务直接使用，不逐次审批。Folio 不把审批当成日常使用方式；只有真正需要用户决定的事情才浮上来。这些字段只是 mock 数据，不是已接通的真实工具或权限。</p>
    </section>
    <hr class="rule" />
    <section class="paper-section">
      <div class="section-head"><span class="section-index">02</span><h3>这次要达成什么</h3></div>
      <p class="trust-quote">${esc(view.charter.goal)}</p>
      <p class="trust-why">${esc(view.charter.why)}</p>
      <p class="criteria-title">怎样算完成</p>
      <ul class="criteria">${conditions}</ul>
      <p class="quiet-note">下面的范围只说明 V0 mock 的边界，不是对真实工具能力的限制：</p>
      <ul class="boundary-list">${boundaries}</ul>
    </section>
    <hr class="rule" />
    <section class="paper-section">
      <div class="section-head"><span class="section-index">03</span><h3>账本里的规则记录</h3></div>
      <ul class="decision-list">${decisions.join('')}</ul>
      <p class="quiet-note">这些是 mock 的预算与记账规则，不是工具权限闸门，也不是现实用户的授权记录。</p>
    </section>`
}

function setDetails(open) {
  detailsOpen = Boolean(open)
  ui.detailsDrawer.hidden = !detailsOpen
  ui.detailsToggle.setAttribute('aria-expanded', String(detailsOpen))
  const chevron = ui.detailsToggle.querySelector('.details-chevron')
  if (chevron) chevron.textContent = detailsOpen ? '⌃' : '⌄'
}

function activateTab(name, { moveFocus = true, animate = true } = {}) {
  if (!ui.panels[name]) return
  activeTab = name
  for (const tab of ui.sheetTabs.querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.tab === name
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
    if (selected && moveFocus) tab.focus()
  }
  for (const [key, panel] of Object.entries(ui.panels)) {
    panel.hidden = key !== name
    if (key === name && animate) {
      panel.style.animation = 'none'
      // Restart a short, finite paper fade only when a tab changes.
      void panel.offsetWidth
      panel.style.animation = ''
    }
  }
}

function showHint() {
  if (!state || noteOpen || sheetOpen) return
  ui.hint.textContent = state.view.sentence.text
  ui.hint.hidden = false
}

function hideHint() {
  ui.hint.hidden = true
}

function openNote({ moveFocus = false } = {}) {
  if (!state) return
  noteOpen = true
  ui.note.hidden = false
  ui.tail.setAttribute('aria-expanded', 'true')
  hideHint()
  updateTailLabel()
  if (moveFocus) ui.openSheet.focus()
}

function closeNote({ restoreFocus = false } = {}) {
  if (!noteOpen) return
  noteOpen = false
  ui.note.hidden = true
  ui.tail.setAttribute('aria-expanded', 'false')
  updateTailLabel()
  if (restoreFocus) ui.tail.focus()
}

function openSheet({ restoreTo = null } = {}) {
  if (!state) return
  lastFocusBeforeSheet = restoreTo ?? (
    document.activeElement instanceof HTMLElement ? document.activeElement : ui.openSheet
  )
  sheetOpen = true
  hideHint()
  ui.sheetLayer.hidden = false
  ui.benchPanel.inert = true
  ui.stage.inert = true
  ui.tailDock.inert = true
  setDetails(false)
  activateTab('overview', { moveFocus: false })
  ui.sheet.scrollTop = 0
  ui.sheetScroll.scrollTop = 0
  ui.sheetBody.scrollTop = 0
  ui.sheet.focus()
}

function closeSheet() {
  if (!sheetOpen) return
  sheetOpen = false
  ui.sheetLayer.hidden = true
  ui.benchPanel.inert = false
  ui.stage.inert = false
  ui.tailDock.inert = false
  const returnTo = lastFocusBeforeSheet
  lastFocusBeforeSheet = null
  if (returnTo && document.contains(returnTo) && !returnTo.hidden) returnTo.focus()
  else ui.tail.focus()
}

function bindInteractions() {
  ui.tail.addEventListener('pointerenter', () => {
    if (!noteOpen && !sheetOpen) showHint()
  })
  ui.tail.addEventListener('pointerleave', () => {
    if (document.activeElement !== ui.tail) hideHint()
  })
  ui.tail.addEventListener('focus', () => {
    if (!noteOpen && !sheetOpen) showHint()
  })
  ui.tail.addEventListener('blur', () => {
    if (!ui.tail.matches(':hover')) hideHint()
  })
  ui.tail.addEventListener('click', (event) => {
    event.stopPropagation()
    if (sheetOpen) return
    if (noteOpen) {
      closeNote({ restoreFocus: true })
    } else {
      openNote({ moveFocus: event.detail === 0 })
    }
  })
  ui.noteClose.addEventListener('click', () => closeNote({ restoreFocus: true }))
  ui.openSheet.addEventListener('click', () => openSheet())
  ui.sheetClose.addEventListener('click', closeSheet)
  ui.sheetBackdrop.addEventListener('click', closeSheet)
  ui.detailsToggle.addEventListener('click', () => setDetails(!detailsOpen))

  ui.sheetTabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[role="tab"]')
    if (tab && ui.sheetTabs.contains(tab)) activateTab(tab.dataset.tab)
  })
  ui.sheetTabs.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const tabs = [...ui.sheetTabs.querySelectorAll('[role="tab"]')]
    const index = tabs.indexOf(document.activeElement)
    if (index < 0) return
    event.preventDefault()
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = tabs.length - 1
    activateTab(tabs[next].dataset.tab, { moveFocus: true, animate: false })
  })

  document.addEventListener('pointerdown', (event) => {
    if (!noteOpen || sheetOpen) return
    if (ui.note.contains(event.target) || ui.tail.contains(event.target)) return
    closeNote({ restoreFocus: false })
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    if (sheetOpen) {
      event.preventDefault()
      closeSheet()
    } else if (noteOpen) {
      event.preventDefault()
      closeNote({ restoreFocus: true })
    } else if (!ui.hint.hidden) {
      hideHint()
    }
  })

  // Keep keyboard focus inside the modal paper while it is open. The rest of
  // the page is inert, and this also handles Shift+Tab from the dialog root.
  ui.sheet.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !sheetOpen) return
    const focusables = [...ui.sheet.querySelectorAll(
      'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
    )].filter((element) => !element.hidden && element.offsetParent !== null)
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === ui.sheet)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  })
}

bindInteractions()
void loadInitialState()
