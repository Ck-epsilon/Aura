// Turn transient evaluation artifacts into small, source-controlled evidence.
// Contains only sanitized prompts/outputs/scores; no host URLs, cookies, tokens,
// credentials, cloned profiles, or process logs.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

// Archival copy of the executed aggregator. Point AURAF_TERMINOLOGIZE_EVAL_DIR
// at the transient run directory; the repository evidence directory is relative.
const baseDir = process.env.AURAF_TERMINOLOGIZE_EVAL_DIR
if (!baseDir) throw new Error('set AURAF_TERMINOLOGIZE_EVAL_DIR')
const repo = path.resolve(import.meta.dirname, '..')
const out = path.join(repo, 'data')
await mkdir(out, { recursive: true })
const casesRaw = await readFile(path.join(repo, 'cases.json'))
const cases = JSON.parse(casesRaw.toString('utf8')).splits
const dims = ['intent', 'detail', 'assumptions', 'fidelity', 'usability']

async function readRun(label, ids) {
  const dir = path.join(baseDir, 'runs', label)
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'))
  const entries = []
  for (const id of ids) {
    const x = JSON.parse(await readFile(path.join(dir, `${id}.json`), 'utf8'))
    entries.push({ id, reframed: x.reframed, final: x.final, completedAt: x.completedAt, elapsedMs: x.elapsedMs, stageElapsedMs: x.stageElapsedMs })
  }
  return { label, promptHash: manifest.promptHash, model: manifest.model, reasoningEffort: manifest.reasoningEffort, startedAt: manifest.startedAt, entries }
}
const ids = (split) => cases[split].map((entry) => entry.id)
const generation = {
  casesSha256: createHash('sha256').update(casesRaw).digest('hex'),
  note: 'Two-stage outputs produced through the real default model route. Drafts are verbatim in ../cases.json. Timestamps are UTC. eval elapsed fields are recorded for transcript provenance, not a performance benchmark.',
  runs: {
    baseline: {
      development: await readRun('baseline-20261226', ids('development')),
      regression: await readRun('baseline-regression', ids('regression').filter((id) => id !== 'R5')),
      holdout: await readRun('baseline-holdout', ids('holdout')),
      missing: [{ id: 'R5', split: 'regression', reason: 'Baseline pipeline failed closed with a final-output marker protocol error after its allowed retry. No final draft was produced or scored.' }],
    },
    'candidate-r1': {
      development: await readRun('candidate-r1-dev', ids('development')),
      regression: await readRun('candidate-r1-regression', ids('regression')),
    },
    'candidate-r2': {
      development: await readRun('candidate-r2-dev', ids('development')),
      regression: await readRun('candidate-r2-regression', ids('regression')),
      holdout: await readRun('candidate-r2-holdout', ids('holdout')),
    },
  },
}
await writeFile(path.join(out, 'generations.json'), `${JSON.stringify(generation, null, 2)}\n`, 'utf8')

const comparisons = [
  { name: 'r1-dev', comparison: 'baseline-vs-candidate-r1', split: 'development', left: 'baseline', right: 'candidate-r1' },
  { name: 'r1-reg', comparison: 'baseline-vs-candidate-r1', split: 'regression', left: 'baseline', right: 'candidate-r1' },
  { name: 'r2-dev', comparison: 'baseline-vs-candidate-r2', split: 'development', left: 'baseline', right: 'candidate-r2' },
  { name: 'r2-reg', comparison: 'baseline-vs-candidate-r2', split: 'regression', left: 'baseline', right: 'candidate-r2' },
  { name: 'r2-holdout', comparison: 'baseline-vs-candidate-r2', split: 'holdout', left: 'baseline', right: 'candidate-r2' },
]
const judgments = []
const judgeMeta = []
for (const c of comparisons) {
  const dir = path.join(baseDir, 'judges', c.name)
  let files
  try { files = (await readdir(dir)).filter((name) => /^[A-Z][0-9]+-o[01]\.json$/.test(name)).sort() } catch { continue }
  for (const name of files) {
    const raw = JSON.parse(await readFile(path.join(dir, name), 'utf8'))
    const order = raw.orientation
    const leftVersion = order === 0 ? c.left : c.right
    const rightVersion = order === 0 ? c.right : c.left
    // Map by version, not by the judge's anonymous side.
    const baselineSide = leftVersion === 'baseline' ? 'left' : 'right'
    const candidateSide = baselineSide === 'left' ? 'right' : 'left'
    const base = raw.judgment[baselineSide]
    const cand = raw.judgment[candidateSide]
    const preferredSide = raw.judgment.preferred === 'tie' ? 'tie' : raw.judgment.preferred === baselineSide ? 'baseline' : 'candidate'
    judgments.push({ comparison: c.comparison, split: c.split, id: raw.id, order, scores: { baseline: Object.fromEntries(dims.map((d) => [d, base[d]])), candidate: Object.fromEntries(dims.map((d) => [d, cand[d]])) }, preferredSide, reason: raw.judgment.reason, judgeModel: raw.judgeModel, judgeEffort: raw.judgeEffort, elapsedMs: raw.elapsedMs })
  }
  try {
    const meta = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'))
    judgeMeta.push({ label: c.name, comparison: c.comparison, split: c.split, judgeModel: meta.judgeModel, judgeEffort: meta.judgeEffort, startedAt: meta.startedAt })
  } catch {}
}
if (!judgments.length) throw new Error('judgments not yet generated')
await writeFile(path.join(out, 'judgments.json'), `${JSON.stringify({ note: 'Each pair was shown in both orders. Scores are the anonymous judge response mapped back to baseline/candidate after the call. The judge did not receive version names or the author conclusions.', judgeMeta, judgments }, null, 2)}\n`, 'utf8')

