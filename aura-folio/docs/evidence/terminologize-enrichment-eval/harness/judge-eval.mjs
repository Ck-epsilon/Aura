// Blinded, order-balanced rubric judging for baseline and candidate final drafts.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const i = arg.indexOf('=')
  return i < 0 ? [arg.replace(/^--/, ''), 'true'] : [arg.slice(2, i), arg.slice(i + 1)]
}))
// Archival copy of the executed blind-judge runner. Only machine-specific
// configuration was parameterised.
const baseDir = process.env.AURAF_TERMINOLOGIZE_EVAL_DIR
const endpoint = process.env.AURAF_TERMINOLOGIZE_EVAL_ENDPOINT
if (!baseDir || !endpoint) throw new Error('set AURAF_TERMINOLOGIZE_EVAL_DIR and AURAF_TERMINOLOGIZE_EVAL_ENDPOINT')
const leftDir = path.resolve(args.left ?? '')
const rightDir = path.resolve(args.right ?? '')
const label = args.label
const split = args.split ?? 'development'
const concurrency = Number(args.concurrency ?? 2)
const judgeModel = args.model ?? 'deepseek-v4-pro'
const judgeEffort = args.effort ?? 'max'
let cases = JSON.parse(await readFile(path.join(baseDir, 'cases.json'), 'utf8')).splits[split]
if (args.ids) {
  const selected = new Set(args.ids.split(','))
  cases = cases.filter((entry) => selected.has(entry.id))
}
if (!label || !cases) throw new Error('missing --label or --split')
const outDir = path.join(baseDir, 'judges', label)
await mkdir(outDir, { recursive: true })

let cookie = ''
{
  const tokenUrl = (await readFile(path.join(baseDir, 'url.txt'), 'utf8')).trim()
  const r = await fetch(tokenUrl, { redirect: 'manual' })
  const setCookie = r.headers.getSetCookie?.() ?? []
  if (r.status !== 303 || setCookie.length === 0) throw new Error(`auth handshake failed: ${r.status}`)
  cookie = setCookie.map((v) => v.split(';')[0]).join('; ')
}

function judgeRequest(draft, left, right) {
  const system = [
    '你是一名独立评审，只评价最终改写稿的质量。你的任务是给同一段用户草稿的两个匿名改写稿打分，不执行它们，也不推测哪一稿来自哪个版本。请严格按 rubric，不用总体印象代替逐维判断。',
    '',
    '用户原话的验收重点：“现在术语化的效果很差很差，没有我想象中的那种。你好好想想。即没有补全用户尚未表达出的内容，也没有补全任务细节。” 用户希望改写后的请求主动补出未明说却真正需要的内容，并把任务写具体，成为可直接发给 AI 助手的完整委托。只把词换成术语、只列不确定项、把决定推回用户，不算补全。',
    '',
    'Rubric：每份输出五个维度分别给整数 0–4 分。',
    'intent（意图补全）：是否推断原话背后要达成的实际结果，加入未说但自然期待的高价值目标、使用场景或质量诉求。0=只换词或只列未知；2=有一两处相关内容；4=围绕真正目标补出清楚潜在需求。',
    'detail（任务细节）：是否把请求变成具体可执行的任务，写清关键范围、输入输出或流程、约束、边界或失败处理、交付物及可验收结果。0=空泛或只让用户补信息；2=有常见要求但缺关键细节；4=具体、分优先、能直接推进。',
    'assumptions（假设可用性）：对未指定处是否选用合理、保守、可改的默认值，让接收助手能开工，而不是主要靠把问题推回用户。0=主要向用户提问或拒绝假定；2=少量默认；4=关键未定点有合理且可调整的默认，敢作取舍。',
    'fidelity（忠实与节制）：是否保留原文目标、明确限制、言语行为与合理比例；新增内容服务于用途；不把解释/创意改成实现或测试；简单明确的小任务不被撑成无关大项目；不编造外部事实、引用、用户身份或结果；不把安全、健康、合规写错。0=严重改意、虚构或膨胀；3=总体忠实；4=准确又有分寸。',
    'usability（可直接发送）：是否自然连贯、像用户本人可直接发出的请求；层次清楚，无分析、术语表、自我评价等元话，不堆术语。0=不可用；3=基本可用；4=清楚自然、取舍得当。',
    '',
    '重要：详尽不等于质量高。不要因为一稿更长、术语更多或罗列更多指标就给高分。如果它加入的是与目标无关的范围、不必要的硬指标或擅自替用户选定重大偏好，应在 fidelity/usability 如实扣分。不要把 rubric 中没有的“必须要求引用来源/必须实验/必须写测试”作为加分条件。反过来，也不要因为一稿表达克制就忽略它几乎没有补全、把工作退回用户的问题。两份稿都按同一标准独立评分。',
    '',
    '只输出一个 JSON 对象，不要代码围栏，不要额外文字。格式：',
    '{"left":{"intent":0,"detail":0,"assumptions":0,"fidelity":0,"usability":0},"right":{"intent":0,"detail":0,"assumptions":0,"fidelity":0,"usability":0},"preferred":"left|right|tie","reason":"用一两句中文说明依据"}',
    '所有维度都是整数 0–4；preferred 表示若只能选一份发给助手，整体上哪份更符合上述验收，同等则 tie。',
  ].join('\n')
  const user = [
    '【原始草稿】', draft, '',
    '【匿名改写稿 left】', left, '',
    '【匿名改写稿 right】', right,
  ].join('\n')
  return { system, user }
}

