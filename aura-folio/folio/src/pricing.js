/**
 * Official DeepSeek list-price snapshots for a read-only RMB usage display.
 *
 * This is not an invoice, account balance, or charge. Prices are parsed from
 * the public official documentation each time `refreshPricing` runs; no rate
 * amount or peak schedule is baked into the code. The only pinned URLs are
 * source locations. The 2026 holiday notice is an official government source;
 * callers may supply additional official notice URLs for other years.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const PRICING_PAGE_URL = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md'
export const DEFAULT_HOLIDAY_URLS = ['https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm']
export const OFFICIAL_DEEPSEEK_PROVIDER = 'deepseek-official'
export const PRICING_SCHEMA_VERSION = 1

export class PricingError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PricingError'
    this.code = code
  }
}

const sha256 = text => createHash('sha256').update(text).digest('hex')
const weekdayNames = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7 }

function tableCells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

/**
 * Parse the current official Chinese Markdown price document.
 * Fail closed on changed table/schedule wording rather than applying old rates.
 */
export function parsePricingMarkdown(markdown, { url = PRICING_PAGE_URL } = {}) {
  if (typeof markdown !== 'string' || !markdown.includes('模型 & 价格')) {
    throw new PricingError('PRICING_PARSE_FAILED', 'official price document title was not found')
  }
  if (!markdown.includes('下表所列模型价格以“百万 tokens”为单位')) {
    throw new PricingError('PRICING_PARSE_FAILED', 'official price unit changed or was not found')
  }
  const section = markdown.split(/^## 模型细节\s*$/m)[1]?.split(/^\*\*\*\s*$/m)[0]
  if (!section) throw new PricingError('PRICING_PARSE_FAILED', 'model detail table was not found')
  const rows = section.split(/\r?\n/).filter(line => /^\s*\|/.test(line)).map(tableCells)
  const header = rows.find(row => row[0] === '模型')
  if (!header) throw new PricingError('PRICING_PARSE_FAILED', 'model table header was not found')
  const firstModel = header.findIndex((cell, index) => index > 0 && cell !== '模型')
  if (firstModel < 1) throw new PricingError('PRICING_PARSE_FAILED', 'model columns were not found')
  const models = {}
  for (const rawName of header.slice(firstModel)) {
    const id = rawName.replace(/\s*\(\d+\)\s*$/, '')
    if (!/^[a-z0-9][a-z0-9._-]+$/.test(id)) {
      throw new PricingError('PRICING_PARSE_FAILED', `unexpected model column ${JSON.stringify(rawName)}`)
    }
    models[id] = { id, version: null, currency: 'CNY', unitTokens: 1_000_000, prices: {} }
  }
  const priceOf = text => {
    const match = /^(\d+(?:\.\d+)?)\s*元$/.exec(text)
    if (!match) throw new PricingError('PRICING_PARSE_FAILED', `unexpected CNY price ${JSON.stringify(text)}`)
    const value = Number(match[1])
    if (!Number.isFinite(value) || value < 0) throw new PricingError('PRICING_PARSE_FAILED', 'invalid price amount')
    return value
  }
  for (const row of rows) {
    const [label, item, tier] = row
    const values = row.slice(firstModel)
    if (values.length !== Object.keys(models).length) continue
    if (label === '模型版本') {
      for (const [index, model] of Object.values(models).entries()) model.version = values[index] || null
      continue
    }
    if (!label.startsWith('价格')) continue
    let category = null
    if (item.includes('输入') && item.includes('缓存未命中')) category = 'cacheMiss'
    else if (item.includes('输入') && item.includes('缓存命中')) category = 'cacheHit'
    else if (item.includes('输出')) category = 'output'
    if (category === null) continue
    const period = tier.includes('空闲') ? 'offPeak' : tier.includes('高峰') ? 'peak' : null
    if (period === null) throw new PricingError('PRICING_PARSE_FAILED', `unexpected price period ${JSON.stringify(tier)}`)
    for (const [index, model] of Object.values(models).entries()) {
      model.prices[category] ??= {}
      model.prices[category][period] = priceOf(values[index])
    }
  }
  for (const model of Object.values(models)) {
    for (const category of ['cacheHit', 'cacheMiss', 'output']) {
      for (const period of ['peak', 'offPeak']) {
        if (!Number.isFinite(model.prices[category]?.[period])) {
          throw new PricingError('PRICING_PARSE_FAILED', `missing ${category}/${period} for ${model.id}`)
        }
      }
    }
  }

  const footnote = markdown.split(/\r?\n/).find(line => line.includes('空闲时段价格为高峰时段价格的一半'))
  const scheduleMatch = footnote && /北京时间(周[一二三四五六日])至(周[一二三四五六日])（不含中国法定节假日）([^；]+)为高峰时段；其余时段，包括周末及中国法定节假日全天均为空闲时段/.exec(footnote)
  if (!scheduleMatch) throw new PricingError('PRICING_PARSE_FAILED', 'peak/off-peak schedule wording changed or was not found')
  const firstDay = weekdayNames[scheduleMatch[1][1]]
  const lastDay = weekdayNames[scheduleMatch[2][1]]
  if (!(firstDay >= 1 && lastDay <= 7 && firstDay <= lastDay)) throw new PricingError('PRICING_PARSE_FAILED', 'unsupported weekday range in schedule')
  const peakWindows = [...scheduleMatch[3].matchAll(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g)]
    .map(match => ({ startMinute: Number(match[1]) * 60 + Number(match[2]), endMinute: Number(match[3]) * 60 + Number(match[4]) }))
  if (peakWindows.length === 0 || peakWindows.some(window => window.startMinute < 0 || window.endMinute > 1440 || window.endMinute <= window.startMinute)) {
    throw new PricingError('PRICING_PARSE_FAILED', 'invalid peak time windows')
  }
  for (let i = 1; i < peakWindows.length; i += 1) {
    if (peakWindows[i].startMinute < peakWindows[i - 1].endMinute) throw new PricingError('PRICING_PARSE_FAILED', 'overlapping peak windows')
  }
  return {
    title: markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? '模型 & 价格',
    currency: 'CNY',
    unitTokens: 1_000_000,
    models,
    schedule: {
      timeZone: 'Asia/Shanghai',
      weekdays: Array.from({ length: lastDay - firstDay + 1 }, (_, index) => firstDay + index),
      excludeChineseStatutoryHolidays: true,
      peakWindows,
      outsidePeak: 'offPeak',
      ruleText: footnote.trim(),
      boundary: 'start inclusive, end exclusive (display convention; not an official invoice boundary)',
    },
    source: { url, title: '模型 & 价格', fetchedAt: null, sha256: sha256(markdown) },
  }
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
}

function dayKey(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Extract inclusive holiday spans from an official gov.cn holiday arrangement notice. */
export function parseHolidayNoticeHtml(html, { url } = {}) {
  if (typeof html !== 'string') throw new PricingError('HOLIDAY_PARSE_FAILED', 'holiday notice is not text')
  const title = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
  const yearMatch = /关于(\d{4})年部分节假日安排的通知/.exec(title)
  if (!yearMatch) throw new PricingError('HOLIDAY_PARSE_FAILED', 'official holiday notice title/year was not found')
  const year = Number(yearMatch[1])
  const noticeNumber = /国办发明电〔\d{4}〕\d+号/.exec(html)?.[0] ?? null
  const plain = decodeEntities(html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<\/?(?:p|div|li|h[1-6]|tr|table|section)\b[^>]*>/gi, '\n')
    .replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ''))
  if (!plain.includes('放假调休') && !plain.includes('放假')) throw new PricingError('HOLIDAY_PARSE_FAILED', 'holiday notice body was not found')
  const dates = new Set()
  const spans = []
  const range = /(\d{1,2})月(\d{1,2})日[^。\n]{0,70}?至\s*(?:(\d{1,2})月)?(\d{1,2})日[^。\n]{0,30}?放假/g
  for (const match of plain.matchAll(range)) {
    const startMonth = Number(match[1])
    const startDay = Number(match[2])
    const endMonth = Number(match[3] ?? match[1])
    const endDay = Number(match[4])
    let cursor = dayKey(year, startMonth, startDay)
    const end = dayKey(year, endMonth, endDay)
    if (cursor === null || end === null || cursor > end) throw new PricingError('HOLIDAY_PARSE_FAILED', 'invalid holiday date range')
    const expanded = []
    for (let guard = 0; cursor <= end && guard < 32; guard += 1) {
      dates.add(cursor)
      expanded.push(cursor)
      const [y, m, d] = cursor.split('-').map(Number)
      cursor = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
    }
    if (cursor <= end) throw new PricingError('HOLIDAY_PARSE_FAILED', 'holiday range is unreasonably long')
    spans.push({ from: expanded[0], to: expanded.at(-1), days: expanded.length })
  }
  if (spans.length === 0 || spans.length > 20) throw new PricingError('HOLIDAY_PARSE_FAILED', 'no holiday ranges were parsed')
  return { title, year, noticeNumber, url: url ?? null, spans, dates: [...dates].sort() }
}

