/*
 * Cardea Host ledger regression: official pricing, exact accumulation,
 * retry/failed-call accounting, idempotent replay, persistence, FX conversion
 * and sanitized CSV export. No network or real credentials are used.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createCardeaLedger, loadFxConfig, priceCall, sanitizeText } from '../packages/cardea/lib/ledger.js'
import { observeModelStream, resolveCardeaDshHome } from '../packages/cardea/lib/index.js'
import {
	DEFAULT_HOLIDAY_URLS, PRICING_PAGE_URL, PRICING_PAGE_URLS, formatCurrency2, loadPricingConfig,
	parseHolidayNoticeHtml, parsePricingMarkdown, pricingPeriod, refreshPriceBookFile,
} from '../packages/cardea/lib/pricing.js'

const PRICE_FIXTURE = [
	'# 模型 & 价格',
	'',
	'下表所列模型价格以“百万 tokens”为单位。',
	'',
	'## 模型细节',
	'',
	'| 模型 | 模型 | 模型 | deepseek-flash(1) | deepseek-v4-pro |',
	'| --- | --- | --- | --- | --- |',
	'| 模型版本 | 模型版本 | 模型版本 | Fixture-Flash | Fixture-Pro |',
	'| 价格(2) | 百万tokens输入（缓存命中） | 空闲时段 | 0.1元 | 0.2元 |',
	'| 价格(2) | 百万tokens输入（缓存命中） | 高峰时段 | 0.2元 | 0.4元 |',
	'| 价格(2) | 百万tokens输入（缓存未命中） | 空闲时段 | 1元 | 4.5元 |',
	'| 价格(2) | 百万tokens输入（缓存未命中） | 高峰时段 | 2元 | 9.0元 |',
	'| 价格(2) | 百万tokens输出 | 空闲时段 | 4元 | 13.5元 |',
	'| 价格(2) | 百万tokens输出 | 高峰时段 | 8元 | 27元 |',
	'',
	'***',
	'',
	'(1) 夹具脚注。',
	'(2) 空闲时段价格为高峰时段价格的一半。北京时间周一至周五（不含中国法定节假日）9:00 - 12:00、14:00 - 18:00 为高峰时段；其余时段，包括周末及中国法定节假日全天均为空闲时段。',
	'',
].join('\n')

const PRICE_FIXTURE_EN = [
	'# Models & Pricing',
	'',
	'Model prices are listed per 1M tokens. A token is a unit of text.',
	'',
	'## Model Details',
	'',
	'| MODEL | MODEL | MODEL | deepseek-flash(1) | deepseek-v4-pro |',
	'| --- | --- | --- | --- | --- |',
	'| MODEL VERSION | MODEL VERSION | MODEL VERSION | Fixture-Flash | Fixture-Pro |',
	'| PRICING(2) | 1M INPUT TOKENS / (CACHE HIT) | OFF-PEAK | $0.003 | $0.022 |',
	'| PRICING(2) | 1M INPUT TOKENS / (CACHE HIT) | PEAK | $0.006 | $0.044 |',
	'| PRICING(2) | 1M INPUT TOKENS / (CACHE MISS) | OFF-PEAK | $0.15 | $0.66 |',
	'| PRICING(2) | 1M INPUT TOKENS / (CACHE MISS) | PEAK | $0.3 | $1.32 |',
	'| PRICING(2) | 1M OUTPUT TOKENS | OFF-PEAK | $0.6 | $1.98 |',
	'| PRICING(2) | 1M OUTPUT TOKENS | PEAK | $1.2 | $3.96 |',
	'',
	'***',
	'',
	'(1) Use `deepseek-flash` as the model name. The legacy names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` are still accepted, but the models are retired and billed at the Flash price.',
	'(2) Off-peak rates are half of the peak rates. Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday, excluding Chinese public holidays. All other hours are off-peak, including weekends and Chinese public holidays in full.',
	'',
].join('\n')

const HOLIDAY_FIXTURE = [
	'<html><head><title>国务院办公厅关于2026年部分节假日安排的通知_中国政府网</title></head><body>',
	'<p>国办发明电〔2025〕7号</p><p>经国务院批准，现将2026年元旦、春节、清明节、劳动节、端午节、中秋节和国庆节放假调休日期安排如下。</p>',
	'<p>一、元旦：1月1日（周四）至3日（周六）放假调休，共3天。1月4日（周日）上班。</p>',
	'<p>四、劳动节：5月1日（周五）至5日（周二）放假调休，共5天。5月9日（周六）上班。</p>',
	'<p>七、国庆节：10月1日（周四）至7日（周三）放假调休，共7天。</p>',
	'</body></html>',
].join('\n')

const FIXED_NOW = Date.parse('2026-03-02T05:00:00Z')
const PRICE_URL = 'https://official.example/deepseek-pricing'
const HOLIDAY_URL = 'https://official.example/holidays-2026'
const ms = (iso) => Date.parse(iso)
const temporary = (t) => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'auraf-cardea-ledger-'))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	return dir
}
const fixtureFetch = async (url) => {
	const text = String(url) === PRICE_URL ? PRICE_FIXTURE : HOLIDAY_FIXTURE
	return { ok: true, url: String(url), headers: new Headers(), text: async () => text }
}
const at = (seq, type, iso, data) => ({ seq, time: ms(iso), type, data })
const header = (seq, iso, model = 'deepseek-flash', provider = 'deepseek-account') => at(seq, 'request/header', iso, {
	header: { config: { provider, model } },
})
const message = (seq, iso, { usage, requestId, text = 'SECRET_USER_CONTENT_MUST_NOT_BE_STORED' }) => at(seq, 'assistant/message', iso, {
	message: { content: [{ type: 'text', text }] },
	stream: [{ type: 'chunk', time: ms(iso), chunk: { type: 'finish', reason: { kind: 'stop' }, requestId } }],
	...(usage === undefined ? {} : { usage }),
})
const errorAttempt = (seq, iso, usage) => at(seq, 'assistant/attempt', iso, {
	stream: [
		{ type: 'chunk', time: ms(iso), chunk: { type: 'usage', usage } },
		{ type: 'chunk', time: ms(iso), chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'retry limit', status: 429 } } } },
	],
})

function createFixtureLedger(t, dir, options = {}) {
	return createCardeaLedger({
		dataDir: dir,
		configFile: path.join(dir, 'cardea.json'),
		fetchImpl: fixtureFetch,
		priceUrl: PRICE_URL,
		holidayUrls: [HOLIDAY_URL],
		now: () => FIXED_NOW,
		...options,
	})
}

test('official price snapshot parses and refreshes the persisted Cardea price book', async (t) => {
	const dir = temporary(t)
	const parsed = parsePricingMarkdown(PRICE_FIXTURE)
	assert.equal(parsed.currency, 'CNY')
	assert.equal(parsed.models['deepseek-flash'].prices.cacheMiss.peak, 2)
	const book = await refreshPriceBookFile(path.join(dir, 'prices.json'), {
		fetchImpl: fixtureFetch,
		priceUrl: PRICE_URL,
		holidayUrls: [HOLIDAY_URL],
		now: FIXED_NOW,
	})
	assert.equal(book.pricing.source.url, PRICE_URL)
	assert.equal(book.pricing.source.fetchedAt, new Date(FIXED_NOW).toISOString())
	assert.match(book.pricing.source.sha256, /^[a-f0-9]{64}$/)
	assert.equal(book.holidays.sources[0].year, 2026)
	assert.equal(JSON.parse(readFileSync(path.join(dir, 'prices.json'), 'utf8')).pricing.models['deepseek-flash'].id, 'deepseek-flash')
	assert.equal(PRICING_PAGE_URL.includes('api-docs.deepseek.com'), true)
	assert.equal(DEFAULT_HOLIDAY_URLS[0].includes('gov.cn'), true)
})

test('official English USD pricing parses aliases, UTC peak windows and holidays', () => {
	const parsed = parsePricingMarkdown(PRICE_FIXTURE_EN, { url: PRICING_PAGE_URLS.en })
	assert.equal(parsed.currency, 'USD')
	assert.equal(parsed.models['deepseek-flash'].currency, 'USD')
	assert.equal(parsed.models['deepseek-flash'].prices.cacheMiss.peak, 0.3)
	assert.deepEqual(parsed.aliases, {
		'deepseek-v4-flash': 'deepseek-flash',
		'deepseek-v4-flash-vision-exp': 'deepseek-flash',
	})
	assert.deepEqual(parsed.schedule.weekdays, [1, 2, 3, 4, 5])
	assert.equal(parsed.schedule.timeZone, 'UTC')
	const book = {
		schemaVersion: 1,
		refreshedAt: new Date(FIXED_NOW).toISOString(),
		pricing: parsed,
		holidays: { sources: [{ year: 2026, dates: [] }, { year: 2027, dates: ['2027-06-09'] }] },
	}
	assert.equal(pricingPeriod(book, ms('2026-03-02T02:00:00Z')).period, 'peak')
	assert.equal(pricingPeriod(book, ms('2026-03-02T04:30:00Z')).period, 'offPeak')
	const holiday = pricingPeriod(book, ms('2027-06-09T02:00:00Z'))
	assert.equal(holiday.period, 'offPeak')
	assert.equal(holiday.holidayApplied, true)
})

test('official English price refresh keeps USD and validates the configured currency', async (t) => {
	const dir = temporary(t)
	const fetchImpl = async (url) => ({
		ok: true, url: String(url), headers: new Headers(),
		text: async () => String(url) === PRICING_PAGE_URLS.en ? PRICE_FIXTURE_EN : HOLIDAY_FIXTURE,
	})
	const options = {
		fetchImpl, priceUrl: PRICING_PAGE_URLS.en, holidayUrls: [HOLIDAY_URL], now: FIXED_NOW,
	}
	const book = await refreshPriceBookFile(path.join(dir, 'prices.json'), { ...options, expectedCurrency: 'USD' })
	assert.equal(book.pricing.currency, 'USD')
	assert.equal(book.pricing.schedule.timeZone, 'UTC')
	assert.equal(book.pricing.source.url, PRICING_PAGE_URLS.en)
	assert.equal(book.pricing.source.requestedUrl, PRICING_PAGE_URLS.en)
	assert.equal(book.pricing.models['deepseek-flash'].prices.cacheMiss.peak, 0.3)
	await assert.rejects(
		refreshPriceBookFile(path.join(dir, 'wrong.json'), { ...options, expectedCurrency: 'CNY' }),
		(error) => error.code === 'PRICING_CURRENCY_MISMATCH',
	)
})

test('cardea.json selects the official English page and rejects conflicting pricing settings', (t) => {
	const dir = temporary(t)
	const configFile = path.join(dir, 'cardea.json')
	writeFileSync(configFile, JSON.stringify({ pricing: { locale: 'en', currency: 'USD' } }))
	let config = loadPricingConfig(configFile)
	assert.equal(config.url, PRICING_PAGE_URLS.en)
	assert.equal(config.currency, 'USD')
	assert.equal(config.configured, true)
	writeFileSync(configFile, JSON.stringify({ pricing: { currency: 'USD' } }))
	assert.equal(loadPricingConfig(configFile).locale, 'en')
	writeFileSync(configFile, JSON.stringify({ pricing: { url: PRICING_PAGE_URLS.en } }))
	assert.equal(loadPricingConfig(configFile).currency, 'USD')
	writeFileSync(configFile, JSON.stringify({ pricing: { locale: 'zh-CN', currency: 'USD' } }))
	assert.throws(() => loadPricingConfig(configFile), (error) => error.code === 'PRICING_CONFIG_INVALID')
	writeFileSync(configFile, '{not json')
	assert.throws(() => loadPricingConfig(configFile), (error) => error.code === 'PRICING_CONFIG_INVALID')
	writeFileSync(configFile, JSON.stringify({ pricing: {} }))
	assert.throws(() => loadPricingConfig(configFile), (error) => error.code === 'PRICING_CONFIG_INVALID')
	writeFileSync(configFile, JSON.stringify({ pricing: null }))
	assert.throws(() => loadPricingConfig(configFile), (error) => error.code === 'PRICING_SOURCE_UNCONFIGURED')
	writeFileSync(configFile, JSON.stringify({ fx: { baseCurrency: 'CNY', rates: {} } }))
	assert.throws(() => loadPricingConfig(configFile), (error) => error.code === 'PRICING_SOURCE_UNCONFIGURED')
	assert.throws(() => loadPricingConfig(path.join(dir, 'missing.json')), (error) => error.code === 'PRICING_SOURCE_UNCONFIGURED')
})

test('a configured official USD page records source currency and requires explicit FX', async (t) => {
	const dir = temporary(t)
	const configFile = path.join(dir, 'cardea.json')
	writeFileSync(configFile, JSON.stringify({ pricing: { locale: 'en', currency: 'USD' } }))
	const fetchImpl = async (url) => ({
		ok: true, url: String(url), headers: new Headers(),
		text: async () => String(url) === PRICING_PAGE_URLS.en ? PRICE_FIXTURE_EN : HOLIDAY_FIXTURE,
	})
	const ledger = createCardeaLedger({
		dataDir: dir, configFile, fetchImpl, holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	})
	await ledger.refreshPrices()
	assert.equal(ledger.priceBook.pricing.currency, 'USD')
	ledger.ingestEvents('ses-usd-config', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'usd-config-1' }),
	])
	let call = ledger.state.calls['ses-usd-config:3']
	assert.equal(call.billingStatus, 'pending')
	assert.equal(call.reason, 'FX_RATE_MISSING')
	assert.equal(call.sourceAmountNanos, '300000000')
	assert.equal(call.amountNanos, null)
	assert.equal(call.pricing.currency, 'USD')
	assert.equal(call.pricing.sourceUrl, PRICING_PAGE_URLS.en)
	assert.equal(ledger.summary('ses-usd-config').incomplete, true)
	assert.equal(ledger.summary('ses-usd-config').amountCNY, '0.00')
	writeFileSync(configFile, JSON.stringify({
		pricing: { locale: 'en', currency: 'USD' },
		fx: {
			baseCurrency: 'CNY', rates: { USD: '7.2' },
			source: 'explicit test fx', asOf: '2026-03-02T00:00:00.000Z',
		},
	}))
	assert.equal(ledger.repricePending(), true)
	call = ledger.state.calls['ses-usd-config:3']
	assert.equal(call.billingStatus, 'priced')
	assert.equal(call.sourceAmountNanos, '300000000')
	assert.equal(call.amountNanos, '2160000000')
	assert.equal(call.fx.rate, '7.2')
	assert.equal(call.pricing.currency, 'USD')
	const summary = ledger.summary('ses-usd-config')
	assert.equal(summary.incomplete, false)
	assert.equal(summary.amountCNY, '2.16')
})

test('selecting the official USD page never silently reuses a cached CNY price book', async (t) => {
	const dir = temporary(t)
	const configFile = path.join(dir, 'cardea.json')
	writeFileSync(configFile, JSON.stringify({ pricing: { locale: 'en', currency: 'USD' } }))
	const book = {
		schemaVersion: 1,
		refreshedAt: new Date(FIXED_NOW).toISOString(),
		pricing: parsePricingMarkdown(PRICE_FIXTURE, { url: PRICING_PAGE_URL }),
		holidays: { sources: [{ year: 2026, dates: [], fetchedAt: new Date(FIXED_NOW).toISOString() }] },
	}
	book.pricing.source.fetchedAt = new Date(FIXED_NOW).toISOString()
	writeFileSync(path.join(dir, 'prices.json'), JSON.stringify(book))
	const ledger = createCardeaLedger({
		dataDir: dir, configFile, fetchImpl: async () => { throw new Error('offline') },
		holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	})
	assert.equal(ledger.priceBook, null)
	assert.match(ledger.priceBookError, /does not match/)
	ledger.ingestEvents('ses-cny-cache', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'cny-cache-1' }),
	])
	const call = ledger.state.calls['ses-cny-cache:3']
	assert.equal(call.billingStatus, 'pending')
	assert.equal(call.reason, 'PRICING_UNAVAILABLE')
	assert.equal(call.amountNanos, null)
	assert.equal(ledger.summary('ses-cny-cache').incomplete, true)
})

test('an unconfigured pricing source keeps calls pending instead of assuming CNY', async (t) => {
	const dir = temporary(t)
	const fetchImpl = async (url) => ({
		ok: true, url: String(url), headers: new Headers(),
		text: async () => String(url) === PRICING_PAGE_URL ? PRICE_FIXTURE : HOLIDAY_FIXTURE,
	})
	const ledger = createCardeaLedger({
		dataDir: dir, configFile: path.join(dir, 'cardea.json'), fetchImpl,
		holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	})
	assert.equal(ledger.priceBook, null)
	assert.match(ledger.priceBookError, /not configured/)
	await assert.rejects(ledger.refreshPrices(), (error) => error.code === 'PRICING_SOURCE_UNCONFIGURED')
	ledger.ingestEvents('ses-unconfigured', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'unconfigured-1' }),
	])
	const call = ledger.state.calls['ses-unconfigured:3']
	assert.equal(call.billingStatus, 'pending')
	assert.equal(call.reason, 'PRICING_UNAVAILABLE')
	assert.equal(call.amountNanos, null)
	const summary = ledger.summary('ses-unconfigured')
	assert.equal(summary.incomplete, true)
	assert.equal(summary.amountCNY, '0.00')
})

test('legacy implicitly-priced records are downgraded and re-priced after an explicit USD configuration', async (t) => {
	const dir = temporary(t)
	const original = createFixtureLedger(t, dir)
	await original.refreshPrices()
	original.ingestEvents('ses-legacy', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'legacy-1' }),
	])
	const legacy = original.state.calls['ses-legacy:3']
	assert.equal(legacy.billingStatus, 'priced')
	delete legacy.pricing.sourceConfigured
	original.persist()
	assert.equal(JSON.parse(readFileSync(path.join(dir, 'ledger.json'), 'utf8')).calls['ses-legacy:3'].pricing.sourceConfigured, undefined)
	const configFile = path.join(dir, 'cardea.json')
	writeFileSync(configFile, JSON.stringify({
		pricing: { locale: 'en', currency: 'USD' },
		fx: {
			baseCurrency: 'CNY', rates: { USD: '7.2' },
			source: 'explicit test fx', asOf: '2026-03-02T00:00:00.000Z',
		},
	}))
	const fetchImpl = async (url) => ({
		ok: true, url: String(url), headers: new Headers(),
		text: async () => String(url) === PRICING_PAGE_URLS.en ? PRICE_FIXTURE_EN : HOLIDAY_FIXTURE,
	})
	const migrated = createCardeaLedger({
		dataDir: dir, configFile, fetchImpl, holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	})
	assert.equal(migrated.state.calls['ses-legacy:3'].billingStatus, 'pending')
	assert.equal(migrated.state.calls['ses-legacy:3'].reason, 'PRICING_SOURCE_UNCONFIRMED')
	assert.equal(migrated.state.calls['ses-legacy:3'].amountNanos, null)
	assert.equal(migrated.summary('ses-legacy').incomplete, true)
	await migrated.refreshPrices()
	const call = migrated.state.calls['ses-legacy:3']
	assert.equal(call.billingStatus, 'priced')
	assert.equal(call.pricing.currency, 'USD')
	assert.equal(call.pricing.sourceConfigured, true)
	assert.equal(call.amountNanos, '2160000000')
	assert.equal(migrated.summary('ses-legacy').incomplete, false)
})

test('a legacy priced record written after startup is not counted as complete by the first summary', async (t) => {
	const liveDir = temporary(t)
	const live = createCardeaLedger({
		dataDir: liveDir, configFile: path.join(liveDir, 'missing-config.json'),
		fetchImpl: async () => { throw new Error('offline') },
		holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	})
	assert.equal(live.summary('ses-late-legacy').totalCalls, 0)
	const seedDir = temporary(t)
	const seed = createFixtureLedger(t, seedDir)
	await seed.refreshPrices()
	seed.ingestEvents('ses-late-legacy', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'legacy-late-1' }),
	])
	const legacy = seed.state.calls['ses-late-legacy:3']
	assert.equal(legacy.billingStatus, 'priced')
	delete legacy.pricing.sourceConfigured
	seed.persist()
	writeFileSync(path.join(liveDir, 'ledger.json'), readFileSync(path.join(seedDir, 'ledger.json')))
	// Host route order: repricePending() then summary(); the new disk record is
	// first merged inside summary().
	live.repricePending()
	const first = live.summary('ses-late-legacy')
	assert.equal(first.totalCalls, 1)
	assert.equal(first.pricedCount, 0)
	assert.equal(first.pendingCount, 1)
	assert.equal(first.incomplete, true)
	assert.equal(first.amountCNY, '0.00')
	const call = live.state.calls['ses-late-legacy:3']
	assert.equal(call.billingStatus, 'pending')
	assert.equal(call.reason, 'PRICING_SOURCE_UNCONFIRMED')
	assert.equal(call.amountNanos, null)
	const second = live.summary('ses-late-legacy')
	assert.equal(second.incomplete, true)
	assert.equal(second.pendingCount, 1)
})

test('successful, failed and retried calls are all priced once and survive a restart', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	const events = [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		at(3, 'user/message', '2026-03-02T02:00:00Z', { content: [{ type: 'text', text: 'SECRET_USER_CONTENT_MUST_NOT_BE_STORED' }] }),
		message(4, '2026-03-02T02:00:01Z', {
			usage: { inputTokens: 300, cacheReadTokens: 700, outputTokens: 100, totalTokens: 1100 },
			requestId: 'req-success-1',
		}),
		// A failed retry that still reported provider usage must be billed.
		at(5, 'assistant/attempt', '2026-03-02T02:10:00Z', {
			stream: [
				{ type: 'chunk', time: ms('2026-03-02T02:10:00Z'), chunk: { type: 'usage', usage: { inputTokens: 1000, outputTokens: 0, totalTokens: 1000 } } },
				{ type: 'chunk', time: ms('2026-03-02T02:10:01Z'), chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'Bearer sk-secret token=abc', status: 429, requestId: 'req-failed-retry' } } } },
			],
		}),
		at(6, 'llm/retry', '2026-03-02T02:10:02Z', {
			retryId: 'retry-1', turn: 1, step: 1, provider: 'deepseek-account', mode: 'normal', retry: 1, maxRetries: 2, delayMs: 1000,
			failure: { code: 'RATE_LIMIT', message: 'Bearer sk-secret token=abc', status: 429, requestId: 'req-failed-retry' },
		}),
		message(7, '2026-03-02T02:10:04Z', {
			usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
			requestId: 'req-after-retry',
		}),
		at(8, 'step/end', '2026-03-02T02:10:05Z', { turn: 1, step: 1 }),
		// A fresh off-peak step after the Beijing noon boundary.
		at(9, 'step/start', '2026-03-02T04:00:00Z', { turn: 1, step: 2 }),
		header(10, '2026-03-02T04:00:00Z'),
		message(11, '2026-03-02T04:00:01Z', {
			usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
			requestId: 'req-success-2',
		}),
		at(12, 'turn/end', '2026-03-02T04:00:02Z', { turn: 1, reason: { kind: 'completed' } }),
	]
	assert.equal(ledger.ingestEvents('ses-ledger', events), true)
	let summary = ledger.summary('ses-ledger')
	assert.equal(summary.totalCalls, 4)
	assert.equal(summary.pricedCount, 4)
	assert.equal(summary.pendingCount, 0)
	assert.equal(summary.unbillableCount, 0)
	assert.equal(summary.incomplete, false)
	// (700*0.2 + 300*2 + 100*8)/1e6 = 0.00154; off-peak = 0.0018; failed retry = 0.002; retry success = 0.0028.
	assert.equal(summary.amountNanos, '8140000')
	assert.equal(summary.amountCNY, '0.01')
	const failed = ledger.state.calls['ses-ledger:5']
	assert.equal(failed.status, 'failed')
	assert.equal(failed.requestId, 'req-failed-retry')
	assert.equal(failed.billingStatus, 'priced')
	assert.equal(failed.amountNanos, '2000000')
	assert.equal(failed.pricing.sourceUrl, PRICE_URL)
	assert.equal(failed.pricing.fetchedAt, new Date(FIXED_NOW).toISOString())
	assert.equal(failed.pricing.unitTokens, 1_000_000)
	assert.equal(failed.pricing.rates.cacheMiss.peak, 2)
	assert.equal(ledger.state.calls['ses-ledger:7'].status, 'succeeded')
	// Replaying the same durable events is idempotent.
	assert.equal(ledger.ingestEvents('ses-ledger', events), false)
	assert.equal(ledger.summary('ses-ledger').totalCalls, 4)
	const reopened = createFixtureLedger(t, dir)
	assert.deepEqual(reopened.summary('ses-ledger'), ledger.summary('ses-ledger'))
	assert.equal(reopened.summary('ses-ledger').totalCalls, 4)
	const persisted = readFileSync(path.join(dir, 'ledger.json'), 'utf8')
	assert.equal(persisted.includes('SECRET_USER_CONTENT_MUST_NOT_BE_STORED'), false)
	assert.equal(persisted.includes('sk-secret'), false)
	assert.equal(persisted.includes('token=abc'), false)
	summary = reopened.summary('ses-ledger')
	assert.ok(summary.errorCount > 0)
})

test('missing usage, price, FX and unsupported cache writes stay pending or unbillable, never zero', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	ledger.ingestEvents('ses-gaps', [
		at(0, 'turn/start', '2026-03-02T02:00:00Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z', 'deepseek-flash'),
		message(3, '2026-03-02T02:00:01Z', { requestId: 'missing-usage' }),
		header(4, '2026-03-02T02:00:02Z', 'not-in-book'),
		message(5, '2026-03-02T02:00:03Z', { usage: { inputTokens: 1000, outputTokens: 10 }, requestId: 'unknown-model' }),
		header(6, '2026-03-02T02:00:04Z', 'deepseek-flash'),
		message(7, '2026-03-02T02:00:05Z', {
			usage: { inputTokens: 1000, outputTokens: 10, cacheWriteTokens: 5 }, requestId: 'cache-write',
		}),
		header(8, '2026-03-02T02:00:06Z', 'deepseek-flash', 'third-party'),
		message(9, '2026-03-02T02:00:07Z', { usage: { inputTokens: 1000, outputTokens: 10 }, requestId: 'third-party' }),
		header(10, '2026-03-02T02:00:08Z', 'deepseek-flash'),
		message(11, '2026-03-02T02:00:09Z', { usage: { inputTokens: 1_000_000, outputTokens: 500_000 }, requestId: 'known' }),
	])
	const summary = ledger.summary('ses-gaps')
	assert.equal(summary.totalCalls, 5)
	assert.equal(summary.pricedCount, 1)
	assert.equal(summary.pendingCount, 1)
	assert.equal(summary.unbillableCount, 3)
	assert.equal(summary.incomplete, true)
	assert.equal(ledger.state.calls['ses-gaps:3'].billingStatus, 'unbillable')
	assert.equal(ledger.state.calls['ses-gaps:3'].reason, 'USAGE_NOT_REPORTED')
	assert.equal(ledger.state.calls['ses-gaps:5'].billingStatus, 'pending')
	assert.equal(ledger.state.calls['ses-gaps:5'].reason, 'MODEL_NOT_IN_PRICE_BOOK')
	assert.equal(ledger.state.calls['ses-gaps:7'].reason, 'CACHE_WRITE_RATE_UNAVAILABLE')
	assert.equal(ledger.state.calls['ses-gaps:9'].reason, 'PROVIDER_NOT_OFFICIALLY_PRICED')
	assert.equal(ledger.state.calls['ses-gaps:11'].billingStatus, 'priced')
	// Known subtotal only: peak Flash (1M*2 + 0.5M*8)/1M = 6 CNY.
	assert.equal(summary.amountCNY, '6.00')
	assert.equal(summary.amountNanos, '6000000000')
	assert.equal(ledger.state.calls['ses-gaps:3'].amountNanos, null)
	assert.equal(ledger.state.calls['ses-gaps:5'].amountNanos, null)
	assert.equal(formatCurrency2('6000000000'), '6.00')
})

test('non-CNY official prices preserve source amounts and require an explicit FX rate', async (t) => {
	const dir = temporary(t)
	const book = {
		schemaVersion: 1,
		refreshedAt: new Date(FIXED_NOW).toISOString(),
		pricing: {
			title: 'Official USD fixture', currency: 'USD', unitTokens: 1_000_000,
			models: {
				'usd-model': {
					id: 'usd-model', version: 'USD-1', currency: 'USD', unitTokens: 1_000_000,
					prices: {
						cacheHit: { peak: 0.1, offPeak: 0.1 },
						cacheMiss: { peak: 1, offPeak: 1 },
						output: { peak: 2, offPeak: 2 },
					},
				},
			},
			schedule: {
				timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], peakWindows: [{ startMinute: 540, endMinute: 720 }],
				outsidePeak: 'offPeak', ruleText: 'fixture',
			},
			source: { url: 'https://official.example/usd-pricing', title: 'Official USD fixture', fetchedAt: new Date(FIXED_NOW).toISOString(), sha256: 'fixture' },
		},
		holidays: { sources: [{ year: 2026, dates: [] }] },
	}
	writeFileSync(path.join(dir, 'prices.json'), JSON.stringify(book))
	const configFile = path.join(dir, 'cardea.json')
	const ledger = createFixtureLedger(t, dir, { configFile, priceUrl: 'https://official.example/usd-pricing' })
	const events = [
		at(0, 'turn/start', '2026-03-07T02:00:00Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-07T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-07T02:00:00Z', 'usd-model', 'deepseek-official'),
		message(3, '2026-03-07T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'usd-1' }),
	]
	ledger.ingestEvents('ses-usd', events)
	let call = ledger.state.calls['ses-usd:3']
	assert.equal(call.billingStatus, 'pending')
	assert.equal(call.reason, 'FX_RATE_MISSING')
	assert.equal(call.sourceAmountNanos, '1000000000')
	assert.equal(call.amountNanos, null)
	assert.equal(call.pricing.currency, 'USD')
	assert.equal(call.pricing.sourceUrl, 'https://official.example/usd-pricing')
	assert.equal(ledger.summary('ses-usd').incomplete, true)
	assert.equal(ledger.summary('ses-usd').amountNanos, '0')
	writeFileSync(configFile, JSON.stringify({
		fx: { baseCurrency: 'CNY', rates: { USD: '7.2' }, source: 'explicit test configuration', asOf: '2026-03-07T00:00:00.000Z' },
	}))
	assert.equal(loadFxConfig(configFile).rates.USD, '7.2')
	assert.equal(ledger.repricePending(), true)
	call = ledger.state.calls['ses-usd:3']
	assert.equal(call.billingStatus, 'priced')
	assert.equal(call.sourceAmountNanos, '1000000000')
	assert.equal(call.amountNanos, '7200000000')
	assert.deepEqual(call.fx, { from: 'USD', to: 'CNY', rate: '7.2', source: 'explicit test configuration', asOf: '2026-03-07T00:00:00.000Z' })
	const summary = ledger.summary('ses-usd')
	assert.equal(summary.incomplete, false)
	assert.equal(summary.amountCNY, '7.20')
})

test('process errors are sanitized and exported as UTF-8 BOM CSV with working filters', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	ledger.ingestEvents('ses-errors', [
		at(0, 'turn/start', '2026-03-02T02:00:00Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z', 'deepseek-flash'),
		at(3, 'tool/call', '2026-03-02T02:00:01Z', { turn: 1, step: 1, callId: 'tool-1', name: 'pwsh', arguments: '{"command":"SECRET_TOOL_ARGUMENTS"}' }),
		at(4, 'tool/result', '2026-03-02T02:00:02Z', {
			turn: 1, step: 1, message: { toolCallId: 'tool-1', isError: true, content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }] },
			error: { name: 'ShellError', code: 'EXIT_1', reason: '命令失败, "引号"\n第二行 Bearer sk-toolsecret token=toolsecret' },
		}),
		at(5, 'assistant/attempt', '2026-03-02T02:00:03Z', {
			stream: [{ type: 'chunk', time: ms('2026-03-02T02:00:03Z'), chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'Bearer sk-secret\ntoken=abc', status: 429, requestId: 'req-err' } } } }],
		}),
		at(6, 'llm/retry', '2026-03-02T02:00:04Z', {
			retryId: 'r1', turn: 1, step: 1, provider: 'deepseek-flash', mode: 'normal', retry: 1, maxRetries: 2, delayMs: 100,
			failure: { code: 'RATE_LIMIT', message: 'Bearer sk-secret', status: 429, requestId: 'req-err' },
		}),
		at(7, 'turn/end', '2026-03-02T02:00:05Z', { turn: 1, reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'Bearer sk-secret', status: 429, requestId: 'req-err' } } }),
	])
	const defaultErrors = ledger.filterErrors({ sessionId: 'ses-errors' })
	assert.ok(defaultErrors.length >= 4)
	assert.equal(defaultErrors.some((record) => record.severity === 'info'), false)
	const toolError = defaultErrors.find((record) => record.stepName === 'tool')
	assert.equal(toolError.code, 'EXIT_1')
	assert.equal(toolError.requestId, 'ses-errors:t1.s1', 'a tool error without a provider request id still carries a stable session/step request reference')
	assert.match(toolError.message, /^命令失败/)
	assert.equal(toolError.message.includes('sk-toolsecret'), false)
	assert.equal(toolError.message.includes('toolsecret'), false)
	assert.equal(defaultErrors.some((record) => record.message.includes('SECRET_TOOL_ARGUMENTS')), false)
	assert.equal(defaultErrors.some((record) => record.message.includes('SECRET_TOOL_OUTPUT')), false)
	const retryOnly = ledger.filterErrors({ sessionId: 'ses-errors', step: 'retry' })
	assert.equal(retryOnly.length, 1)
	assert.equal(retryOnly[0].severity, 'warn')
	assert.equal(retryOnly[0].context.retry, 1)
	assert.equal(ledger.filterErrors({ sessionId: 'ses-errors', model: 'not-present' }).length, 0)
	assert.equal(ledger.filterErrors({ sessionId: 'ses-errors', severity: 'error' }).every((record) => record.severity === 'error'), true)
	const csv = ledger.errorsCsv({ sessionId: 'ses-errors' })
	assert.equal(csv.startsWith('\uFEFF时间,会话标识,请求标识,调用标识,轮次,步骤,模型,提供方,事件,级别,错误代码,错误信息,上下文\r\n'), true)
	assert.match(csv, /"命令失败, ""引号"" 第二行/)
	assert.equal(csv.includes('sk-toolsecret'), false)
	assert.equal(csv.includes('sk-secret'), false)
	assert.equal(csv.includes('secret'), false)
	assert.equal(csv.includes('SECRET_TOOL_ARGUMENTS'), false)
	assert.equal(csv.includes('SECRET_TOOL_OUTPUT'), false)
	assert.equal(csv.includes('回合完成'), false)
	assert.equal(sanitizeText('Authorization: Bearer abc.def token=xyz api_key=123'), 'Authorization: [已隐藏]')
	assert.equal(sanitizeText('Authorization: Basic dXNlcjpwYXNz; next'), 'Authorization: [已隐藏]')
	assert.equal(
		sanitizeText('Authorization: Digest username="alice", realm="r", nonce="secret-nonce", uri="/", response="deadbeef", opaque="opaque-secret"'),
		'Authorization: [已隐藏]',
	)
	assert.equal(sanitizeText('token: "abc def"'), 'token: [已隐藏]')
	assert.equal(sanitizeText('{"token":"abc def","ok":true}'), '{"token":[已隐藏],"ok":true}')
	assert.equal(
		sanitizeText('Authorization: Digest username="alice",\n nonce="secret-nonce",\n response="deadbeef"'),
		'Authorization: [已隐藏] [已隐藏] [已隐藏]',
	)
	assert.equal(
		sanitizeText('Authorization: Digest username="alice",\n nonce="x",\n response="RESPONSE-SECRET-VALUE" / Cookie: session=COOKIE-SECRET-VALUE'),
		'Authorization: [已隐藏] [已隐藏] [已隐藏]',
	)
	assert.equal(
		sanitizeText('request failed\nCookie: session=COOKIE-SECRET-VALUE\nmore detail'),
		'request failed Cookie: [已隐藏] more detail',
	)
})

test('the first ledger write creates a missing data directory and survives offline price refresh', async (t) => {
	const root = temporary(t)
	const dataDir = path.join(root, 'fresh', 'data', 'cardea')
	const offline = async () => { throw new Error('offline-price-fetch') }
	const options = {
		dataDir, configFile: path.join(root, 'cardea.json'), fetchImpl: offline,
		priceUrl: PRICE_URL, holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	}
	const ledger = createCardeaLedger(options)
	const callId = ledger.recordAuxiliaryCall({
		sessionId: 'ses-fresh', provider: 'third-party', model: 'some-model',
		startedAt: ms('2026-03-02T02:00:00Z'), endedAt: ms('2026-03-02T02:00:01Z'),
		usage: { inputTokens: 10, outputTokens: 5 }, status: 'succeeded', requestId: 'fresh-1', finishKind: 'stop',
	})
	assert.equal(existsSync(path.join(dataDir, 'ledger.json')), true)
	await assert.rejects(ledger.refreshPrices(), /offline-price-fetch/)
	assert.match(ledger.priceBookError, /offline-price-fetch/)
	const disk = JSON.parse(readFileSync(path.join(dataDir, 'ledger.json'), 'utf8'))
	assert.equal(disk.calls[callId].billingStatus, 'unbillable')
	const reopened = createCardeaLedger(options)
	assert.equal(reopened.summary('ses-fresh').totalCalls, 1)
})

test('a failed first price refresh creates the data directory and preserves the original error', async (t) => {
	const root = temporary(t)
	const dataDir = path.join(root, 'fresh-refresh', 'data', 'cardea')
	const ledger = createCardeaLedger({
		dataDir, configFile: path.join(root, 'cardea.json'),
		fetchImpl: async () => { throw new Error('offline-price-fetch') },
		priceUrl: PRICE_URL, holidayUrls: [HOLIDAY_URL], now: () => FIXED_NOW,
	})
	await assert.rejects(ledger.refreshPrices(), /offline-price-fetch/)
	assert.equal(existsSync(path.join(dataDir, 'ledger.json')), true)
	assert.match(ledger.priceBookError, /offline-price-fetch/)
	assert.equal(ledger.priceBookError.includes('ENOENT'), false)
})

test('fork-inherited events are not charged to the child Session', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	const parentEvents = [
		at(0, 'turn/start', '2026-03-02T02:00:00Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1000, outputTokens: 100 }, requestId: 'parent-call' }),
	]
	ledger.ingestEvents('ses-parent', parentEvents)
	ledger.ingestEvents('ses-child', [
		...parentEvents,
		at(4, 'turn/start', '2026-03-02T03:00:00Z', { turn: 2 }),
		at(5, 'step/start', '2026-03-02T03:00:00Z', { turn: 2, step: 1 }),
		message(6, '2026-03-02T03:00:01Z', { usage: { inputTokens: 1000, outputTokens: 100 }, requestId: 'child-call' }),
	], { inheritedEventCount: 4 })
	assert.equal(ledger.summary('ses-parent').totalCalls, 1)
	assert.equal(ledger.summary('ses-child').totalCalls, 1)
	assert.equal(ledger.state.calls['ses-child:3'], undefined)
	assert.equal(ledger.state.calls['ses-child:6'].billingStatus, 'priced')
	assert.equal(priceCall(null, null, {}).billingStatus, 'unbillable')
})

test('requests spanning a peak-price boundary stay pending instead of guessing the period', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	ledger.ingestEvents('ses-boundary', [
		at(0, 'turn/start', '2026-03-02T03:59:49Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T03:59:50Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T03:59:50Z'),
		message(3, '2026-03-02T04:00:10Z', { usage: { inputTokens: 1000, outputTokens: 100 }, requestId: 'cross-noon' }),
		at(4, 'step/start', '2026-03-02T05:00:00Z', { turn: 1, step: 2 }),
		header(5, '2026-03-02T05:00:00Z'),
		message(6, '2026-03-02T05:00:05Z', { usage: { inputTokens: 1000, outputTokens: 100 }, requestId: 'within-offpeak' }),
	])
	const cross = ledger.state.calls['ses-boundary:3']
	assert.equal(cross.billingStatus, 'pending')
	assert.equal(cross.reason, 'REQUEST_SPAN_PEAK_BOUNDARY')
	assert.equal(cross.amountNanos, null)
	assert.equal(cross.pricing.period, null)
	assert.equal(cross.pricing.billingWindow.startLocalTime.endsWith('Asia/Shanghai'), true)
	assert.equal(ledger.state.calls['ses-boundary:6'].billingStatus, 'priced')
	const summary = ledger.summary('ses-boundary')
	assert.equal(summary.totalCalls, 2)
	assert.equal(summary.pricedCount, 1)
	assert.equal(summary.pendingCount, 1)
	assert.equal(summary.incomplete, true)
})

test('official footnote aliases inherit the documented Flash price', () => {
	const aliasMarkdown = PRICE_FIXTURE.replace(
		'(1) 夹具脚注。',
		'(1) 模型名请使用 `deepseek-flash`。旧模型名 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 仍可调用，但对应模型已下线，请求由 DeepSeek-V4.1-Flash 模型提供服务，并按 Flash 价格计费。',
	)
	const parsed = parsePricingMarkdown(aliasMarkdown)
	assert.deepEqual(parsed.aliases, {
		'deepseek-v4-flash': 'deepseek-flash',
		'deepseek-v4-flash-vision-exp': 'deepseek-flash',
	})
	const book = {
		schemaVersion: 1,
		refreshedAt: '2026-01-01T00:00:00.000Z',
		pricing: parsed,
		holidays: { sources: [{ year: 2026, dates: [] }] },
	}
	const priced = priceCall(book, null, {
		provider: 'deepseek-official',
		model: 'deepseek-v4-flash',
		timeMs: ms('2026-03-02T02:00:01Z'),
		startTimeMs: ms('2026-03-02T02:00:00Z'),
		endTimeMs: ms('2026-03-02T02:00:01Z'),
		usage: { inputTokens: 1_000_000, outputTokens: 0 },
	})
	assert.equal(priced.billingStatus, 'priced')
	assert.equal(priced.pricing.model, 'deepseek-flash')
	assert.equal(priced.pricing.requestedModel, 'deepseek-v4-flash')
	assert.equal(priced.pricing.aliasOf, 'deepseek-flash')
	assert.equal(priced.amountNanos, '2000000000')
})

test('global stream calls cover auxiliary requests and concurrent Hosts merge their ledgers', async (t) => {
	const dir = temporary(t)
	const first = createFixtureLedger(t, dir)
	await first.refreshPrices()
	const second = createFixtureLedger(t, dir)
	const firstId = first.recordAuxiliaryCall({
		sessionId: 'ses-global', purpose: 'handoff-auto', provider: 'deepseek-account', model: 'deepseek-flash',
		startedAt: ms('2026-03-02T02:00:00Z'), endedAt: ms('2026-03-02T02:00:02Z'),
		usage: { inputTokens: 1000, outputTokens: 100 }, status: 'succeeded', requestId: 'handoff-1', finishKind: 'stop',
	})
	const secondId = second.recordAuxiliaryCall({
		sessionId: 'ses-global', purpose: 'compaction', provider: 'deepseek-account', model: 'deepseek-flash',
		startedAt: ms('2026-03-02T02:00:00Z'), endedAt: ms('2026-03-02T02:00:02Z'),
		usage: { inputTokens: 1000, outputTokens: 100 }, status: 'succeeded', requestId: 'compaction-1', finishKind: 'stop',
	})
	assert.notEqual(firstId, secondId)
	assert.equal(first.summary('ses-global').totalCalls, 2, 'a second Host write must not erase the first Host call')
	assert.equal(second.summary('ses-global').totalCalls, 2)
	assert.equal(first.summary('ses-global').amountNanos, '5600000')
	const auxiliaryId = second.recordAuxiliaryCall({
		sessionId: null, purpose: null, provider: 'third-party', model: 'some-model',
		startedAt: ms('2026-03-02T02:00:00Z'), endedAt: ms('2026-03-02T02:00:01Z'),
		usage: { inputTokens: 10, outputTokens: 5 }, status: 'failed', requestId: 'aux-fail', finishKind: 'error',
		failure: { code: 'RATE_LIMIT', message: 'Authorization: Basic dXNlcjpwYXNz', status: 429 },
	})
	assert.equal(second.state.calls[auxiliaryId].sessionId, 'auxiliary')
	assert.equal(second.state.calls[auxiliaryId].billingStatus, 'unbillable')
	assert.equal(second.summary('auxiliary').errorCount, 1)
	assert.equal(second.errorsCsv({ sessionId: 'auxiliary' }).includes('dXNlcjpwYXNz'), false)
})

test('a stale Host replaying a linked live call does not bill it again', async (t) => {
	const dir = temporary(t)
	const live = createFixtureLedger(t, dir)
	await live.refreshPrices()
	const stale = createFixtureLedger(t, dir)
	const events = [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', {
			usage: { inputTokens: 100, cacheReadTokens: 50, outputTokens: 20, totalTokens: 170 },
			requestId: 'req-shared',
		}),
	]
	const liveId = live.recordAuxiliaryCall({
		sessionId: 'ses-dupe', purpose: 'compaction', provider: 'deepseek-account', model: 'deepseek-flash',
		startedAt: ms('2026-03-02T02:00:00Z'), endedAt: ms('2026-03-02T02:00:02Z'),
		usage: { inputTokens: 100, cacheReadTokens: 50, outputTokens: 20, totalTokens: 170 },
		status: 'succeeded', requestId: 'req-shared', finishKind: 'stop',
	})
	live.ingestEvents('ses-dupe', events)
	const before = live.summary('ses-dupe')
	assert.equal(before.totalCalls, 1)
	assert.equal(live.state.calls[liveId].seq, 3)
	assert.equal(live.state.calls[liveId].callId, liveId)
	// The second Host was constructed before the live write and replays the same
	// durable event without calling summary() first.
	stale.ingestEvents('ses-dupe', events)
	const staleEntries = Object.entries(stale.state.calls).filter(([, call]) => call.sessionId === 'ses-dupe')
	assert.equal(staleEntries.length, 1)
	assert.equal(staleEntries[0][1].seq, 3)
	assert.equal(staleEntries[0][1].callId, staleEntries[0][0])
	assert.equal(staleEntries[0][1].endedAt, live.state.calls[liveId].endedAt)
	const after = stale.summary('ses-dupe')
	assert.equal(after.totalCalls, 1)
	assert.equal(after.amountNanos, before.amountNanos)
	const reopened = createFixtureLedger(t, dir)
	const persisted = reopened.summary('ses-dupe')
	assert.equal(persisted.totalCalls, 1)
	assert.equal(persisted.amountNanos, before.amountNanos)
})

test('failed retries without requestId pair one-to-one between live streams and replayed events', async (t) => {
	const usage = { inputTokens: 1000, cacheReadTokens: 500, outputTokens: 20, totalTokens: 1520 }
	const failedAttempt = (seq, iso) => at(seq, 'assistant/attempt', iso, {
		stream: [
			{ type: 'chunk', time: ms(iso), chunk: { type: 'usage', usage } },
			{ type: 'chunk', time: ms(iso), chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'retry limit', status: 429 } } } },
		],
	})
	const events = [
		at(0, 'turn/start', '2026-03-02T01:59:59.900Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		failedAttempt(3, '2026-03-02T02:00:00.300Z'),
		failedAttempt(5, '2026-03-02T02:00:00.700Z'),
	]
	for (const linkOnFirstHost of [true, false]) {
		const dir = temporary(t)
		const live = createFixtureLedger(t, dir)
		await live.refreshPrices()
		const stale = createFixtureLedger(t, dir)
		for (const [start, end] of [['2026-03-02T02:00:00.000Z', '2026-03-02T02:00:00.200Z'], ['2026-03-02T02:00:00.400Z', '2026-03-02T02:00:00.600Z']]) {
			live.recordAuxiliaryCall({
				sessionId: 'ses-failed', purpose: null, provider: 'deepseek-account', model: 'deepseek-flash',
				startedAt: ms(start), endedAt: ms(end), usage, status: 'failed', requestId: null, finishKind: 'error',
				failure: { code: 'RATE_LIMIT', message: 'retry limit', status: 429 },
			})
		}
		if (linkOnFirstHost) live.ingestEvents('ses-failed', events, { live: true })
		const before = live.summary('ses-failed')
		assert.equal(before.totalCalls, 2)
		stale.ingestEvents('ses-failed', events)
		const after = stale.summary('ses-failed')
		assert.equal(after.totalCalls, 2, linkOnFirstHost ? 'linked retries must not be replayed again' : 'unlinked live retries must pair with replayed attempts')
		assert.equal(after.amountNanos, before.amountNanos)
		const entries = Object.values(stale.state.calls).filter((call) => call.sessionId === 'ses-failed')
		assert.deepEqual(entries.map((call) => call.seq).sort((a, b) => a - b), [3, 5])
		assert.equal(entries.every((call) => Number.isFinite(call.durationMs)), true)
		const reopened = createFixtureLedger(t, dir)
		const persisted = reopened.summary('ses-failed')
		assert.equal(persisted.totalCalls, 2)
		assert.equal(persisted.amountNanos, before.amountNanos)
	}
})

test('an unlinked live call does not pair with an event already processed before it', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	const usage = { inputTokens: 1000, cacheReadTokens: 500, outputTokens: 20, totalTokens: 1520 }
	ledger.ingestEvents('ses-history', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage }),
	])
	assert.equal(ledger.summary('ses-history').totalCalls, 1)
	const liveId = ledger.recordAuxiliaryCall({
		sessionId: 'ses-history', purpose: null, provider: 'deepseek-account', model: 'deepseek-flash',
		startedAt: ms('2026-03-02T02:00:02Z'), endedAt: ms('2026-03-02T02:00:02.200Z'),
		usage, status: 'succeeded', requestId: null, finishKind: 'stop',
	})
	const summary = ledger.summary('ses-history')
	assert.equal(summary.totalCalls, 2)
	assert.equal(ledger.state.calls[liveId].seq, null)
	assert.equal(ledger.state.calls[liveId].afterSeq, 3)
	assert.equal(Object.values(ledger.state.calls).some((call) => call.seq === 3), true)
})

test('partial event replay does not pair a second live call to an occupied seq', async (t) => {
	const dir = temporary(t)
	const live = createFixtureLedger(t, dir)
	await live.refreshPrices()
	const stale = createFixtureLedger(t, dir)
	const usage = { inputTokens: 1000, cacheReadTokens: 500, outputTokens: 20, totalTokens: 1520 }
	const events = [
		at(0, 'turn/start', '2026-03-02T01:59:59.900Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		errorAttempt(3, '2026-03-02T02:00:00.300Z', usage),
	]
	for (const [start, end] of [['2026-03-02T02:00:00.000Z', '2026-03-02T02:00:00.200Z'], ['2026-03-02T02:00:00.400Z', '2026-03-02T02:00:00.600Z']]) {
		live.recordAuxiliaryCall({
			sessionId: 'ses-partial', purpose: null, provider: 'deepseek-account', model: 'deepseek-flash',
			startedAt: ms(start), endedAt: ms(end), usage, status: 'failed', requestId: null, finishKind: 'error',
			failure: { code: 'RATE_LIMIT', message: 'retry limit', status: 429 },
		})
	}
	live.ingestEvents('ses-partial', events, { live: true })
	const before = live.summary('ses-partial')
	assert.equal(before.totalCalls, 2)
	stale.ingestEvents('ses-partial', events)
	const after = stale.summary('ses-partial')
	assert.equal(after.totalCalls, 2)
	assert.equal(after.amountNanos, before.amountNanos)
	const entries = Object.values(stale.state.calls).filter((call) => call.sessionId === 'ses-partial')
	assert.deepEqual(entries.map((call) => call.seq).sort((a, b) => (a ?? -1) - (b ?? -1)), [null, 3])
	assert.equal(entries.find((call) => call.seq === 3).endedAt, ms('2026-03-02T02:00:00.200Z'))
	assert.equal(entries.find((call) => call.seq === null).endedAt, ms('2026-03-02T02:00:00.600Z'))
	const reopened = createFixtureLedger(t, dir)
	const persisted = reopened.summary('ses-partial')
	assert.equal(persisted.totalCalls, 2)
	assert.equal(persisted.amountNanos, before.amountNanos)
})

test('a live call recorded before session history does not get paired with older events', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	const usage = { inputTokens: 1000, cacheReadTokens: 500, outputTokens: 20, totalTokens: 1520 }
	const liveId = ledger.recordAuxiliaryCall({
		sessionId: 'ses-late', purpose: null, provider: 'deepseek-account', model: 'deepseek-flash',
		startedAt: ms('2026-03-02T02:00:02.000Z'), endedAt: ms('2026-03-02T02:00:02.200Z'),
		usage, status: 'failed', requestId: null, finishKind: 'error',
		failure: { code: 'RATE_LIMIT', message: 'retry limit', status: 429 },
	})
	ledger.ingestEvents('ses-late', [
		at(0, 'turn/start', '2026-03-02T01:59:59.900Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		errorAttempt(3, '2026-03-02T02:00:01.000Z', usage),
	])
	const summary = ledger.summary('ses-late')
	assert.equal(summary.totalCalls, 2)
	assert.equal(ledger.state.calls[liveId].seq, null)
	assert.equal(ledger.state.calls[liveId].afterSeq, null)
	assert.equal(Object.values(ledger.state.calls).some((call) => call.seq === 3), true)
	const reopened = createFixtureLedger(t, dir)
	assert.equal(reopened.summary('ses-late').totalCalls, 2)
})

test('CSV formula-shaped cells are neutralized before export', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	ledger.ingestEvents('ses-formula', [
		at(0, 'turn/start', '2026-03-02T02:00:00Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		at(3, 'assistant/attempt', '2026-03-02T02:00:01Z', {
			stream: [{ type: 'chunk', time: ms('2026-03-02T02:00:01Z'), chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'BAD', message: '=1+1', requestId: 'formula' } } } }],
		}),
	])
	const csv = ledger.errorsCsv({ sessionId: 'ses-formula' })
	assert.equal(csv.includes(',=1+1,'), false)
	assert.equal(csv.includes("'=1+1"), true)
})

test('the llm/stream observer passes chunks through and records live main and auxiliary calls', async (t) => {
	const dir = temporary(t)
	const ledger = createFixtureLedger(t, dir)
	await ledger.refreshPrices()
	async function* source() {
		yield { type: 'text-delta', index: 0, text: 'kept' }
		yield { type: 'usage', usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 } }
		yield { type: 'finish', reason: { kind: 'stop' }, requestId: 'stream-req-1' }
	}
	const seen = []
	const times = [ms('2026-03-02T02:00:00Z'), ms('2026-03-02T02:00:02Z')]
	let tick = 0
	const observed = observeModelStream(ledger, {
		provider: 'deepseek-account', model: 'deepseek-flash', sessionId: 'ses-stream', purpose: 'compaction',
	}, () => source(), { now: () => times[tick++] ?? times.at(-1) })
	for await (const chunk of observed) seen.push(chunk.type)
	assert.deepEqual(seen, ['text-delta', 'usage', 'finish'])
	const summary = ledger.summary('ses-stream')
	assert.equal(summary.totalCalls, 1)
	assert.equal(summary.pricedCount, 1)
	assert.equal(summary.amountNanos, '2800000')
	const call = Object.values(ledger.state.calls)[0]
	assert.equal(call.purpose, 'compaction')
	assert.equal(call.requestId, 'stream-req-1')
	assert.equal(call.status, 'succeeded')
	assert.equal(call.startedAt, times[0])
	assert.equal(call.endedAt, times[1])
	assert.equal(summary.errorCount, 0)
	// Crash recovery: an already-observed stream call links to its durable
	// assistant/message event by provider request id instead of double-charging.
	ledger.ingestEvents('ses-stream', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', {
			usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 }, requestId: 'stream-req-1',
		}),
	])
	assert.equal(ledger.summary('ses-stream').totalCalls, 1)
	const linkedEntry = Object.entries(ledger.state.calls)
		.find(([, record]) => record.sessionId === 'ses-stream')
	assert.equal(linkedEntry[1].seq, 3)
	assert.equal(linkedEntry[1].callId, linkedEntry[0])
	// Ordinary loop calls are recorded once from the stream; their process log
	// continues to come from Session events, so no duplicate "auxiliary" row appears.
	let mainTick = 0
	const main = observeModelStream(ledger, {
		provider: 'deepseek-account', model: 'deepseek-flash', sessionId: 'ses-main-live',
	}, async function* () {
		yield { type: 'usage', usage: { inputTokens: 1000, outputTokens: 100 } }
		yield { type: 'finish', reason: { kind: 'stop' }, requestId: 'main-stream' }
	}, { now: () => times[mainTick++] ?? times.at(-1) })
	for await (const _chunk of main) { /* drain */ }
	assert.equal(ledger.summary('ses-main-live').totalCalls, 1)
	assert.equal(ledger.summary('ses-main-live').pricedCount, 1)
	assert.equal(ledger.state.process.filter((record) => record.sessionId === 'ses-main-live').length, 0)
	// An unattributed one-shot request is still recorded in the global ledger.
	const aux = observeModelStream(ledger, { provider: 'third-party', model: 'unlisted' }, async function* () {
		yield { type: 'finish', reason: { kind: 'error', failure: { code: 'FAIL', message: 'boom', requestId: 'aux-err' } } }
	})
	for await (const _chunk of aux) { /* drain */ }
	assert.equal(ledger.summary('auxiliary').totalCalls, 1)
	assert.equal(ledger.summary('auxiliary').unbillableCount, 1)
	assert.equal(ledger.summary('auxiliary').errorCount, 1)
})

