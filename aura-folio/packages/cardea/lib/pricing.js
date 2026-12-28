/**
 * Official DeepSeek list-price snapshots (Chinese CNY and English USD) and
 * exact CNY conversion helpers.
 *
 * The parser follows the same fail-closed rules as `folio/src/pricing.js`:
 * only the official documentation and official government holiday notices are
 * accepted. No price or exchange rate is baked into this module.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const PRICING_PAGE_URLS = Object.freeze({
	'zh-CN': 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md',
	en: 'https://api-docs.deepseek.com/quick_start/pricing.md',
})
export const PRICING_PAGE_URL = PRICING_PAGE_URLS['zh-CN']
export const DEFAULT_HOLIDAY_URLS = [
	'https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm',
	'https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm',
]
export const PRICING_SCHEMA_VERSION = 1
export const OFFICIAL_DEEPSEEK_PROVIDERS = new Set(['deepseek-official', 'deepseek-account'])

export class PricingError extends Error {
	constructor(code, message) {
		super(message)
		this.name = 'PricingError'
		this.code = code
	}
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const weekdayNames = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7 }

function tableCells(line) {
	return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

const englishWeekdays = {
	monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7,
}

/** Parse the official Markdown price table (Chinese CNY or English USD) into the persisted snapshot shape. */
export function parsePricingMarkdown(markdown, { url = PRICING_PAGE_URL } = {}) {
	if (typeof markdown !== 'string') throw new PricingError('PRICING_PARSE_FAILED', 'official price document is not text')
	const chinese = markdown.includes('模型 & 价格') || markdown.includes('## 模型细节')
	const english = /^#\s+Models & Pricing\s*$/m.test(markdown) || markdown.includes('## Model Details')
	if (!chinese && !english) {
		throw new PricingError('PRICING_PARSE_FAILED', 'official price document title was not found')
	}
	if (chinese && english) throw new PricingError('PRICING_PARSE_FAILED', 'official price document language is ambiguous')
	if (english) {
		if (!markdown.includes('Model prices are listed per 1M tokens')) {
			throw new PricingError('PRICING_PARSE_FAILED', 'official price unit changed or was not found')
		}
	} else if (!markdown.includes('下表所列模型价格以“百万 tokens”为单位')) {
		throw new PricingError('PRICING_PARSE_FAILED', 'official price unit changed or was not found')
	}
	const section = markdown.split(new RegExp(`^## ${english ? 'Model Details' : '模型细节'}\\s*$`, 'm'))[1]?.split(/^\*\*\*\s*$/m)[0]
	if (!section) throw new PricingError('PRICING_PARSE_FAILED', 'model detail table was not found')
	const rows = section.split(/\r?\n/).filter((line) => /^\s*\|/.test(line)).map(tableCells)
	const modelHeader = english ? 'MODEL' : '模型'
	const header = rows.find((row) => row[0] === modelHeader)
	if (!header) throw new PricingError('PRICING_PARSE_FAILED', 'model table header was not found')
	const firstModel = header.findIndex((cell, index) => index > 0 && cell !== modelHeader)
	if (firstModel < 1) throw new PricingError('PRICING_PARSE_FAILED', 'model columns were not found')
	const currency = english ? 'USD' : 'CNY'
	const models = {}
	for (const rawName of header.slice(firstModel)) {
		const id = rawName.replace(/\s*\(\d+\)\s*$/, '')
		if (!/^[a-z0-9][a-z0-9._-]+$/.test(id)) {
			throw new PricingError('PRICING_PARSE_FAILED', `unexpected model column ${JSON.stringify(rawName)}`)
		}
		models[id] = { id, version: null, currency, unitTokens: 1_000_000, prices: {} }
	}
	const priceOf = (text) => {
		const match = (english ? /^\$\s*(\d+(?:\.\d+)?)$/ : /^(\d+(?:\.\d+)?)\s*元$/).exec(text)
		if (!match) throw new PricingError('PRICING_PARSE_FAILED', `unexpected ${currency} price ${JSON.stringify(text)}`)
		const value = Number(match[1])
		if (!Number.isFinite(value) || value < 0) throw new PricingError('PRICING_PARSE_FAILED', 'invalid price amount')
		return value
	}
	for (const row of rows) {
		const [label, item, tier] = row
		const values = row.slice(firstModel)
		if (values.length !== Object.keys(models).length) continue
		if (label === (english ? 'MODEL VERSION' : '模型版本')) {
			for (const [index, model] of Object.values(models).entries()) model.version = values[index] || null
			continue
		}
		const priceLabel = english ? /^PRICING(?:\(\d+\))?$/.test(label) : label.startsWith('价格')
		if (!priceLabel) continue
		let category = null
		if (english) {
			if (item.includes('INPUT TOKENS') && item.includes('CACHE MISS')) category = 'cacheMiss'
			else if (item.includes('INPUT TOKENS') && item.includes('CACHE HIT')) category = 'cacheHit'
			else if (item.includes('OUTPUT TOKENS')) category = 'output'
		} else if (item.includes('输入') && item.includes('缓存未命中')) category = 'cacheMiss'
		else if (item.includes('输入') && item.includes('缓存命中')) category = 'cacheHit'
		else if (item.includes('输出')) category = 'output'
		if (category === null) continue
		const period = english
			? tier === 'OFF-PEAK' ? 'offPeak' : tier === 'PEAK' ? 'peak' : null
			: tier.includes('空闲') ? 'offPeak' : tier.includes('高峰') ? 'peak' : null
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
	const aliases = {}
	const aliasLine = markdown.split(/\r?\n/).find((line) => (line.includes('旧模型名')
		&& line.includes('仍可调用') && /按\s*Flash\s*价格计费/.test(line))
		|| (/legacy names/i.test(line) && /Flash price/i.test(line)))
	if (aliasLine !== undefined) {
		const target = Object.values(models).find((model) => model.id.toLowerCase().includes('flash'))
		if (target !== undefined) {
			for (const match of aliasLine.matchAll(/`([a-z0-9][a-z0-9._-]+)`/g)) {
				const alias = match[1]
				if (alias !== target.id && models[alias] === undefined) aliases[alias] = target.id
			}
		}
	}
	const footnote = markdown.split(/\r?\n/).find((line) => english
		? /Off-peak rates are half of the peak rates/i.test(line)
		: line.includes('空闲时段价格为高峰时段价格的一半'))
	let firstDay
	let lastDay
	let scheduleText
	let timeZone
	if (english) {
		const scheduleMatch = footnote && /Peak hours are\s+([^.]+?)\s+UTC,\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+(?:through|to)\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+excluding Chinese public holidays/i.exec(footnote)
		if (!scheduleMatch) throw new PricingError('PRICING_PARSE_FAILED', 'peak/off-peak schedule wording changed or was not found')
		firstDay = englishWeekdays[scheduleMatch[2].toLowerCase()]
		lastDay = englishWeekdays[scheduleMatch[3].toLowerCase()]
		scheduleText = scheduleMatch[1]
		timeZone = 'UTC'
	} else {
		const scheduleMatch = footnote && /北京时间(周[一二三四五六日])至(周[一二三四五六日])（不含中国法定节假日）([^；]+)为高峰时段；其余时段，包括周末及中国法定节假日全天均为空闲时段/.exec(footnote)
		if (!scheduleMatch) throw new PricingError('PRICING_PARSE_FAILED', 'peak/off-peak schedule wording changed or was not found')
		firstDay = weekdayNames[scheduleMatch[1][1]]
		lastDay = weekdayNames[scheduleMatch[2][1]]
		scheduleText = scheduleMatch[3]
		timeZone = 'Asia/Shanghai'
	}
	if (!(firstDay >= 1 && lastDay <= 7 && firstDay <= lastDay)) {
		throw new PricingError('PRICING_PARSE_FAILED', 'unsupported weekday range in schedule')
	}
	const peakWindows = [...scheduleText.matchAll(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g)]
		.map((match) => ({ startMinute: Number(match[1]) * 60 + Number(match[2]), endMinute: Number(match[3]) * 60 + Number(match[4]) }))
	if (peakWindows.length === 0 || peakWindows.some((window) => window.startMinute < 0 || window.endMinute > 1440 || window.endMinute <= window.startMinute)) {
		throw new PricingError('PRICING_PARSE_FAILED', 'invalid peak time windows')
	}
	for (let i = 1; i < peakWindows.length; i += 1) {
		if (peakWindows[i].startMinute < peakWindows[i - 1].endMinute) throw new PricingError('PRICING_PARSE_FAILED', 'overlapping peak windows')
	}
	const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? (english ? 'Models & Pricing' : '模型 & 价格')
	return {
		title,
		currency,
		unitTokens: 1_000_000,
		models,
		aliases,
		schedule: {
			timeZone,
			weekdays: Array.from({ length: lastDay - firstDay + 1 }, (_, index) => firstDay + index),
			excludeChineseStatutoryHolidays: true,
			peakWindows,
			outsidePeak: 'offPeak',
			ruleText: footnote.trim(),
			boundary: 'start inclusive, end exclusive (display convention; not an official invoice boundary)',
		},
		source: { url, title, fetchedAt: null, sha256: sha256(markdown) },
	}
}

/**
 * Resolve the explicit official price source from cardea.json. The billing
 * currency cannot be inferred from the account: an absent or null pricing
 * section is unconfigured, never an implicit CNY choice. No exchange rate is
 * stored here.
 */
export function loadPricingConfig(file) {
	if (typeof file !== 'string' || file === '') {
		throw new PricingError('PRICING_SOURCE_UNCONFIGURED', 'pricing source is not configured')
	}
	let raw
	try {
		raw = readFileSync(file, 'utf8')
	} catch (error) {
		if (error.code === 'ENOENT') {
			throw new PricingError('PRICING_SOURCE_UNCONFIGURED', 'pricing source is not configured in cardea.json')
		}
		throw error
	}
	let parsed
	try {
		parsed = JSON.parse(raw)
	} catch {
		throw new PricingError('PRICING_CONFIG_INVALID', 'cardea config is not valid JSON')
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new PricingError('PRICING_CONFIG_INVALID', 'cardea config must be a JSON object')
	}
	const pricing = parsed.pricing
	if (pricing === undefined || pricing === null) {
		throw new PricingError('PRICING_SOURCE_UNCONFIGURED', 'pricing source is not configured in cardea.json')
	}
	if (typeof pricing !== 'object' || Array.isArray(pricing)) {
		throw new PricingError('PRICING_CONFIG_INVALID', 'pricing config must be an object')
	}
	let locale = null
	if (pricing.locale !== undefined) {
		if (typeof pricing.locale !== 'string' || PRICING_PAGE_URLS[pricing.locale] === undefined) {
			throw new PricingError('PRICING_CONFIG_INVALID', 'pricing.locale must be zh-CN or en')
		}
		locale = pricing.locale
	}
	if (pricing.url !== undefined) {
		const matched = typeof pricing.url === 'string'
			? Object.entries(PRICING_PAGE_URLS).find(([, url]) => url === pricing.url)?.[0] ?? null
			: null
		if (matched === null) {
			throw new PricingError('PRICING_CONFIG_INVALID', 'pricing.url must be an official DeepSeek pricing page')
		}
		if (locale !== null && locale !== matched) {
			throw new PricingError('PRICING_CONFIG_INVALID', 'pricing.locale and pricing.url select different official pages')
		}
		locale = matched
	}
	let currency = null
	if (pricing.currency !== undefined) {
		if (typeof pricing.currency !== 'string' || !/^[A-Za-z]{3}$/.test(pricing.currency)) {
			throw new PricingError('PRICING_CONFIG_INVALID', 'pricing.currency must be a three-letter currency code')
		}
		currency = pricing.currency.toUpperCase()
		if (currency !== 'CNY' && currency !== 'USD') {
			throw new PricingError('PRICING_CONFIG_INVALID', 'pricing.currency must be CNY or USD for the supported official pages')
		}
	}
	if (locale === null && currency !== null) locale = currency === 'USD' ? 'en' : 'zh-CN'
	if (locale === null) throw new PricingError('PRICING_CONFIG_INVALID', 'pricing config needs locale, url or currency')
	const expected = locale === 'en' ? 'USD' : 'CNY'
	if (currency !== null && currency !== expected) {
		throw new PricingError('PRICING_CONFIG_INVALID', `pricing.currency ${currency} does not match the official ${locale} page`)
	}
	return {
		url: PRICING_PAGE_URLS[locale],
		locale,
		currency: expected,
		configured: true,
	}
}

function decodeEntities(text) {
	return text
		.replace(/&nbsp;|&#160;/gi, ' ')
		.replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
		.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/gi, (_, dec) => String.fromCodePoint(Number(dec)))
}

function dayKey(year, month, day) {
	const date = new Date(Date.UTC(year, month - 1, day))
	if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
	return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Extract inclusive holiday spans from an official gov.cn holiday notice. */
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
	const single = /(\d{1,2})月(\d{1,2})日(?:（[^）]*）)?放假(?:调休)?(?:，共\s*(\d+)\s*天)?/g
	for (const clause of plain.split(/[。\n；;]/)) {
		// Range clauses such as "1月1日...至1月3日...放假" end with a date that
		// also looks like a single-day holiday. Only clauses without a range
		// separator can contain a standalone single-day holiday.
		if (clause.includes('至')) continue
		for (const match of clause.matchAll(single)) {
			const month = Number(match[1])
			const day = Number(match[2])
			const count = match[3] === undefined ? 1 : Number(match[3])
			const key = dayKey(year, month, day)
			if (key === null || count !== 1) throw new PricingError('HOLIDAY_PARSE_FAILED', 'invalid single-day holiday')
			if (!dates.has(key)) {
				dates.add(key)
				spans.push({ from: key, to: key, days: 1 })
			}
		}
	}
	if (spans.length === 0 || spans.length > 20) throw new PricingError('HOLIDAY_PARSE_FAILED', 'no holiday ranges were parsed')
	return { title, year, noticeNumber, url: url ?? null, spans, dates: [...dates].sort() }
}

export function priceBookFile(dataDir) {
	return path.join(path.resolve(dataDir), 'prices.json')
}

export function loadPriceBookFile(file) {
	let text
	try {
		text = readFileSync(file, 'utf8')
	} catch (error) {
		if (error.code === 'ENOENT') return null
		throw error
	}
	let book
	try {
		book = JSON.parse(text)
	} catch {
		throw new PricingError('PRICE_BOOK_INVALID', 'prices.json is not valid JSON')
	}
	if (book?.schemaVersion !== PRICING_SCHEMA_VERSION || !book.pricing?.models || !Array.isArray(book.holidays?.sources)) {
		throw new PricingError('PRICE_BOOK_INVALID', 'prices.json has an unsupported shape')
	}
	return book
}

function atomicWrite(file, text) {
	mkdirSync(path.dirname(file), { recursive: true })
	const temporary = `${file}.${process.pid}.tmp`
	writeFileSync(temporary, text)
	renameSync(temporary, file)
}

export function writePriceBookFile(file, book) {
	atomicWrite(file, `${JSON.stringify(book, null, 2)}\n`)
}

async function fetchText(fetchImpl, url) {
	let response
	try {
		response = await fetchImpl(url, {
			signal: AbortSignal.timeout(25000),
			headers: { accept: 'text/html,text/markdown; charset=utf-8' },
		})
	} catch (error) {
		throw new PricingError('PRICING_FETCH_FAILED', `could not fetch ${url}: ${error.message}`)
	}
	if (!response.ok) throw new PricingError('PRICING_FETCH_FAILED', `${url} returned HTTP ${response.status}`)
	return { text: await response.text(), url: response.url || url, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') }
}

/** Fetch official prices and holiday notices, validate, then atomically replace the cache. */
export async function refreshPriceBookFile(file, {
	fetchImpl = globalThis.fetch,
	priceUrl = PRICING_PAGE_URL,
	holidayUrls = DEFAULT_HOLIDAY_URLS,
	expectedCurrency = null,
	now = Date.now(),
} = {}) {
	if (typeof fetchImpl !== 'function') throw new PricingError('PRICING_FETCH_FAILED', 'fetch is unavailable')
	const fetchedAt = new Date(now).toISOString()
	const priceResponse = await fetchText(fetchImpl, priceUrl)
	const pricing = parsePricingMarkdown(priceResponse.text, { url: priceUrl })
	if (expectedCurrency !== null && expectedCurrency !== undefined
		&& pricing.currency !== String(expectedCurrency).toUpperCase()) {
		throw new PricingError('PRICING_CURRENCY_MISMATCH', `official pricing page is ${pricing.currency}, expected ${expectedCurrency}`)
	}
	pricing.source = {
		...pricing.source, url: priceResponse.url, requestedUrl: priceUrl, fetchedAt,
		etag: priceResponse.etag, lastModified: priceResponse.lastModified,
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
	writePriceBookFile(file, book)
	return book
}

function timeParts(timestampMs, timeZone) {
	const formatter = new Intl.DateTimeFormat('en-CA', {
		timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
		hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
	})
	const parts = Object.fromEntries(formatter.formatToParts(new Date(timestampMs)).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]))
	const date = `${parts.year}-${parts.month}-${parts.day}`
	const weekday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day))).getUTCDay() || 7
	return { date, weekday, minute: Number(parts.hour) * 60 + Number(parts.minute), local: `${date} ${parts.hour}:${parts.minute}:${parts.second} ${timeZone}` }
}

