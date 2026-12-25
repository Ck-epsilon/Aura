// Pure view model for the local startup surface. Kept separate from React so
// the normal, existing-Host and failure explanations can be tested by Node.

export const INITIAL_STATUS = {
  phase: 'checking',
  title: '正在检查运行环境',
  detail: '正在确认官方 DSH 与随包的 Folio 增强…',
  dshVersion: null,
  home: null,
  profile: 'web',
  port: null,
  pluginCount: 0,
  canRetry: false,
  existingHost: false,
  shellVersion: '0.3.5',
  upgrade: null,
}

export const STEP_LABELS = ['核对官方 DSH', '装载 Folio 增强', '启动并连接 Host']

/** @param {typeof INITIAL_STATUS} status */
export function progressFor(status) {
  const phase = status?.phase ?? 'checking'
  if (phase === 'existingHost') {
    return ['done', 'paused', 'paused']
  }
  if (phase === 'upgrade') return ['paused', 'pending', 'pending']
  if (phase === 'upgrading') return ['active', 'pending', 'pending']
  if (phase === 'preparing') return ['done', 'active', 'pending']
  if (phase === 'starting') return ['done', 'done', 'active']
  if (phase === 'ready') return ['done', 'done', 'done']
  if (phase === 'error') {
    const checked = Boolean(status?.dshVersion)
    const linked = Number(status?.pluginCount) > 0
    if (!checked) return ['error', 'pending', 'pending']
    if (!linked) return ['done', 'error', 'pending']
    return ['done', 'done', 'error']
  }
  return ['active', 'pending', 'pending']
}

export function phaseNote(status) {
  switch (status?.phase) {
    case 'existingHost': return 'PAUSED · 没有动现有的 Host'
    case 'error': return 'INTERRUPTED · 没有接管其他进程'
    case 'upgrade': return 'UPDATE READY · 还没有改动安装'
    case 'upgrading': return 'PROTECTED UPDATE · 先备份，再安装'
    case 'ready': return 'CONNECTED · 正在进入官方界面'
    default: return 'IN PROGRESS · 所有步骤都在本机'
  }
}

/**
 * Only the bounded invoke calls used by App.jsx are exposed here.
 * The official Host page never receives this module or the Tauri IPC bridge.
 */
export function createLauncherClient(invoke, pageUrl) {
  return {
    registerShell: () => invoke('launcher_shell_ready', { url: pageUrl }),
    status: () => invoke('launcher_status'),
    retry: () => invoke('launcher_retry'),
    openExisting: () => invoke('launcher_open_existing'),
    startUpgrade: () => invoke('launcher_start_upgrade'),
  }
}

export function errorMessage(error) {
  if (typeof error === 'string' && error.trim()) return error
  if (error && typeof error.message === 'string' && error.message.trim()) return error.message
  return '本地启动服务没有返回可用信息。请关闭并重新打开 Folio。'
}