test('a stale official price cache is not used for new calls and is replaced after refresh', async (t) => {
	const dir = temporary(t)
	const staleBook = {
		schemaVersion: 1,
		refreshedAt: '2026-03-01T00:00:00.000Z',
		pricing: parsePricingMarkdown(PRICE_FIXTURE),
		holidays: { sources: [{ year: 2026, dates: [], fetchedAt: '2026-03-01T00:00:00.000Z' }] },
	}
	staleBook.pricing.source.fetchedAt = '2026-03-01T00:00:00.000Z'
	writeFileSync(path.join(dir, 'prices.json'), JSON.stringify(staleBook))
	const newMarkdown = PRICE_FIXTURE.replace(
		'| 价格(2) | 百万tokens输入（缓存未命中） | 高峰时段 | 2元 | 9.0元 |',
		'| 价格(2) | 百万tokens输入（缓存未命中） | 高峰时段 | 10元 | 9.0元 |',
	)
	const fetchImpl = async (url) => ({
		ok: true, url: String(url), headers: new Headers(),
		text: async () => String(url) === PRICE_URL ? newMarkdown : HOLIDAY_FIXTURE,
	})
	const ledger = createFixtureLedger(t, dir, { fetchImpl, now: () => ms('2026-03-02T06:00:00Z') })
	ledger.ingestEvents('ses-stale', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'stale-call' }),
	])
	let call = ledger.state.calls['ses-stale:3']
	assert.equal(call.billingStatus, 'pending')
	assert.equal(call.reason, 'PRICE_SNAPSHOT_STALE')
	assert.equal(call.amountNanos, null)
	assert.equal(ledger.summary('ses-stale').incomplete, true)
	assert.equal(ledger.summary('ses-stale').priceBook.stale, true)
	await ledger.refreshPrices()
	call = ledger.state.calls['ses-stale:3']
	assert.equal(call.billingStatus, 'priced')
	assert.equal(call.amountNanos, '10000000000')
	assert.equal(call.pricing.rates.cacheMiss.peak, 10)
	assert.equal(call.pricing.fetchedAt, new Date(ms('2026-03-02T06:00:00Z')).toISOString())
	const summary = ledger.summary('ses-stale')
	assert.equal(summary.incomplete, false)
	assert.equal(summary.amountCNY, '10.00')
	assert.equal(summary.priceBook.stale, false)
})

