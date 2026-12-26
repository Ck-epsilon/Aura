// Pure descriptions of the catalog returned by DSH's official speech Remote.
// No recognition or recording happens here.

const LOCATION_NAMES = { 'host-local': '本机识别', cloud: 'DeepSeek 云端' }

function bytesText(done, total) {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return ''
  return ` ${Math.round((done / total) * 100)}%`
}

export function describeSpeech(catalog) {
  if (!catalog) return { canRecord: false, text: '正在检查 DSH 官方语音输入…' }
  if (!catalog.available) {
    return { canRecord: false, text: catalog.reason || 'DSH 官方语音输入插件尚未启用，文字聊天仍可用。' }
  }
  const providers = Array.isArray(catalog.providers) ? catalog.providers : []
  const selection = catalog.selection
  const selected = providers.find((provider) => provider?.id === selection?.providerId)
  if (!selected) {
    return { canRecord: false, text: '官方语音输入还没有选好可用的识别服务。' }
  }

  const name = selected.name || selected.id
  const place = LOCATION_NAMES[selected.location] || '官方识别'
  const phase = selected.preparation?.phase ?? 'ready'
  const base = {
    providerId: selected.id,
    providerName: name,
    language: typeof selection.language === 'string' ? selection.language : 'auto',
    text: `${name} · ${place}`,
  }

  if (phase === 'ready' || phase === 'standby' || phase === 'waking') {
    return { ...base, canRecord: true }
  }
  if (phase === 'unprepared') {
    return { ...base, canRecord: false, text: '官方本地语音模型还没准备，请先在 DSH 的语音输入设置里准备。' }
  }
  if (phase === 'downloading') {
    return {
      ...base,
      canRecord: false,
      text: `官方语音模型正在下载${bytesText(selected.preparation.completedBytes, selected.preparation.totalBytes)}…`,
    }
  }
  if (phase === 'checking' || phase === 'loading' || phase === 'cancelling') {
    return { ...base, canRecord: false, text: '官方语音模型正在准备中…' }
  }
  if (phase === 'unavailable') {
    return {
      ...base,
      canRecord: false,
      text: selected.preparation.reason === 'sign-in-required'
        ? '登录 DeepSeek 账号或配置 API Key 后，官方语音输入才能用。'
        : '官方语音输入暂时不可用。',
    }
  }
  if (phase === 'failed') {
    return { ...base, canRecord: false, text: `官方语音准备失败：${selected.preparation.message || '请稍后再试'}` }
  }
  if (phase === 'cancelled') {
    return { ...base, canRecord: false, text: '官方语音准备已取消，请先在 DSH 的语音输入设置里重新准备。' }
  }
  return { ...base, canRecord: false, text: '官方语音输入暂时不可用。' }
}

const FAILURE_MESSAGES = {
  'sign-in-required': 'DeepSeek 官方语音登录已失效，请在 DSH 里重新登录后再试。',
  'api-key-invalid': '官方语音服务的 API Key 不可用，请在 DSH 里检查语音输入设置。',
  'rate-limited': '官方语音服务正忙，请稍等一会儿再试。',
  'quota-exceeded': 'DeepSeek 官方语音额度已用完，请稍后再试。',
  'service-unavailable': '官方语音服务暂时不可用，请稍后再试。',
  'invalid-audio': '录音格式或长度不符合官方语音服务要求，请重新录一次。',
  timeout: '官方语音转写等得有点久，请再录一次试试。',
  'service-error': '官方语音服务刚才出了点错，请稍后再试。',
}

export function speechFailureText(code, fallback) {
  if (FAILURE_MESSAGES[code]) return FAILURE_MESSAGES[code]
  const detail = typeof fallback === 'string' ? fallback.trim() : ''
  if (detail) return `官方语音转写没有成功：${detail.length > 260 ? `${detail.slice(0, 260)}…` : detail}`
  return '官方语音转写没有成功，请稍后再试。'
}

export function recordingFailureText(error) {
  const kind = error?.kind ?? error?.name
  if (kind === 'permission' || kind === 'NotAllowedError') {
    return '没有拿到麦克风权限。请在 Windows 设置里允许 Folio 使用麦克风，再试一次。'
  }
  if (kind === 'deviceMissing' || kind === 'NotFoundError' || kind === 'OverconstrainedError') {
    return '没有找到可用的麦克风。接上麦克风后请再试一次。'
  }
  if (kind === 'empty') return '这次没有录到声音，请靠近麦克风再试一次。'
  if (kind === 'interrupted') return '麦克风被中断了，请重新开始录音。'
  if (kind === 'unavailable') return '这个窗口无法调用麦克风或音频编码。请更新 Windows WebView2 后再试。'
  if (kind === 'cancelled') return ''
  return error instanceof Error && error.message
    ? `录音没有成功：${error.message}`
    : '录音没有成功，请再试一次。'
}

export function appendTranscript(draft, transcript) {
  if (!draft.trim()) return transcript
  const left = draft.trimEnd()
  const needsSpace = /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(transcript)
  return `${left}${needsSpace ? ' ' : ''}${transcript}`
}
