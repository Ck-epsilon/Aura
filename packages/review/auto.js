/**
 * Automatic (hidden) review — the part that runs on every qualifying turn without
 * appearing in the conversation.
 *
 * Flow: `agent/turn-stopping` fires when a turn is about to close; we grab the turn's
 * own events (tool calls, claims, changed files), re-run a bounded whitelist of
 * acceptance commands, ask ONE model call to judge claims against evidence, validate
 * the verdict with the same gate `/review` uses, and append it to reviews.jsonl.
 * No subagent and no extra model turn: the user only sees a quiet badge, and the
 * model sees the failing verdict through runtime context (never a Session append).
 *
 * Everything below except `runTurnReview` is pure so it can be tested without a Host.
 */
import fs from 'node:fs'
import path from 'node:path'

export const REVIEW_SYSTEM = [
  'You are an independent reviewer for a coding agent. You do NOT trust the agent\'s claims.',
  'Input: JSON with the turn\'s user question, the agent\'s assistant text, the tool calls it made,',
  'the files it changed, and the outputs of acceptance commands the host re-ran itself.',
  'Rules:',
  '1. Every completion claim must map to evidence in the command outputs or file list.',
  '2. A claim with no evidence is a gap (severity blocking if it says "done/fixed/tests pass").',
  '3. Do not invent evidence. If you cannot check something, say so as a gap.',
  '4. Output exactly one ```json fenced object:',
  '{"verdict":"pass|fail|blocked","summary":"...","gaps":[{"id":"G1","severity":"blocking|major|minor","text":"..."}],',
  '"fix":"minimal instruction when fail", "attemptedRoutes":["..."]}',
  'pass requires zero blocking gaps. blocked only if at least two distinct routes were tried.',
  'Be brief: summary <= 300 characters, at most 4 gaps, each gap text <= 200 characters.',
].join('\n')

const FILE_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const SHELL_TOOLS = new Set(['bash', 'pwsh'])
// A shell command claims changed files only when it can write: redirection, file
// writers, copy/move/remove, package installs, or a packaging run.
const SHELL_MUTATION = /(set-content|add-content|out-file|copy-item|move-item|new-item|remove-item|rename-item|git apply|npm (i|install|ci)|pnpm|package\.ps1|\btee\b|>>?\s*[\w.\\/])/i