test('official 2027 holiday notice covers single-day holidays and both notices are default sources', () => {
	assert.equal(DEFAULT_HOLIDAY_URLS.some((url) => url.includes('202611/content_7085102.htm')), true)
	const notice2027 = [
		'<html><head><title>国务院办公厅关于2027年部分节假日安排的通知_中国政府网</title></head><body>',
		'<p>国办发明电〔2026〕10号</p><p>经国务院批准，现将2027年元旦、春节、清明节、劳动节、端午节、中秋节和国庆节放假调休日期安排如下。</p>',
		'<p>一、元旦：1月1日（周五）至3日（周日）放假，共3天。</p>',
		'<p>二、春节：2月5日（农历除夕、周五）至13日（农历正月初八、周六）放假调休，共9天。</p>',
		'<p>三、清明节：4月3日（周六）至5日（周一）放假，共3天。</p>',
		'<p>四、劳动节：5月1日（周六）至5日（周三）放假调休，共5天。</p>',
		'<p>五、端午节：6月9日（周三）放假，共1天。</p>',
		'<p>六、中秋节：9月15日（周三）放假，共1天。</p>',
		'<p>七、国庆节：10月1日（周五）至7日（周四）放假调休，共7天。</p>',
		'</body></html>',
	].join('')
	const parsed = parseHolidayNoticeHtml(notice2027)
	assert.equal(parsed.year, 2027)
	assert.equal(parsed.dates.includes('2027-06-09'), true)
	assert.equal(parsed.dates.includes('2027-09-15'), true)
	assert.deepEqual(parsed.spans.filter((span) => span.days === 1).map((span) => span.from), ['2027-06-09', '2027-09-15'])
	const book = {
		schemaVersion: 1,
		refreshedAt: new Date(FIXED_NOW).toISOString(),
		pricing: parsePricingMarkdown(PRICE_FIXTURE),
		holidays: { sources: [{ ...parsed, fetchedAt: new Date(FIXED_NOW).toISOString() }] },
	}
	assert.equal(pricingPeriod(book, ms('2027-03-01T02:00:00Z')).period, 'peak')
	const dragon = pricingPeriod(book, ms('2027-06-09T02:00:00Z'))
	assert.equal(dragon.period, 'offPeak')
	assert.equal(dragon.holidayApplied, true)
})

