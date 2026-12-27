// Convert the currently visible pet silhouette and visible controls into
// normalized rectangles for the native window region. OS hit-testing follows
// this region, so transparent areas around the artwork pass clicks through.
export const HITMASK_RESOLUTION = 64

function rectFrom(value) {
  if (!value) return null
  const left = value.left ?? value.x
  const top = value.top ?? value.y
  const width = value.width
  const height = value.height
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  return { left, top, width, height }
}

function normalizeRect(left, top, width, height, viewport) {
  const x1 = Math.max(0, Math.min(viewport.width, left)) / viewport.width
  const y1 = Math.max(0, Math.min(viewport.height, top)) / viewport.height
  const x2 = Math.max(0, Math.min(viewport.width, left + width)) / viewport.width
  const y2 = Math.max(0, Math.min(viewport.height, top + height)) / viewport.height
  if (x2 - x1 < 0.0005 || y2 - y1 < 0.0005) return null
  return [x1, y1, x2, y2].map((number) => Math.round(number * 1_000_000) / 1_000_000)
}

export function buildWindowRegion({ mask, spriteRect, controls = [], viewport }) {
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) return []
  const rects = []
  const sprite = rectFrom(spriteRect)

  if (mask && sprite && Array.isArray(mask.rows)) {
    const resolution = Number(mask.resolution) || HITMASK_RESOLUTION
    const cellWidth = sprite.width / resolution
    const cellHeight = sprite.height / resolution
    for (let row = 0; row < mask.rows.length; row += 1) {
      const runs = mask.rows[row]
      if (!runs?.length) continue
      for (const [start, end] of runs) {
        if (!(end > start)) continue
        const normalized = normalizeRect(
          sprite.left + start * cellWidth,
          sprite.top + row * cellHeight,
          (end - start) * cellWidth,
          cellHeight,
          viewport,
        )
        if (normalized) rects.push(normalized)
      }
    }
  }

  for (const control of controls) {
    const rect = rectFrom(control)
    if (!rect) continue
    const normalized = normalizeRect(
      rect.left,
      rect.top,
      rect.width,
      rect.height,
      viewport,
    )
    if (normalized) rects.push(normalized)
  }

  return rects
}

export function fullWindowRegion() {
  return [[0, 0, 1, 1]]
}
