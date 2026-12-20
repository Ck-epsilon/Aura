export class FolioError extends Error {
  /**
   * @param {string} code stable machine-readable error code
   * @param {string} message text for a person reading a log
   * @param {Record<string, unknown>} [details] structured, non-secret context
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'FolioError'
    this.code = code
    this.details = details
  }
}

export function fail(code, message, details) {
  throw new FolioError(code, message, details)
}

export function requireText(value, field, max = 2000) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail('INVALID_INPUT', `${field} must be a non-empty string`)
  }
  const text = value.trim()
  if (text.length > max) {
    fail('INVALID_INPUT', `${field} is longer than ${max} characters`)
  }
  return text
}

export function optionalText(value, field, fallback = '', max = 2000) {
  if (value === undefined || value === null) return fallback
  return requireText(value, field, max)
}

export function integerAtLeast(value, field, minimum) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    fail('INVALID_INPUT', `${field} must be an integer >= ${minimum}`)
  }
  return value
}

export function textList(value, field, { minimum = 1, maximum = 24 } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    fail('INVALID_INPUT', `${field} must contain between ${minimum} and ${maximum} entries`)
  }
  return value.map((entry, index) => requireText(entry, `${field}[${index}]`, 1000))
}
