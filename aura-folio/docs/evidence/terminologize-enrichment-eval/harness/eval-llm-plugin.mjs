// Archived copy of the runtime-only evaluation helper. It was not part of
// AuraFolio or the product bundle and was loaded only by the isolated runtime.
import { randomBytes } from 'node:crypto'

export const inject = ['webServer', 'llm', 'agentDefaultModel']

const ROUTE = '/auraf-eval-llm'
const MAX_BODY = 4 * 1024 * 1024

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('evaluation request too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function completeText(ctx, selection, system, user, signal) {
  const options = {
    provider: selection.provider,
    model: selection.model,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    signal,
  }
  if (selection.reasoningEffort !== undefined) options.reasoningEffort = selection.reasoningEffort
  const parts = new Map()
  let finished = false
  let finishReason = null
  for await (const chunk of ctx.llm.stream(options)) {
    if (finished) throw new Error('model emitted text after finish')
    if (chunk.type === 'text-delta') {
      parts.set(chunk.index, (parts.get(chunk.index) ?? '') + chunk.text)
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
      parts.set(chunk.index, chunk.block.text)
    } else if (chunk.type === 'finish') {
      finished = true
      finishReason = chunk.reason
    }
  }
  if (!finished) throw new Error('model stream ended without finish')
  if (finishReason?.kind !== 'stop') {
    throw new Error(`abnormal finish: ${finishReason?.kind ?? 'unknown'} ${finishReason?.failure?.message ?? ''}`.trim())
  }
  return [...parts.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]).join('')
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    async handler(req, res) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        sendJson(res, 405, { ok: false, error: 'POST only' })
        return
      }
      let id = ''
      try {
        const body = JSON.parse(await readBody(req))
        id = typeof body.id === 'string' ? body.id.slice(0, 200) : randomBytes(6).toString('hex')
        if (typeof body.system !== 'string' || typeof body.user !== 'string') {
          throw new Error('system and user must be strings')
        }
        const selected = ctx.agentDefaultModel.currentSelection()
        if (!selected?.provider || !selected?.model) throw new Error('no default model selection')
        const selection = {
          provider: selected.provider,
          model: typeof body.model === 'string' && body.model ? body.model : selected.model,
          reasoningEffort: typeof body.reasoningEffort === 'string' && body.reasoningEffort
            ? body.reasoningEffort
            : selected.reasoningEffort,
        }
        const abort = new AbortController()
        res.on('close', () => { if (!res.writableEnded) abort.abort() })
        const t0 = Date.now()
        const text = await completeText(ctx, selection, body.system, body.user, abort.signal)
        sendJson(res, 200, {
          ok: true,
          id,
          text,
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: selection.reasoningEffort ?? null,
          elapsedMs: Date.now() - t0,
        })
      } catch (error) {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, id, error: error instanceof Error ? error.message : String(error) })
        } else if (!res.writableEnded) {
          res.end()
        }
      }
    },
  }), 'auraf-eval: runtime-only LLM helper')
}
