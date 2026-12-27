import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import {
  IDLE_FIDGET_CLIPS,
  IDLE_FIDGET_PLAN,
  IDLE_GAP_MS,
  buildIdleTimeline,
  createIdlePlan,
  idleMotionAt,
} from '../src/dafeiyu/petMotion.js'

const manifest = JSON.parse(await readFile(
  new URL('../src/dafeiyu/assets/manifest.v4.json', import.meta.url),
  'utf8',
))
const bundledAtlases = new Set([
  'idle-front',
  'dense-wave',
  'reactions',
  'relax',
  'work-think',
  'inbetween-jump',
  'dense-idle',
  'dense-dance',
  'story-tail',
  'inbetween-sleep',
  'expressions',
  'actions',
])
const durationOf = (clipName) => manifest.clips[clipName].times
  .reduce((sum, milliseconds) => sum + milliseconds, 0)

test('idle fidgets are occasional, manifest-timed and leave long quiet stretches', () => {
  const { timeline, duration } = buildIdleTimeline(IDLE_FIDGET_PLAN, durationOf)
  assert.equal(timeline.length, IDLE_FIDGET_PLAN.length)
  assert.ok(duration > 100000)
  for (const step of timeline) {
    const clip = manifest.clips[step.clip]
    assert.ok(clip, `${step.clip} must exist in the manifest`)
    assert.ok(step.end - step.start === durationOf(step.clip))
    for (const [atlas] of clip.frames) {
      assert.ok(bundledAtlases.has(atlas), `${step.clip} refers to unbundled atlas ${atlas}`)
    }
  }
  const idleTime = timeline.reduce((sum, step) => sum + (step.start - (timeline[timeline.indexOf(step) - 1]?.end ?? 0)), 0)
  assert.ok(idleTime > duration * 0.85, 'quiet idle stretches should dominate the loop')
  for (const step of IDLE_FIDGET_PLAN) {
    assert.ok(step.pauseBefore >= IDLE_GAP_MS.min && step.pauseBefore <= IDLE_GAP_MS.max)
  }
  assert.equal(IDLE_FIDGET_CLIPS.includes('sleep'), false)
  assert.equal(IDLE_FIDGET_CLIPS.includes('wake'), false)
  for (let index = 1; index < IDLE_FIDGET_PLAN.length; index += 1) {
    assert.notEqual(IDLE_FIDGET_PLAN[index].clip, IDLE_FIDGET_PLAN[index - 1].clip)
  }
  assert.notEqual(IDLE_FIDGET_PLAN[0].clip, IDLE_FIDGET_PLAN[IDLE_FIDGET_PLAN.length - 1].clip)
})

test('idle gaps and clip choices vary between sessions without immediate repeats', () => {
  let seed = 17
  const random = () => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
  const plan = createIdlePlan(random, 12)
  const pauses = new Set(plan.map((step) => step.pauseBefore))
  assert.ok(pauses.size > 4, 'randomized pauses should not all collapse to one value')
  for (const step of plan) {
    assert.ok(Object.hasOwn(manifest.clips, step.clip))
    assert.ok(IDLE_FIDGET_CLIPS.includes(step.clip))
    assert.ok(step.pauseBefore >= IDLE_GAP_MS.min && step.pauseBefore <= IDLE_GAP_MS.max)
  }
  for (let index = 1; index < plan.length; index += 1) {
    assert.notEqual(plan[index].clip, plan[index - 1].clip)
  }
  assert.notEqual(plan[0].clip, plan[plan.length - 1].clip)
})

test('idleMotionAt picks the right clip and local elapsed time at boundaries', () => {
  const timeline = {
    timeline: [
      { clip: 'shift', start: 900, end: 1635 },
      { clip: 'wave', start: 4000, end: 5135 },
    ],
    duration: 6000,
  }
  assert.deepEqual(idleMotionAt(0, timeline), { clip: 'idle', elapsed: 0 })
  assert.deepEqual(idleMotionAt(899, timeline), { clip: 'idle', elapsed: 899 })
  assert.deepEqual(idleMotionAt(900, timeline), { clip: 'shift', elapsed: 0 })
  assert.deepEqual(idleMotionAt(1600, timeline), { clip: 'shift', elapsed: 700 })
  assert.deepEqual(idleMotionAt(1635, timeline), { clip: 'idle', elapsed: 1635 })
  assert.deepEqual(idleMotionAt(6000, timeline), { clip: 'idle', elapsed: 0 })
  assert.deepEqual(idleMotionAt(6000 + 4000, timeline), { clip: 'wave', elapsed: 0 })
  assert.deepEqual(idleMotionAt(6000 + 5000, timeline), { clip: 'wave', elapsed: 1000 })
})

test('idle timeline wraps without leaving the final fidget stuck', () => {
  const timeline = buildIdleTimeline(IDLE_FIDGET_PLAN, durationOf)
  const last = timeline.timeline[timeline.timeline.length - 1]
  assert.equal(idleMotionAt(last.end - 1, timeline).clip, last.clip)
  assert.equal(idleMotionAt(last.end, timeline).clip, 'idle')
  for (let elapsed = 0; elapsed < timeline.duration * 2; elapsed += 137) {
    const motion = idleMotionAt(elapsed, timeline)
    assert.ok(motion.clip === 'idle' || motion.elapsed < durationOf(motion.clip))
  }
})
