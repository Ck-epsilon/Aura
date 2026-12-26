/**
 * Host half of the workspace desk. Durable state is only the workspace's own
 * HANDOFF.md and AGENTS.md. At a naturally completed top-level turn, a private
 * auxiliary model call condenses that session into a checksum-guarded section
 * of HANDOFF.md. It appends no session events, registers no tools and injects
 * no prompt context; reading HANDOFF.md in the next session is the stock
 * agent-instructions loader's existing job.
 */
import { createHandoffHandler } from './api.js'
import { createAutoHandoff } from './auto.js'

export const inject = ['webServer', 'workspaceRegistry', 'llm']

export function apply(ctx) {
  const auto = createAutoHandoff({
    llm: ctx.llm,
    workspaceRegistry: ctx.workspaceRegistry,
    defaultModel: typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined,
    workingDirectory: {
      get(session) {
        const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : ctx.workingDirectory
        return service && typeof service.get === 'function' ? service.get(session) : undefined
      },
      host(session) {
        const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : ctx.workingDirectory
        return service && typeof service.host === 'function' ? service.host(session) : undefined
      },
    },
  })
  ctx.on('agent/turn-stopping', async (payload) => {
    try { await auto.onTurnStopping(payload) } catch (_handoffNeverBreaksTurn) {}
  })
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/auraf-handoff',
    handler: createHandoffHandler({ workspaceRegistry: ctx.workspaceRegistry, autoStatus: auto.statusFor }),
  }), 'aurafolio-handoff: workspace Markdown API')
}
