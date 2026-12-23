/**
 * Host half of the workspace desk. The only durable state is the workspace's
 * own HANDOFF.md and AGENTS.md; this plugin captures nothing and registers no
 * model tools or prompt context.
 */
import { createHandoffHandler } from './api.js'

export const inject = ['webServer', 'workspaceRegistry']

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/auraf-handoff',
    handler: createHandoffHandler({ workspaceRegistry: ctx.workspaceRegistry }),
  }), 'aurafolio-handoff: workspace Markdown API')
}