/** Classify an official usage event timestamp into peak/off-peak Beijing time. */
export function pricingPeriod(book, timestampMs) {
	if (!Number.isFinite(timestampMs)) return { period: null, reason: 'TIMESTAMP_UNAVAILABLE' }
	const schedule = book.pricing.schedule
	const timeZone = typeof schedule.timeZone === 'string' ? schedule.timeZone : 'Asia/Shanghai'
	const local = timeParts(timestampMs, timeZone)
	const inCandidateWindow = schedule.weekdays.includes(local.weekday)
		&& schedule.peakWindows.some((window) => local.minute >= window.startMinute && local.minute < window.endMinute)
	if (!inCandidateWindow) return { period: 'offPeak', local, holidayApplied: false }
	const covered = book.holidays.sources.some((source) => source.year === Number(local.date.slice(0, 4)) && source.dates.includes(local.date))
	const yearCovered = book.holidays.sources.some((source) => source.year === Number(local.date.slice(0, 4)))
	if (!yearCovered) return { period: null, local, reason: 'HOLIDAY_CALENDAR_UNAVAILABLE' }
	return { period: covered ? 'offPeak' : 'peak', local, holidayApplied: covered }
}

/**
 * Convert a decimal string/number to an integer scaled by `scaleDigits`.
 * Extra fractional digits round half-up; this is for list prices/config rates,
 * never for inferred exchange rates.
 */
