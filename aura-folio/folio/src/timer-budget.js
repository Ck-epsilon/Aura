// Node timers and AbortSignal.timeout overflow above the signed 32-bit millisecond limit.
// Larger inputs may silently become a 1 ms timer (and later values throw), so every
// run/inquiry entry accepting a caller timeoutMs must agree on this range before it
// creates a child process, run, cycle, task, or even the signal itself.
// OfficialDshClient.close({ graceMs }) uses the same positive range for its cleanup timer.
export const MAX_TIMER_MS = 2147483647;

export function isValidTimerBudget(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_TIMER_MS;
}

export function parseTimerOption(value, label, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    throw new Error(`${label} must be an integer from 1 to ${MAX_TIMER_MS}`);
  }
  const number = Number(value);
  if (!isValidTimerBudget(number)) throw new Error(`${label} must be an integer from 1 to ${MAX_TIMER_MS}`);
  return number;
}
