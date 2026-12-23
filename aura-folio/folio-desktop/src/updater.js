// Pure updater view helpers. The native worker owns the state machine; this
// module only protects the revision-ordered projection and gives the React
// renderer honest progress semantics that Node tests can inspect.

export const UPDATE_EVENT = 'folio-updater-state';

export const STAGE_META = {
  checking: {
    section: '检查更新', english: 'CHECKING', number: '01', glyph: 'F', tone: 'working',
    footnote: '只读取版本信息与更新说明',
  },
  'up-to-date': {
    section: '检查结果', english: 'UP TO DATE', number: '02', glyph: '✓', tone: 'ready',
    footnote: '当前版本保持运行',
  },
  available: {
    section: '检查结果', english: 'UPDATE AVAILABLE', number: '02', glyph: '新', tone: 'accent',
    footnote: '尚未下载 · 等待你的确认',
  },
  downloading: {
    section: '下载更新', english: 'DOWNLOADING', number: '03', glyph: '…', tone: 'working',
    footnote: '请保持窗口打开',
  },
  verifying: {
    section: '下载更新', english: 'VERIFYING SIGNATURE', number: '03', glyph: '签', tone: 'verifying',
    footnote: '使用 Folio 内嵌公钥',
  },
  ready: {
    section: '安装确认', english: 'VERIFIED · READY', number: '04', glyph: '✓', tone: 'ready',
    footnote: '尚未安装 · 等待你的确认',
  },
  installing: {
    section: '交接安装', english: 'HANDING OFF', number: '04', glyph: '→', tone: 'working',
    footnote: 'Folio 即将退出并打开安装器',
  },
  error: {
    section: '更新提示', english: 'UPDATE INTERRUPTED', number: '—', glyph: '!', tone: 'error',
    footnote: '当前版本没有被覆盖',
  },
}

export function stageMeta(stage) {
  return STAGE_META[stage] || STAGE_META.checking
}

/** A late initial invoke must never overwrite a newer event snapshot. */
export function preferSnapshot(current, next) {
  if (!next || typeof next !== 'object') return current
  if (!Number.isSafeInteger(next.revision)) return current
  if (!next.stage || !Array.isArray(next.actions)) return current
  if (current && next.revision <= current.revision) return current
  return next
}

export function allowsAction(view, id) {
  return Array.isArray(view?.actions) && view.actions.some((item) => item?.id === id)
}

export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${Math.trunc(value)} B`
}

/**
 * A full bar only ever describes received bytes. Only the "ready" stage is a
 * completed verification; it is not shown as an install in progress.
 */
export function progressFor(view) {
  if (!view) return null
  if (view.stage === 'downloading') {
    if (Number.isInteger(view.percent)) {
      const value = Math.min(100, Math.max(0, view.percent))
      return { kind: 'determinate', value, label: `${value}%` }
    }
    return { kind: 'indeterminate', label: '正在接收' }
  }
  if (view.stage === 'verifying' || view.stage === 'checking' || view.stage === 'installing') {
    return { kind: 'indeterminate', label: '进行中' }
  }
  if (view.stage === 'ready') return { kind: 'complete', value: 100, label: '已校验' }
  return null
}

/** 0 = downloading, 1 = verifying, 2 = installing. */
export function journeyFor(view) {
  if (!view || !view.targetVersion) return null
  if (view.stage === 'downloading') return { active: 0, states: ['active', 'pending', 'pending'] }
  if (view.stage === 'verifying') return { active: 1, states: ['done', 'active', 'pending'] }
  if (view.stage === 'ready') return { active: -1, states: ['done', 'done', 'ready'] }
  if (view.stage === 'installing') return { active: 2, states: ['done', 'done', 'active'] }
  return null
}
