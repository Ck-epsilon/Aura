// Recompute aggregates from the committed evidence and cross-check every
// normalized judgment against its anonymous raw response. No Host is needed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const load = async (...parts) => JSON.parse(await readFile(path.join(root, ...parts), 'utf8'))
const casesRaw = await readFile(path.join(root, 'cases.json'), 'utf8')
assert.equal(createHash('sha256').update(casesRaw.replace(/\r\n/g, '\n')).digest('hex'), 'ea380e2995c11b046bd2de0f3fadadedaffe2ca5dbfaa2d8cef7a88129788f8f')
const cases = JSON.parse(casesRaw)
const judgments = await load('data', 'judgments.json')
const summary = await load('data', 'summary.json')
const generations = await load('data', 'generations.json')

const labelOf = (comparison, split) => {
  const round = comparison.endsWith('-r1') ? 'r1' : comparison.endsWith('-r2') ? 'r2' : null
  assert.ok(round)
  return `${round}-${split === 'development' ? 'dev' : split === 'holdout' ? 'holdout' : 'reg'}`
}
const same = (left, right, message) => assert.deepEqual(left, right, message)
const close = (left, right, message) => assert.ok(Math.abs(left - right) < 1e-12, `${message}: ${left} !== ${right}`)
const dims = ['intent', 'detail', 'assumptions', 'fidelity', 'usability']
const total = (score) => score.intent + score.detail + score.assumptions

const rawUsed = new Set()
let rawCount = 0
for (const entry of judgments.judgments) {
  const label = labelOf(entry.comparison, entry.split)
  const rawPath = path.join(root, 'data', 'raw-judges', label, `${entry.id}-o${entry.order}.json`)
  const raw = JSON.parse(await readFile(rawPath, 'utf8'))
  rawUsed.add(rawPath)
  assert.equal(raw.label, label)
  assert.equal(raw.id, entry.id)
  assert.equal(raw.orientation, entry.order)
  assert.equal(raw.judgeModel, entry.judgeModel)
  assert.equal(raw.judgeEffort, entry.judgeEffort)
  const baseline = entry.order === 0 ? raw.judgment.left : raw.judgment.right
  const candidate = entry.order === 0 ? raw.judgment.right : raw.judgment.left
  same(entry.scores.baseline, baseline, `${label}/${entry.id}/${entry.order} baseline mapping`)
  same(entry.scores.candidate, candidate, `${label}/${entry.id}/${entry.order} candidate mapping`)
  const preferredSide = raw.judgment.preferred === 'tie'
    ? 'tie'
    : entry.order === 0
      ? (raw.judgment.preferred === 'left' ? 'baseline' : 'candidate')
      : (raw.judgment.preferred === 'left' ? 'candidate' : 'baseline')
  assert.equal(entry.preferredSide, preferredSide)
  assert.equal(entry.reason, raw.judgment.reason)
  for (const score of [baseline, candidate]) {
    same(Object.keys(score).sort(), [...dims].sort())
    for (const dim of dims) assert.ok(Number.isInteger(score[dim]) && score[dim] >= 0 && score[dim] <= 4)
  }
}
for (const label of await readdir(path.join(root, 'data', 'raw-judges'))) {
  for (const name of await readdir(path.join(root, 'data', 'raw-judges', label))) {
    if (/^[DHR][0-9]+-o[01]\.json$/.test(name)) rawCount += 1
  }
}
assert.equal(rawUsed.size, 56)
assert.equal(rawCount, 56)
assert.equal(judgments.judgments.length, 56)