export function parseDecimalToScaled(value, scaleDigits) {
	const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value).trim())
	if (!match) throw new TypeError(`invalid decimal: ${JSON.stringify(value)}`)
	const negative = match[1] === '-'
	const integer = match[2]
	const fraction = match[3] ?? ''
	const exponent = match[4] === undefined ? 0 : Number(match[4])
	const digits = `${integer}${fraction}`
	const power = scaleDigits + exponent - fraction.length
	let scaled
	if (power >= 0) {
		scaled = BigInt(digits) * (10n ** BigInt(power))
	} else {
		const divisor = 10n ** BigInt(-power)
		scaled = (BigInt(digits) + divisor / 2n) / divisor
	}
	return negative ? -scaled : scaled
}

/** Convert source-currency nanos to CNY nanos using an explicit decimal rate. */
export function convertToCnyNanos(sourceNanos, fxRate) {
	const rateScaled = parseDecimalToScaled(fxRate, 12)
	if (rateScaled <= 0n) throw new TypeError('exchange rate must be positive')
	const source = BigInt(sourceNanos)
	if (source < 0n) throw new TypeError('amount must not be negative')
	return (source * rateScaled + 500_000_000_000n) / 1_000_000_000_000n
}

/** Format nanoyuan as fixed two decimals, rounding half-up. */
export function formatCurrency2(nanos) {
	const value = BigInt(nanos)
	const negative = value < 0n
	const absolute = negative ? -value : value
	const cents = (absolute + 5_000_000n) / 10_000_000n
	const whole = cents / 100n
	const fraction = (cents % 100n).toString().padStart(2, '0')
	return `${negative ? '-' : ''}${whole}.${fraction}`
}
