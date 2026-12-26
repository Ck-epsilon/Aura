import { randomUUID, timingSafeEqual } from 'node:crypto'
import { realpathSync } from 'node:fs'
import path from 'node:path'

export const inject = ['webServer', 'llm', 'agentDefaultModel']

export const ROUTE = '/auraf-dafeiyu/chat'
export const SPEECH_ROUTE = '/auraf-dafeiyu/speech'
export const SPEECH_OUTPUT_ROUTE = '/auraf-dafeiyu/speech-output'
export const OPERATOR_ROUTE = '/auraf-dafeiyu/operator'
export const OPERATOR_WAIT_ROUTE = '/auraf-dafeiyu/operator-wait'
export const OPERATOR_CANCEL_ROUTE = '/auraf-dafeiyu/operator-cancel'
const TOKEN_HEADER = 'x-folio-dafeiyu-token'
const MAX_BODY = 1024 * 1024
const MAX_SPEECH_BODY = 8 * 1024 * 1024
const MAX_SPEECH_OUTPUT_BODY = 128 * 1024
const MAX_SPEECH_AUDIO_BYTES = 64 * 1024 * 1024
const MAX_SYSTEM = 64_000
const MAX_USER = 8_000
const OPERATOR_READ_ONLY_TOOLS = new Set(['read', 'glob', 'grep'])
const OPERATOR_WRITE_TOOLS = new Set(['write', 'edit'])
const OPERATOR_WRITE_GRACE_MS = 2 * 60_000

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function operatorPathAllowed(root, candidate, allowMissing = false) {
  if (typeof candidate !== 'string' || candidate.trim() === '') return false
  const lexical = path.resolve(root, candidate)
  if (!isInsideRoot(root, lexical)) return false
  let probe = lexical
  for (;;) {
    try {
      return isInsideRoot(realpathSync.native(root), realpathSync.native(probe))
    } catch {
      if (!allowMissing) return false
      const parent = path.dirname(probe)
      if (parent === probe) return false
      probe = parent
    }
  }
}