const sum = (xs) => xs.reduce((a, b) => a + b, 0)
const avg = (xs) => sum(xs) / xs.length
const meanScores = (rows, version) => Object.fromEntries(dims.map((d) => [d, avg(rows.map((r) => r.scores[version][d]))]))
const summarize = (comparison, split) => {
  const rows = judgments.filter((j) => j.comparison === comparison && j.split === split)
  if (!rows.length) return null
  const caseIds = [...new Set(rows.map((r) => r.id))]
  const perCase = caseIds.map((id) => {
    const both = rows.filter((r) => r.id === id).sort((a, b) => a.order - b.order)
    if (both.length !== 2) return { id, error: `expected two orders, found ${both.length}` }
    const totals = both.map((r) => ({ baseline: dims.slice(0, 3).reduce((n, d) => n + r.scores.baseline[d], 0), candidate: dims.slice(0, 3).reduce((n, d) => n + r.scores.candidate[d], 0) }))
    const outcome = totals.every((t) => t.candidate > t.baseline) ? 'confirmed-win' : totals.every((t) => t.candidate < t.baseline) ? 'confirmed-loss' : 'tie'
    return { id, orderScores: totals, outcome, preferred: both.map((r) => r.preferredSide) }
  })
  return {
    cases: caseIds.length,
    judgeCalls: rows.length,
    meanScores: { baseline: meanScores(rows, 'baseline'), candidate: meanScores(rows, 'candidate') },
    means: {
      baselineI_D_A: avg(perCase.map((c) => avg(c.orderScores.map((x) => x.baseline)))),
      candidateI_D_A: avg(perCase.map((c) => avg(c.orderScores.map((x) => x.candidate)))),
      baselineF_U: avg(perCase.map((c) => { const both = rows.filter((r) => r.id === c.id); return avg(both.map((r) => r.scores.baseline.fidelity + r.scores.baseline.usability)) })),
      candidateF_U: avg(perCase.map((c) => { const both = rows.filter((r) => r.id === c.id); return avg(both.map((r) => r.scores.candidate.fidelity + r.scores.candidate.usability)) })),
    },
    confirmed: { win: perCase.filter((c) => c.outcome === 'confirmed-win').length, loss: perCase.filter((c) => c.outcome === 'confirmed-loss').length, tie: perCase.filter((c) => c.outcome === 'tie').length },
    preferredOverall: { baseline: rows.filter((r) => r.preferredSide === 'baseline').length, candidate: rows.filter((r) => r.preferredSide === 'candidate').length, tie: rows.filter((r) => r.preferredSide === 'tie').length },
    perCase,
  }
}
const summary = {}
for (const [comparison, splits] of [['baseline-vs-candidate-r1', ['development', 'regression']], ['baseline-vs-candidate-r2', ['development', 'holdout', 'regression']]]) {
  summary[comparison] = {}
  for (const split of splits) summary[comparison][split] = summarize(comparison, split)
}
await writeFile(path.join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
process.stdout.write('WROTE generations.json, judgments.json, summary.json\n')
for (const [comparison, splits] of Object.entries(summary)) {
  for (const [split, s] of Object.entries(splits)) {
    if (!s) continue
    process.stdout.write(`${comparison} ${split}: I+D+A ${s.means.baselineI_D_A.toFixed(2)} -> ${s.means.candidateI_D_A.toFixed(2)}; F+U ${s.means.baselineF_U.toFixed(2)} -> ${s.means.candidateF_U.toFixed(2)}; win/loss/tie ${s.confirmed.win}/${s.confirmed.loss}/${s.confirmed.tie}; preferred ${s.preferredOverall.baseline}/${s.preferredOverall.candidate}/${s.preferredOverall.tie}\n`)
  }
}
