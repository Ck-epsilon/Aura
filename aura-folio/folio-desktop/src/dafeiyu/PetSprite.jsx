import { useEffect, useState } from 'react'
import manifest from './assets/manifest.v4.json'
import idleFrontUrl from './assets/idle-front-512.webp'
import denseWaveUrl from './assets/dense-wave-512.webp'
import reactionsUrl from './assets/reactions-256.webp'
import relaxUrl from './assets/relax-256.webp'
import workThinkUrl from './assets/work-think-256.webp'
import inbetweenJumpUrl from './assets/inbetween-jump-256.webp'
import denseIdleUrl from './assets/dense-idle-256.webp'
import denseDanceUrl from './assets/dense-dance-256.webp'
import storyTailUrl from './assets/story-tail-256.webp'
import inbetweenSleepUrl from './assets/inbetween-sleep-256.webp'
import expressionsUrl from './assets/expressions-256.webp'
import actionsUrl from './assets/actions-256.webp'
import { createIdlePlan, buildIdleTimeline, idleMotionAt } from './petMotion.js'
import { frameHitmask } from './petHitmask.js'

// Only the drawings this tiny companion uses are bundled. The source project's
// frames/times (manifest.v4.json) are the timing authority; do not substitute
// older hand-written clip tables.
export const ATLAS_SOURCES = {
  'idle-front': { url: idleFrontUrl, width: 512 },
  'dense-wave': { url: denseWaveUrl, width: 512 },
  reactions: { url: reactionsUrl, width: 256 },
  relax: { url: relaxUrl, width: 256 },
  'work-think': { url: workThinkUrl, width: 256 },
  'inbetween-jump': { url: inbetweenJumpUrl, width: 256 },
  'dense-idle': { url: denseIdleUrl, width: 256 },
  'dense-dance': { url: denseDanceUrl, width: 256 },
  'story-tail': { url: storyTailUrl, width: 256 },
  'inbetween-sleep': { url: inbetweenSleepUrl, width: 256 },
  expressions: { url: expressionsUrl, width: 256 },
  actions: { url: actionsUrl, width: 256 },
}

export const PET_REACTIONS = ['wave', 'proud', 'pout', 'surprise', 'curtsy', 'stretch', 'shift']

const blinkIntervals = [5200, 7100, 4300, 8600, 6100]
const blinkPeriod = blinkIntervals.reduce((sum, span) => sum + span, 0)

// Same uneven blink rhythm as the source pet (about 200 ms per blink).
function blinkAt(elapsed) {
  let t = Math.max(0, elapsed) % blinkPeriod
  for (const span of blinkIntervals) {
    if (t < span) {
      const b = t - (span - 200)
      if (b < 0) return 0
      if (b < 65) return b / 65
      if (b < 105) return 1
      return Math.max(0, 1 - (b - 105) / 95)
    }
    t -= span
  }
  return 0
}

function clipDuration(name) {
  const clip = manifest.clips[name]
  return clip ? clip.times.reduce((sum, ms) => sum + ms, 0) : 0
}

export function petClipDuration(name) {
  return clipDuration(name)
}

function frameAt(name, elapsed) {
  if (name === 'idle') {
    const blink = blinkAt(elapsed)
    return { atlas: 'idle-front', frame: blink > 0.75 ? 1 : blink > 0.18 ? 2 : 0 }
  }
  const clip = manifest.clips[name] || manifest.clips.idle
  const loop = name === 'think' || name === 'drag' || clip.loop === true
  const duration = clip.times.reduce((sum, ms) => sum + ms, 0)
  let t = Math.max(0, elapsed)
  if (t >= duration) t = loop ? t % duration : duration - 0.001
  let edge = 0
  for (let i = 0; i < clip.times.length; i += 1) {
    edge += clip.times[i]
    if (t < edge) return { atlas: clip.frames[i][0], frame: clip.frames[i][1] }
  }
  const last = clip.frames[clip.frames.length - 1]
  return { atlas: last[0], frame: last[1] }
}

function frameStyle({ atlas: atlasName, frame }) {
  const atlas = manifest.atlases[atlasName]
  const source = ATLAS_SOURCES[atlasName]
  if (!atlas || !source) return {}
  const index = atlas.frames.indexOf(frame)
  if (index < 0) return {}
  const columns = atlas.columns
  const rows = Math.ceil(atlas.frames.length / columns)
  const column = index % columns
  const row = Math.floor(index / columns)
  return {
    backgroundImage: `url("${source.url}")`,
    backgroundSize: `${columns * 100}% ${rows * 100}%`,
    backgroundPosition: `${columns > 1 ? (column / (columns - 1)) * 100 : 0}% ${rows > 1 ? (row / (rows - 1)) * 100 : 0}%`,
  }
}

function sampleAt(action, elapsed, idleTimeline) {
  if (action !== 'idle') return { clip: action, ...frameAt(action, elapsed) }
  const motion = idleMotionAt(elapsed, idleTimeline)
  return { clip: motion.clip, ...frameAt(motion.clip, motion.elapsed) }
}

/**
 * Draw only the frame that the manifest selects for this instant. This is a
 * CSS sprite (not video): every drawing is transparent WebP from the source
 * sheet, and all timing comes from manifest.v4.json.
 */
export function PetSprite({ action = 'idle', replay = 0, onHitmask }) {
  const [idleTimeline] = useState(() => buildIdleTimeline(createIdlePlan(), clipDuration))
  const [sample, setSample] = useState(() => sampleAt(action, 0, idleTimeline))

  useEffect(() => {
    let animationFrame = 0
    let lastKey = ''
    const start = performance.now()
    const paint = (elapsed) => {
      const next = sampleAt(action, elapsed, idleTimeline)
      const key = `${next.clip}:${next.atlas}:${next.frame}`
      if (key !== lastKey) {
        lastKey = key
        setSample(next)
      }
    }
    paint(0)
    // The idle timetable and blink are the pet's content, not decoration.
    // Keep them running even when the system reduces other transitions; the
    // stylesheet still collapses those decorative effects.
    const tick = (now) => {
      paint(now - start)
      animationFrame = window.requestAnimationFrame(tick)
    }
    animationFrame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(animationFrame)
  }, [action, replay, idleTimeline])

  useEffect(() => {
    if (!onHitmask) return undefined
    let alive = true
    const atlas = manifest.atlases[sample.atlas]
    const source = ATLAS_SOURCES[sample.atlas]
    if (!atlas || !source) return undefined
    frameHitmask({
      atlasName: sample.atlas,
      atlas,
      source,
      frame: sample.frame,
    }).then((mask) => {
      if (alive) onHitmask(mask)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [sample.atlas, sample.frame, onHitmask])

  return (
    <div
      className="pet-sprite"
      data-pet-action={sample.clip}
      data-pet-requested-action={action}
      style={frameStyle(sample)}
      aria-hidden="true"
    />
  )
}
