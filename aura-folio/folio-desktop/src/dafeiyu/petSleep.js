// Local-time sleep rules for the desktop pet. A wake is intentionally "sticky"
// for the rest of that night: clicking a night-sleeping pet must not put it
// straight back to sleep on the next clock tick.
export const SLEEP_START_HOUR = 0
export const SLEEP_END_HOUR = 7
export const WAKE_SEQUENCE = ['wake', 'stretch']
export const AWAKE_NIGHT_STORAGE_KEY = 'dafeiyu.awakeNightKey'

export function localDateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function nightKeyFor(date) {
  const hour = date.getHours()
  return hour >= SLEEP_START_HOUR && hour < SLEEP_END_HOUR ? localDateKey(date) : null
}

export function shouldStartSleep(date, awakeNightKey) {
  const nightKey = nightKeyFor(date)
  return nightKey && nightKey !== awakeNightKey ? nightKey : null
}

export function isNightTime(date) {
  return nightKeyFor(date) !== null
}

export function readAwakeNightKey(storage) {
  try {
    return storage?.getItem?.(AWAKE_NIGHT_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function writeAwakeNightKey(storage, key) {
  try {
    storage?.setItem?.(AWAKE_NIGHT_STORAGE_KEY, key)
  } catch {
    // The pet still wakes for this session; only the cross-reload preference is lost.
  }
}