test('official repeated-month and cross-month holiday ranges are not mistaken for single-day holidays', () => {
	const notice2025 = [
		'<html><head><title>国务院办公厅关于2025年部分节假日安排的通知_中国政府网</title></head><body>',
		'<p>国办发明电〔2024〕12号</p><p>经国务院批准，现将2025年元旦、春节、清明节、劳动节、端午节、中秋节和国庆节放假调休日期安排如下。</p>',
		'<p>一、元旦：1月1日（周三）放假1天，不调休。</p>',
		'<p>二、春节：1月28日（农历除夕、周二）至2月4日（农历正月初七、周二）放假调休，共8天。</p>',
		'<p>三、端午节：5月31日（周六）至6月2日（周一）放假，共3天。</p>',
		'</body></html>',
	].join('')
	const parsed = parseHolidayNoticeHtml(notice2025)
	assert.equal(parsed.year, 2025)
	assert.equal(parsed.spans.some((span) => span.from === '2025-01-28' && span.to === '2025-02-04' && span.days === 8), true)
	assert.equal(parsed.spans.some((span) => span.from === '2025-05-31' && span.to === '2025-06-02' && span.days === 3), true)
	assert.equal(parsed.spans.some((span) => span.from === '2025-01-01' && span.to === '2025-01-01' && span.days === 1), true)
})

