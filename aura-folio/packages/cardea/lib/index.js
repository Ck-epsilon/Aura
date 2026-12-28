/**
 * Host half of `aura-cardea` (AuraCardea).
 *
 * The browser half still owns the process ledger and fold. This Host half
 * records actual model calls from durable Session events into a persistent
 * local ledger, prices them from official DeepSeek list prices, keeps a
 * sanitized process/error log, and exposes same-origin summary/export routes
 * for the Cardea header.
 */
import os from 'node:os'
import path from 'node:path'
import { createCardeaLedger } from './ledger.js'

const ROUTE_PREFIX = '/__aura/cardea'

export function resolveCardeaDshHome(configured = process.env.DSH_HOME, home = os.homedir()) {
	const value = typeof configured === 'string' ? configured.trim() : ''
	if (value === '') return path.resolve(home, '.dsh')
	if (value === '~') return path.resolve(home)
	if (value.startsWith('~/') || value.startsWith('~\\')) return path.resolve(home, value.slice(2))
	return path.resolve(value)
}

function sendJson(res, status, value) {
	if (res.headersSent) return
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'cache-control': 'no-store',
	})
	res.end(`${JSON.stringify(value)}\n`)
}

function requestUrl(req) {
	try {
		return new URL(req.url ?? '/', 'http://127.0.0.1')
	} catch {
		return null
	}
}

