// A quiet, manifest-timed idle programme for when nobody is clicking the pet.
// Pauses are measured from the end of the previous clip. Every clip below is
// already present in PetSprite's bundled atlases; sleep/wake are deliberately
// left to the real local-time sleep state so a daytime fidget never looks like
// the pet fell asleep.
export const IDLE_GAP_MS = { min: 20_000, max: 45_000 }
export const IDLE_FIDGET_CLIPS = [
  'shift',
  'settle',
  'stretch',
  'peek',
  'tail-sway',
  'wave',
  'proud',
  'curtsy',
  'dance',
]

function clampRandom(random) {
  const value = Number(random())
  if (!Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0, value))
}

/**
 * Build one calm idle pass with uneven pauses and a clip order that does not
 * immediately repeat. Callers can inject `random` for deterministic tests.
 */
export function createIdlePlan(random = Math.random, count = 7) {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('idle plan needs at least one fidget')
  }
  const plan = []
  let previous = ''
  for (let index = 0; index < count; index += 1) {
    const choices = IDLE_FIDGET_CLIPS.filter((clip) => clip !== previous)
    const clip = choices[Math.floor(clampRandom(random) * choices.length) % choices.length]
    const span = IDLE_GAP_MS.max - IDLE_GAP_MS.min
    const pauseBefore = Math.round(IDLE_GAP_MS.min + span * clampRandom(random))
    plan.push({ clip, pauseBefore })
    previous = clip
  }
  if (plan.length > 1 && plan[0].clip === plan[plan.length - 1].clip) {
    const avoid = new Set([plan[0].clip, plan[plan.length - 2].clip])
    const choices = IDLE_FIDGET_CLIPS.filter((clip) => !avoid.has(clip))
    const replacement = choices[Math.floor(clampRandom(random) * choices.length) % choices.length]
    plan[plan.length - 1] = { ...plan[plan.length - 1], clip: replacement }
  }
  return plan
}

// A stable fallback for callers/tests that only need a representative plan.
// PetSprite generates a fresh random plan for every mounted pet session.
export const IDLE_FIDGET_PLAN = createIdlePlan(() => 0.5, 7)

/**
 * Turn relative pauses into one looping clock. The caller supplies durations
 * from manifest.v4.json so this module does not carry a second copy of the
 * source timing tables.
 */
export function buildIdleTimeline(plan, clipDuration) {
  let cursor = 0
  const timeline = plan.map(({ clip, pauseBefore }) => {
    const duration = clipDuration(clip)
    if (!(duration > 0)) throw new Error(`idle clip ${clip} has no manifest timing`)
    cursor += pauseBefore
    const start = cursor
    cursor += duration
    return { clip, start, end: cursor }
  })
  return { timeline, duration: cursor }
}

/**
 * Return either the calm idle frame or a fidget and how far into it we are.
 * The caller sends the fidget's local time to the source manifest frame table.
 */
export function idleMotionAt(elapsed, timeline) {
  const total = timeline.duration
  if (!(total > 0)) return { clip: 'idle', elapsed: Math.max(0, elapsed) }
  const t = Math.max(0, elapsed) % total
  const step = timeline.timeline.find((item) => t >= item.start && t < item.end)
  if (!step) return { clip: 'idle', elapsed: t }
  return { clip: step.clip, elapsed: t - step.start }
}