test('an unchanged official price still refreshes stale-source metadata after re-pricing', async (t) => {
	const dir = temporary(t)
	let currentNow = ms('2026-03-02T00:00:00Z')
	const ledger = createFixtureLedger(t, dir, { now: () => currentNow })
	await ledger.refreshPrices()
	currentNow = ms('2026-03-02T02:00:00Z')
	ledger.ingestEvents('ses-meta', [
		at(0, 'turn/start', '2026-03-02T01:59:59Z', { turn: 1 }),
		at(1, 'step/start', '2026-03-02T02:00:00Z', { turn: 1, step: 1 }),
		header(2, '2026-03-02T02:00:00Z'),
		message(3, '2026-03-02T02:00:01Z', { usage: { inputTokens: 1_000_000, outputTokens: 0 }, requestId: 'meta-call' }),
	])
	const call = ledger.state.calls['ses-meta:3']
	assert.equal(call.billingStatus, 'priced')
	assert.equal(call.amountNanos, '2000000000')
	// Simulate a legacy ledger entry priced from a snapshot that was already stale.
	call.pricing.fetchedAt = '2026-03-01T00:00:00.000Z'
	ledger.persist()
	currentNow = ms('2026-03-02T06:00:00Z')
	await ledger.refreshPrices()
	assert.equal(call.amountNanos, '2000000000')
	assert.equal(call.pricing.fetchedAt, new Date(currentNow).toISOString())
	assert.equal(typeof call.repricedAt, 'string')
})

test('Cardea expands ~ in DSH_HOME the same way as the Host path resolver', () => {
	const fakeHome = path.join(os.tmpdir(), 'cardea-home-resolver')
	assert.equal(resolveCardeaDshHome('~/data', fakeHome), path.resolve(fakeHome, 'data'))
	assert.equal(resolveCardeaDshHome('~\\data', fakeHome), path.resolve(fakeHome, 'data'))
	assert.equal(resolveCardeaDshHome('~', fakeHome), path.resolve(fakeHome))
	assert.equal(resolveCardeaDshHome('   ', fakeHome), path.resolve(fakeHome, '.dsh'))
	const explicit = path.join(fakeHome, 'custom')
	assert.equal(resolveCardeaDshHome(explicit, fakeHome), path.resolve(explicit))
})
