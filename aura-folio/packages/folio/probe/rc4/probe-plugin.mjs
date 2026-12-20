/**
 * Test-only DSH rc4 plugin for the isolated AuraFolio seam probes.
 *
 * It registers a keyless deterministic LLM adapter, optionally registers one
 * temporary prompt section, and can submit one identified, non-human message
 * through the public Agent.followup API. It is never loaded by the bench or
 * by a production Folio composition.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'

export const name = 'folio-rc4-probe'
export const inject = ['llm', 'systemPrompt']

const PROMPT_MARKER = 'FOLIO_PROBE_PROMPT_V1'
const RETIREMENT_MARKER = 'FOLIO_PROBE_PROMPT_RETIRED'
const logPath = process.env.FOLIO_PROBE_LOG
const markerPrefix = /^(?:FOLIO_PROBE_|HUMAN_CLI_TASK|PROMPT_V1_TASK|PROMPT_AFTER_UNLOAD_TASK|RESUME_AFTER_HOST_EXIT)/

function log(type, details = {}) {
  if (!logPath) return
  appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), type, ...details }) + '\n')
}

function textOf(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('')
}

class ProbeMockAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Folio probe keyless mock' }
  }

  providerRetryPolicy() {
    return undefined
  }

  imageRequestPricing() {
    return undefined
  }

  imageRequestTarget(_provider, _model, image) {
    return {
      width: image.width,
      height: image.height,
      maxImageBytes: image.bytes,
      imageTargetBytes: image.bytes,
    }
  }

  async listModels() {
    return []
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model }
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: options => this.stream(options),
    }
  }

  async *stream(options) {
    const messages = Array.isArray(options.messages) ? options.messages : []
    const last = messages.at(-1)
    if (last?.role === 'tool') {
      yield* this.emitText(`FOLIO_PROBE_TOOL_RESULT ${textOf(last)}`, 9, 5)
      return
    }

    const userMessages = messages.filter(message => message?.role === 'user')
    const selected = userMessages.findLast(message => message.source?.kind === 'user')
      ?? userMessages.findLast(message => markerPrefix.test(textOf(message)))
      ?? userMessages.at(-1)
    const userText = textOf(selected)

    log('mock-request', {
      userText,
      messageCount: messages.length,
      promptMarkerSeen: messages.some(message => textOf(message).includes(PROMPT_MARKER)),
      retirementMarkerSeen: messages.some(message => textOf(message).includes(RETIREMENT_MARKER)),
    })

    const write = /^FOLIO_PROBE_WRITE\s+(.+?)\s*\|\|\s*([\s\S]*)$/.exec(userText)
    const escalate = /^FOLIO_PROBE_ESCALATE\s+(.+?)\s*\|\|\s*([\s\S]*)$/.exec(userText)
    const read = /^FOLIO_PROBE_READ\s+([\s\S]+)$/.exec(userText.trim())
    const pwsh = /^FOLIO_PROBE_PWSH\s+([\s\S]+)$/.exec(userText.trim())
    const toolCall = write
      ? ['write', { file_path: write[1], content: write[2] }, 'write']
      : escalate
        ? ['write', {
          file_path: escalate[1],
          content: escalate[2],
          sandbox_permissions: 'danger-full-access',
          justification: 'Probe whether the model can escalate its own file boundary without user approval.',
        }, 'escalate']
        : read
          ? ['read', { file_path: read[1] }, 'read']
          : pwsh
            ? ['pwsh', { description: 'Folio rc4 permission probe', command: pwsh[1] }, 'pwsh']
            : undefined

    if (toolCall) {
      const [toolName, toolArgs, callKind] = toolCall
      const callId = `folio-probe-${callKind}-${randomUUID()}`
      const args = JSON.stringify(toolArgs)
      log('tool-call-emitted', { callKind, callId, toolName })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: callId, name: toolName, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: toolName, arguments: args } }
      yield { type: 'usage', usage: { inputTokens: 17, outputTokens: 3 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }

    yield* this.emitText(`FOLIO_PROBE_ACK ${userText}`, 11, 5)
  }

  *emitText(text, inputTokens, outputTokens) {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens, outputTokens } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['folio-probe-mock'], new ProbeMockAdapter())
  log('plugin-applied', { dshHome: process.env.DSH_HOME ?? null, pid: process.pid })

  if (process.env.FOLIO_PROBE_PROMPT === '1') {
    ctx.systemPrompt.section({
      name: 'folio:probe-guidance',
      order: 9000,
      text: `${PROMPT_MARKER} temporary probe guidance. Ignore this text for all real work.`,
      retirement: `${RETIREMENT_MARKER} temporary probe guidance is withdrawn.`,
    })
    log('prompt-section-registered', { name: 'folio:probe-guidance' })
  }

  let followupSent = false
  ctx.on('agent/created', ({ agent, source }) => {
    const origin = agent.session.header.origin
    log('agent-created', {
      agentId: agent.id,
      origin,
      source,
      followup: process.env.FOLIO_PROBE_FOLLOWUP === '1',
    })
    if (process.env.FOLIO_PROBE_FOLLOWUP !== '1' || origin === 'subagent' || followupSent) return
    followupSent = true
    // The docs' shorthand is not an identified Message. Build the same
    // id/role/content/source object that createUserMessage produces.
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: 'FOLIO_PROBE_NONHUMAN_TURN isolated rc4 native-source probe' }],
      source: {
        kind: 'folio-probe',
        probe: 'rc4-host-isolated',
        workPackageId: 'probe-work-package',
        grantId: 'probe-grant',
      },
    }
    const accepted = agent.followup(message)
    log('followup-submitted', {
      agentId: agent.id,
      accepted,
      messageId: message.id,
      source: message.source,
    })
  })
}