function operatorPathArgument(tool, args) {
  if (tool === 'read' || OPERATOR_WRITE_TOOLS.has(tool)) return args?.file_path
  if (tool === 'glob' || tool === 'grep') return args?.path === undefined ? null : args.path
  return undefined
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function authorized(req, expectedToken) {
  const actual = req.headers[TOKEN_HEADER]
  if (typeof actual !== 'string' || typeof expectedToken !== 'string' || expectedToken.length < 16) {
    return false
  }
  const a = Buffer.from(actual)
  const b = Buffer.from(expectedToken)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function readBody(req, limit = MAX_BODY) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const error = new Error('请求过大')
      error.statusCode = 413
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function speechController(ctx) {
  return typeof ctx.get === 'function' ? ctx.get('speechController') : undefined
}

function textToSpeechService(ctx) {
  return typeof ctx.get === 'function' ? ctx.get('textToSpeech') : undefined
}

function sessionController(ctx) {
  return typeof ctx.get === 'function'
    ? ctx.get('sessionController')
    : ctx.sessionController
}

function operatorPrompt(userText, workspaceWrite = false) {
  const boundary = workspaceWrite
    ? '- 用户已在发送前明确允许你修改默认工作区内的文件。只能使用 read、glob、grep、write、edit；不要使用 apply_patch、终端或 PowerShell，不要越出默认工作区，不要安装、删除或改配置，也不要申请 danger-full-access 或任何提权。写文件前先把已有文件读一遍；不要修改与本任务无关的文件，也不要假装完成。'
    : '- 当前是只读代办 MVP 阶段：只允许读取、搜索、查看，而且只能访问默认工作区内的文件；只使用 read、glob、grep 这类不需要提权的只读文件工具。宿主层会拒绝其他工具和越出工作区的路径，不要调用终端或 PowerShell，不要写入、安装、删除或修改配置，也不要申请 danger-full-access 或任何提权。若任务确实需要这些写操作，立即停下并告诉用户受限于只读模式、没有执行，不要请求放权。'
  return [
    '你是 Folio 大肥鱼的“代办模式”，在一个独立的 DSH 会话里替用户完成明确委派的任务。',
    '',
    '用户交给你的任务：',
    userText,
    '',
    '工作规则：',
    '- 只做完成这次任务需要的动作，不擅自扩大目标。',
    boundary,
    '- 不要假装做过检查或任务已经完成。结尾用不超过 120 个汉字向大肥鱼汇报：实际做了什么、结果是什么、还有什么没做。',
    '- 不要复述这段内部说明，也不要把它本身当作回答。',
  ].join('\n')
}

function finalAssistantText(waited) {
  const records = waited?.output?.records
  if (!Array.isArray(records)) return ''
  // `assistantOutput` returns newest first. Only the newest assistant message
  // can be the final answer: an interrupted fragment or a tool-call step is
  // intermediate text and must not be reported as a reply.
  const record = records[0]
  const event = record?.event
  if (!event || event.type !== 'assistant/message' || event.data?.interrupted === true) return ''
  const content = event.data?.message?.content ?? event.data?.content
  if (!Array.isArray(content) || content.some((part) => part?.type === 'tool-call')) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim()
}

function operatorOutcomeResult(sessionId, waited) {
  const reply = finalAssistantText(waited)
  // DSH's `idle` means the session is quiescent, not that the task
  // succeeded. Only a real final assistant reply may be shown as one.
  const status = waited.reason === 'idle'
    ? (reply ? 'replied' : 'ended-without-reply')
    : waited.reason === 'input-required'
      ? 'input-required'
      : 'waiting'
  return {
    sessionId,
    status,
    reply,
    truncated: Boolean(waited.output?.truncated),
  }
}

function describeSpeechFailure(error) {
  return {
    error: errorMessage(error),
    code: error?.details?.code ?? error?.code ?? null,
  }
}

/** Only facts the pet needs to explain whether it can read a reply. */
function speechOutputCatalog(ctx) {
  const service = textToSpeechService(ctx)
  if (!service) return { available: false, reason: 'official-plugin-disabled' }
  const snapshot = service.snapshot()
  if (!snapshot || !Array.isArray(snapshot.providers) || typeof snapshot.selected !== 'string') {
    throw new Error('官方语音输出服务返回了无法识别的快照')
  }
  const provider = snapshot.providers.find((candidate) => candidate.id === snapshot.selected)
  if (!provider) return { available: false, reason: 'provider-not-configured' }
  const sampleRate = provider.audio?.sampleRate
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isInteger(provider.maxCharacters)) {
    throw new Error('官方语音输出服务返回了无法识别的音频参数')
  }
  return {
    available: true,
    provider: {
      id: provider.id,
      name: provider.name,
      maxCharacters: provider.maxCharacters,
      voices: Array.isArray(provider.voices) ? provider.voices : [],
      voice: provider.voice,
      sampleRate,
      availability: provider.availability,
    },
  }
}

function describeSynthesisFailure(error) {
  if (typeof error?.code === 'string') {
    return { error: errorMessage(error), code: error.code }
  }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return { error: '官方语音输出等待超时。', code: 'timeout' }
  }
  return { error: errorMessage(error), code: 'service-error' }
}

async function synthesizePcm(service, text) {
  const spec = service.resolve({ text })
  const chunks = []
  let size = 0
  for await (const chunk of service.synthesize(spec, AbortSignal.timeout(120_000))) {
    if (!(chunk instanceof Uint8Array)) throw new Error('官方语音输出返回了无法播放的音频')
    size += chunk.byteLength
    if (size > MAX_SPEECH_AUDIO_BYTES) throw new Error('官方语音输出返回的音频过大')
    chunks.push(Buffer.from(chunk))
  }
  if (size === 0 || size % 2 !== 0) throw new Error('官方语音输出没有返回完整的 PCM 音频')
  return Buffer.concat(chunks, size)
}

function errorMessage(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 400 ? `${message.slice(0, 400)}…` : message
}

async function completeChat(ctx, selection, system, user) {
  const options = {
    provider: selection.provider,
    model: selection.model,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    // The caller has already put the pet's own remembered conversation into
    // `system`. There is deliberately no sessionId: this one-shot call must
    // not read or create a DSH session.
    signal: AbortSignal.timeout(120_000),
    temperature: 0.8,
  }
  if (selection.reasoningEffort !== undefined) options.reasoningEffort = selection.reasoningEffort

  const parts = new Map()
  let finished = false
  let finishReason = null
  for await (const chunk of ctx.llm.stream(options)) {
    if (finished) throw new Error('模型在结束标记后仍继续输出')
    if (chunk.type === 'text-delta') {
      parts.set(chunk.index, (parts.get(chunk.index) ?? '') + chunk.text)
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
      parts.set(chunk.index, chunk.block.text)
    } else if (chunk.type === 'finish') {
      finished = true
      finishReason = chunk.reason
    }
  }
  if (!finished) throw new Error('大肥鱼的话没有说完，请再试一次')
  if (finishReason?.kind !== 'stop') {
    if (finishReason?.kind === 'max-tokens') throw new Error('大肥鱼想说的太长了，还没说完')
    if (finishReason?.kind === 'aborted') throw new Error('这次对话已取消')
    const detail = finishReason?.failure?.message ?? finishReason?.kind ?? '未知原因'
    throw new Error(`大肥鱼暂时没有接上话：${detail}`)
  }
  const text = [...parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1])
    .join('')
    .trim()
  if (!text) throw new Error('大肥鱼这次没说出话，请再试一次')
  return text
}