export function pricingFile(home) {
  return path.join(path.resolve(home), 'pricing.json')
}

export function loadPriceBook(home) {
  let text
  try {
    text = readFileSync(pricingFile(home), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let book
  try {
    book = JSON.parse(text)
  } catch {
    throw new PricingError('PRICE_BOOK_INVALID', 'pricing.json is not valid JSON; run folio prices refresh')
  }
  if (book?.schemaVersion !== PRICING_SCHEMA_VERSION || !book.pricing?.models || !Array.isArray(book.holidays?.sources)) {
    throw new PricingError('PRICE_BOOK_INVALID', 'pricing.json has an unsupported shape; run folio prices refresh')
  }
  return book
}

async function fetchText(fetchImpl, url) {
  let response
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(25000), headers: { accept: 'text/html,text/markdown; charset=utf-8' } })
  } catch (error) {
    throw new PricingError('PRICING_FETCH_FAILED', `could not fetch ${url}: ${error.message}`)
  }
  if (!response.ok) throw new PricingError('PRICING_FETCH_FAILED', `${url} returned HTTP ${response.status}`)
  return { text: await response.text(), url: response.url || url, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') }
}

/** Fetch official price + official holiday notices, validate into one snapshot, then atomically replace cache. */
export async function refreshPricing(home, { fetchImpl = globalThis.fetch, holidayUrls = DEFAULT_HOLIDAY_URLS, now = Date.now() } = {}) {
  if (typeof fetchImpl !== 'function') throw new PricingError('PRICING_FETCH_FAILED', 'fetch is unavailable')
  const fetchedAt = new Date(now).toISOString()
  const priceResponse = await fetchText(fetchImpl, PRICING_PAGE_URL)
  const pricing = parsePricingMarkdown(priceResponse.text)
  pricing.source = {
    ...pricing.source, url: priceResponse.url, fetchedAt, etag: priceResponse.etag, lastModified: priceResponse.lastModified,
  }
  const seen = new Set()
  const sources = []
  for (const url of holidayUrls) {
    if (seen.has(url)) continue
    seen.add(url)
    const response = await fetchText(fetchImpl, url)
    const parsed = parseHolidayNoticeHtml(response.text, { url: response.url })
    sources.push({
      ...parsed, fetchedAt, sha256: sha256(response.text), etag: response.etag, lastModified: response.lastModified,
    })
  }
  const book = { schemaVersion: PRICING_SCHEMA_VERSION, refreshedAt: fetchedAt, pricing, holidays: { sources } }
  mkdirSync(path.resolve(home), { recursive: true })
  const target = pricingFile(home)
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(book, null, 2)}\n`)
  renameSync(temporary, target)
  return book
}

function chinaTimeParts(timestampMs) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  const parts = Object.fromEntries(formatter.formatToParts(new Date(timestampMs)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
  const date = `${parts.year}-${parts.month}-${parts.day}`
  const weekday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day))).getUTCDay() || 7
  return { date, weekday, minute: Number(parts.hour) * 60 + Number(parts.minute), local: `${date} ${parts.hour}:${parts.minute}:${parts.second} Asia/Shanghai` }
}

/** Classify a usage-bearing event timestamp. Unknown holiday coverage blocks only ambiguous weekday peak-candidate times. */
export function pricingPeriod(book, timestampMs) {
  if (!Number.isFinite(timestampMs)) return { period: null, reason: 'TIMESTAMP_UNAVAILABLE' }
  const schedule = book.pricing.schedule
  const local = chinaTimeParts(timestampMs)
  const inCandidateWindow = schedule.weekdays.includes(local.weekday) && schedule.peakWindows.some(window => local.minute >= window.startMinute && local.minute < window.endMinute)
  if (!inCandidateWindow) return { period: 'offPeak', local, holidayApplied: false }
  const covered = book.holidays.sources.some(source => source.year === Number(local.date.slice(0, 4)) && source.dates.includes(local.date))
  const yearCovered = book.holidays.sources.some(source => source.year === Number(local.date.slice(0, 4)))
  if (!yearCovered) return { period: null, local, reason: 'HOLIDAY_CALENDAR_UNAVAILABLE' }
  return { period: covered ? 'offPeak' : 'peak', local, holidayApplied: covered }
}

/**
 * Estimate the listed list-price value of observed calls. The timestamp used is
 * the usage-bearing assistant/message event time, and the rate book is the
 * snapshot supplied by the caller, never a historical bill lookup.
 */
export function estimateUsageValue(events, book, { loadError = null } = {}) {
  const base = {
    kind: 'estimated_reference_value', currency: 'CNY',
    amountCNY: null, status: 'unavailable', complete: false,
    pricedResponses: 0, unpricedResponses: 0, missingUsageResponses: 0, totalResponses: 0,
    rateBook: book ? {
      refreshedAt: book.refreshedAt,
      sha256: book.pricing.source.sha256,
      sourceUrl: book.pricing.source.url,
      note: '当前抓取的公开价目快照，按官方用量事件重新估值；不是官方账单、余额或扣款',
    } : null,
    calls: [],
    ...(loadError ? { reason: 'PRICE_BOOK_UNREADABLE', detail: loadError.message } : {}),
  }
  let activeRoute = null
  let amount = 0
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type === 'request/header') {
      const config = event.data?.header?.config
      if (config && typeof config === 'object') activeRoute = { provider: config.provider ?? null, model: config.model ?? null, headerSeq: event.seq }
      continue
    }
    if (event.type !== 'assistant/message') continue
    base.totalResponses += 1
    const usage = event.data?.usage
    if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) {
      base.missingUsageResponses += 1
      base.calls.push({ seq: event.seq, status: 'unavailable', reason: 'USAGE_NOT_REPORTED', provider: activeRoute?.provider ?? null, model: activeRoute?.model ?? null })
      continue
    }
    const call = { seq: event.seq, time: event.time ?? null, provider: activeRoute?.provider ?? null, model: activeRoute?.model ?? null, status: 'unavailable', reason: null, period: null, amountCNY: null }
    base.calls.push(call)
    if (!book) {
      call.reason = loadError ? 'PRICE_BOOK_UNREADABLE' : 'PRICE_BOOK_NOT_REFRESHED'
      base.unpricedResponses += 1
      continue
    }
    if (call.provider !== OFFICIAL_DEEPSEEK_PROVIDER) {
      call.reason = 'ROUTE_NOT_OFFICIALLY_PRICED'
      base.unpricedResponses += 1
      continue
    }
    const model = typeof call.model === 'string' ? book.pricing.models[call.model] : null
    if (!model) {
      call.reason = 'MODEL_NOT_IN_PRICE_BOOK'
      base.unpricedResponses += 1
      continue
    }
    const inputTokens = typeof usage.inputTokens === 'number' && Number.isFinite(usage.inputTokens) && usage.inputTokens >= 0 ? usage.inputTokens : null
    const outputTokens = typeof usage.outputTokens === 'number' && Number.isFinite(usage.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null
    const optionalTokens = field => usage[field] === undefined || usage[field] === null ? 0
      : typeof usage[field] === 'number' && Number.isFinite(usage[field]) && usage[field] >= 0 ? usage[field] : null
    const cacheReadTokens = optionalTokens('cacheReadTokens')
    const cacheWriteTokens = optionalTokens('cacheWriteTokens')
    if (inputTokens === null || outputTokens === null || cacheReadTokens === null || cacheWriteTokens === null) {
      call.reason = 'USAGE_SHAPE_UNPRICEABLE'
      base.unpricedResponses += 1
      continue
    }
    if (cacheWriteTokens > 0) {
      call.reason = 'CACHE_WRITE_RATE_NOT_IN_OFFICIAL_TABLE'
      base.unpricedResponses += 1
      continue
    }
    const classified = pricingPeriod(book, event.time)
    call.pricingLocalTime = classified.local ?? null
    call.period = classified.period
    if (classified.period === null) {
      call.reason = classified.reason
      base.unpricedResponses += 1
      continue
    }
    const prices = model.prices
    const cacheMissRate = prices.cacheMiss[classified.period]
    const cacheHitRate = prices.cacheHit[classified.period]
    const outputRate = prices.output[classified.period]
    const computed = (inputTokens * cacheMissRate + cacheReadTokens * cacheHitRate + outputTokens * outputRate) / book.pricing.unitTokens
    if (!Number.isFinite(computed) || computed < 0) {
      call.reason = 'PRICE_CALCULATION_FAILED'
      base.unpricedResponses += 1
      continue
    }
    call.status = 'estimated'
    call.amountCNY = computed
    call.rates = { unitTokens: book.pricing.unitTokens, currency: book.pricing.currency, period: classified.period, cacheMiss: cacheMissRate, cacheHit: cacheHitRate, output: outputRate }
    call.tokens = { uncachedInput: inputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens, output: outputTokens }
    call.version = model.version
    amount += computed
    base.pricedResponses += 1
  }
  if (base.pricedResponses > 0) {
    base.amountCNY = amount
    base.complete = base.pricedResponses === base.totalResponses
    base.status = base.complete ? 'estimated' : 'partial'
  } else if (base.totalResponses === 0) {
    base.reason = 'NO_ASSISTANT_USAGE_OBSERVED'
  } else if (!book) {
    base.reason ??= loadError ? 'PRICE_BOOK_UNREADABLE' : 'PRICE_BOOK_NOT_REFRESHED'
  } else if (base.totalResponses === base.missingUsageResponses) {
    base.reason = 'USAGE_NOT_REPORTED'
  } else {
    const reasons = [...new Set(base.calls.map(call => call.reason).filter(Boolean))]
    base.reason = reasons.length === 1 ? reasons[0] : reasons.length > 1 ? 'MIXED_UNPRICED_USAGE' : 'UNPRICED'
  }
  return base
}
