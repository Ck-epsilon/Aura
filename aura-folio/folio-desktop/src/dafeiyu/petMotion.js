// A small, manifest-timed idle programme for when nobody is clicking the pet.
// The pauses below are measured from the end of the previous clip. Every clip
// used here is already present in PetSprite's bundled atlases.
export const IDLE_FIDGET_PLAN = [
  { clip: 'shift', pauseBefore: 900 },
  { clip: 'stretch', pauseBefore: 1400 },
  { clip: 'peek', pauseBefore: 1500 },
  { clip: 'tail-sway', pauseBefore: 1300 },
  { clip: 'dance', pauseBefore: 1800 },
  { clip: 'sleep', pauseBefore: 2100 },
  { clip: 'wake', pauseBefore: 250 },
  { clip: 'wave', pauseBefore: 1200 },
  { clip: 'proud', pauseBefore: 1200 },
  { clip: 'curtsy', pauseBefore: 1300 },
  { clip: 'settle', pauseBefore: 1450 },
]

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