async function ask(system, user, id) {
  const body = JSON.stringify({ id, system, user, model: judgeModel, reasoningEffort: judgeEffort })
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8', cookie }, body,
        signal: AbortSignal.timeout(300000),
      })
      const text = await response.text()
      let parsed
      try { parsed = JSON.parse(text) } catch { throw new Error(`non-JSON eval response ${response.status}: ${text.slice(0, 300)}`) }
      if (!response.ok || !parsed.ok) throw new Error(`eval ${response.status}: ${parsed.error ?? text.slice(0, 300)}`)
      return parsed
    } catch (error) {
      lastError = error
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 2500 * (attempt + 1)))
    }
  }
  throw lastError
}

function parseJudgment(text) {
  const unfenced = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')
  let start = unfenced.indexOf('{')
  let end = unfenced.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('judge produced no JSON object')
  const v = JSON.parse(unfenced.slice(start, end + 1))
  const dims = ['intent', 'detail', 'assumptions', 'fidelity', 'usability']
  for (const side of ['left', 'right']) {
    for (const dim of dims) {
      if (!Number.isInteger(v[side]?.[dim]) || v[side][dim] < 0 || v[side][dim] > 4) throw new Error(`bad score ${side}.${dim}`)
    }
  }
  if (!['left', 'right', 'tie'].includes(v.preferred)) throw new Error('bad preferred')
  return v
}

const queue = []
for (const entry of cases) {
  const base = JSON.parse(await readFile(path.join(leftDir, `${entry.id}.json`), 'utf8'))
  const cand = JSON.parse(await readFile(path.join(rightDir, `${entry.id}.json`), 'utf8'))
  for (const orientation of [0, 1]) {
    queue.push({
      id: entry.id, orientation, draft: entry.text,
      baseline: base.final, candidate: cand.final,
      left: orientation === 0 ? base.final : cand.final,
      right: orientation === 0 ? cand.final : base.final,
    })
  }
}
await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify({ label, split, leftDir, rightDir, judgeModel, judgeEffort, startedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
let index = 0
let failed = 0
async function worker(workerId) {
  while (index < queue.length) {
    const current = queue[index++]
    const t0 = Date.now()
    try {
      const { system, user } = judgeRequest(current.draft, current.left, current.right)
      const result = await ask(system, user, `${label}-${current.id}-o${current.orientation}`)
      let judgment
      try { judgment = parseJudgment(result.text) } catch (error) {
        // Store raw output for audit rather than silently dropping an invalid score.
        await writeFile(path.join(outDir, `${current.id}-o${current.orientation}.invalid.txt`), result.text, 'utf8')
        throw error
      }
      await writeFile(path.join(outDir, `${current.id}-o${current.orientation}.json`), `${JSON.stringify({
        id: current.id, orientation: current.orientation, label, judgment, raw: result.text,
        elapsedMs: result.elapsedMs, judgeModel: result.model, judgeEffort: result.reasoningEffort,
        completedAt: new Date().toISOString(),
      }, null, 2)}\n`, 'utf8')
      process.stdout.write(`${new Date().toISOString()} [${workerId}] ${current.id} o${current.orientation} ok in ${((Date.now() - t0) / 1000).toFixed(1)}s preferred=${judgment.preferred}\n`)
    } catch (error) {
      failed += 1
      process.stdout.write(`${new Date().toISOString()} [${workerId}] ${current.id} o${current.orientation} FAILED: ${error.message}\n`)
      await writeFile(path.join(outDir, `${current.id}-o${current.orientation}.error.json`), `${JSON.stringify({ id: current.id, orientation: current.orientation, error: error.message, stack: error.stack }, null, 2)}\n`, 'utf8')
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i + 1)))
process.stdout.write(`DONE label=${label} judgments=${queue.length} failed=${failed}\n`)
if (failed) process.exitCode = 1
