/**
 * Cardea's persistent call ledger, process log, pricing and CSV export.
 *
 * State is kept under the DSH data directory as one atomically replaced JSON
 * document. Calls are deduplicated by Session id plus their durable event seq;
 * inherited fork history is never charged to the child Session. Monetary
 * amounts stay as integer nanounits of the source currency and, when priced,
 * of CNY; only presentation rounds to two decimals.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	OFFICIAL_DEEPSEEK_PROVIDERS, convertToCnyNanos, formatCurrency2, loadPriceBookFile,
	loadPricingConfig, parseDecimalToScaled, priceBookFile, pricingPeriod, refreshPriceBookFile,
} from './pricing.js'

export const LEDGER_SCHEMA_VERSION = 1
export const DEFAULT_PRICE_TTL_MS = 6 * 60 * 60 * 1000

const EMPTY_STATE = () => ({
	schemaVersion: LEDGER_SCHEMA_VERSION,
	updatedAt: null,
	calls: {},
	process: [],
	sessions: {},
})

function atomicWrite(file, text) {
	mkdirSync(path.dirname(file), { recursive: true })
	const temporary = `${file}.${process.pid}.tmp`
	writeFileSync(temporary, text)
	renameSync(temporary, file)
}

function acquireLock(lockDirectory, timeoutMs = 5000) {
	const started = Date.now()
	mkdirSync(path.dirname(lockDirectory), { recursive: true })
	while (true) {
		try {
			mkdirSync(lockDirectory)
			return () => rmSync(lockDirectory, { recursive: true, force: true })
		} catch (error) {
			if (error?.code !== 'EEXIST') throw error
			try {
				if (Date.now() - statSync(lockDirectory).mtimeMs > 30_000) {
					rmSync(lockDirectory, { recursive: true, force: true })
					continue
				}
			} catch {
				/* another Host released or replaced the lock; retry */
			}
			if (Date.now() - started > timeoutMs) throw new Error('cardea ledger lock timed out')
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
		}
	}
}

function loadState(file) {
	let text
	try {
		text = readFileSync(file, 'utf8')
	} catch (error) {
		if (error.code === 'ENOENT') return EMPTY_STATE()
		throw error
	}
	let state
	try {
		state = JSON.parse(text)
	} catch {
		const backup = `${file}.corrupt-${Date.now()}`
		renameSync(file, backup)
		return EMPTY_STATE()
	}
	if (state?.schemaVersion !== LEDGER_SCHEMA_VERSION) {
		throw new Error(`cardea ledger schema ${String(state?.schemaVersion)} is not supported`)
	}
	if (!state.calls || typeof state.calls !== 'object' || !Array.isArray(state.process) || !state.sessions || typeof state.sessions !== 'object') {
		throw new Error('cardea ledger has an unsupported shape')
	}
	return state
}

/** Read the explicit CNY-per-unit exchange rates. No default rate is supplied. */
export function loadFxConfig(file) {
	let raw
	try {
		raw = readFileSync(file, 'utf8')
	} catch (error) {
		if (error.code === 'ENOENT') return { rates: {}, source: null, asOf: null, file }
		throw error
	}
	let parsed
	try {
		parsed = JSON.parse(raw)
	} catch {
		return { rates: {}, source: null, asOf: null, file }
	}
	const fx = parsed?.fx
	if (!fx || typeof fx !== 'object' || fx.baseCurrency !== 'CNY' || !fx.rates || typeof fx.rates !== 'object') {
		return { rates: {}, source: null, asOf: null, file }
	}
	return {
		rates: fx.rates,
		source: typeof fx.source === 'string' ? fx.source : null,
		asOf: typeof fx.asOf === 'string' ? fx.asOf : null,
		file,
	}
}

function validTokens(value, optional = false) {
	if (value === undefined || value === null) return optional ? 0 : null
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value) ? value : null
}

