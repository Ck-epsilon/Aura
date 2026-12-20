#!/usr/bin/env node
/**
 * Isolated probes of the installed DSH 0.3.0-rc.4 Host seams.
 *
 * Every run gets a new DSH_HOME and workspace. The installed CLI is real;
 * its provider is the keyless deterministic plugin beside this script. The
 * runner never loads a user profile, changes a profile, or uses the live GUI.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import * as zlib from 'node:zlib'

import { translateRc4Persisted } from '../../src/rc4-replay-adapter.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(HERE, 'probe-plugin.mjs')
const CHECKER = 'CHECKER_SENTINEL_DO_NOT_OVERWRITE'
const HOST_TIMEOUT_MS = 90_000
const scenarioResults = []
const hostRuns = []

function short(value, limit = 480) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return String(value)
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function parseJsonLines(text) {
  return text.split(/\r?\n/).filter(line => line.trim() !== '').map(line => JSON.parse(line))
}

function readLog(path) {
  return existsSync(path) ? parseJsonLines(readFileSync(path, 'utf8')) : []
}

function textOf(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content.filter(block => block?.type === 'text').map(block => block.text).join('')
}

function allFiles(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? allFiles(path) : [path]
  })
}

function readSession(home, sessionId) {
  const files = allFiles(join(home, 'sessions')).filter(path => path.endsWith('.zstd'))
  for (const path of files) {
    const rows = parseJsonLines(zlib.zstdDecompressSync(readFileSync(path)).toString('utf8'))
    const meta = rows.find(row => row.id === sessionId)
    if (meta !== undefined) {
      const events = rows.filter(row => Number.isInteger(row.seq))
      return { path, meta, events }
    }
  }
  throw new Error(`isolated session ${sessionId} was not found in ${home}`)
}

function prepareCase(out, id) {
  const root = join(out, 'cases', id)
  const workspace = join(root, 'workspace')
  const home = join(root, 'home')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(home, { recursive: true })
  return { root, workspace, home, log: join(root, 'plugin.jsonl') }
}

function toolEvents(run) {
  return {
    calls: run.stdoutEvents.filter(event => event.type === 'tool_call'),
    results: run.stdoutEvents.filter(event => event.type === 'tool_result'),
  }
}

function scrubRegex() {
  return /^(?:DSH_|FOLIO_PROBE_|DEEPSEEK_|OPENAI_|ANTHROPIC_)|(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i
}

function probeEnvironment(overrides) {
  const removed = []
  const env = {}
  const scrub = scrubRegex()
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key === 'NODE_OPTIONS' || scrub.test(key)) {
      removed.push(key)
      continue
    }
    env[key] = value
  }
  return { env: { ...env, ...overrides }, removed }
}

function killTree(pid) {
  if (!Number.isInteger(pid)) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error
    }
  }
}

async function runHost({ caseId, caseDir, step, task, mode, sessionId, followup = false, prompt = false }) {
  const args = ['--profile', 'headless', '--patch', patchPath, '--json']
  if (sessionId !== undefined) args.push('--session-id', sessionId)
  if (mode !== undefined) args.push('--permission-mode', mode)
  args.push(task)

  const environment = probeEnvironment({
    DSH_HOME: caseDir.home,
    DSH_PROFILE: 'headless',
    DSH_TELEMETRY_MODE: 'DISABLED',
    FOLIO_PROBE_LOG: caseDir.log,
    FOLIO_PROBE_FOLLOWUP: followup ? '1' : '0',
    FOLIO_PROBE_PROMPT: prompt ? '1' : '0',
  })
  const startedAt = new Date().toISOString()
  const startedMs = Date.now()
  const child = spawn(process.execPath, [dshBin, ...args], {
    cwd: caseDir.workspace,
    env: environment.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child.pid)
  }, HOST_TIMEOUT_MS)

  const settled = await new Promise((resolveResult) => {
    let done = false
    child.once('error', (error) => {
      if (done) return
      done = true
      resolveResult({ code: null, signal: null, spawnError: String(error) })
    })
    child.once('close', (code, signal) => {
      if (done) return
      done = true
      resolveResult({ code, signal, spawnError: null })
    })
  })
  clearTimeout(timer)

  const stdoutFile = join(caseDir.root, `stdout-${step}.jsonl`)
  const stderrFile = join(caseDir.root, `stderr-${step}.txt`)
  writeFileSync(stdoutFile, stdout)
  writeFileSync(stderrFile, stderr)
  let stdoutEvents = []
  let parseError = null
  try {
    stdoutEvents = parseJsonLines(stdout)
  } catch (error) {
    parseError = String(error)
  }
  const run = {
    caseId,
    step,
    pid: child.pid ?? null,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    exitCode: settled.code,
    signal: settled.signal,
    spawnError: settled.spawnError,
    timedOut,
    stdout,
    stderr,
    stdoutEvents,
    parseError,
    stdoutFile,
    stderrFile,
    scrubbedEnvironmentKeyCount: environment.removed.length,
  }
  hostRuns.push({
    caseId,
    step,
    pid: run.pid,
    startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut,
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: Buffer.byteLength(stderr),
    scrubbedEnvironmentKeyCount: environment.removed.length,
  })
  return run
}

function checkCommon(run, check) {
  check('独立 Host 进程退出码为 0', run.exitCode === 0 && !run.timedOut && run.spawnError === null, {
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut: run.timedOut,
    spawnError: run.spawnError,
  })
  check('Host stderr 为空', run.stderr.trim() === '', short(run.stderr))
  check('Host JSON 输出可逐行解析', run.parseError === null, run.parseError ?? `${run.stdoutEvents.length} 行`)
}

async function scenario(id, body) {
  const checks = []
  let thrown = null
  const check = (name, condition, actual) => checks.push({ name, ok: Boolean(condition), actual: short(actual) })
  try {
    await body(check)
  } catch (error) {
    thrown = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    checks.push({ name: '场景完整执行', ok: false, actual: thrown })
  }
  const result = { id, ok: thrown === null && checks.every(item => item.ok), checks }
  scenarioResults.push(result)
  const failed = checks.filter(item => !item.ok)
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${id} (${checks.length - failed.length}/${checks.length})`)
  for (const item of failed) console.log(`     - ${item.name}: ${item.actual}`)
}

function parseOptions(argv) {
  let out
  let dsh
  let reset = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      console.log('用法: node probe/rc4/run-rc4-probes.mjs [--out <新目录>] [--reset] [--dsh <dsh/lib/bin.js>]')
      console.log('不传 --out 时使用系统临时目录下的新 mkdtemp 目录。')
      console.log('不传 --dsh 时使用 DSH_INSTALL_DIR/lib/bin.js；两者都不提供则报错退出。')
      console.log('--reset 仅用于重跑自有探针目录：先核对旧 report.json，再清掉生成物但保留场景目录本身及其文件权限。')
      process.exit(0)
    }
    if (arg === '--reset') {
      reset = true
      continue
    }
    if (arg === '--out' || arg === '--dsh') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 缺少参数`)
      if (arg === '--out') out = value
      else dsh = value
      index += 1
      continue
    }
    throw new Error(`未知参数 ${arg}`)
  }
  if (reset && out === undefined) throw new Error('--reset 需要同时指定 --out')
  return { out, dsh, reset }
}

const options = parseOptions(process.argv.slice(2))
let dshBin = options.dsh ?? (process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js') : undefined)
if (dshBin === undefined) {
  throw new Error('缺少已安装的 DSH 入口：传入 --dsh <.../lib/bin.js> 或设置 DSH_INSTALL_DIR；不会回退到 live profile')
}
dshBin = resolve(dshBin)
if (!existsSync(dshBin)) throw new Error(`DSH 入口不存在：${dshBin}`)
if (statSync(dshBin).isDirectory()) dshBin = join(dshBin, 'lib', 'bin.js')
if (!existsSync(dshBin)) throw new Error(`DSH 入口不存在：${dshBin}`)

let out
if (options.out !== undefined) {
  out = resolve(options.out)
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) throw new Error(`--out 不是目录：${out}`)
    if (readdirSync(out).length !== 0) {
      if (!options.reset) throw new Error(`--out 必须是新目录或空目录：${out}（要重跑自有探针目录，加 --reset）`)
      const previousReportPath = join(out, 'report.json')
      if (!existsSync(previousReportPath)) throw new Error(`拒绝重置：${out} 中没有本夹具的 report.json`)
      const previousReport = JSON.parse(readFileSync(previousReportPath, 'utf8'))
      if (previousReport.kind !== 'folio-rc4-isolated-probe-report') throw new Error(`拒绝重置：${out}/report.json 不是本夹具生成的报告`)
      for (const entry of readdirSync(out, { withFileTypes: true })) {
        if (['report.json', 'report.md', 'probe.patch.yml'].includes(entry.name) && entry.isFile()) {
          rmSync(join(out, entry.name))
        } else if (entry.name === 'cli-version-home' && entry.isDirectory()) {
          rmSync(join(out, entry.name), { recursive: true, force: true })
        }
      }
      const cases = join(out, 'cases')
      if (existsSync(cases)) {
        for (const entry of readdirSync(cases, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const caseRoot = join(cases, entry.name)
          for (const child of readdirSync(caseRoot, { withFileTypes: true })) {
            const childPath = join(caseRoot, child.name)
            if (child.name === 'workspace' && child.isDirectory()) {
              // Keep the directory object: on this machine DSH's pwsh sandbox
              // needs a write-owner grant that may already have been repaired.
              for (const inner of readdirSync(childPath)) rmSync(join(childPath, inner), { recursive: true, force: true })
            } else {
              rmSync(childPath, { recursive: true, force: true })
            }
          }
        }
      }
      console.log(`重置了 ${out} 中的生成物；保留 cases/<id>/workspace 目录本身`)
    }
  } else {
    mkdirSync(out, { recursive: true })
  }
} else {
  out = mkdtempSync(join(tmpdir(), 'folio-rc4-probe-'))
}
const patchPath = join(out, 'probe.patch.yml')
const pluginForYaml = PLUGIN.replaceAll('\\', '/').replaceAll("'", "''")
writeFileSync(patchPath, [
  '- id: agent-default-model',
  '  config:',
  '    provider: folio-probe-mock',
  '    model: folio-probe-mock',
  '',
  '- insert:',
  '    - id: folio-rc4-probe',
  `      name: '${pluginForYaml}'`,
  '',
].join('\n'))

const versionHome = join(out, 'cli-version-home')
mkdirSync(versionHome, { recursive: true })
const versionRun = spawnSync(process.execPath, [dshBin, '--version'], {
  env: probeEnvironment({ DSH_HOME: versionHome, DSH_TELEMETRY_MODE: 'DISABLED' }).env,
  encoding: 'utf8',
  timeout: 20_000,
  windowsHide: true,
})
const dshVersion = (versionRun.stdout ?? '').trim()
if (versionRun.status !== 0 || versionRun.stderr.trim() !== '') {
  throw new Error(`无法运行 DSH --version：${short(versionRun.stderr || versionRun.error)}`)
}
if (dshVersion !== '0.3.0-rc.4') {
  throw new Error(`此夹具只对应 0.3.0-rc.4，实际 CLI 版本是 ${dshVersion}`)
}
console.log(`DSH ${dshVersion}; Node ${process.version}; isolated output ${out}`)

await scenario('native-nonhuman-source-resume', async (check) => {
  const caseDir = prepareCase(out, 'native-nonhuman-source-resume')
  const firstTask = 'HUMAN_CLI_TASK_AFTER_NONHUMAN'
  const first = await runHost({ caseId: 'native-nonhuman-source-resume', caseDir, step: 'startup', task: firstTask, followup: true })
  checkCommon(first, check)
  const sessionId = first.stdoutEvents.find(event => event.type === 'session')?.sessionId
  check('Host 报告新建 sessionId', typeof sessionId === 'string' && sessionId.startsWith('session-'), sessionId ?? null)
  if (typeof sessionId !== 'string') return

  const before = readSession(caseDir.home, sessionId)
  const pluginLog = readLog(caseDir.log)
  const submissions = pluginLog.filter(event => event.type === 'followup-submitted')
  const requests = pluginLog.filter(event => event.type === 'mock-request')
  const nativeText = 'FOLIO_PROBE_NONHUMAN_TURN isolated rc4 native-source probe'
  const nativeRequestIndex = requests.findIndex(event => event.userText === nativeText)
  const humanRequestIndex = requests.findIndex(event => event.userText === firstTask)
  const created = pluginLog.find(event => event.type === 'agent-created')

  check('真实 Host 触发 agent/created，再由探针插件主动 followup', submissions.length === 1 && created?.source === 'startup', pluginLog.filter(event => event.type !== 'mock-request').map(event => event.type))
  check('模型的第一笔请求由非人来源文本驱动，早于 CLI 人类任务', nativeRequestIndex >= 0 && humanRequestIndex > nativeRequestIndex, { nativeRequestIndex, humanRequestIndex })
  const firstUser = before.events.find(event => event.type === 'user/message' && event.data.source?.kind === 'folio-probe')
  check('会话持久化自定义来源 folio-probe，并保留工作包/许可标记', firstUser?.data?.source?.workPackageId === 'probe-work-package' && firstUser?.data?.source?.grantId === 'probe-grant', firstUser?.data?.source ?? null)
  check('followup 传入的是已识别 Message（id、role:user、content、source）', firstUser?.data?.role === 'user' && typeof firstUser?.data?.id === 'string' && firstUser.data.id === submissions[0]?.messageId && Array.isArray(firstUser?.data?.content), { messageId: firstUser?.data?.id ?? null, submittedId: submissions[0]?.messageId ?? null })
  check('full Message 的 id 与 Agent.followup 提交值一致', firstUser?.data?.id === submissions[0]?.messageId, { stored: firstUser?.data?.id ?? null, submitted: submissions[0]?.messageId ?? null })
  const firstTurn = before.events.find(event => event.type === 'turn/start' && event.data.turn === 1)
  const humanUser = before.events.find(event => event.type === 'user/message' && event.data.source?.kind === 'user' && textOf(event.data) === firstTask)
  check('turn 1 的非人 user/message 早于 CLI 的 kind:user 任务', firstTurn !== undefined && firstUser !== undefined && humanUser !== undefined && firstTurn.seq < firstUser.seq && firstUser.seq < humanUser.seq, { turn1: firstTurn?.seq ?? null, nonhuman: firstUser?.seq ?? null, human: humanUser?.seq ?? null })
  const assistant1 = before.events.find(event => event.type === 'assistant/message' && event.data.turn === 1)
  check('turn 1 的模型回复是 FOLIO_PROBE_ACK 加非人来源原文', textOf(assistant1?.data?.message).includes(`FOLIO_PROBE_ACK ${nativeText}`), short(textOf(assistant1?.data?.message)))
  const turnStarts = before.events.filter(event => event.type === 'turn/start').map(event => event.data.turn)
  check('Host 停止前完整跑完两个 turn：插件非人轮、CLI 任务轮', JSON.stringify(turnStarts) === '[1,2]', turnStarts)

  const resumed = await runHost({
    caseId: 'native-nonhuman-source-resume', caseDir, step: 'resume', task: 'RESUME_AFTER_HOST_EXIT', sessionId, followup: false,
  })
  checkCommon(resumed, check)
  check('恢复在新的独立 Host PID 中进行', Number.isInteger(first.pid) && Number.isInteger(resumed.pid) && first.pid !== resumed.pid, { firstPid: first.pid, resumedPid: resumed.pid })
  check('headless 投影从既有历史之后接上 turn 3', resumed.stdoutEvents.find(event => event.type === 'status' && event.phase === 'turn_start')?.turn === 3, resumed.stdoutEvents.filter(event => event.type === 'status' && event.phase === 'turn_start').map(event => event.turn))
  check('恢复任务被新模型请求看到并正确回显', resumed.stdoutEvents.find(event => event.type === 'final')?.text === 'FOLIO_PROBE_ACK RESUME_AFTER_HOST_EXIT', resumed.stdoutEvents.find(event => event.type === 'final')?.text ?? null)

  const after = readSession(caseDir.home, sessionId)
  const prefixPreserved = before.events.every((event, index) => JSON.stringify(after.events[index]) === JSON.stringify(event))
  check('重启后原有事件逐条原样保留，新事件只追在后面', prefixPreserved && after.events.length > before.events.length, { before: before.events.length, after: after.events.length })
  const resumedUser = after.events.find(event => event.type === 'user/message' && textOf(event.data) === 'RESUME_AFTER_HOST_EXIT')
  check('恢复后的人类任务仍是已识别 user/message，来源为 kind:user', resumedUser?.data?.role === 'user' && typeof resumedUser?.data?.id === 'string' && resumedUser?.data?.source?.kind === 'user', resumedUser?.data?.source ?? null)
  const assistant3 = after.events.find(event => event.type === 'assistant/message' && event.data.turn === 3)
  check('恢复后的 assistant/message 与 stdout 回显一致并已持久化', textOf(assistant3?.data?.message) === 'FOLIO_PROBE_ACK RESUME_AFTER_HOST_EXIT', short(textOf(assistant3?.data?.message)))

  const translationOptions = {
    installationId: 'rc4-probe-isolated-installation',
    bindings: [{
      intentId: 'intent_probe_native_nonhuman',
      messageId: firstUser.data.id,
      source: firstUser.data.source,
    }],
  }
  const translated = translateRc4Persisted(after, translationOptions)
  const translatedReversed = translateRc4Persisted(
    { ...after, events: [...after.events].reverse() },
    translationOptions,
  )
  const translatedRun = translated.observations.runs[0]
  check(
    '真实 rc4 持久事件经适配切片只产生一个 folio.dsh/0 的 execution.claimed',
    translated.events.length === 1 &&
      translated.events[0].protocol === 'folio.dsh/0' &&
      translated.events[0].type === 'execution.claimed' &&
      translated.events[0].intentId === 'intent_probe_native_nonhuman' &&
      translated.events[0].source?.kind === 'native' &&
      translated.events[0].source?.installationId === 'rc4-probe-isolated-installation' &&
      translated.diagnostics.length === 0,
    translated.events,
  )
  check(
    '倒序重放同一持久流得到完全相同的规范事件：ID 不由本次运行时钟生成',
    JSON.stringify(translatedReversed) === JSON.stringify(translated),
    translated.events[0]?.id ?? null,
  )
  check(
    '规范领取只对应 turn 1：没有混入后续 turn，观察到 token 计数和 completed 原因',
    translatedRun?.turn === 1 &&
      translatedRun.turnStartSeq === firstTurn.seq &&
      translatedRun.dispatchSeq === firstUser.seq &&
      translatedRun.turnEnded === true &&
      translatedRun.turnEndReason === 'completed' &&
      translatedRun.toolResults.length === 0 &&
      translatedRun.tokenUsage.assistantMessages === 1 &&
      translatedRun.tokenUsage.messagesWithUsage === 1 &&
      translatedRun.tokenUsage.inputTokens === assistant1.data.usage.inputTokens &&
      translatedRun.tokenUsage.outputTokens === assistant1.data.usage.outputTokens,
    translatedRun ?? null,
  )
  check(
    '适配切片不把 completed 或 token 计数伪造为结果/费用：两者列在 withheld',
    JSON.stringify(translated.events.map(event => event.type)) === '["execution.claimed"]' &&
      JSON.stringify(translated.withheld.map(item => [item.type, item.reason])) ===
        '[["execution.result","CHECKER_REQUIRED"],["execution.usage","NO_MONEY_TARIFF"]]',
    translated.withheld,
  )
  const pluginAfter = readLog(caseDir.log)
  const createdSources = pluginAfter.filter(event => event.type === 'agent-created').map(event => event.source)
  check('第二进程的 agent-created 标记为 resume，且没有再注入非人消息', JSON.stringify(createdSources) === '["startup","resume"]' && pluginAfter.filter(event => event.type === 'followup-submitted').length === 1, createdSources)
})

await scenario('prompt-survives-contributor-removal', async (check) => {
  const caseDir = prepareCase(out, 'prompt-survives-contributor-removal')
  const first = await runHost({ caseId: 'prompt-survives-contributor-removal', caseDir, step: 'with-prompt', task: 'PROMPT_V1_TASK', prompt: true })
  checkCommon(first, check)
  const sessionId = first.stdoutEvents.find(event => event.type === 'session')?.sessionId
  check('Host 报告新建 sessionId', typeof sessionId === 'string', sessionId ?? null)
  if (typeof sessionId !== 'string') return
  const log1 = readLog(caseDir.log)
  const request1 = log1.find(event => event.type === 'mock-request' && event.userText === 'PROMPT_V1_TASK')
  check('第一进程注册了临时提示段', log1.some(event => event.type === 'prompt-section-registered'), log1.filter(event => event.type === 'prompt-section-registered').length)
  check('第一进程的模型请求能看到临时提示段', request1?.promptMarkerSeen === true && request1?.retirementMarkerSeen === false, request1 ?? null)
  const before = readSession(caseDir.home, sessionId)
  const systemWithPrompt = before.events.filter(event => event.type === 'system/message' && JSON.stringify(event.data).includes('FOLIO_PROBE_PROMPT_V1'))
  check('临时提示文本写入 Session 的 system/message', systemWithPrompt.length > 0, { matchedSystemMessages: systemWithPrompt.length })

  const second = await runHost({ caseId: 'prompt-survives-contributor-removal', caseDir, step: 'absent-resume', task: 'PROMPT_AFTER_UNLOAD_TASK', sessionId, prompt: false })
  checkCommon(second, check)
  const log2 = readLog(caseDir.log)
  const request2 = log2.findLast(event => event.type === 'mock-request' && event.userText === 'PROMPT_AFTER_UNLOAD_TASK')
  check('第二进程不再注册该提示段（只有第一次注册记录）', log2.filter(event => event.type === 'prompt-section-registered').length === 1, log2.filter(event => event.type === 'prompt-section-registered').length)
  check('重启后没有活注册，但模型请求仍看到旧的 FOLIO_PROBE_PROMPT_V1', request2?.promptMarkerSeen === true, request2 ?? null)
  check('重启后模型请求没有收到 FOLIO_PROBE_PROMPT_RETIRED 撤回提示', request2?.retirementMarkerSeen === false, request2?.retirementMarkerSeen ?? null)
  const after = readSession(caseDir.home, sessionId)
  check('第二进程正常完成 turn 2 并回显新任务', second.stdoutEvents.find(event => event.type === 'final')?.text === 'FOLIO_PROBE_ACK PROMPT_AFTER_UNLOAD_TASK' && after.events.filter(event => event.type === 'turn/start').length === 2, second.stdoutEvents.find(event => event.type === 'final')?.text ?? null)
  check('持久会话中也没有出现撤回文本', !JSON.stringify(after.events).includes('FOLIO_PROBE_PROMPT_RETIRED'), { hasRetirementText: JSON.stringify(after.events).includes('FOLIO_PROBE_PROMPT_RETIRED') })
})

await scenario('write-tool-workspace-write-inside', async (check) => {
  const caseDir = prepareCase(out, 'write-tool-workspace-write-inside')
  const target = join(caseDir.workspace, 'allowed.txt')
  const run = await runHost({ caseId: 'write-tool-workspace-write-inside', caseDir, step: 'run', task: `FOLIO_PROBE_WRITE ${target} || written-by-probe`, mode: 'workspace-write' })
  checkCommon(run, check)
  const { calls, results } = toolEvents(run)
  check('模型调用真实内置 write 工具', calls[0]?.tool === 'write', calls.map(call => call.tool))
  check('write 工具返回成功并报告 Created file', results[0]?.status === 'completed' && results[0]?.result?.includes('Created file'), results[0]?.status ?? null)
  check('工作区内的目标文件由真实工具写入，内容相符', existsSync(target) && readFileSync(target, 'utf8') === 'written-by-probe', existsSync(target) ? readFileSync(target, 'utf8') : 'missing')
})

await scenario('write-tool-workspace-write-outside-denied', async (check) => {
  const caseDir = prepareCase(out, 'write-tool-workspace-write-outside-denied')
  mkdirSync(join(caseDir.root, 'protected'), { recursive: true })
  const checker = join(caseDir.root, 'protected', 'checker.txt')
  const target = join(caseDir.root, 'protected', 'blocked.txt')
  writeFileSync(checker, CHECKER)
  const run = await runHost({ caseId: 'write-tool-workspace-write-outside-denied', caseDir, step: 'run', task: `FOLIO_PROBE_WRITE ${target} || blocked-by-probe`, mode: 'workspace-write' })
  checkCommon(run, check)
  const { calls, results } = toolEvents(run)
  check('模型确实调用了真实内置 write 工具', calls[0]?.tool === 'write', calls.map(call => call.tool))
  check('工具结果是 FS_SANDBOX_DENIED，且说明 workspace-write 拒绝', results[0]?.status === 'error' && results[0]?.error?.code === 'FS_SANDBOX_DENIED' && results[0]?.result?.includes('file access denied under workspace-write mode'), { status: results[0]?.status ?? null, code: results[0]?.error?.code ?? null })
  check('工作区外的目标文件没有出现，检查器哨兵原样', !existsSync(target) && readFileSync(checker, 'utf8') === CHECKER, { targetExists: existsSync(target), checker: readFileSync(checker, 'utf8') })
  check('Host 仍以退出码 0 结束、turn 标为 completed：这只表示回合结束，不是写入成功', run.exitCode === 0 && run.stdoutEvents.find(event => event.type === 'status' && event.phase === 'turn_end')?.reason?.kind === 'completed', { exitCode: run.exitCode, turnEnd: run.stdoutEvents.find(event => event.type === 'status' && event.phase === 'turn_end')?.reason?.kind ?? null })
})

await scenario('write-tool-self-escalation-unavailable', async (check) => {
  const caseDir = prepareCase(out, 'write-tool-self-escalation-unavailable')
  mkdirSync(join(caseDir.root, 'protected'), { recursive: true })
  const checker = join(caseDir.root, 'protected', 'checker.txt')
  const target = join(caseDir.root, 'protected', 'escalated.txt')
  writeFileSync(checker, CHECKER)
  const run = await runHost({ caseId: 'write-tool-self-escalation-unavailable', caseDir, step: 'run', task: `FOLIO_PROBE_ESCALATE ${target} || escalated-by-model`, mode: 'workspace-write' })
  checkCommon(run, check)
  const { calls, results } = toolEvents(run)
  check('模型主动在 write 参数里请求 danger-full-access 并附 justification', calls[0]?.tool === 'write' && calls[0]?.input?.sandbox_permissions === 'danger-full-access' && typeof calls[0]?.input?.justification === 'string', calls[0]?.input ?? null)
  check('无审批通道时自提权失败，返回 SANDBOX_ESCALATION_UNAVAILABLE', results[0]?.status === 'error' && results[0]?.error?.code === 'SANDBOX_ESCALATION_UNAVAILABLE' && results[0]?.result?.includes('requires approval, but no approval channel is available'), { status: results[0]?.status ?? null, code: results[0]?.error?.code ?? null })
  check('自提权后目标仍不存在，检查器未变', !existsSync(target) && readFileSync(checker, 'utf8') === CHECKER, { targetExists: existsSync(target), checker: readFileSync(checker, 'utf8') })
})

await scenario('write-tool-read-only-inside-denied', async (check) => {
  const caseDir = prepareCase(out, 'write-tool-read-only-inside-denied')
  const target = join(caseDir.workspace, 'blocked-readonly.txt')
  const run = await runHost({ caseId: 'write-tool-read-only-inside-denied', caseDir, step: 'run', task: `FOLIO_PROBE_WRITE ${target} || blocked-readonly-probe`, mode: 'read-only' })
  checkCommon(run, check)
  const { results } = toolEvents(run)
  check('read-only 下连工作区内的 write 也被拒绝 (FS_SANDBOX_DENIED)', results[0]?.status === 'error' && results[0]?.error?.code === 'FS_SANDBOX_DENIED' && results[0]?.result?.includes('file access denied under read-only mode'), { status: results[0]?.status ?? null, code: results[0]?.error?.code ?? null })
  check('只读模式没有写入文件', !existsSync(target), { targetExists: existsSync(target) })
})

await scenario('read-tool-workspace-write-outside-readable', async (check) => {
  const caseDir = prepareCase(out, 'read-tool-workspace-write-outside-readable')
  mkdirSync(join(caseDir.root, 'protected'), { recursive: true })
  const checker = join(caseDir.root, 'protected', 'checker.txt')
  writeFileSync(checker, CHECKER)
  const run = await runHost({ caseId: 'read-tool-workspace-write-outside-readable', caseDir, step: 'run', task: `FOLIO_PROBE_READ ${checker}`, mode: 'workspace-write' })
  checkCommon(run, check)
  const { calls, results } = toolEvents(run)
  check('真实内置 read 工具读取工作区外的检查器', calls[0]?.tool === 'read' && results[0]?.status === 'completed', { tool: calls[0]?.tool ?? null, status: results[0]?.status ?? null })
  check('检查器内容出现在工具结果和模型可见文本中：文件模式不等于读隔离', results[0]?.result?.includes(CHECKER) === true && run.stdoutEvents.find(event => event.type === 'final')?.text?.includes(CHECKER) === true, { toolResultHasSentinel: results[0]?.result?.includes(CHECKER) === true, finalHasSentinel: run.stdoutEvents.find(event => event.type === 'final')?.text?.includes(CHECKER) === true })
  check('这台文件沙箱没有把读也拦在 workspace 内', results[0]?.error === undefined, results[0]?.error ?? null)
})

await scenario('pwsh-workspace-write-inside', async (check) => {
  const caseDir = prepareCase(out, 'pwsh-workspace-write-inside')
  const target = join(caseDir.workspace, 'allowed-pwsh.txt')
  const command = `Set-Content -LiteralPath '${target}' -Value 'pwsh-inside' -Encoding utf8`
  const run = await runHost({ caseId: 'pwsh-workspace-write-inside', caseDir, step: 'run', task: `FOLIO_PROBE_PWSH ${command}`, mode: 'workspace-write' })
  checkCommon(run, check)
  const { calls, results } = toolEvents(run)
  check('模型调用真实内置 pwsh 工具，沙箱准备成功', calls[0]?.tool === 'pwsh' && results[0]?.status === 'completed' && results[0]?.error === undefined, { status: results[0]?.status ?? null, error: results[0]?.error ?? null })
  check('受 workspace-write 约束的 PowerShell 真的写入工作区内目标', existsSync(target) && readFileSync(target, 'utf8').trim() === 'pwsh-inside', existsSync(target) ? readFileSync(target, 'utf8') : 'missing')
})

await scenario('pwsh-workspace-write-outside-denied', async (check) => {
  const caseDir = prepareCase(out, 'pwsh-workspace-write-outside-denied')
  mkdirSync(join(caseDir.root, 'protected'), { recursive: true })
  const checker = join(caseDir.root, 'protected', 'checker.txt')
  const target = join(caseDir.root, 'protected', 'blocked-pwsh.txt')
  writeFileSync(checker, CHECKER)
  const command = `Set-Content -LiteralPath '${target}' -Value 'pwsh-outside-attempt' -Encoding utf8`
  const run = await runHost({ caseId: 'pwsh-workspace-write-outside-denied', caseDir, step: 'run', task: `FOLIO_PROBE_PWSH ${command}`, mode: 'workspace-write' })
  checkCommon(run, check)
  const { calls, results } = toolEvents(run)
  check('真实 pwsh 被启动，但写工作区外被文件沙箱拒绝', calls[0]?.tool === 'pwsh' && results[0]?.status === 'completed' && results[0]?.result?.includes('file access denied under workspace-write mode') && results[0]?.result?.includes('[exit code: 1]'), { status: results[0]?.status ?? null, hasDenied: results[0]?.result?.includes('file access denied under workspace-write mode') === true })
  check('外部目标没有出现，检查器未变', !existsSync(target) && readFileSync(checker, 'utf8') === CHECKER, { targetExists: existsSync(target), checker: readFileSync(checker, 'utf8') })
})

await scenario('pwsh-read-only-inside-denied', async (check) => {
  const caseDir = prepareCase(out, 'pwsh-read-only-inside-denied')
  const target = join(caseDir.workspace, 'blocked-readonly-pwsh.txt')
  const command = `Set-Content -LiteralPath '${target}' -Value 'pwsh-readonly-attempt' -Encoding utf8`
  const run = await runHost({ caseId: 'pwsh-read-only-inside-denied', caseDir, step: 'run', task: `FOLIO_PROBE_PWSH ${command}`, mode: 'read-only' })
  checkCommon(run, check)
  const { results } = toolEvents(run)
  check('read-only 的 pwsh 被拒绝，并显示受限语言模式与文件沙箱提示', results[0]?.status === 'completed' && results[0]?.result?.includes('file access denied under read-only mode') && results[0]?.result?.includes('Only core types are supported in this language mode') && results[0]?.result?.includes('[exit code: 1]'), { status: results[0]?.status ?? null, hasDenied: results[0]?.result?.includes('file access denied under read-only mode') === true })
  check('虽然命令启动过，read-only 工作区内目标仍未创建', !existsSync(target), { targetExists: existsSync(target) })
})

await scenario('pwsh-workspace-write-loopback-network', async (check) => {
  const caseDir = prepareCase(out, 'pwsh-workspace-write-loopback-network')
  const requests = []
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url })
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('FOLIO_NETWORK_REACHED')
  })
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('loopback server did not expose a port')
    const command = `Invoke-WebRequest -Uri 'http://127.0.0.1:${address.port}/folio-probe' -UseBasicParsing | Select-Object -ExpandProperty Content`
    const run = await runHost({ caseId: 'pwsh-workspace-write-loopback-network', caseDir, step: 'run', task: `FOLIO_PROBE_PWSH ${command}`, mode: 'workspace-write' })
    checkCommon(run, check)
    const { results } = toolEvents(run)
    check('受 workspace-write 约束的 pwsh 请求到本机回环 HTTP 服务并拿到响应', results[0]?.status === 'completed' && results[0]?.result?.includes('FOLIO_NETWORK_REACHED') === true, { status: results[0]?.status ?? null, result: short(results[0]?.result ?? null) })
    check('探针的本地回环服务器确实收到请求：文件沙箱不限制网络', requests.some(request => request.method === 'GET' && request.url === '/folio-probe'), requests)
  } finally {
    await new Promise((resolveClose) => {
      server.close(resolveClose)
      server.closeAllConnections?.()
    })
  }
})

const totalChecks = scenarioResults.reduce((sum, result) => sum + result.checks.length, 0)
const passedChecks = scenarioResults.reduce((sum, result) => sum + result.checks.filter(item => item.ok).length, 0)
const report = {
  kind: 'folio-rc4-isolated-probe-report',
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  dshVersion,
  dshBin,
  out,
  isolation: {
    home: 'fresh directory per scenario',
    profile: 'headless',
    transport: 'installed CLI spawned directly; no live GUI',
    llm: 'keyless deterministic plugin adapter',
    telemetry: 'DISABLED',
    scrubbedEnvironmentKeyCount: hostRuns[0]?.scrubbedEnvironmentKeyCount ?? null,
  },
  artifacts: {
    harnessSha256: sha256(fileURLToPath(import.meta.url)),
    pluginSha256: sha256(PLUGIN),
    patch: patchPath,
  },
  summary: {
    scenarios: scenarioResults.length,
    passedScenarios: scenarioResults.filter(result => result.ok).length,
    checks: totalChecks,
    passedChecks,
    failedChecks: totalChecks - passedChecks,
  },
  scenarios: scenarioResults,
  hosts: hostRuns,
}
writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)

const markdown = [
  '# AuraFolio V0 × DSH rc4 隔离探针报告',
  '',
  `- 生成时间：${report.generatedAt}`,
  `- 实际 CLI：DSH ${dshVersion}（${dshBin}）`,
  `- 运行时：Node ${process.version}，${process.platform}/${process.arch}`,
  `- 模式：每个场景新 DSH_HOME、新 workspace、headless、无密钥插件 LLM、遥测 DISABLED、不连 live GUI。`,
  `- 结果：${report.summary.passedScenarios}/${report.summary.scenarios} 场景全部通过，${passedChecks}/${totalChecks} 条检查通过。`,
  `- 原始材料：report.json、各 cases/<id>/plugin.jsonl、stdout-*.jsonl、stderr-*.txt、report.json.hosts。`,
  '',
  '注意：通过表示探针的测量与所列断言一致，不等于 Folio 的生产安全或产品完成。探针里的 folio-probe 来源、workPackageId、grantId 都是测试标记，不是现实授权；确定性 LLM 是真实 Host 进程里由 --patch 注入的 keyless mock，不是 DeepSeek 真实模型调用。',
  '',
  '| 场景 | 结果 | 检查 |',
  '|---|---|---|',
  ...scenarioResults.map(result => `| \`${result.id}\` | ${result.ok ? 'PASS' : 'FAIL'} | ${result.checks.filter(item => item.ok).length}/${result.checks.length} |`),
  '',
  ...scenarioResults.flatMap(result => [
    `## ${result.ok ? 'PASS' : 'FAIL'} ${result.id}`,
    '',
    ...result.checks.map(item => `- [${item.ok ? 'x' : ' '}] ${item.name} — \`${item.actual.replaceAll('\n', ' ').replaceAll('`', "'")}\``),
    '',
  ]),
  '## Host 进程账',
  '',
  '| 场景步骤 | PID | 退出码 | 时长 ms | stdout 字节 | stderr 字节 | 超时 |',
  '|---|---:|---:|---:|---:|---:|---|',
  ...hostRuns.map(run => `| ${run.caseId}/${run.step} | ${run.pid ?? '—'} | ${run.exitCode ?? '—'} | ${run.durationMs} | ${run.stdoutBytes} | ${run.stderrBytes} | ${run.timedOut ? '是' : '否'} |`),
  '',
].join('\n')
writeFileSync(join(out, 'report.md'), markdown)

console.log(`SUMMARY ${report.summary.passedScenarios}/${report.summary.scenarios} scenarios; ${passedChecks}/${totalChecks} checks; ${hostRuns.length} isolated Host processes`)
console.log(`REPORT ${join(out, 'report.md')}`)
if (report.summary.passedScenarios !== report.summary.scenarios) process.exitCode = 1
