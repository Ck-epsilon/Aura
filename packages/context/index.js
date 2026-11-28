/**
 * @aurafolio/context — project sidecar access for the agent.
 *
 * The project's memory is three plain files in `<workspace>/.aurafolio/`:
 *   dossier.md    human-editable markdown (conventions, decisions, open questions)
 *   state.json    status + workflow DAG
 *   ledger.jsonl  one line per turn's world change (written later)
 *
 * This plugin gives the agent the same read/write access the UI has, through one
 * tool with an `action` parameter. The Client edits the same files; neither side
 * keeps a second authoritative copy.
 *
 * Deliberately dependency-free: it imports only Node builtins. A `link:`-installed
 * profile package has no node_modules of its own, so a bare
 * `@deepseek-ai/dsh-tools` import cannot resolve from the packaged copy; the tool
 * definition is therefore registered in the plain shape `ctx.tools.register`
 * accepts (`output` is mandatory, `parameters` is raw object-rooted JSON Schema).
 */
import fs from 'node:fs/promises'
import path from 'node:path'

export const name = '@aurafolio/context'

/** Tools are the only Host capability used here. */
export const inject = ['tools']

const SIDECAR = '.aurafolio'
const ACTIONS = ['read_dossier', 'write_dossier', 'read_state']

const DESCRIPTION =
  "Read or update this workspace's project sidecar in `<workspace>/.aurafolio/`. " +
  '`read_dossier` returns dossier.md (empty string when absent); `write_dossier` replaces it with `text`; ' +
  '`read_state` returns state.json. The user edits the same files in the desktop UI, so never invent ' +
  'content that contradicts what is already there — extend it.'

const PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description: 'Operation to perform.',
    },
    text: {
      type: 'string',
      description: 'Full new dossier markdown, required for write_dossier.',
    },
  },
  required: ['action'],
}

/** The session workspace (header.cwd), never the Host process cwd. */
function workspaceOf(exec) {
  const header = exec && exec.agent && exec.agent.session ? exec.agent.session.header : undefined
  const cwd = header ? header.cwd : undefined
  return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
}

function sidecarPath(workspace, file) {
  return path.join(workspace, SIDECAR, file)
}

async function readText(file) {
  try {
    return { ok: true, text: await fs.readFile(file, 'utf8') }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, text: '' }
    return { ok: false, error: String((error && error.message) || error) }
  }
}

export function apply(ctx) {
  const definition = {
    name: 'aurafolio_project',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        const text =
          value && typeof value === 'object' && typeof value.text === 'string'
            ? value.text
            : JSON.stringify(value, null, 2)
        return [{ type: 'text', text }]
      },
    },
    async execute(args, exec) {
      const workspace = workspaceOf(exec)
      if (workspace === undefined) {
        return { error: 'session workspace (header.cwd) is unavailable; refusing to guess a path' }
      }
      const action = String((args && args.action) || '')
      if (!ACTIONS.includes(action)) return { error: 'unknown action: ' + action }
      try {
        if (action === 'read_dossier') {
          const result = await readText(sidecarPath(workspace, 'dossier.md'))
          return result.ok ? { text: result.text, path: sidecarPath(workspace, 'dossier.md') } : result
        }
        if (action === 'read_state') {
          const result = await readText(sidecarPath(workspace, 'state.json'))
          return result.ok ? { text: result.text, path: sidecarPath(workspace, 'state.json') } : result
        }
        if (action === 'write_dossier') {
          const text = String((args && args.text) || '')
          const target = sidecarPath(workspace, 'dossier.md')
          await fs.mkdir(path.dirname(target), { recursive: true })
          await fs.writeFile(target, text, 'utf8')
          return { wrote: target, chars: text.length }
        }
        return { error: 'unknown action: ' + action }
      } catch (error) {
        return { error: String((error && error.message) || error) }
      }
    },
  }

  try {
    ctx.tools.register(definition)
  } catch (error) {
    // A failed registration must never take the Host down with it.
    console.error('[aurafolio/context] tool registration failed: ' + String((error && error.message) || error))
  }
}
