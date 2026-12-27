export const SPEECH_BUBBLE_TTL_MS = 10_000
export const GREETING_STORAGE_PREFIX = 'dafeiyu.greeted.'

export function speechBubbleShouldClose(openedAt, now) {
  return openedAt > 0 && now - openedAt >= SPEECH_BUBBLE_TTL_MS
}

/**
 * Decide what to do with an async result after the user started closing the
 * pet. State (history, wait session, cleared draft) must always converge; only
 * the visible/audio side effects are deferred or suppressed.
 */
export function asyncResultDisposition({ enabled, confirming }) {
  if (!enabled) return { visible: false, defer: false }
  if (confirming) return { visible: false, defer: true }
  return { visible: true, defer: false }
}

export function createVisibleEffectQueue() {
  let pending = []
  return {
    offer(effect, state) {
      const disposition = asyncResultDisposition(state)
      if (disposition.defer) pending.push(effect)
      return disposition
    },
    drain() {
      const drained = pending
      pending = []
      return drained
    },
    clear() {
      pending = []
    },
  }
}

export function localGreetingPeriod(date) {
  const hour = date.getHours()
  if (hour < 5) return '凌晨'
  if (hour < 11) return '早上'
  if (hour < 13) return '中午'
  if (hour < 18) return '下午'
  return '晚上'
}

export function localTimeLabel(date) {
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return `${localGreetingPeriod(date)} ${hour}:${minute}`
}

export function fallbackGreeting(name, date) {
  const period = localGreetingPeriod(date)
  return `${period}好呀，鲸鲸~ 我是${name}，今天也在桌边陪你。`
}

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function greetingAlreadyShown(storage, date) {
  try {
    return storage?.getItem?.(`${GREETING_STORAGE_PREFIX}${localDateKey(date)}`) === '1'
  } catch {
    return false
  }
}

export function markGreetingShown(storage, date) {
  try {
    storage?.setItem?.(`${GREETING_STORAGE_PREFIX}${localDateKey(date)}`, '1')
  } catch {
    // Showing once per session is still useful when storage is unavailable.
  }
}