export function apply(ctx) {
  const expectedToken = process.env.FOLIO_DAFEIYU_TOKEN
  // A Host started outside Folio has no token. Do not expose a route at all.
  if (typeof expectedToken !== 'string' || expectedToken.length < 16) return
  const operatorSessions = new Map()
  function settleOperatorAccess(sessionId, status) {
    const access = operatorSessions.get(sessionId)
    if (!access) return
    if (status === 'waiting' && access.workspaceWrite && access.writeExpiresAt > Date.now()) {
      access.writeExpiresAt = Date.now() + OPERATOR_WRITE_GRACE_MS
    } else {
      access.workspaceWrite = false
      access.writeExpiresAt = 0
    }
  }
  const tools = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
  if (typeof tools?.guard === 'function') {
    ctx.effect(() => tools.guard((execution) => {
      const access = execution?.agent ? operatorSessions.get(execution.agent.id) : undefined
      if (!access) return undefined
      const hasWriteGrant = access.workspaceWrite === true && access.writeExpiresAt > Date.now()
      const allowed = OPERATOR_READ_ONLY_TOOLS.has(execution.name)
        || (hasWriteGrant && OPERATOR_WRITE_TOOLS.has(execution.name))
      if (!allowed) {
        const toolList = hasWriteGrant ? 'read、glob、grep、write、edit' : 'read、glob、grep'
        return {
          reason: `本次代办只允许 ${toolList}；宿主层已拒绝工具「${execution.name}」。没有授权时请直接向用户说明没有执行。`,
          info: {
            name: hasWriteGrant ? 'DafeiyuOperatorWorkspaceEdit' : 'DafeiyuOperatorReadOnly',
            code: hasWriteGrant ? 'operator-workspace-edit-tools' : 'operator-read-only-tool',
          },
        }
      }
      if (OPERATOR_WRITE_TOOLS.has(execution.name) && execution.arguments?.sandbox_permissions !== undefined) {
        return {
          reason: '本次代办只允许修改默认工作区内的文件，不能申请更高权限或沙箱提权。',
          info: { name: 'DafeiyuOperatorNoEscalation', code: 'operator-escalation-denied' },
        }
      }
      const pathArgument = operatorPathArgument(execution.name, execution.arguments)
      if (pathArgument === undefined || (pathArgument !== null && !operatorPathAllowed(access.root, pathArgument, execution.name === 'write'))) {
        return {
          reason: '本次代办只能访问默认工作区内的文件；宿主层已拒绝越出工作区的路径。',
          info: { name: 'DafeiyuOperatorWorkspaceOnly', code: 'operator-workspace-only' },
        }
      }
      return undefined
    }))
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    // We check a per-Folio-launch random token above. DSH's normal required
    // policy would ask for a browser cookie, which the Tauri process does not
    // have. This route is only a stateless chat proxy; memory stays in Folio.
    auth: 'anonymous',
    async handler(req, res) {
      if (!authorized(req, expectedToken)) {
        sendJson(res, 401, { error: '只有本机 Folio 可以叫大肥鱼聊天' })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        sendJson(res, 405, { error: '这里只接受 POST' })
        return
      }
      try {
        const raw = await readBody(req)
        if (raw.length > MAX_BODY) {
          sendJson(res, 413, { error: '请求过大' })
          return
        }
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          sendJson(res, 400, { error: '请求不是有效的 JSON' })
          return
        }
        if (
          typeof body?.system !== 'string' ||
          !body.system.trim() ||
          body.system.length > MAX_SYSTEM ||
          typeof body?.user !== 'string' ||
          !body.user.trim() ||
          body.user.length > MAX_USER
        ) {
          sendJson(res, 400, { error: '对话内容不符合约定' })
          return
        }
        const selection = ctx.agentDefaultModel.currentSelection()
        if (!selection?.provider || !selection?.model) {
          sendJson(res, 503, { error: '还没有选好可用的对话模型，请先在 DSH 里配置默认模型' })
          return
        }
        const reply = await completeChat(ctx, selection, body.system, body.user)
        sendJson(res, 200, { reply })
      } catch (error) {
        if (!res.headersSent) {
          sendJson(res, error?.statusCode ?? 502, { error: errorMessage(error) })
        } else if (!res.writableEnded) {
          res.end()
        }
      }
    },
  }), 'auraf-dafeiyu: token-gated one-shot chat for the Folio desktop pet')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SPEECH_ROUTE,
    auth: 'anonymous',
    async handler(req, res) {
      if (!authorized(req, expectedToken)) {
        sendJson(res, 401, { error: '只有本机 Folio 可以调用大肥鱼的语音转写' })
        return
      }
      if (req.method === 'GET') {
        let controller
        try {
          controller = speechController(ctx)
          if (!controller) {
            sendJson(res, 200, { available: false, reason: 'DSH 官方语音输入插件尚未启用' })
            return
          }
          const catalog = controller.catalog()
          if (!catalog || !Array.isArray(catalog.providers) || !catalog.selection) {
            throw new Error('官方语音服务返回了无法识别的目录')
          }
          sendJson(res, 200, { available: true, ...catalog })
        } catch (error) {
          sendJson(res, 502, { error: `暂时读不到官方语音设置：${errorMessage(error)}` })
        }
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST')
        sendJson(res, 405, { error: '语音状态用 GET，转写用 POST' })
        return
      }
      try {
        const controller = speechController(ctx)
        if (!controller) {
          sendJson(res, 503, {
            error: 'DSH 官方语音输入插件尚未启用，文字聊天仍然可用',
            code: 'speech-unavailable',
          })
          return
        }
        const raw = await readBody(req, MAX_SPEECH_BODY)
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          sendJson(res, 400, { error: '语音请求不是有效的 JSON' })
          return
        }
        if (typeof body?.audioBase64 !== 'string' || body.audioBase64.length === 0) {
          sendJson(res, 400, { error: '缺少官方语音服务要求的 WAV 录音' })
          return
        }
        if (
          (body.providerId !== undefined && (typeof body.providerId !== 'string' || body.providerId.length > 200)) ||
          (body.language !== undefined && (typeof body.language !== 'string' || body.language.length > 64))
        ) {
          sendJson(res, 400, { error: '语音服务或语言选项不符合约定' })
          return
        }
        const request = { audioBase64: body.audioBase64 }
        if (body.providerId !== undefined) request.providerId = body.providerId
        if (body.language !== undefined) request.language = body.language
        // Reuse DSH's official speech Remote implementation: it canonicalises
        // base64, validates the WAV and limits, resolves the chosen provider,
        // then calls ctx.speechToText.transcribe. No other recognizer runs and
        // neither this route nor the controller writes a Session or Agent.
        const transcript = await controller.transcribe(request, AbortSignal.timeout(120_000))
        if (typeof transcript?.text !== 'string') {
          throw new Error('官方语音服务没有返回可用的转写结果')
        }
        sendJson(res, 200, {
          text: transcript.text,
          audioSeconds: transcript.audioSeconds,
          inferenceSeconds: transcript.inferenceSeconds,
        })
      } catch (error) {
        if (!res.headersSent) {
          const failure = describeSpeechFailure(error)
          const status = failure.code === 'speech/invalid-audio' ? 400 : 502
          sendJson(res, status, failure)
        } else if (!res.writableEnded) {
          res.end()
        }
      }
    },
  }), 'auraf-dafeiyu: token-gated bridge to the official DSH speech controller')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SPEECH_OUTPUT_ROUTE,
    auth: 'anonymous',
    async handler(req, res) {
      if (!authorized(req, expectedToken)) {
        sendJson(res, 401, { error: '只有本机 Folio 可以调用大肥鱼的语音输出' })
        return
      }
      if (req.method === 'GET') {
        try {
          sendJson(res, 200, speechOutputCatalog(ctx))
        } catch (error) {
          sendJson(res, 502, { error: `暂时读不到官方语音输出设置：${errorMessage(error)}` })
        }
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST')
        sendJson(res, 405, { error: '语音输出状态用 GET，合成用 POST' })
        return
      }
      try {
        const service = textToSpeechService(ctx)
        if (!service) {
          sendJson(res, 503, {
            error: 'DSH 官方语音输出插件尚未启用，文字聊天仍然可用',
            code: 'speech-output-unavailable',
          })
          return
        }
        const raw = await readBody(req, MAX_SPEECH_OUTPUT_BODY)
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          sendJson(res, 400, { error: '语音输出请求不是有效的 JSON' })
          return
        }
        if (typeof body?.text !== 'string' || !body.text.trim()) {
          sendJson(res, 400, { error: '缺少要朗读的文字' })
          return
        }
        const snapshot = service.snapshot()
        if (!snapshot || !Array.isArray(snapshot.providers) || typeof snapshot.selected !== 'string') {
          throw new Error('官方语音输出服务返回了无法识别的快照')
        }
        const provider = snapshot.providers.find((candidate) => candidate.id === snapshot.selected)
        if (!provider) {
          sendJson(res, 503, { error: '还没有可用的 DSH 官方语音输出', code: 'service-unavailable' })
          return
        }
        if (body.text.length > provider.maxCharacters) {
          sendJson(res, 400, {
            error: `官方语音输出这一段最多接受 ${provider.maxCharacters} 个字符`,
            code: 'text-too-long',
          })
          return
        }
        // The same ctx.textToSpeech provider used by DSH's read-aloud feature
        // synthesizes this one already-split segment. No Session, Agent or
        // pet-memory record is touched and the audio bytes are not persisted.
        const pcm = await synthesizePcm(service, body.text)
        sendJson(res, 200, {
          audioBase64: pcm.toString('base64'),
          sampleRate: provider.audio.sampleRate,
        })
      } catch (error) {
        if (!res.headersSent) {
          const failure = describeSynthesisFailure(error)
          sendJson(res, 502, failure)
        } else if (!res.writableEnded) {
          res.end()
        }
      }
    },
  }), 'auraf-dafeiyu: token-gated bridge to the official DSH text-to-speech service')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPERATOR_ROUTE,
    auth: 'anonymous',
    async handler(req, res) {
      if (!authorized(req, expectedToken)) {
        sendJson(res, 401, { error: '只有本机 Folio 可以叫大肥鱼代办' })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        sendJson(res, 405, { error: '这里只接受 POST' })
        return
      }
      let sessionId
      try {
        const raw = await readBody(req)
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          sendJson(res, 400, { error: '代办请求不是有效的 JSON' })
          return
        }
        const text = typeof body?.text === 'string' ? body.text.trim() : ''
        if (!text || text.length > MAX_USER) {
          sendJson(res, 400, { error: '请告诉大肥鱼要代办什么（最多 8000 个字符）' })
          return
        }
        const workspaceWrite = body?.workspaceWrite === true
        const controller = sessionController(ctx)
        if (!controller) {
          sendJson(res, 503, { error: '当前 DSH Host 不支持代办会话', code: 'operator-unavailable' })
          return
        }
        const workspaceController = typeof ctx.get === 'function'
          ? ctx.get('workspaceController')
          : undefined
        const initialized = typeof workspaceController?.initializeDefault === 'function'
          ? await workspaceController.initializeDefault(AbortSignal.timeout(5_000))
          : undefined
        const workspaceId = initialized?.workspace?.workspaceId
        const workspacePath = initialized?.workspace?.path
        if (!workspaceId || typeof workspacePath !== 'string' || !workspacePath) {
          sendJson(res, 503, {
            error: '无法确定 DSH 的默认工作区，没有创建代办会话。',
            code: 'operator-workspace-unavailable',
          })
          return
        }
        const created = await controller.create({ workspaceId })
        sessionId = created.sessionId
        operatorSessions.set(sessionId, {
          root: workspacePath,
          workspaceWrite,
          writeExpiresAt: workspaceWrite ? Date.now() + OPERATOR_WRITE_GRACE_MS : 0,
        })
        const time = new Date().toLocaleTimeString('zh-CN', {
          hour12: false,
          timeZone: 'Asia/Shanghai',
        })
        if (typeof controller.rename === 'function') {
          try {
            await controller.rename({ sessionId, title: `大肥鱼代办 · ${time}` })
          } catch {
            // The task can proceed even if the optional title cannot be written.
          }
        }
        await controller.prompt({
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: operatorPrompt(text, workspaceWrite) }],
          clientTimeZone: 'Etc/GMT-8',
        }, AbortSignal.timeout(30_000))
        const waited = await controller.wait(
          { sessionId, timeoutMs: 60_000, maxMessages: 12 },
          AbortSignal.timeout(65_000),
        )
        const outcome = operatorOutcomeResult(sessionId, waited)
        settleOperatorAccess(sessionId, outcome.status)
        sendJson(res, 200, outcome)
      } catch (error) {
        settleOperatorAccess(sessionId, 'error')
        sendJson(res, 502, {
          ...(sessionId ? { sessionId } : {}),
          error: `大肥鱼代办没有成功：${errorMessage(error)}`,
        })
      }
    },
  }), 'auraf-dafeiyu: token-gated operator task in a real DSH session')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPERATOR_WAIT_ROUTE,
    auth: 'anonymous',
    async handler(req, res) {
      if (!authorized(req, expectedToken)) {
        sendJson(res, 401, { error: '只有本机 Folio 可以等大肥鱼代办' })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        sendJson(res, 405, { error: '这里只接受 POST' })
        return
      }
      let sessionId
      try {
        const raw = await readBody(req)
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          sendJson(res, 400, { error: '继续等待请求不是有效的 JSON' })
          return
        }
        sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
        if (!sessionId || sessionId.length > 200) {
          sendJson(res, 400, { error: '缺少要等待的大肥鱼代办会话' })
          return
        }
        if (!operatorSessions.has(sessionId)) {
          sendJson(res, 404, {
            error: '这个代办会话不属于当前 Folio Host，不能继续等待。',
            code: 'operator-session-unknown',
          })
          return
        }
        const controller = sessionController(ctx)
        if (!controller) {
          sendJson(res, 503, { error: '当前 DSH Host 不支持代办会话', code: 'operator-unavailable' })
          return
        }
        const waited = await controller.wait(
          { sessionId, timeoutMs: 60_000, maxMessages: 12 },
          AbortSignal.timeout(65_000),
        )
        const outcome = operatorOutcomeResult(sessionId, waited)
        settleOperatorAccess(sessionId, outcome.status)
        sendJson(res, 200, outcome)
      } catch (error) {
        settleOperatorAccess(sessionId, 'error')
        sendJson(res, 502, {
          ...(sessionId ? { sessionId } : {}),
          error: `继续等待大肥鱼代办没有成功：${errorMessage(error)}`,
        })
      }
    },
  }), 'auraf-dafeiyu: token-gated continued wait for one operator session')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPERATOR_CANCEL_ROUTE,
    auth: 'anonymous',
    async handler(req, res) {
      if (!authorized(req, expectedToken)) {
        sendJson(res, 401, { error: '只有本机 Folio 可以取消大肥鱼代办' })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        sendJson(res, 405, { error: '这里只接受 POST' })
        return
      }
      let sessionId
      try {
        const raw = await readBody(req)
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          sendJson(res, 400, { error: '取消代办请求不是有效的 JSON' })
          return
        }
        sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
        if (!sessionId || sessionId.length > 200) {
          sendJson(res, 400, { error: '缺少要取消的大肥鱼代办会话' })
          return
        }
        if (!operatorSessions.has(sessionId)) {
          sendJson(res, 404, {
            error: '这个代办会话不属于当前 Folio Host，不能取消。',
            code: 'operator-session-unknown',
          })
          return
        }
        const controller = sessionController(ctx)
        if (!controller) {
          settleOperatorAccess(sessionId, 'error')
          sendJson(res, 503, { error: '当前 DSH Host 不支持代办会话', code: 'operator-unavailable' })
          return
        }
        const cancelled = await controller.cancel({ sessionId })
        if (!cancelled?.accepted) {
          settleOperatorAccess(sessionId, 'error')
          sendJson(res, 409, {
            error: 'DSH 没有接受取消这个代办的请求。',
            code: 'operator-cancel-not-accepted',
          })
          return
        }
        settleOperatorAccess(sessionId, 'cancelled')
        sendJson(res, 200, { sessionId, status: 'cancelled', reply: '', truncated: false })
      } catch (error) {
        settleOperatorAccess(sessionId, 'error')
        sendJson(res, 502, {
          ...(sessionId ? { sessionId } : {}),
          error: `取消大肥鱼代办没有成功：${errorMessage(error)}`,
        })
      }
    },
  }), 'auraf-dafeiyu: token-gated cancel for one Host-issued operator session')
}