function usageOf(value) {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
	const inputTokens = validTokens(value.inputTokens)
	const outputTokens = validTokens(value.outputTokens)
	const cacheReadTokens = validTokens(value.cacheReadTokens, true)
	const cacheWriteTokens = validTokens(value.cacheWriteTokens, true)
	const reasoningTokens = value.reasoningTokens === undefined || value.reasoningTokens === null ? undefined : validTokens(value.reasoningTokens)
	const totalTokens = value.totalTokens === undefined || value.totalTokens === null ? undefined : validTokens(value.totalTokens)
	if (inputTokens === null || outputTokens === null || cacheReadTokens === null || cacheWriteTokens === null) return null
	if (reasoningTokens === null || totalTokens === null) return null
	return {
		inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
		...(reasoningTokens === undefined ? {} : { reasoningTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
	}
}

function extractStream(stream) {
	let usage
	let finish
	if (!Array.isArray(stream)) return { usage: undefined, finish: undefined }
	for (const record of stream) {
		if (record?.type !== 'chunk' || !record.chunk) continue
		if (record.chunk.type === 'usage' && usage === undefined) usage = record.chunk.usage
		if (record.chunk.type === 'finish') finish = record.chunk
	}
	return { usage, finish }
}

/**
 * Price one model call from the supplied official snapshot and explicit FX
 * configuration. Unknown usage, models, currencies or routes are never zero.
 */
export function priceCall(book, fxConfig, {
	provider, model, timeMs, startTimeMs, endTimeMs, usage, bookStale = false, sourceConfigured = true,
}) {
	const tokens = usageOf(usage)
	const endMs = Number.isFinite(endTimeMs) ? endTimeMs : Number.isFinite(timeMs) ? timeMs : Date.now()
	const base = {
		billingStatus: 'pending',
		reason: null,
		pricing: null,
		sourceAmountNanos: null,
		amountNanos: null,
		fx: null,
		computedAt: new Date(endMs).toISOString(),
	}
	if (tokens === null) return { ...base, billingStatus: 'unbillable', reason: 'USAGE_NOT_REPORTED' }
	if (tokens.cacheWriteTokens > 0) return { ...base, billingStatus: 'unbillable', reason: 'CACHE_WRITE_RATE_UNAVAILABLE' }
	if (!OFFICIAL_DEEPSEEK_PROVIDERS.has(provider)) return { ...base, billingStatus: 'unbillable', reason: 'PROVIDER_NOT_OFFICIALLY_PRICED' }
	if (!book?.pricing?.models) return { ...base, reason: 'PRICING_UNAVAILABLE' }
	const requestedModel = typeof model === 'string' ? model : null
	const aliasTarget = requestedModel !== null ? book.pricing.aliases?.[requestedModel] : undefined
	const entry = requestedModel !== null ? book.pricing.models[aliasTarget ?? requestedModel] : undefined
	if (!entry) return { ...base, reason: 'MODEL_NOT_IN_PRICE_BOOK' }
	const startMs = Number.isFinite(startTimeMs) ? startTimeMs : null
	const startPeriod = startMs === null ? null : pricingPeriod(book, startMs)
	const endPeriod = startMs === null ? null : pricingPeriod(book, endMs)
	const currency = typeof entry.currency === 'string' ? entry.currency : book.pricing.currency
	const unitTokens = Number.isInteger(entry.unitTokens) && entry.unitTokens > 0 ? entry.unitTokens : book.pricing.unitTokens
	const pricing = {
		model: entry.id,
		requestedModel,
		aliasOf: aliasTarget ?? null,
		modelVersion: entry.version ?? null,
		currency,
		unitTokens,
		period: null,
		periodLocalTime: startPeriod?.local?.local ?? null,
		periodEndLocalTime: endPeriod?.local?.local ?? null,
		billingWindow: startMs === null ? null : {
			startMs,
			endMs,
			startLocalTime: startPeriod?.local?.local ?? null,
			endLocalTime: endPeriod?.local?.local ?? null,
		},
		rates: entry.prices ?? null,
		sourceUrl: book.pricing.source?.url ?? null,
		sourceTitle: book.pricing.source?.title ?? null,
		sourceSha256: book.pricing.source?.sha256 ?? null,
		fetchedAt: book.pricing.source?.fetchedAt ?? book.refreshedAt ?? null,
		sourceConfigured: sourceConfigured === true,
	}
	let withPricing = { ...base, pricing }
	if (bookStale === true) return { ...withPricing, reason: 'PRICE_SNAPSHOT_STALE' }
	if (startMs === null) return { ...withPricing, reason: 'REQUEST_START_TIME_UNAVAILABLE' }
	if (startPeriod.period === null || endPeriod.period === null) {
		return { ...withPricing, reason: startPeriod.reason ?? endPeriod.reason ?? 'HOLIDAY_CALENDAR_UNAVAILABLE' }
	}
	if (startPeriod.period !== endPeriod.period) return { ...withPricing, reason: 'REQUEST_SPAN_PEAK_BOUNDARY' }
	const period = startPeriod.period
	withPricing = { ...withPricing, pricing: { ...pricing, period } }
	const prices = entry.prices
	try {
		const components = [
			[BigInt(tokens.inputTokens), prices.cacheMiss[period]],
			[BigInt(tokens.cacheReadTokens), prices.cacheHit[period]],
			[BigInt(tokens.outputTokens), prices.output[period]],
		]
		let numerator = 0n
		for (const [count, price] of components) {
			if (price === undefined) throw new TypeError('price missing')
			numerator += count * parseDecimalToScaled(price, 9)
		}
		const divisor = BigInt(unitTokens)
		const sourceAmountNanos = ((numerator + divisor / 2n) / divisor).toString()
		if (currency === 'CNY') {
			return { ...withPricing, billingStatus: 'priced', sourceAmountNanos, amountNanos: sourceAmountNanos }
		}
		const rate = fxConfig?.rates?.[currency]
		let rateScaled
		try {
			rateScaled = rate === undefined || rate === null ? null : parseDecimalToScaled(rate, 12)
		} catch {
			rateScaled = null
		}
		if (rateScaled === null || rateScaled <= 0n) {
			return { ...withPricing, billingStatus: 'pending', reason: 'FX_RATE_MISSING', sourceAmountNanos }
		}
		const amountNanos = convertToCnyNanos(sourceAmountNanos, rate).toString()
		return {
			...withPricing,
			billingStatus: 'priced',
			sourceAmountNanos,
			amountNanos,
			fx: {
				from: currency,
				to: 'CNY',
				rate: String(rate),
				source: fxConfig?.source ?? fxConfig?.file ?? null,
				asOf: fxConfig?.asOf ?? null,
			},
		}
	} catch {
		return { ...withPricing, billingStatus: 'unbillable', reason: 'PRICE_CALCULATION_FAILED' }
	}
}

export function sanitizeText(value, max = 600) {
	if (value === undefined || value === null) return ''
	let text = String(value)
		.replace(/\r\n?/g, '\n')
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
	const sensitiveHeader = /\b((?:proxy-)?authorization|set-cookie|cookie)["']?\s*[:=]/i
	const lines = text.split('\n')
	for (let index = 0; index < lines.length; index += 1) {
		const match = sensitiveHeader.exec(lines[index])
		if (match === null) continue
		lines[index] = `${lines[index].slice(0, match.index)}${match[1]}: [已隐藏]`
		let continuation = index + 1
		while (continuation < lines.length && /^[ \t]+/.test(lines[continuation])) {
			lines[continuation] = '[已隐藏]'
			continuation += 1
		}
		index = continuation - 1
	}
	return lines.join(' ')
		.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [已隐藏]')
		.replace(/((?:api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?key|aws[_-]?secret[_-]?access[_-]?key|client[_-]?secret|token|secret|password|passwd|session[_-]?id)["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;]+)/gi, '$1[已隐藏]')
		.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[已隐藏]')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, max)
}

function sanitizeContext(context) {
	const output = {}
	for (const [key, value] of Object.entries(context ?? {})) {
		if (typeof value === 'string') output[key] = sanitizeText(value, 240)
		else if (typeof value === 'number' || typeof value === 'boolean' || value === null) output[key] = value
	}
	return output
}

function statusOfAttempt(event, stream) {
	const { usage, finish } = extractStream(stream)
	const reason = finish?.reason ?? null
	const failure = reason?.failure ?? null
	const requestId = finish?.requestId ?? failure?.requestId ?? null
	if (event.type === 'assistant/message') {
		return {
			status: event.data.interrupted === true ? 'interrupted' : 'succeeded',
			usage: usageOf(event.data.usage) ?? usageOf(usage),
			requestId, failure, finishKind: reason?.kind ?? 'stop',
		}
	}
	const kind = reason?.kind === 'aborted' ? 'aborted' : reason?.kind === 'error' ? 'failed' : 'failed'
	return {
		status: kind,
		usage: usageOf(usage),
		requestId, failure, finishKind: reason?.kind ?? 'unknown',
	}
}

function callKey(sessionId, seq) {
	return `${sessionId}:${seq}`
}

function callIdentity(key, record) {
	return typeof record?.sessionId === 'string' && Number.isInteger(record.seq) && record.seq >= 0
		? callKey(record.sessionId, record.seq)
		: key
}

const LIVE_MATCH_WINDOW_MS = 60_000

function liveEventDelta(live, event) {
	if (!live || !event || live.seq !== null || live.eventType !== 'llm/stream') return null
	if (live.sessionId !== event.sessionId) return null
	const liveRequestId = typeof live.requestId === 'string' && live.requestId !== '' ? live.requestId : null
	const eventRequestId = typeof event.requestId === 'string' && event.requestId !== '' ? event.requestId : null
	if (eventRequestId !== null && liveRequestId !== eventRequestId) return null
	if ((live.provider ?? null) !== (event.provider ?? null)) return null
	if ((live.model ?? null) !== (event.model ?? null)) return null
	if (JSON.stringify(live.usage ?? null) !== JSON.stringify(event.usage ?? null)) return null
	if (Number.isInteger(live.afterSeq) && live.afterSeq >= 0
		&& Number.isInteger(event.seq) && event.seq <= live.afterSeq) return null
	const liveEnd = Number.isFinite(live.endedAt) ? live.endedAt : live.epochMs
	const eventEnd = Number.isFinite(event.endedAt) ? event.endedAt : event.epochMs
	if (!Number.isFinite(liveEnd) || !Number.isFinite(eventEnd)) return null
	if (Number.isFinite(live.startedAt) && eventEnd < live.startedAt) return null
	const delta = Math.abs(liveEnd - eventEnd)
	return delta <= LIVE_MATCH_WINDOW_MS ? delta : null
}

/** Choose one live attempt for one durable event; callers mark it linked. */
function pickLiveMatch(candidates, event) {
	let best = null
	let bestDelta = Number.POSITIVE_INFINITY
	for (const live of candidates) {
		const delta = liveEventDelta(live, event)
		if (delta === null) continue
		if (best === null || delta < bestDelta) {
			best = live
			bestDelta = delta
			continue
		}
		if (delta !== bestDelta) continue
		const liveEnd = Number.isFinite(live.endedAt) ? live.endedAt : live.epochMs
		const bestEnd = Number.isFinite(best.endedAt) ? best.endedAt : best.epochMs
		if (liveEnd < bestEnd || (liveEnd === bestEnd && String(live.callId) < String(best.callId))) best = live
	}
	return best
}

function linkLiveRecord(live, event) {
	live.seq = event.seq
	live.turn = event.turn ?? null
	live.step = event.step ?? null
	live.eventType = event.eventType
	live.requestId ??= event.requestId ?? null
}

function demoteUnconfirmedPricing(calls) {
	for (const record of Object.values(calls)) {
		if (record.billingStatus === 'priced' && record.pricing?.sourceConfigured !== true) {
			record.billingStatus = 'pending'
			record.reason = 'PRICING_SOURCE_UNCONFIRMED'
			record.amountNanos = null
		}
	}
}

/**
 * Two Hosts can observe the same logical call from different directions: one
 * from the live stream and one by replaying the durable Session event. They
 * are one billable call once the event seq is known. Prefer the linked record
 * and the live request window, then a deterministic content order.
 */
function preferCallRecord(candidate, current, { preferTie = false } = {}) {
	const candidateJson = JSON.stringify(candidate)
	const currentJson = JSON.stringify(current)
	if (candidateJson === currentJson) return true
	const candidateLinked = Number.isInteger(candidate?.seq) ? 1 : 0
	const currentLinked = Number.isInteger(current?.seq) ? 1 : 0
	if (candidateLinked !== currentLinked) return candidateLinked > currentLinked
	const candidateLive = Number.isFinite(candidate?.durationMs) ? 1 : 0
	const currentLive = Number.isFinite(current?.durationMs) ? 1 : 0
	if (candidateLive !== currentLive) return candidateLive > currentLive
	const candidateTime = typeof candidate?.computedAt === 'string' ? candidate.computedAt : ''
	const currentTime = typeof current?.computedAt === 'string' ? current.computedAt : ''
	if (candidateTime !== currentTime) return candidateTime > currentTime
	return preferTie || candidateJson > currentJson
}

/**
 * Create one ledger instance. All mutations are synchronous and atomically
 * persisted, so replayed events cannot duplicate a call or a log record.
 */
export function createCardeaLedger({
	dataDir,
	configFile = path.join(dataDir, 'config.json'),
	fetchImpl = globalThis.fetch,
	priceUrl,
	holidayUrls,
	now = () => Date.now(),
	priceTtlMs = DEFAULT_PRICE_TTL_MS,
} = {}) {
	if (typeof dataDir !== 'string' || dataDir.trim() === '') throw new TypeError('Cardea ledger needs a data directory')
	const ledgerFile = path.join(path.resolve(dataDir), 'ledger.json')
	const bookFile = priceBookFile(dataDir)
	const state = loadState(ledgerFile)
	const processIds = new Set(state.process.map((record) => record.id))
	let pricingConfig
	if (priceUrl === undefined) {
		try {
			const resolved = loadPricingConfig(configFile)
			pricingConfig = {
				url: resolved.url, currency: resolved.currency, error: null,
				enforceSource: true, configured: resolved.configured,
			}
		} catch (error) {
			pricingConfig = { url: null, currency: null, error, enforceSource: true, configured: false }
		}
	} else {
		pricingConfig = { url: priceUrl, currency: null, error: null, enforceSource: false, configured: true }
	}
	let priceBook = null
	let priceBookError = null
	if (pricingConfig.error !== null) {
		priceBookError = pricingConfig.error?.message ?? String(pricingConfig.error)
	} else {
		try {
			const book = loadPriceBookFile(bookFile)
			if (book !== null) {
				const source = book.pricing.source ?? {}
				const cachedUrl = source.requestedUrl ?? source.url ?? null
				const sourceMismatch = pricingConfig.enforceSource && pricingConfig.url !== null && cachedUrl !== pricingConfig.url
				const currencyMismatch = pricingConfig.currency !== null && book.pricing.currency !== pricingConfig.currency
				if (sourceMismatch) {
					priceBookError = `cached price book source ${cachedUrl ?? 'unknown'} does not match ${pricingConfig.url}; refresh required`
				} else if (currencyMismatch) {
					priceBookError = `cached price book currency ${book.pricing.currency} does not match ${pricingConfig.currency}; refresh required`
				} else {
					priceBook = book
				}
			}
		} catch (error) {
			priceBookError = error.message
		}
	}
	// Older snapshots may contain priced calls created while CNY was an
	// implicit default. They lack proof of an explicitly selected source and
	// must not be reported as complete until re-priced or reconfirmed.
	demoteUnconfirmedPricing(state.calls)
	let refreshPromise = null

	const priceBookFresh = (book = priceBook) => {
		const fetchedAt = book?.pricing?.source?.fetchedAt ?? book?.refreshedAt
		if (typeof fetchedAt !== 'string') return false
		const age = now() - Date.parse(fetchedAt)
		return Number.isFinite(age) && age >= -300_000 && age <= priceTtlMs
	}
	const bookIsStale = () => priceBook !== null && !priceBookFresh(priceBook)
	const mergeIntoState = (disk) => {
		const byKey = new Map()
		const mergeCallByKey = (key, record) => {
			const current = byKey.get(key)
			byKey.set(key, current === undefined || preferCallRecord(record, current, { preferTie: true }) ? record : current)
		}
		for (const [id, record] of Object.entries(disk.calls)) mergeCallByKey(id, record)
		for (const [id, record] of Object.entries(state.calls)) mergeCallByKey(id, record)
		// A replaying Host may have no live record in memory yet. Pair each
		// unlinked live attempt with one event record when the provider omitted
		// requestId; processing durable seq order and nearest end time keeps
		// equal-looking failed retries one-to-one.
		const droppedEventKeys = new Set()
		const claimedIdentities = new Set()
		for (const [key, record] of byKey) {
			if (Number.isInteger(record.seq) && Number.isFinite(record.durationMs)) {
				claimedIdentities.add(callIdentity(key, record))
			}
		}
		const eventEntries = [...byKey.entries()]
			.filter(([, record]) => Number.isInteger(record.seq) && !Number.isFinite(record.durationMs))
			.sort((left, right) => left[1].seq - right[1].seq
				|| String(left[1].callId).localeCompare(String(right[1].callId)))
		for (const [eventKey, eventRecord] of eventEntries) {
			const identity = callIdentity(eventKey, eventRecord)
			if (claimedIdentities.has(identity)) continue
			const live = pickLiveMatch([...byKey.values()], eventRecord)
			if (live === null) continue
			linkLiveRecord(live, eventRecord)
			droppedEventKeys.add(eventKey)
			claimedIdentities.add(identity)
		}
		// Live observations initially use a stream key, while an event replay
		// uses session:seq. Once both carry the event seq they are one call.
		const byIdentity = new Map()
		for (const [key, record] of byKey) {
			if (droppedEventKeys.has(key)) continue
			const id = callIdentity(key, record)
			const current = byIdentity.get(id)
			if (current === undefined || preferCallRecord(record, current.record)) byIdentity.set(id, { key, record })
		}
		const calls = {}
		for (const { key, record } of byIdentity.values()) {
			if (record.callId !== key) record.callId = key
			calls[key] = record
		}
		const processById = new Map(disk.process.map((record) => [record.id, record]))
		for (const record of state.process) if (!processById.has(record.id)) processById.set(record.id, record)
		const sessions = { ...disk.sessions }
		for (const [id, local] of Object.entries(state.sessions)) {
			const other = sessions[id]
			if (other === undefined || (local.processedSeq ?? -1) >= (other.processedSeq ?? -1)) sessions[id] = local
			else if ((local.processedSeq ?? -1) === (other.processedSeq ?? -1)) {
				sessions[id] = { ...other, ...local, pendingTools: { ...other.pendingTools, ...local.pendingTools } }
			}
		}
		state.calls = calls
		demoteUnconfirmedPricing(state.calls)
		state.process = [...processById.values()]
		state.sessions = sessions
		processIds.clear()
		for (const record of state.process) processIds.add(record.id)
	}
	const syncFromDisk = () => {
		try {
			mergeIntoState(loadState(ledgerFile))
		} catch {
			/* keep the in-memory state; the next persist will surface a real I/O error */
		}
	}
	const persist = () => {
		const release = acquireLock(`${ledgerFile}.lock`)
		try {
			mergeIntoState(loadState(ledgerFile))
			state.updatedAt = new Date(now()).toISOString()
			atomicWrite(ledgerFile, `${JSON.stringify(state, null, 2)}\n`)
		} finally {
			release()
		}
	}
	const sessionState = (sessionId) => {
		state.sessions[sessionId] ??= {
			processedSeq: -1, inheritedEventCount: 0, route: null, turn: null, step: null,
			stepStartedAt: null, requestHeaderTime: null, pendingTools: {}, lastCallId: null,
			lastRequestId: null, latestTurnStatus: null, updatedAt: null,
		}
		if (state.sessions[sessionId].stepStartedAt === undefined) state.sessions[sessionId].stepStartedAt = null
		if (state.sessions[sessionId].requestHeaderTime === undefined) state.sessions[sessionId].requestHeaderTime = null
		return state.sessions[sessionId]
	}
	const addProcess = (record) => {
		if (processIds.has(record.id)) return false
		processIds.add(record.id)
		const sanitized = {
			...record,
			message: sanitizeText(record.message),
			context: sanitizeContext(record.context),
		}
		state.process.push(sanitized)
		return true
	}
	const processRecord = (sessionId, session, event, {
		stepName, action, severity, code = null, message = '', requestId = null, callId = null, context = {},
	}) => ({
		id: `${sessionId}:${event.seq}:${stepName}:${action}`,
		time: new Date(Number.isFinite(event.time) ? event.time : now()).toISOString(),
		epochMs: Number.isFinite(event.time) ? event.time : now(),
		sessionId,
		requestId: requestId ?? session.lastRequestId ?? session.lastCallId
			?? `${sessionId}:t${session.turn ?? '-'}.s${session.step ?? '-'}`,
		callId,
		turn: session.turn,
		step: session.step,
		model: session.route?.model ?? null,
		provider: session.route?.provider ?? null,
		stepName,
		action,
		severity,
		code,
		message,
		context: { eventSeq: event.seq, eventType: event.type, ...context },
	})
	const refreshPrices = () => {
		if (refreshPromise !== null) return refreshPromise
		if (pricingConfig.error !== null) {
			priceBookError = pricingConfig.error?.message ?? String(pricingConfig.error)
			return Promise.reject(pricingConfig.error)
		}
		refreshPromise = refreshPriceBookFile(bookFile, {
			fetchImpl, priceUrl: pricingConfig.url, holidayUrls, expectedCurrency: pricingConfig.currency, now: now(),
		})
			.then((book) => {
				priceBook = book
				priceBookError = null
				syncFromDisk()
				repricePending()
				persist()
				return book
			})
			.catch((error) => {
				priceBookError = error?.message ?? String(error)
				try {
					persist()
				} catch (persistError) {
					priceBookError += `; ledger persist failed: ${persistError?.message ?? String(persistError)}`
				}
				throw error
			})
			.finally(() => { refreshPromise = null })
		return refreshPromise
	}
	const refreshPricesIfStale = (maxAgeMs = priceTtlMs) => {
		const fetchedAt = priceBook?.pricing?.source?.fetchedAt ?? priceBook?.refreshedAt
		const age = fetchedAt ? now() - Date.parse(fetchedAt) : Number.POSITIVE_INFINITY
		if (age <= maxAgeMs) return Promise.resolve(priceBook)
		return refreshPrices().catch(() => null)
	}
	const repricePending = () => {
		const fxConfig = loadFxConfig(configFile)
		let changed = false
		for (const record of Object.values(state.calls)) {
			if (!record.usage) continue
			const stalePriced = record.billingStatus === 'priced' && record.pricing?.fetchedAt !== null
				&& record.pricing?.fetchedAt !== undefined && Number.isFinite(record.epochMs)
				&& Number.isFinite(Date.parse(record.pricing.fetchedAt))
				&& record.epochMs - Date.parse(record.pricing.fetchedAt) > priceTtlMs
			const legacyPriced = record.billingStatus === 'priced' && record.pricing?.sourceConfigured !== true
			if (record.billingStatus !== 'pending' && !stalePriced && !legacyPriced) continue
			const priced = priceCall(priceBook, fxConfig, {
				provider: record.provider,
				model: record.model,
				timeMs: record.epochMs,
				startTimeMs: record.startedAt ?? record.pricing?.billingWindow?.startMs ?? null,
				endTimeMs: record.endedAt ?? record.epochMs,
				usage: record.usage,
				bookStale: bookIsStale(),
				sourceConfigured: pricingConfig.configured,
			})
			if (!stalePriced && !legacyPriced && priced.billingStatus === record.billingStatus
				&& priced.reason === record.reason && priced.amountNanos === record.amountNanos) continue
			Object.assign(record, {
				billingStatus: priced.billingStatus,
				reason: priced.reason,
				pricing: priced.pricing ?? record.pricing,
				sourceAmountNanos: priced.sourceAmountNanos ?? record.sourceAmountNanos,
				amountNanos: priced.amountNanos,
				fx: priced.fx ?? record.fx,
				computedAt: priced.computedAt,
				repricedAt: new Date(now()).toISOString(),
			})
			changed = true
		}
		return changed
	}
	const rememberRoute = (session, event) => {
		if (event.type !== 'request/header') return
		const config = event.data?.header?.config
		if (config && typeof config.provider === 'string' && typeof config.model === 'string') {
			session.route = { provider: config.provider, model: config.model }
		}
	}
	const linkLiveCall = (sessionId, session, event, info) => {
		if (Object.values(state.calls).some((call) => call.sessionId === sessionId && call.seq === event.seq)) return true
		const eventRecord = {
			sessionId, seq: event.seq, turn: session.turn, step: session.step, eventType: event.type,
			requestId: info.requestId ?? null, provider: session.route?.provider ?? null,
			model: session.route?.model ?? null, usage: info.usage, endedAt: event.time, epochMs: event.time,
		}
		const found = pickLiveMatch(Object.values(state.calls), eventRecord)
		if (found !== null) {
			linkLiveRecord(found, eventRecord)
			return true
		}
		return false
	}
	const recordModelCall = (sessionId, session, event, inherited, recordCall) => {
		const stream = Array.isArray(event.data?.stream) ? event.data.stream : []
		const info = statusOfAttempt(event, stream)
		const caller = callKey(sessionId, event.seq)
		session.lastCallId = caller
		if (info.requestId) session.lastRequestId = info.requestId
		if (inherited) return
		const linked = linkLiveCall(sessionId, session, event, info)
		if (recordCall && !linked && !state.calls[caller]) {
			const fxConfig = loadFxConfig(configFile)
			const startedAt = Number.isFinite(session.stepStartedAt)
				? session.stepStartedAt
				: Number.isFinite(session.requestHeaderTime) ? session.requestHeaderTime : null
			const priced = priceCall(priceBook, fxConfig, {
				provider: session.route?.provider ?? null,
				model: session.route?.model ?? null,
				timeMs: event.time,
				startTimeMs: startedAt,
				endTimeMs: event.time,
				usage: info.usage,
				bookStale: bookIsStale(),
				sourceConfigured: pricingConfig.configured,
			})
			state.calls[caller] = {
				callId: caller,
				sessionId,
				requestId: info.requestId ?? null,
				seq: event.seq,
				eventType: event.type,
				epochMs: event.time,
				time: new Date(event.time).toISOString(),
				startedAt,
				endedAt: event.time,
				turn: session.turn,
				step: session.step,
				provider: session.route?.provider ?? null,
				model: session.route?.model ?? null,
				status: info.status,
				usage: info.usage,
				...priced,
			}
		}
		const failure = info.failure
		const failed = info.status !== 'succeeded'
		addProcess(processRecord(sessionId, session, event, {
			stepName: event.type === 'assistant/attempt' ? 'model_attempt' : 'model',
			action: failed ? 'failed' : 'completed',
			severity: info.status === 'interrupted' || info.status === 'aborted' ? 'warn' : failed ? 'error' : 'info',
			code: failure?.code ?? (failed ? `MODEL_${String(info.status).toUpperCase()}` : null),
			message: failed ? failure?.message ?? `模型调用状态：${info.status}` : '模型调用完成',
			requestId: info.requestId ?? null,
			callId: caller,
			context: {
				finishKind: info.finishKind,
				httpStatus: failure?.status ?? null,
				usageReported: info.usage !== null,
				attempt: info.finishKind === 'error' ? 'failed' : info.finishKind,
			},
		}))
	}
	const ingest = (sessionId, event, inheritedEventCount = 0, live = false) => {
		const session = sessionState(sessionId)
		session.inheritedEventCount = Math.max(session.inheritedEventCount, inheritedEventCount)
		if (!event || typeof event.seq !== 'number' || event.seq <= session.processedSeq) return false
		const inherited = event.seq < inheritedEventCount
		rememberRoute(session, event)
		if (event.type === 'turn/start') {
			session.turn = event.data?.turn ?? null
			session.step = null
			session.lastCallId = null
			session.lastRequestId = null
			session.stepStartedAt = null
			session.requestHeaderTime = null
			session.pendingTools = {}
			session.latestTurnStatus = 'open'
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'turn', action: 'started', severity: 'info', message: '回合开始',
				}))
			}
		} else if (event.type === 'step/start') {
			session.turn = event.data?.turn ?? session.turn
			session.step = event.data?.step ?? null
			session.lastCallId = null
			session.lastRequestId = null
			session.stepStartedAt = Number.isFinite(event.time) ? event.time : null
			session.requestHeaderTime = null
			session.pendingTools = {}
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'step', action: 'started', severity: 'info', message: '步骤开始',
				}))
			}
		} else if (event.type === 'step/end') {
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'step', action: 'ended', severity: 'info', message: '步骤结束',
				}))
			}
		} else if (event.type === 'request/header') {
			session.requestHeaderTime = Number.isFinite(event.time) ? event.time : null
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'model', action: 'request_ready', severity: 'info',
					message: `模型请求已准备：${session.route?.provider ?? '未知提供方'}/${session.route?.model ?? '未知模型'}`,
				}))
			}
		} else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
			recordModelCall(sessionId, session, event, inherited, !live)
		} else if (event.type === 'llm/retry') {
			if (!inherited) {
				const failure = event.data?.failure ?? null
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'retry', action: 'scheduled', severity: 'warn',
					code: failure?.code ?? 'MODEL_RETRY',
					message: failure?.message ?? '模型调用将重试',
					requestId: failure?.requestId ?? null,
					context: {
						retry: event.data?.retry ?? null,
						maxRetries: event.data?.maxRetries ?? null,
						delayMs: event.data?.delayMs ?? null,
						httpStatus: failure?.status ?? null,
					},
				}))
			}
		} else if (event.type === 'tool/call') {
			const callId = typeof event.data?.callId === 'string' ? event.data.callId : null
			const name = typeof event.data?.name === 'string' ? sanitizeText(event.data.name, 120) : 'tool'
			if (callId) session.pendingTools[callId] = { name, turn: session.turn, step: session.step, eventSeq: event.seq }
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'tool', action: 'started', severity: 'info', message: `工具开始：${name}`,
					context: { toolName: name, toolCallId: callId },
				}))
			}
		} else if (event.type === 'tool/result') {
			const callId = event.data?.message?.toolCallId ?? null
			const known = callId && session.pendingTools[callId] ? session.pendingTools[callId] : null
			if (callId) delete session.pendingTools[callId]
			const name = known?.name ?? 'tool'
			const failure = event.data?.error ?? null
			const isError = event.data?.message?.isError === true || failure !== null
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'tool', action: isError ? 'failed' : 'completed',
					severity: isError ? 'error' : 'info',
					code: failure?.code ?? failure?.name ?? (isError ? 'TOOL_RESULT_ERROR' : null),
					message: isError ? failure?.reason ?? failure?.name ?? '工具返回错误' : `工具完成：${name}`,
					context: { toolName: name, toolCallId: callId },
				}))
			}
		} else if (event.type === 'turn/end') {
			const reason = event.data?.reason ?? null
			const kind = reason?.kind ?? 'unknown'
			const failure = reason?.error ?? null
			session.latestTurnStatus = kind
			if (!inherited) {
				addProcess(processRecord(sessionId, session, event, {
					stepName: 'turn', action: 'ended',
					severity: kind === 'completed' ? 'info' : kind === 'error' || kind === 'interrupted' ? 'error' : 'warn',
					code: failure?.code ?? (kind !== 'completed' ? `TURN_${String(kind).toUpperCase()}` : null),
					message: kind === 'completed' ? '回合完成' : failure?.message ?? `回合结束：${kind}${reason?.reason?.kind ? `（${sanitizeText(reason.reason.kind, 80)}）` : ''}`,
					requestId: failure?.requestId ?? null,
					context: {
						reasonKind: kind,
						cancelCause: reason?.reason?.kind ?? null,
						httpStatus: failure?.status ?? null,
					},
				}))
			}
		}
		session.processedSeq = event.seq
		session.updatedAt = new Date(now()).toISOString()
		return true
	}
	const ingestEvents = (sessionId, events, { inheritedEventCount = 0, live = false } = {}) => {
		const session = sessionState(sessionId)
		session.inheritedEventCount = Math.max(session.inheritedEventCount, inheritedEventCount)
		let changed = false
		for (const event of [...(events ?? [])].sort((a, b) => a.seq - b.seq)) {
			if (ingest(sessionId, event, inheritedEventCount, live)) changed = true
		}
		if (changed) persist()
		return changed
	}
	const ingestEvent = (sessionId, event, { inheritedEventCount = 0, live = false } = {}) => {
		const changed = ingest(sessionId, event, inheritedEventCount, live)
		if (changed) persist()
		return changed
	}
	/**
	 * Record one live `llm/stream` call. This covers ordinary loop calls and
	 * auxiliary requests (handoff, compaction, title, one-shot tools) that have
	 * no assistant/message Session event. Exact start/end times decide peak
	 * classification; a span crossing a peak boundary remains pending.
	 */
	const recordAuxiliaryCall = ({
		sessionId, purpose = null, provider = null, model = null, startedAt, endedAt,
		usage = null, status = 'succeeded', requestId = null, failure = null, finishKind = null,
	}) => {
		const startMs = Number.isFinite(startedAt) ? startedAt : now()
		const endMs = Number.isFinite(endedAt) ? Math.max(startMs, endedAt) : Math.max(startMs, now())
		const normalizedSession = typeof sessionId === 'string' && sessionId.trim() !== '' ? sessionId : 'auxiliary'
		const callId = `stream:${randomUUID()}`
		const processedSeq = state.sessions[normalizedSession]?.processedSeq
		const afterSeq = Number.isInteger(processedSeq) && processedSeq >= 0 ? processedSeq : null
		const fxConfig = loadFxConfig(configFile)
		const normalizedUsage = usageOf(usage)
		const priced = priceCall(priceBook, fxConfig, {
			provider, model, timeMs: startMs, startTimeMs: startMs, endTimeMs: endMs, usage: normalizedUsage,
			bookStale: bookIsStale(),
			sourceConfigured: pricingConfig.configured,
		})
		state.calls[callId] = {
			callId,
			sessionId: normalizedSession,
			requestId,
			seq: null,
			eventType: 'llm/stream',
			epochMs: startMs,
			time: new Date(startMs).toISOString(),
			startedAt: startMs,
			endedAt: endMs,
			durationMs: endMs - startMs,
			turn: null,
			step: null,
			provider,
			model,
			purpose,
			afterSeq,
			status,
			usage: normalizedUsage,
			...priced,
		}
		const failed = status !== 'succeeded'
		if (purpose !== null || normalizedSession === 'auxiliary') {
			addProcess({
				id: `${callId}:process`,
				time: new Date(endMs).toISOString(),
				epochMs: endMs,
				sessionId: normalizedSession,
				requestId: requestId ?? callId,
				callId,
				turn: null,
				step: null,
				model,
				provider,
				stepName: purpose ?? 'auxiliary',
				action: status === 'succeeded' ? 'completed' : status,
				severity: status === 'failed' ? 'error' : failed ? 'warn' : 'info',
				code: failure?.code ?? (failed ? `MODEL_${String(status).toUpperCase()}` : null),
				message: failed ? failure?.message ?? `模型调用状态：${status}` : '辅助模型调用完成',
				context: {
					eventSeq: null,
					eventType: 'llm/stream',
					purpose,
					finishKind,
					httpStatus: failure?.status ?? null,
					usageReported: normalizedUsage !== null,
					durationMs: endMs - startMs,
				},
			})
		}
		persist()
		if (priceBook === null) void refreshPrices().catch(() => {})
		return callId
	}
	const summary = (sessionId) => {
		syncFromDisk()
		const calls = Object.values(state.calls).filter((call) => call.sessionId === sessionId)
		let amount = 0n
		let pricedCount = 0
		let pendingCount = 0
		let unbillableCount = 0
		for (const call of calls) {
			if (call.billingStatus === 'priced' && call.amountNanos !== null) {
				amount += BigInt(call.amountNanos)
				pricedCount += 1
			} else if (call.billingStatus === 'unbillable') unbillableCount += 1
			else pendingCount += 1
		}
		const session = state.sessions[sessionId] ?? null
		const errors = state.process.filter((record) => record.sessionId === sessionId && (record.severity === 'error' || record.severity === 'warn'))
		return {
			sessionId,
			currency: 'CNY',
			amountNanos: amount.toString(),
			amountCNY: formatCurrency2(amount),
			totalCalls: calls.length,
			pricedCount,
			pendingCount,
			unbillableCount,
			incomplete: pendingCount + unbillableCount > 0,
			errorCount: errors.length,
			latestTurn: session?.turn ?? null,
			latestTurnStatus: session?.latestTurnStatus ?? null,
			priceBook: priceBook ? {
				currency: priceBook.pricing.currency,
				fetchedAt: priceBook.pricing.source?.fetchedAt ?? priceBook.refreshedAt ?? null,
				sourceUrl: priceBook.pricing.source?.url ?? null,
				sourceSha256: priceBook.pricing.source?.sha256 ?? null,
				stale: bookIsStale(),
			} : null,
			priceBookError,
			updatedAt: state.updatedAt,
		}
	}
	const filterErrors = ({ sessionId, severity = 'problem', step = '', model = '', from = null, to = null } = {}) => {
		syncFromDisk()
		const wanted = severity === 'problem' || severity === undefined || severity === null
			? new Set(['warn', 'error']) : severity === 'all' ? null : new Set([severity])
		const stepText = String(step ?? '').trim().toLowerCase()
		const modelText = String(model ?? '').trim().toLowerCase()
		const fromMs = from ? Date.parse(from) : null
		const toMs = to ? Date.parse(to) : null
		return state.process.filter((record) => {
			if (sessionId && record.sessionId !== sessionId) return false
			if (wanted !== null && !wanted.has(record.severity)) return false
			if (stepText && !String(record.stepName).toLowerCase().includes(stepText)) return false
			if (modelText && !String(record.model ?? '').toLowerCase().includes(modelText)) return false
			if (fromMs !== null && Number.isFinite(fromMs) && record.epochMs < fromMs) return false
			if (toMs !== null && Number.isFinite(toMs) && record.epochMs > toMs) return false
			return true
		}).sort((a, b) => b.epochMs - a.epochMs
			|| (b.context?.eventSeq ?? -1) - (a.context?.eventSeq ?? -1))
	}
	const errorsCsv = (filters = {}) => {
		const rows = filterErrors(filters)
		const headers = ['时间', '会话标识', '请求标识', '调用标识', '轮次', '步骤', '模型', '提供方', '事件', '级别', '错误代码', '错误信息', '上下文']
		const escape = (value) => {
			let text = value === null || value === undefined ? '' : String(value)
			// Neutralize spreadsheet formula cells; Excel/Sheets execute text
			// beginning with these prefixes unless it is forced to a string.
			if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
			return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
		}
		const lines = [headers.join(',')]
		for (const row of rows) {
			lines.push([
				row.time, row.sessionId, row.requestId ?? '', row.callId ?? '', row.turn ?? '', row.stepName,
				row.model ?? '', row.provider ?? '', row.action, row.severity, row.code ?? '', row.message,
				JSON.stringify(row.context ?? {}),
			].map(escape).join(','))
		}
		return `\uFEFF${lines.join('\r\n')}\r\n`
	}
	return {
		ledgerFile,
		bookFile,
		configFile,
		get state() { return state },
		refreshPrices,
		refreshPricesIfStale,
		repricePending() { const changed = repricePending(); if (changed) persist(); return changed },
		ingestEvents,
		ingestEvent,
		recordAuxiliaryCall,
		summary,
		filterErrors,
		errorsCsv,
		persist,
		syncFromDisk,
		get priceBook() { return priceBook },
		get priceBookError() { return priceBookError },
	}
}
