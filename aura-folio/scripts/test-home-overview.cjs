'use strict'

/**
 * The home overview is rendered with desktop React from the real rail module.
 * These checks pin its local-only "last opened" clock, its Timeline roll-up,
 * and the fact that a card forwards its own session to the existing opener.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const root = path.resolve(__dirname, '..')
const desktopRequire = createRequire(path.join(root, 'folio-desktop', 'package.json'))
const React = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')

let definition
const values = new Map()
const localStorage = {
  getItem(key) { return values.has(key) ? values.get(key) : null },
  setItem(key, value) { values.set(key, String(value)) },
  removeItem(key) { values.delete(key) },
  clear() { values.clear() },
}
const sandbox = {
  window: {
    __ModuleLoader__: { load(value) { definition = value } },
    localStorage,
  },
  console,
}
vm.createContext(sandbox)
vm.runInContext(fs.readFileSync(path.join(root, 'packages', 'rail', 'client.js'), 'utf8'), sandbox, {
  filename: 'packages/rail/client.js',
})
assert.equal(definition.id, '@aurafolio/rail')
definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
const home = sandbox.window.__aurafHome
assert.ok(home, 'the home helpers and component are exposed from the real rail module')
const Overview = home.overview
assert.equal(typeof Overview, 'function')

let passed = 0
const checks = []
function check(name, run) {
  checks.push({ name, run })
}

function findElements(node, predicate, out) {
  const found = out || []
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, found)
    return found
  }
  if (!node || typeof node !== 'object' || !node.props) return found
  if (predicate(node)) found.push(node)
  findElements(node.props.children, predicate, found)
  return found
}

check('elapsed text floors and spells days, hours and minutes', () => {
  assert.equal(home.durationText(-1), '不到 1 分钟')
  assert.equal(home.durationText(59_999), '不到 1 分钟')
  assert.equal(home.durationText(60_000), '1 分钟')
  assert.equal(home.durationText(3_599_999), '59 分钟')
  assert.equal(home.durationText(3_600_000), '1 小时')
  assert.equal(home.durationText(7_500_000), '2 小时 5 分钟')
  assert.equal(home.durationText(86_400_000), '1 天')
  assert.equal(home.durationText(2 * 86_400_000 + 3 * 3_600_000), '2 天 3 小时')
  assert.equal(home.durationText(365 * 86_400_000), '1 年')
})

check('the return gap is read once per page load, then stored for the next visit', () => {
  assert.ok(Number(values.get(home.keys.lastVisit)) > 0, 'loading the rail module records the visit before any overview mounts')
  assert.ok(sandbox.window.__aurafHomeVisitV1 && typeof sandbox.window.__aurafHomeVisitV1 === 'object')
  values.clear()
  home.resetReturnGap()
  assert.equal(home.readReturnGap(1_000_000), null, 'first visit has no made-up previous time')
  assert.equal(values.get(home.keys.lastVisit), '1000000')
  assert.equal(home.readReturnGap(2_000_000), null, 'a re-render or tick does not advance the previous visit')
  assert.equal(values.get(home.keys.lastVisit), '1000000', 'the same document keeps the visit it recorded at load')
  home.resetReturnGap()
  assert.equal(home.readReturnGap(4_600_000), 3_600_000, 'the next page load reads the earlier visit and records now')
  values.set(home.keys.lastVisit, 'not a timestamp')
  home.resetReturnGap()
  assert.equal(home.readReturnGap(5_000), null, 'corrupt local data falls back instead of showing NaN')
  values.set(home.keys.lastVisit, '9000')
  home.resetReturnGap()
  assert.equal(home.readReturnGap(5_000), null, 'a backwards device clock is not shown as negative elapsed time')
  assert.equal(values.get(home.keys.lastVisit), '5000')
})

check('per-session open times are local, tolerant of bad JSON, and bounded', () => {
  values.clear()
  assert.deepEqual({ ...home.readOpenedSessions() }, {})
  home.rememberSessionOpened('s1', 100)
  home.rememberSessionOpened('s2', 200)
  assert.deepEqual({ ...home.readOpenedSessions() }, { s1: 100, s2: 200 })
  values.set(home.keys.opened, '{broken')
  assert.deepEqual({ ...home.readOpenedSessions() }, {})
  for (let index = 0; index < 205; index++) home.rememberSessionOpened('bulk-' + index, index + 1)
  const kept = home.readOpenedSessions()
  assert.equal(Object.keys(kept).length, 200)
  assert.equal(Object.prototype.hasOwnProperty.call(kept, 'bulk-0'), false, 'the oldest record is dropped past the bound')
  assert.equal(kept['bulk-204'], 205)
})

const activeTree = {
  id: 'tree-active',
  title: '交付首页',
  tasks: [
    { id: 'p', parent: null, title: '核心', status: 'active', priority: 'P1', timeShare: 1, done: [0, 1] },
    { id: 'p1', parent: 'p', title: '已完成', status: 'done', timeShare: 1, done: [1, 2] },
    { id: 'p2', parent: 'p', title: '完成验收', status: 'active', timeShare: 1, done: [1, 4] },
    { id: 'q', parent: null, title: '写文档', status: 'pending', priority: 'P2', timeShare: 2, done: [1, 5] },
    { id: 'old', parent: null, title: '旧任务', status: 'retired', timeShare: 99, done: [0, 1] },
  ],
}
const timelineSession = {
  id: 's1',
  title: '构建首页',
  updatedAt: 2_000_000_000_000 - 10 * 86_400_000,
  projectionValues: {
    timeline: {
      activeTreeId: 'tree-active',
      trees: [
        { id: 'finished', title: '另一棵树', tasks: [{ id: 'f', parent: null, title: '完成', status: 'done', done: [1, 1], timeShare: 1 }] },
        activeTree,
      ],
    },
  },
}

check('Timeline uses the official weighted roll-up and next leaf', () => {
  const brief = home.timelineBrief(timelineSession)
  assert.equal(brief.title, '交付首页')
  assert.equal(brief.status, 'active')
  assert.equal(brief.statusLabel, '进行中')
  assert.equal(brief.percent, 34, '(0.625 + 2 × 0.2) / 3 = 0.3416…, floored for display')
  assert.equal(brief.next, '完成验收')
  assert.equal(brief.nextStatus, 'active')

  const done = home.timelineBrief({
    projectionValues: { timeline: { activeTreeId: 't', trees: [{ id: 't', title: '全完', tasks: [
      { id: 'root', parent: null, title: '根', status: 'active', timeShare: 1, done: [0, 1] },
      { id: 'leaf', parent: 'root', title: '叶', status: 'done', timeShare: 1, done: [1, 2] },
    ] }] } },
  })
  assert.equal(done.percent, 100, 'a parent whose leaves are all done shows 100%')
  assert.equal(done.status, 'done')
  assert.equal(done.next, '')

  const onlyRetired = home.timelineBrief({
    projectionValues: { timeline: { trees: [{ id: 't', tasks: [{ id: 'old', parent: null, status: 'retired', done: [0, 1] }] }] } },
  })
  assert.equal(onlyRetired, null, 'retired tasks are not shown as progress')
  assert.equal(home.timelineBrief({ projectionValues: {} }), null)
  assert.equal(home.timelineBrief({ projectionValues: { timeline: { trees: 'garbage' } } }), null)
})

check('next task follows the official user priority queue, inheritance and eligibility rules', () => {
  const task = (id, parent, status, priority) => {
    const value = { id, parent, title: id, status }
    if (priority !== undefined) value.priority = priority
    return value
  }
  const ordered = home.prioritizedTimelineTasks([
    task('p2-first', null, 'active', 'P2'),
    task('p0-a', null, 'pending', 'P0'),
    task('p1-a', null, 'active', 'P1'),
    task('p0-b', null, 'active', 'P0'),
    task('no-priority', null, 'active'),
  ])
  assert.deepEqual(Array.from(ordered, (item) => item.id), ['p0-a', 'p0-b', 'p1-a', 'p2-first'],
    'priority order wins over active before pending, ties keep task order, and unprioritized work is omitted')

  const filtered = home.prioritizedTimelineTasks([
    task('parent', null, 'active', 'P0'),
    task('child', 'parent', 'pending'),
    task('blocked', null, 'blocked', 'P0'),
    task('paused', null, 'paused', 'P0'),
    task('done', null, 'done', 'P0'),
    task('retired', null, 'retired', 'P0'),
  ])
  assert.deepEqual(Array.from(filtered, (item) => item.id), ['child'],
    'only active or pending leaves qualify; parents, blocked, paused, done and retired never become next')

  const inherited = home.prioritizedTimelineTasks([
    task('root', null, 'active', 'P2'),
    task('inherited-child', 'root', 'pending'),
    task('urgent', null, 'active', 'P0'),
    task('override', 'root', 'active', 'P1'),
    task('retired-root', null, 'retired', 'P0'),
    task('from-retired-root', 'retired-root', 'pending'),
  ])
  assert.deepEqual(Array.from(inherited, (item) => item.id),
    ['urgent', 'from-retired-root', 'override', 'inherited-child'],
    'a child inherits its parent priority unless it overrides it; a retired parent still supplies priority without blocking its live child')

  const many = Array.from({ length: 13 }, (_, index) => task('n' + index, null, 'pending', 'P' + Math.min(index % 4, 3)))
  const limited = home.prioritizedTimelineTasks(many)
  assert.equal(limited.length, 12, 'the official queue is bounded to twelve entries')
  assert.deepEqual(Array.from(limited, (item) => item.id),
    ['n0', 'n4', 'n8', 'n12', 'n1', 'n5', 'n9', 'n2', 'n6', 'n10', 'n3', 'n7'],
    'priority groups stay in original task order and the tail beyond twelve is cut')

  const noPriority = home.timelineBrief({
    projectionValues: { timeline: { trees: [{ id: 't', title: '没有优先级', tasks: [task('a', null, 'active')] }] } },
  })
  assert.equal(noPriority.next, '', 'an unprioritized live task is not fabricated as next')

  const pendingNext = home.timelineBrief({
    projectionValues: { timeline: { trees: [{ id: 't', title: '等待决定', tasks: [
      Object.assign(task('root', null, 'active', 'P0'), { timeShare: 1, done: [0, 1] }),
      Object.assign(task('waiting', 'root', 'pending', 'P0'), { timeShare: 1, done: [0, 1] }),
      Object.assign(task('running', 'root', 'active', 'P1'), { timeShare: 1, done: [1, 1] }),
    ] }] } },
  })
  assert.equal(pendingNext.status, 'active')
  assert.equal(pendingNext.next, 'waiting')
  assert.equal(pendingNext.nextStatus, 'pending')
  assert.equal(pendingNext.nextTree, '等待决定')
  assert.equal(pendingNext.nextFromOtherTree, false)
  const pendingSession = {
    id: 'pending-next', title: '等决定', updatedAt: 1,
    projectionValues: { timeline: { activeTreeId: 't', trees: [{ id: 't', title: '等待决定', tasks: [
      Object.assign(task('root', null, 'active', 'P0'), { timeShare: 1, done: [0, 1] }),
      Object.assign(task('waiting', 'root', 'pending', 'P0'), { timeShare: 1, done: [0, 1] }),
      Object.assign(task('running', 'root', 'active', 'P1'), { timeShare: 1, done: [1, 1] }),
    ] }] } },
  }
  const rows = home.spotlightRows([{ workspace: { title: '项目' }, sessions: [pendingSession] }], null, {}, 3)
  const html = renderToStaticMarkup(Overview({ rows, awayMs: 0, now: 1, narrow: false, formatRelative: () => '', onOpen() {} }))
  assert.match(html, /下一步：waiting/)
  assert.equal(html.includes('进行中：waiting'), false,
    'the label follows the selected next task, not the status of the whole tree')

  const crossTreeView = { activeTreeId: 'active-tree', trees: [
    { id: 'active-tree', title: '当前树', tasks: [
      Object.assign(task('current-p1', null, 'active', 'P1'), { timeShare: 1, done: [0, 1] }),
    ] },
    { id: 'urgent-tree', title: '紧急树', tasks: [
      Object.assign(task('urgent-p0', null, 'pending', 'P0'), { timeShare: 1, done: [0, 1] }),
    ] },
  ] }
  const crossTree = home.timelineBrief({ projectionValues: { timeline: crossTreeView } })
  assert.equal(crossTree.title, '当前树', 'visible progress still describes the active tree')
  assert.equal(crossTree.next, 'urgent-p0', 'next uses the official queue across all trees, not only the active tree')
  assert.equal(crossTree.nextStatus, 'pending')
  assert.equal(crossTree.nextTree, '紧急树')
  assert.equal(crossTree.nextFromOtherTree, true)
  const crossRows = home.spotlightRows([{ workspace: { title: '项目' }, sessions: [
    { id: 'cross-tree', title: '跨树', updatedAt: 1, projectionValues: { timeline: crossTreeView } },
  ] }], null, {}, 1)
  const crossHtml = renderToStaticMarkup(Overview({ rows: crossRows, awayMs: 0, now: 1, narrow: false, formatRelative: () => '', onOpen() {} }))
  assert.match(crossHtml, /下一步：紧急树 · urgent-p0/, 'another tree is named so its next task cannot look like part of the displayed tree')
  const crossTie = home.timelineBrief({ projectionValues: { timeline: { activeTreeId: 'active-tree', trees: [
    { id: 'active-tree', title: '当前树', tasks: [task('first-tie', null, 'active', 'P0')] },
    { id: 'other-tree', title: '另一树', tasks: [task('second-tie', null, 'pending', 'P0')] },
  ] } } })
  assert.equal(crossTie.next, 'first-tie', 'equal priority keeps the official view-tree order')
  const sameTitle = home.timelineBrief({ projectionValues: { timeline: { activeTreeId: 'same-a', trees: [
    { id: 'same-a', title: '同名树', tasks: [task('first-same', null, 'active', 'P1')] },
    { id: 'same-b', title: '同名树', tasks: [task('second-same', null, 'pending', 'P0')] },
  ] } } })
  assert.equal(sameTitle.nextFromOtherTree, true, 'identity uses tree ids, not their equal display titles')
})

check('goal is a fallback only when a real objective exists; it is not a made-up percentage', () => {
  const goal = home.goalBrief({ projectionValues: { goal: { goal: { objective: '  把版本发出来  ', phase: 'active' } } } })
  assert.equal(goal.title, '把版本发出来')
  assert.equal(goal.statusLabel, '进行中')
  assert.equal(home.goalBrief({ projectionValues: { goal: { goal: { objective: '   ', phase: 'active' } } } }), null)
  assert.equal(home.goalBrief({ projectionValues: {} }), null)
  const rows = home.spotlightRows([{ workspace: { title: '甲项目' }, sessions: [timelineSession, {
    id: 'goal-only', title: '只有目标', updatedAt: 1, projectionValues: { goal: { goal: { objective: '收尾', phase: 'blocked' } } },
  }] }], null, {}, 3)
  assert.equal(rows[0].goal, null, 'Timeline wins when present')
  assert.equal(rows[1].timeline, null)
  assert.equal(rows[1].goal.title, '收尾')
})

check('a full projection snapshot fills Timeline progress that the list summary excludes', () => {
  const session = { id: 's1', title: '构建首页', updatedAt: 10 }
  const projections = {
    s1: { state: 'ready', values: { timeline: timelineSession.projectionValues.timeline } },
  }
  const rows = home.spotlightRows([{ workspace: { title: '甲项目' }, sessions: [session] }], null, {}, 3, projections)
  assert.equal(rows[0].timeline.percent, 34)
  assert.equal(rows[0].timeline.next, '完成验收')
  const goalRows = home.spotlightRows([{ workspace: { title: '甲项目' }, sessions: [session] }], null, {}, 3, {
    s1: { values: { goal: { goal: { objective: '直接读快照目标', phase: 'paused' } } } },
  })
  assert.equal(goalRows[0].goal.title, '直接读快照目标')
  assert.equal(goalRows[0].goal.statusLabel, '已暂停')
})

check('spotlights sort by activity or a real open time, de-duplicate, and keep status flags', () => {
  const NOW = 2_000_000_000_000
  const day = 86_400_000
  const sessions = [
    { id: 's1', title: '构建首页', updatedAt: NOW - 10 * day, projectionValues: timelineSession.projectionValues },
    { id: 's2', title: '收尾版本', updatedAt: NOW - 3 * day, projectionValues: { goal: { goal: { objective: '上传发布页', phase: 'active' } } } },
    { id: 's3', title: '写文档', updatedAt: NOW - day, running: true },
    { id: 's4', title: '看反馈', updatedAt: NOW - 2 * day },
  ]
  const groups = [
    { workspace: { title: '甲项目' }, sessions },
    { workspace: { title: '重复项目' }, sessions: [sessions[2]] },
  ]
  const statusMap = new Map([
    ['s2', { running: false, pendingInteraction: { kind: 'ask' } }],
    ['s3', { running: true }],
  ])
  const rows = home.spotlightRows(groups, statusMap, { s1: NOW - 10 * 60_000 }, 3)
  assert.deepEqual(Array.from(rows, (row) => row.id), ['s1', 's3', 's4'], 'limit three, newest open/activity first, duplicates removed')
  assert.equal(rows[0].project, '甲项目')
  assert.equal(rows[0].lastOpenedAt, NOW - 10 * 60_000)
  assert.equal(rows[0].timeline.percent, 34)
  assert.equal(rows[1].running, true)
  assert.equal(rows[2].timeline, null)
  assert.equal(rows[2].goal, null)
  const all = home.spotlightRows(groups, statusMap, { s1: NOW - 10 * 60_000 }, 4)
  assert.equal(all.length, 4, 'the duplicate session is not rendered twice')
  assert.equal(all.find((row) => row.id === 's2').pending, true)
  assert.equal(all.find((row) => row.id === 's2').goal.statusLabel, '进行中')
  assert.equal(all.find((row) => row.id === 's2').timeline, null)
})

check('the overview renders away time, real Timeline progress, goal fallback and a working session callback', () => {
  const NOW = 2_000_000_000_000
  const day = 86_400_000
  const s1 = {
    id: 's1', title: '构建首页', updatedAt: NOW - 3 * 60_000, projectionValues: timelineSession.projectionValues,
  }
  const s2 = {
    id: 's2', title: '收尾版本', updatedAt: NOW - 4 * 60_000,
    projectionValues: { goal: { goal: { objective: '上传发布页', phase: 'active' } } },
  }
  const rows = home.spotlightRows([{ workspace: { title: '甲项目' }, sessions: [s1, s2] }], null, { s1: NOW - 10 * 60_000 }, 2)
  const opened = []
  let welcomed = 0
  const view = Overview({
    rows,
    awayMs: 2 * day + 3 * 3_600_000,
    now: NOW,
    narrow: false,
    formatRelative: () => '3 分钟前',
    onOpen: (event, session) => opened.push([event, session]),
    onWelcome: () => { welcomed += 1 },
  })
  const html = renderToStaticMarkup(view)
  assert.match(html, /data-auraf-home="true"/)
  assert.match(html, /距上次打开：2 天 3 小时/)
  assert.match(html, /构建首页/)
  assert.match(html, /交付首页/)
  assert.match(html, /进行中 · 34%/)
  assert.match(html, /style="width:34%"/)
  assert.match(html, /进行中：完成验收/)
  assert.match(html, /上次打开 10 分钟前 · 最后活动 3 分钟前/)
  assert.match(html, /目标 · 上传发布页/)
  assert.match(html, /进行中/)
  assert.equal(html.includes('data-auraf-home-welcome'), false, 'a populated overview does not show the empty-state button')

  const cards = findElements(view, (node) => node.props && node.props['data-auraf-home-session'])
  assert.equal(cards.length, 2)
  assert.equal(cards[0].type, 'button')
  assert.equal(cards[0].props.type, 'button')
  assert.equal(cards[0].props['aria-label'], undefined,
    'no aria-label hides the visible task progress and next task from the accessible name')
  assert.equal(html.includes('aria-label="打开会话'), false)
  const event = { type: 'click' }
  cards[0].props.onClick(event)
  assert.equal(opened.length, 1)
  assert.equal(opened[0][0], event, 'the click event reaches the shared opener unchanged')
  assert.equal(opened[0][1], s1, 'the card opens its own real session object')

  const emptyView = Overview({
    rows: [], awayMs: null, now: NOW, formatRelative: () => '', onOpen() {}, onWelcome: () => { welcomed += 1 },
  })
  const emptyHtml = renderToStaticMarkup(emptyView)
  assert.match(emptyHtml, /第一次打开这里/)
  assert.match(emptyHtml, /还没有可继续的会话/)
  assert.match(emptyHtml, /去官方首页开始/)
  const welcome = findElements(emptyView, (node) => node.props && node.props['data-auraf-home-welcome'] === 'true')
  assert.equal(welcome.length, 1)
  welcome[0].props.onClick()
  assert.equal(welcomed, 1)
  assert.equal(welcomed, 1)
})

check('overview card text is escaped by React', () => {
  const hostile = {
    id: 's1', title: '<img src=x onerror=alert(1)> <script>not markup</script>', updatedAt: 1,
    projectionValues: { timeline: { activeTreeId: 't', trees: [{ id: 't', title: '<b>坏树</b>', tasks: [{ id: 'x', parent: null, status: 'pending', timeShare: 1 }] }] } },
  }
  const rows = home.spotlightRows([{ workspace: { title: '<i>项目</i>' }, sessions: [hostile] }], null, {}, 1)
  const html = renderToStaticMarkup(React.createElement(Overview, {
    rows, awayMs: 0, now: 1, narrow: true, formatRelative: () => '', onOpen() {},
  }))
  assert.equal((html.match(/<img\b/g) || []).length, 0)
  assert.equal((html.match(/<script\b/g) || []).length, 0)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

check('a workspace with only a resolved blank session is empty, not still loading', () => {
  assert.equal(home.stackGroupCount(0, true), '载入中…')
  assert.equal(home.stackGroupCount(0, false), '空')
  assert.equal(home.stackGroupCount(2, false), '2 个会话')
  assert.equal(home.stackGroupEmpty(true), '载入中…')
  assert.equal(home.stackGroupEmpty(false), '这个项目还没有会话')
})

function fakeTimerQueue() {
  const timers = new Map()
  let next = 0
  return {
    setTimeout(fn, ms) { const id = ++next; timers.set(id, { fn, ms }); return id },
    clearTimeout(id) { timers.delete(id) },
    delays() { return Array.from(timers.values(), (timer) => timer.ms) },
    fireNext() {
      const first = timers.entries().next().value
      assert.ok(first, 'there is a scheduled timer to fire')
      timers.delete(first[0])
      first[1].fn()
    },
  }
}

function fakeMainBinding(initial) {
  let key = initial || ''
  const listeners = new Set()
  return {
    getSnapshot() { return { key } },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    ready(sessionId) {
      key = sessionId
      for (const listener of [...listeners]) listener()
    },
    notify() {
      for (const listener of [...listeners]) listener()
    },
    listeners() { return listeners.size },
  }
}

function fakeAutoWindow(initialActive, storage) {
  const listeners = new Map()
  const timers = fakeTimerQueue()
  const selections = []
  const mainBinding = fakeMainBinding('restored-session')
  const active = { value: initialActive }
  const win = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((item) => item !== fn))
    },
    sessionStorage: storage,
  }
  const layout = {
    panelInfo: {
      getSnapshot() { return { activePanelId: active.value } },
      subscribe() { return () => {} },
    },
    selectPanel(id) { selections.push(id); active.value = id },
  }
  return {
    win, layout, timers, selections, active, mainBinding,
    listeners,
    emit(type) { for (const fn of (listeners.get(type) || []).slice()) fn({ type }) },
  }
}

check('the home panel auto-opens once per real window load, not once per browser session', () => {
  assert.equal(typeof home.armHomeAuto, 'function')
  const oldSessionStorage = new Map([['auraf.home.auto.v1', '1']])
  const storage = { getItem: (key) => oldSessionStorage.get(key) || null, setItem() {} }

  const first = fakeAutoWindow(null, storage)
  const cleanupFirst = home.armHomeAuto(first.win, first.layout, 'auraf-stack', first.timers, first.mainBinding)
  assert.equal(first.timers.delays().length, 1, 'a fresh window arms one 600ms auto-open even with the old session flag')
  assert.equal(typeof cleanupFirst, 'function')
  const secondArmWhilePending = home.armHomeAuto(first.win, first.layout, 'auraf-stack', first.timers, first.mainBinding)
  assert.equal(first.timers.delays().length, 1, 're-applying inside the same document does not add another timer')
  assert.equal(typeof secondArmWhilePending, 'function')
  first.timers.fireNext()
  assert.deepEqual(first.selections, ['auraf-stack'])
  cleanupFirst()
  home.armHomeAuto(first.win, first.layout, 'auraf-stack', first.timers, first.mainBinding)()
  assert.equal(first.timers.delays().length, 0, 'after this document settled, HMR re-apply never reopens or steals the panel')
  assert.deepEqual(first.selections, ['auraf-stack'])

  const reloaded = fakeAutoWindow(null, storage)
  home.armHomeAuto(reloaded.win, reloaded.layout, 'auraf-stack', reloaded.timers, reloaded.mainBinding)
  reloaded.timers.fireNext()
  assert.deepEqual(reloaded.selections, ['auraf-stack'], 'a reloaded window gets its own auto-open despite sessionStorage')
})

check('home auto-open yields to user intent, another active panel and an early disposal', () => {
  const user = fakeAutoWindow(null, { getItem: () => null, setItem() {} })
  const cleanupUser = home.armHomeAuto(user.win, user.layout, 'auraf-stack', user.timers, user.mainBinding)
  user.emit('pointerdown')
  assert.equal(user.timers.delays().length, 0, 'the pending timer is cancelled by a real pointer event')
  assert.deepEqual(user.selections, [])
  cleanupUser()
  home.armHomeAuto(user.win, user.layout, 'auraf-stack', user.timers, user.mainBinding)()
  assert.equal(user.timers.delays().length, 0, 'after user input, a subsequent HMR re-apply cannot reopen home')

  const chosen = fakeAutoWindow('official-chat', { getItem: () => null, setItem() {} })
  home.armHomeAuto(chosen.win, chosen.layout, 'auraf-stack', chosen.timers, chosen.mainBinding)
  chosen.timers.fireNext()
  assert.deepEqual(chosen.selections, [], 'an already active official panel is not replaced')
  home.armHomeAuto(chosen.win, chosen.layout, 'auraf-stack', chosen.timers, chosen.mainBinding)()
  assert.deepEqual(chosen.selections, [])

  const alreadyHome = fakeAutoWindow('auraf-stack', { getItem: () => null, setItem() {} })
  home.armHomeAuto(alreadyHome.win, alreadyHome.layout, 'auraf-stack', alreadyHome.timers, alreadyHome.mainBinding)
  alreadyHome.timers.fireNext()
  assert.deepEqual(alreadyHome.selections, [], 'an already active home panel is left as it is')

  const noPanelInfo = fakeAutoWindow(null, { getItem: () => null, setItem() {} })
  delete noPanelInfo.layout.panelInfo
  home.armHomeAuto(noPanelInfo.win, noPanelInfo.layout, 'auraf-stack', noPanelInfo.timers, noPanelInfo.mainBinding)
  noPanelInfo.timers.fireNext()
  assert.deepEqual(noPanelInfo.selections, [], 'without the official panel snapshot the current UI is left alone')

  const disposed = fakeAutoWindow(null, { getItem: () => null, setItem() {} })
  const cleanupDisposed = home.armHomeAuto(disposed.win, disposed.layout, 'auraf-stack', disposed.timers, disposed.mainBinding)
  cleanupDisposed()
  assert.equal(disposed.timers.delays().length, 0)
  home.armHomeAuto(disposed.win, disposed.layout, 'auraf-stack', disposed.timers, disposed.mainBinding)
  assert.equal(disposed.timers.delays().length, 1, 'disposing before the timer fires releases the document claim for the replacement scope')
  disposed.timers.fireNext()
  assert.deepEqual(disposed.selections, ['auraf-stack'])
})

check('home auto-open waits for the official restored main binding before selecting a panel', () => {
  const storage = { getItem: () => null, setItem() {} }
  const pending = fakeAutoWindow(null, storage)
  pending.mainBinding.ready('')
  const cleanupPending = home.armHomeAuto(pending.win, pending.layout, 'auraf-stack', pending.timers, pending.mainBinding)
  pending.timers.fireNext()
  assert.deepEqual(pending.selections, [],
    'with no restored main session the timer does not abort the official in-flight restore by selecting a panel')
  const pendingState = pending.win.__aurafHomeAutoDocumentV1
  assert.equal(pendingState.claimed, true)
  assert.equal(pendingState.settled, false, 'the automatic attempt is still waiting, not permanently consumed')
  assert.equal(pending.mainBinding.listeners(), 1, 'it watches the official adapter current binding')
  assert.deepEqual(pending.timers.delays(), [10000], 'the wait has a finite deadline instead of hanging forever without a Session')
  pending.mainBinding.notify()
  assert.deepEqual(pending.selections, [], 'a current notification with the binding still absent does not open the panel or settle the attempt')
  assert.deepEqual(pending.timers.delays(), [10000], 'a not-yet-assigned current notification leaves the original bounded deadline in place')
  assert.equal(pending.mainBinding.listeners(), 1)
  pending.mainBinding.ready('official-restored')
  assert.deepEqual(pending.selections, [],
    'the binding notification is delivered inside official retain(); selecting a panel there would abort replaceMain re-entrantly')
  assert.deepEqual(pending.timers.delays(), [0], 'the selection is deferred past official restoration work')
  pending.timers.fireNext()
  assert.deepEqual(pending.selections, ['auraf-stack'], 'the official binding arriving completes the deferred automatic open')
  assert.equal(pendingState.settled, true)
  assert.equal(pending.mainBinding.listeners(), 0)
  cleanupPending()

  const flapped = fakeAutoWindow(null, storage)
  flapped.mainBinding.ready('')
  const cleanupFlapped = home.armHomeAuto(flapped.win, flapped.layout, 'auraf-stack', flapped.timers, flapped.mainBinding)
  flapped.timers.fireNext()
  flapped.mainBinding.ready('temporary-restore')
  assert.deepEqual(flapped.timers.delays(), [0])
  flapped.mainBinding.ready('')
  flapped.timers.fireNext()
  assert.deepEqual(flapped.selections, [], 'a zero-delay recheck after the binding is lost again does not select or settle the attempt')
  assert.equal(flapped.win.__aurafHomeAutoDocumentV1.settled, false)
  assert.equal(flapped.mainBinding.listeners(), 1, 'the existing subscription remains usable after a not-ready wakeup')
  assert.deepEqual(flapped.timers.delays(), [10000], 'rechecking an existing subscription restores the bounded wait')
  flapped.mainBinding.ready('restored-after-flap')
  flapped.timers.fireNext()
  assert.deepEqual(flapped.selections, ['auraf-stack'])
  assert.equal(flapped.win.__aurafHomeAutoDocumentV1.settled, true)
  cleanupFlapped()

  const cancelled = fakeAutoWindow(null, storage)
  cancelled.mainBinding.ready('')
  const cleanupCancelled = home.armHomeAuto(cancelled.win, cancelled.layout, 'auraf-stack', cancelled.timers, cancelled.mainBinding)
  cancelled.timers.fireNext()
  cancelled.emit('keydown')
  cancelled.mainBinding.ready('late-restored')
  assert.deepEqual(cancelled.selections, [], 'user intent while waiting still cancels the automatic open')
  assert.equal(cancelled.win.__aurafHomeAutoDocumentV1.settled, true)
  assert.equal(cancelled.mainBinding.listeners(), 0)
  assert.deepEqual(cancelled.timers.delays(), [], 'cancelling clears the bounded wait timer too')
  cleanupCancelled()

  const disposed = fakeAutoWindow(null, storage)
  disposed.mainBinding.ready('')
  const cleanupDisposed = home.armHomeAuto(disposed.win, disposed.layout, 'auraf-stack', disposed.timers, disposed.mainBinding)
  disposed.timers.fireNext()
  cleanupDisposed()
  assert.equal(disposed.mainBinding.listeners(), 0, 'scope cleanup stops waiting and releases its subscription')
  assert.deepEqual(disposed.timers.delays(), [], 'scope cleanup also clears the bounded wait timer')
  assert.equal(disposed.win.__aurafHomeAutoDocumentV1.claimed, false)
  disposed.mainBinding.ready('after-cleanup')
  assert.deepEqual(disposed.selections, [])
  home.armHomeAuto(disposed.win, disposed.layout, 'auraf-stack', disposed.timers, disposed.mainBinding)
  disposed.timers.fireNext()
  assert.deepEqual(disposed.selections, ['auraf-stack'], 'a replacement scope can still open after the restore has completed')

  const blind = fakeAutoWindow(null, storage)
  home.armHomeAuto(blind.win, blind.layout, 'auraf-stack', blind.timers)
  blind.timers.fireNext()
  assert.deepEqual(blind.selections, [], 'without the official current-binding observable there is no proof the restore finished')
})

check('home auto-open gives up waiting after a bounded grace when official startup ends with no session', () => {
  const storage = { getItem: () => null, setItem() {} }
  const empty = fakeAutoWindow(null, storage)
  empty.mainBinding.ready('')
  const cleanupEmpty = home.armHomeAuto(empty.win, empty.layout, 'auraf-stack', empty.timers, empty.mainBinding)
  empty.timers.fireNext()
  assert.deepEqual(empty.selections, [])
  assert.deepEqual(empty.timers.delays(), [10000])
  empty.mainBinding.notify()
  assert.deepEqual(empty.timers.delays(), [10000])
  empty.timers.fireNext()
  assert.deepEqual(empty.selections, ['auraf-stack'],
    'no session/default-workspace failure still gets the default overview after the official startup is given time to finish')
  assert.equal(empty.win.__aurafHomeAutoDocumentV1.settled, true)
  assert.equal(empty.mainBinding.listeners(), 0)
  cleanupEmpty()
})

check('projection reads recover through error, retry with backoff and finish without extra timers', async () => {
  const clock = fakeTimerQueue()
  const snapshots = {}
  const rows = [{ id: 's1', timeline: null }]
  const calls = []
  let resolve = null
  const refresher = home.projectionRefresher((id) => {
    calls.push(id)
    snapshots[id] = { state: 'loading' }
    return new Promise((done) => { resolve = done })
  }, clock)
  refresher.sync(rows, snapshots)
  assert.deepEqual(calls, ['s1'])
  refresher.sync(rows, snapshots)
  refresher.sync(rows, snapshots)
  assert.equal(calls.length, 1, 'loading snapshots never start a duplicate read')
  snapshots.s1 = { state: 'error', error: 'temporary' }
  resolve()
  await Promise.resolve()
  refresher.sync(rows, snapshots)
  assert.deepEqual(clock.delays(), [1500], 'an official error state schedules the first retry instead of a render loop')
  refresher.sync(rows, snapshots)
  refresher.sync(rows, snapshots)
  assert.deepEqual(clock.delays(), [1500], 'observing the same error again does not duplicate its timer')
  clock.fireNext()
  assert.equal(calls.length, 2)
  snapshots.s1 = { state: 'error', error: 'still down' }
  resolve()
  await Promise.resolve()
  refresher.sync(rows, snapshots)
  assert.deepEqual(clock.delays(), [5000])
  clock.fireNext()
  assert.equal(calls.length, 3)
  snapshots.s1 = { state: 'ready', values: {} }
  resolve()
  await Promise.resolve()
  refresher.sync([{ id: 's1', timeline: { percent: 25 } }], snapshots)
  assert.equal(clock.delays().length, 0, 'ready Timeline clears retries and leaves no timer')
  assert.equal(calls.length, 3)
  refresher.dispose()
})

check('projection retries handle promise rejection, synchronous throws and disposal safely', async () => {
  const clock = fakeTimerQueue()
  const snapshots = {}
  let calls = 0
  const rejected = home.projectionRefresher((id) => {
    calls++
    snapshots[id] = { state: 'loading' }
    if (calls === 1) return Promise.reject(new Error('transport rejected'))
    snapshots[id] = { state: 'ready', values: {} }
    return Promise.resolve()
  }, clock)
  rejected.sync([{ id: 's2', timeline: null }], snapshots)
  assert.equal(calls, 1)
  await new Promise((done) => setTimeout(done, 0))
  assert.deepEqual(clock.delays(), [1500], 'a rejected promise is caught and scheduled as a retry, without unhandled rejection')
  clock.fireNext()
  assert.equal(calls, 2)
  rejected.sync([{ id: 's2', timeline: { percent: 1 } }], snapshots)
  assert.equal(clock.delays().length, 0)

  const throwsClock = fakeTimerQueue()
  let throws = 0
  const throwing = home.projectionRefresher(() => {
    throws++
    snapshots.s3 = { state: 'loading' }
    if (throws === 1) throw new Error('synchronous failure')
    snapshots.s3 = { state: 'ready', values: {} }
    return Promise.resolve()
  }, throwsClock)
  throwing.sync([{ id: 's3', timeline: null }], snapshots)
  assert.equal(throws, 1)
  assert.deepEqual(throwsClock.delays(), [1500], 'a synchronous throw is caught inside sync and does not abort the caller')
  throwing.dispose()
  assert.equal(throwsClock.delays().length, 0, 'dispose cancels the pending retry')

  const lateClock = fakeTimerQueue()
  let late = 0
  const disposed = home.projectionRefresher(() => {
    late++
    snapshots.s4 = { state: 'loading' }
    return new Promise((done) => { setTimeout(done, 0) })
  }, lateClock)
  disposed.sync([{ id: 's4', timeline: null }], snapshots)
  disposed.dispose()
  await new Promise((done) => setTimeout(done, 10))
  assert.equal(lateClock.delays().length, 0)
  assert.equal(late, 1, 'a read already in flight does not schedule after its owner was disposed')
})

check('projection retries are bounded, one per row, and stop when a row leaves the overview', () => {
  const clock = fakeTimerQueue()
  const snapshots = {}
  let calls = 0
  const exhausted = home.projectionRefresher((id) => {
    calls++
    snapshots[id] = { state: 'error', error: 'persistent' }
    return Promise.resolve()
  }, clock)
  const rows = [{ id: 's4', timeline: null }]
  exhausted.sync(rows, snapshots)
  assert.equal(calls, 1)
  let expectedCalls = 1
  for (const expected of [1500, 5000, 15000]) {
    exhausted.sync(rows, snapshots)
    assert.deepEqual(clock.delays(), [expected])
    clock.fireNext()
    expectedCalls++
    assert.equal(calls, expectedCalls)
  }
  exhausted.sync(rows, snapshots)
  assert.equal(calls, 4, 'one initial read plus three bounded retries; persistent failure does not loop forever')
  assert.equal(clock.delays().length, 0)

  const removalClock = fakeTimerQueue()
  let removals = 0
  const removable = home.projectionRefresher((id) => {
    removals++
    snapshots[id] = { state: 'error', error: 'temporary' }
    return Promise.resolve()
  }, removalClock)
  removable.sync([{ id: 's5', timeline: null }], snapshots)
  removable.sync([{ id: 's5', timeline: null }], snapshots)
  assert.equal(removalClock.delays().length, 1)
  removable.sync([], snapshots)
  assert.equal(removalClock.delays().length, 0, 'a row leaving the top three cancels its timer')
  removable.sync([{ id: 's5', timeline: null }], snapshots)
  assert.equal(removals, 2, 'when the row returns it gets one fresh read, not a burst')
  removable.dispose()
})

; (async () => {
  for (const item of checks) {
    await item.run()
    passed++
    console.log('ok', passed, item.name)
  }
  console.log(`\n${passed} home overview checks passed`)
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