function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((block) => block && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** Pull the current turn's facts out of the session record stream. */
export function collectTurnEvidence(records, turn) {
  const evidence = { turn, user: '', assistant: '', tools: [], files: [] }
  for (const record of Array.isArray(records) ? records : []) {
    const type = typeof record.type === 'string' ? record.type : ''
    const data = record.data || {}
    if (type === 'user/message') {
      // A UserMessage has no turn field; the per-turn buffer already scoped this event.
      const eventTurn = Number(data.turn ?? record.turn ?? 0)
      if (eventTurn !== 0 && eventTurn !== turn) continue
      evidence.user = evidence.user || textOf(data.content)
      continue
    }
    if (type === 'assistant/message') {
      const eventTurn = Number(data.turn ?? record.turn ?? 0)
      if (eventTurn !== 0 && eventTurn !== turn) continue
      const body = data.message && data.message.content !== undefined ? data.message.content : data.content
      const text = textOf(body)
      if (text !== '') evidence.assistant = (evidence.assistant === '' ? '' : evidence.assistant + '\n') + text
      continue
    }
    if (type === 'tool/call') {
      if (Number(data.turn ?? record.turn ?? 0) !== turn) continue
      const name = String(data.name || '')
      let args = {}
      try {
        args = JSON.parse(String(data.arguments || '{}'))
      } catch (_notJson) {}
      const filePath = args.path || args.file_path || args.filePath || ''
      const command = String(args.command || '')
      evidence.tools.push({ name, path: filePath, command: command.slice(0, 300) })
      // A shell tool runs in its own working directory; paths mentioned after a
      // `cd X` belong to X, not to the session cwd. Resolving them against the
      // session cwd made every node --check run as "Cannot find module".
      const cdMatch = command.match(/(?:^|[;&|]\s*)(?:cd|Set-Location|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i)
      const commandRoot = cdMatch === null ? '' : (cdMatch[1] || cdMatch[2] || cdMatch[3] || '')
      if (FILE_TOOLS.has(name) && filePath !== '' && !evidence.files.includes(filePath)) evidence.files.push(filePath)
      // Shell-driven edits are the normal path in this project, so a command that names
      // a source file counts as a changed file (node --check, package.ps1, redirects).
      if (SHELL_TOOLS.has(name) && SHELL_MUTATION.test(command)) {
        for (const match of command.matchAll(/[\w./\\-]+\.(?:js|cjs|mjs|json|md|yml|yaml|ps1)/g)) {
          const candidate = match[0].replace(/^["']|["']$/g, '')
          // Reading or grepping a path is not editing it: the previous heuristic
          // turned every inspected file (including host node_modules validators)
          // into a "changed file" and the reviewer rightly called that out.
          if (candidate.length <= 3) continue
          if (/node_modules/i.test(candidate)) continue
          const absolute = /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('\\\\')
            ? candidate
            : commandRoot !== '' && /^[a-zA-Z]:[\\/]/.test(commandRoot)
              ? path.join(commandRoot, candidate)
              : candidate
          if (!evidence.files.includes(absolute)) evidence.files.push(absolute)
        }
      }
    }
  }
  return evidence
}

export function whitelistCommands(evidence) {
  const commands = []
  for (const file of evidence.files) {
    if (/\.(js|cjs|mjs)$/i.test(file)) {
      commands.push({ label: 'syntax ' + path.basename(file), args: ['--check', file] })
    }
  }
  // A package change earns its own suite when scripts/test-<name>.cjs exists.
  for (const file of evidence.files) {
    const match = String(file).replace(/\\/g, '/').match(/packages\/([^/]+)\//)
    if (!match) continue
    const scope = match[1]
    commands.push({ label: 'tests ' + scope, args: [path.join('scripts', 'test-' + scope + '.cjs')], requires: path.join('scripts', 'test-' + scope + '.cjs') })
  }
  return commands.slice(0, 6)
}

/** The one user message handed to the judging model; JSON so it can parse it. */
export function buildEvidenceMessage(evidence, results) {
  return JSON.stringify(
    {
      question: evidence.user.slice(0, 1500),
      finalAnswer: evidence.assistant.slice(0, 4000),
      toolCalls: evidence.tools.slice(0, 40),
      changedFiles: evidence.files.slice(0, 30),
      acceptanceCommands: results.slice(0, 8).map((run) => ({
        label: run.label,
        exitCode: run.exitCode,
        timedOut: Boolean(run.timedOut),
        output: String(run.output || '').slice(-2500),
      })),
    },
    null,
    1,
  )
}

/** Accept a verdict only when it is checkable — the same discipline as manual review. */
function repairJson(candidate) {
  return String(candidate)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/,\s*([}\]])/g, '$1')
}

export function parseVerdict(text) {
  if (typeof text !== 'string') return null
  const candidates = []
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(match[1])
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1))
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    try {
      let value = null
      try {
        value = JSON.parse(candidates[index])
      } catch (_rawJson) {
        try { value = JSON.parse(repairJson(candidates[index])) } catch (_repairedJson) { continue }
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      const verdict = String(value.verdict || '').toLowerCase()
      if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'blocked') continue
      const gaps = Array.isArray(value.gaps) ? value.gaps : []
      const blocking = gaps.filter((gap) => gap && /blocking/i.test(String(gap.severity || ''))).length
      if (verdict === 'pass' && blocking > 0) continue
      if (verdict === 'blocked' && !(Array.isArray(value.attemptedRoutes) && value.attemptedRoutes.length >= 2)) continue
      return {
        verdict,
        summary: String(value.summary || '').slice(0, 2000),
        fix: String(value.fix || '').slice(0, 2000),
        gaps: gaps.slice(0, 20).map((gap, i) => ({
          id: String((gap && gap.id) || 'G' + (i + 1)),
          severity: String((gap && gap.severity) || 'major'),
          text: String((gap && gap.text) || '').slice(0, 800),
        })),
      }
    } catch (_badCandidate) {}
  }
  return null
}

/** Per-session gate: does this turn deserve a review, and may it run now? */
export function shouldReview({ enabled, tools, lastAt, now, minIntervalMs }) {
  if (!enabled) return { run: false, why: 'disabled' }
  if (!Array.isArray(tools) || tools.length === 0) return { run: false, why: 'no-tool-calls' }
  if (lastAt !== 0 && now - lastAt < minIntervalMs) return { run: false, why: 'debounced' }
  return { run: true, why: 'ok' }
}

export function appendVerdict(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const fd = fs.openSync(file, 'a')
    try {
      fs.writeSync(fd, JSON.stringify(record) + '\n')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    return true
  } catch (_unwritable) {
    return false
  }
}
/**
 * A failed review must reach the person without them hunting for a badge: this is the
 * text appended to the session as a notice. Pass stays silent.
 */
export function verdictNotice(record) {
  const gaps = Array.isArray(record && record.gaps) ? record.gaps : []
  const blocking = gaps.filter((gap) => /blocking/i.test(String(gap && gap.severity ? gap.severity : '')))
  const lines = [
    '独立审查未通过：' + String(record && record.verdict ? record.verdict : 'fail') +
      '（' + gaps.length + ' 个缺口，其中 ' + blocking.length + ' 个 blocking）',
  ]
  for (const gap of (blocking.length > 0 ? blocking : gaps).slice(0, 4)) {
    lines.push('• [' + String(gap.severity || 'gap') + '] ' + String(gap.text || ''))
  }
  if (record && record.fix) lines.push('最小修复：' + String(record.fix))
  else if (record && record.summary) lines.push('判定：' + String(record.summary).slice(0, 600))
  return lines.join('\n')
}
/**
 * A failing verdict has to reach the model without writing a Session event: v4
 * validates system/message `step` as positive and requires it to match the open
 * step, so a post-turn append is rejected and the turn fails to persist. The
 * runtime context is projected on every step, which is the supported place.
 */
export function reviewContextLine(record) {
  if (!record || (record.verdict !== 'fail' && record.verdict !== 'blocked')) return ''
  return '上一轮独立审查未通过：' + verdictNotice(record) + '\n需要时先修这里，或在回复里向用户说明缺口。'
}