for (const [comparison, splits] of Object.entries(summary)) {
  for (const [split, data] of Object.entries(splits)) {
    if (!data) continue
    const entries = judgments.judgments.filter((entry) => entry.comparison === comparison && entry.split === split)
    // Regression has five inputs but R5 has no baseline final text, hence no
    // paired judgment. Keep it visible in generations.json instead of zero-fill.
    const caseIds = cases.splits[split].map((entry) => entry.id)
      .filter((id) => entries.some((entry) => entry.id === id))
    assert.equal(data.cases, caseIds.length)
    assert.equal(data.judgeCalls, entries.length)
    assert.equal(data.perCase.length, caseIds.length)
    for (const id of caseIds) {
      const orders = [0, 1].map((order) => entries.find((entry) => entry.id === id && entry.order === order))
      for (const entry of orders) assert.ok(entry)
      const perCase = data.perCase.find((entry) => entry.id === id)
      same(perCase.orderScores, orders.map((entry) => ({ baseline: total(entry.scores.baseline), candidate: total(entry.scores.candidate) })))
      same(perCase.preferred, orders.map((entry) => entry.preferredSide))
      const outcome = perCase.orderScores.every((score) => score.candidate > score.baseline)
        ? 'confirmed-win'
        : perCase.orderScores.every((score) => score.candidate < score.baseline) ? 'confirmed-loss' : 'not-confirmed'
      assert.equal(perCase.outcome, outcome)
    }
    for (const version of ['baseline', 'candidate']) {
      for (const dim of dims) {
        close(data.meanScores[version][dim], entries.reduce((sum, entry) => sum + entry.scores[version][dim], 0) / entries.length, `${comparison}/${split}/${version}/${dim}`)
      }
    }
    close(data.means.baselineI_D_A, entries.reduce((sum, entry) => sum + total(entry.scores.baseline), 0) / entries.length, `${comparison}/${split}/baselineI_D_A`)
    close(data.means.candidateI_D_A, entries.reduce((sum, entry) => sum + total(entry.scores.candidate), 0) / entries.length, `${comparison}/${split}/candidateI_D_A`)
    close(data.means.baselineF_U, entries.reduce((sum, entry) => sum + entry.scores.baseline.fidelity + entry.scores.baseline.usability, 0) / entries.length, `${comparison}/${split}/baselineF_U`)
    close(data.means.candidateF_U, entries.reduce((sum, entry) => sum + entry.scores.candidate.fidelity + entry.scores.candidate.usability, 0) / entries.length, `${comparison}/${split}/candidateF_U`)
    for (const outcome of ['win', 'loss', 'tie']) {
      const label = outcome === 'win' ? 'confirmed-win' : outcome === 'loss' ? 'confirmed-loss' : 'not-confirmed'
      assert.equal(data.confirmed[outcome], data.perCase.filter((entry) => entry.outcome === label).length)
    }
    for (const side of ['baseline', 'candidate', 'tie']) {
      assert.equal(data.preferredOverall[side], entries.filter((entry) => entry.preferredSide === side).length)
    }
  }
}

const expectedHashes = {
  baseline: '3fe982a7a8ac7fb619b0b93bb5ca2543887a60ad6ab72e9e60ed97e95e79c0da',
  'candidate-r1': '48e25f57f57a6a1836d88ab14aefda97220f02e3979e4752b35b3bdedae60dd2',
  'candidate-r2': '61724b46e9982f3fc787719396cc7b7278e6f1d393414d562293993da98519e2',
}
for (const [version, expected] of Object.entries(expectedHashes)) {
  for (const [split, data] of Object.entries(generations.runs[version])) {
    if (split === 'missing' || !data.entries) continue
    assert.equal(data.promptHash, expected, `${version}/${split} prompt hash`)
    assert.equal(data.model, 'deepseek-flash')
    assert.equal(data.reasoningEffort, 'max')
    assert.ok(data.entries.length > 0)
    for (const entry of data.entries) {
      assert.ok(entry.reframed?.trim() && entry.final?.trim(), `${version}/${split}/${entry.id} non-empty stages`)
    }
  }
}
assert.deepEqual(generations.runs.baseline.missing.map((entry) => entry.id), ['R5'])
assert.deepEqual(generations.runs['candidate-r2'].regression.entries.map((entry) => entry.id), ['R1', 'R2', 'R3', 'R4', 'R5'])
console.log('OK: 56 raw judgments map to normalized evidence; all means, confirmed counts and preferred counts recompute; recorded prompt hashes match frozen constants and two-stage outputs are present.')