function textParam(url, name, max = 200) {
	const value = url.searchParams.get(name)
	return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function errorsQuery(url) {
	const severity = textParam(url, 'severity', 20) || 'problem'
	return {
		sessionId: textParam(url, 'sessionId', 200) || undefined,
		severity: ['problem', 'all', 'error', 'warn', 'info'].includes(severity) ? severity : 'problem',
		step: textParam(url, 'step', 80),
		model: textParam(url, 'model', 120),
		from: textParam(url, 'from', 80) || null,
		to: textParam(url, 'to', 80) || null,
	}
}

/**
 * Wrap one `llm/stream` call, pass every chunk through unchanged, and record
 * the settled call (including auxiliary calls without Session events).
 */
export function observeModelStream(ledger, options, next, { now = Date.now, report = () => {} } = {}) {
	const startedAt = now()
	const sessionId = typeof options?.sessionId === 'string'
		? options.sessionId
		: typeof options?.cardeaSessionId === 'string' ? options.cardeaSessionId : null
	const purpose = typeof options?.purpose === 'string' ? options.purpose : null
	return (async function* observeModelCall() {
		let usage = null
		let finish = null
		let thrown = null
		try {
			for await (const chunk of next()) {
				if (chunk?.type === 'usage') usage = chunk.usage
				else if (chunk?.type === 'finish') finish = chunk
				yield chunk
			}
		} catch (error) {
			thrown = error
			throw error
		} finally {
			const endedAt = Math.max(startedAt, now())
			const reason = finish?.reason ?? null
			const failure = reason?.failure ?? (thrown === null ? null : {
				code: typeof thrown?.code === 'string' ? thrown.code : 'STREAM_ERROR',
				message: thrown?.message ?? String(thrown),
				status: typeof thrown?.status === 'number' ? thrown.status : undefined,
				requestId: typeof thrown?.requestId === 'string' ? thrown.requestId : undefined,
			})
			const status = reason?.kind === 'error' ? 'failed'
				: reason?.kind === 'aborted' ? 'aborted'
					: finish !== null ? 'succeeded' : thrown !== null ? 'failed' : 'aborted'
			try {
				ledger.recordAuxiliaryCall({
					sessionId,
					purpose,
					provider: typeof options?.provider === 'string' ? options.provider : null,
					model: typeof options?.model === 'string' ? options.model : null,
					startedAt,
					endedAt,
					usage,
					status,
					requestId: finish?.requestId ?? failure?.requestId ?? null,
					failure,
					finishKind: reason?.kind ?? null,
				})
			} catch (error) {
				report('model call ledger write failed', error)
			}
		}
	})()
}

/** Mount the Cardea Host ledger, event recorder and authenticated routes. */
export function apply(ctx) {
	const home = resolveCardeaDshHome()
	const dataDir = path.join(home, 'data', 'cardea')
	const configFile = path.join(home, 'config', 'cardea.json')
	let ledger = null
	let initError = null
	try {
		ledger = createCardeaLedger({ dataDir, configFile })
	} catch (error) {
		initError = error?.message ?? String(error)
		;(ctx.logger?.warn ?? console.warn).call(ctx.logger ?? console, `aura-cardea: ledger unavailable: ${initError}`)
	}
	const report = (message, error) => {
		const text = error?.message ?? String(error ?? '')
		;(ctx.logger?.warn ?? console.warn).call(ctx.logger ?? console, `aura-cardea: ${message}${text ? `: ${text}` : ''}`)
	}
	const afterEvents = () => {
		if (ledger === null) return
		ledger.repricePending()
		if (ledger.priceBook === null) void ledger.refreshPrices().catch((error) => report('price refresh failed', error))
		else void ledger.refreshPricesIfStale().catch((error) => report('price refresh failed', error))
	}
	const queues = new Map()
	const enqueue = (sessionId, task) => {
		const previous = queues.get(sessionId) ?? Promise.resolve()
		const next = previous.catch(() => {}).then(task).catch((error) => report('session ledger update failed', error))
		queues.set(sessionId, next)
		void next.finally(() => {
			if (queues.get(sessionId) === next) queues.delete(sessionId)
		})
		return next
	}
	const syncSession = async (session, { live = false } = {}) => {
		if (ledger === null || !session || typeof session.id !== 'string') return
		let events = []
		try {
			events = typeof session.readEvents === 'function'
				? await session.readEvents()
				: typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
		} catch (error) {
			report('session event read failed', error)
			return
		}
		ledger.ingestEvents(session.id, events, { inheritedEventCount: session.inheritedEventCount ?? 0, live })
		afterEvents()
	}
	if (ledger !== null) {
		afterEvents()
		const scheduleSync = (session, live = false) => {
			if (!session || typeof session.id !== 'string') return
			void enqueue(session.id, () => syncSession(session, { live }))
		}
		ctx.effect(() => ctx.on('session/created', scheduleSync), 'aura-cardea: session ledger created')
		ctx.effect(() => ctx.on('session/event', (session, event) => {
			if (!session || typeof session.id !== 'string' || !event) return
			const enqueueId = session.id
			void enqueue(enqueueId, () => {
				const current = ledger.state.sessions[enqueueId]
				if (current && event.seq === current.processedSeq + 1) {
					ledger.ingestEvent(enqueueId, event, { inheritedEventCount: session.inheritedEventCount ?? 0, live: true })
				} else if (!current || event.seq > current.processedSeq + 1) {
					return syncSession(session, { live: true })
				}
				afterEvents()
			})
		}), 'aura-cardea: session ledger events')
		ctx.effect(() => ctx.on('llm/stream', (options, next) => observeModelStream(ledger, options, next, { report })), 'aura-cardea: all model stream calls')
		if (typeof ctx.inject === 'function') {
			ctx.inject(['sessions'], (sessionCtx) => {
				for (const session of sessionCtx.sessions.list()) scheduleSync(session)
			})
		}
	}

	const requireLedger = (res) => {
		if (ledger !== null) return ledger
		sendJson(res, 503, { error: 'Cardea 账本不可用', detail: initError })
		return null
	}
	if (typeof ctx.inject !== 'function') return
	ctx.inject(['webServer'], (webCtx) => {
		const register = (route, label) => webCtx.effect(() => webCtx.webServer.register(route), label)
		register({
			kind: 'exact',
			path: `${ROUTE_PREFIX}/summary`,
			handler(req, res) {
				if (req.method !== 'GET') {
					res.setHeader('allow', 'GET')
					sendJson(res, 405, { error: '只支持 GET' })
					return
				}
				const url = requestUrl(req)
				if (url === null) return sendJson(res, 400, { error: '无法解析请求地址' })
				const sessionId = textParam(url, 'sessionId', 200)
				if (sessionId === '') return sendJson(res, 400, { error: '缺少会话标识' })
				const active = requireLedger(res)
				if (active === null) return
				try {
					active.repricePending()
					sendJson(res, 200, active.summary(sessionId))
				} catch (error) {
					sendJson(res, 500, { error: '读取费用汇总失败', detail: error?.message ?? String(error) })
				}
			},
		}, 'aura-cardea: session cost summary route')
		register({
			kind: 'exact',
			path: `${ROUTE_PREFIX}/errors`,
			handler(req, res) {
				if (req.method !== 'GET') {
					res.setHeader('allow', 'GET')
					sendJson(res, 405, { error: '只支持 GET' })
					return
				}
				const url = requestUrl(req)
				if (url === null) return sendJson(res, 400, { error: '无法解析请求地址' })
				const active = requireLedger(res)
				if (active === null) return
				try {
					const filters = errorsQuery(url)
					const limitValue = Number(url.searchParams.get('limit') ?? 200)
					const limit = Number.isInteger(limitValue) ? Math.max(1, Math.min(500, limitValue)) : 200
					const all = active.filterErrors(filters)
					sendJson(res, 200, { total: all.length, limit, items: all.slice(0, limit), filters })
				} catch (error) {
					sendJson(res, 500, { error: '读取错误记录失败', detail: error?.message ?? String(error) })
				}
			},
		}, 'aura-cardea: process error list route')
		register({
			kind: 'exact',
			path: `${ROUTE_PREFIX}/errors.csv`,
			handler(req, res) {
				if (req.method !== 'GET') {
					res.setHeader('allow', 'GET')
					sendJson(res, 405, { error: '只支持 GET' })
					return
				}
				const url = requestUrl(req)
				if (url === null) return sendJson(res, 400, { error: '无法解析请求地址' })
				const active = requireLedger(res)
				if (active === null) return
				try {
					const filters = errorsQuery(url)
					const csv = active.errorsCsv(filters)
					const session = filters.sessionId ? filters.sessionId.replace(/[^A-Za-z0-9._-]/g, '_') : 'all'
					res.writeHead(200, {
						'content-type': 'text/csv; charset=utf-8',
						'content-disposition': `attachment; filename="cardea-errors-${session}.csv"`,
						'cache-control': 'no-store',
					})
					res.end(csv)
				} catch (error) {
					sendJson(res, 500, { error: '导出错误记录失败', detail: error?.message ?? String(error) })
				}
			},
		}, 'aura-cardea: process error CSV export route')
	})
}
