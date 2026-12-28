import { HITMASK_RESOLUTION } from './petHitRegion.js'

const imageCache = new Map()
const maskCache = new Map()

function runsForRow(alpha, resolution, row, threshold) {
  const runs = []
  let start = -1
  for (let column = 0; column < resolution; column += 1) {
    const solid = alpha[row * resolution + column] > threshold
    if (solid && start < 0) start = column
    if (!solid && start >= 0) {
      runs.push([start, column])
      start = -1
    }
  }
  if (start >= 0) runs.push([start, resolution])
  return runs
}

/** Exposed for tests: alpha bytes -> compact per-row horizontal spans. */
export function maskFromAlpha(alpha, resolution = HITMASK_RESOLUTION, threshold = 32) {
  if (!alpha || alpha.length !== resolution * resolution) {
    throw new Error('hitmask alpha does not match its resolution')
  }
  const rows = []
  for (let row = 0; row < resolution; row += 1) {
    rows.push(runsForRow(alpha, resolution, row, threshold))
  }
  return { resolution, rows }
}

function loadImage(url) {
  if (!imageCache.has(url)) {
    const promise = new Promise((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('大肥鱼的图片加载失败，无法计算点击范围。'))
      image.src = url
    })
    imageCache.set(url, promise)
  }
  return imageCache.get(url)
}

async function maskForFrame(atlasName, atlas, source, frame) {
  const image = await loadImage(source.url)
  const index = atlas.frames.indexOf(frame)
  if (index < 0) throw new Error('hitmask frame is missing from its atlas')
  const columns = atlas.columns
  const rows = Math.ceil(atlas.frames.length / columns)
  const cellWidth = image.naturalWidth / columns
  const cellHeight = image.naturalHeight / rows
  const column = index % columns
  const row = Math.floor(index / columns)
  const canvas = document.createElement('canvas')
  canvas.width = HITMASK_RESOLUTION
  canvas.height = HITMASK_RESOLUTION
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('无法创建透明点击范围的画布。')
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.drawImage(
    image,
    column * cellWidth,
    row * cellHeight,
    cellWidth,
    cellHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  )
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
  const alpha = new Uint8Array(HITMASK_RESOLUTION * HITMASK_RESOLUTION)
  for (let index = 0; index < alpha.length; index += 1) {
    alpha[index] = pixels[index * 4 + 3]
  }
  return maskFromAlpha(alpha)
}

export function frameHitmask({ atlasName, atlas, source, frame }) {
  const key = `${atlasName}:${frame}`
  if (!maskCache.has(key)) {
    const promise = maskForFrame(atlasName, atlas, source, frame).catch((error) => {
      maskCache.delete(key)
      throw error
    })
    maskCache.set(key, promise)
  }
  return maskCache.get(key)
}

export async function preloadHitmasks(manifest, sources) {
  for (const [atlasName, source] of Object.entries(sources)) {
    const atlas = manifest.atlases[atlasName]
    if (!atlas) continue
    await loadImage(source.url)
    for (const frame of atlas.frames) {
      await frameHitmask({ atlasName, atlas, source, frame })
    }
  }
}
