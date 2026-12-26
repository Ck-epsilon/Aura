/**
 * The one part of HANDOFF.md that Folio may rewrite automatically is a
 * checksum-guarded HTML-comment block. Everything outside that verified block
 * stays byte-for-byte intact. If the reader edits the block, its checksum stops
 * matching: the old text is kept as ordinary Markdown and the next automatic
 * update appends a fresh block instead of overwriting the edit.
 */
import { createHash } from 'node:crypto'

export const AUTO_BEGIN_PREFIX = '<!-- aurafolio-handoff:auto:begin '
export const AUTO_END = '<!-- aurafolio-handoff:auto:end -->'
// Keep the block comfortably inside the official per-chain instruction budget
// (64 KiB in the bundled presets). The budget also contains framing, headings
// and other files, so the body must not consume the whole allowance itself.
export const MAX_AUTO_BODY_BYTES = 24 * 1024

const BEGIN_LINE = /^<!-- aurafolio-handoff:auto:begin ([^\n]+) -->$/
const MARKER_HINT = '<!-- aurafolio-handoff:auto:'

function digest(body) {
  return createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex')
}

const META_KEYS = ['v', 'sha256', 'metaSha256', 'session', 'turn', 'seq', 'at']

function metaDigest(meta) {
  return digest(JSON.stringify([
    meta.v, meta.sha256, meta.session, meta.turn, meta.seq, meta.at,
  ]))
}

function validMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false
  const keys = Object.keys(meta)
  if (keys.length !== META_KEYS.length || keys.some((key) => !META_KEYS.includes(key))) return false
  if (meta.v !== 1 || typeof meta.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(meta.sha256)) return false
  if (typeof meta.metaSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(meta.metaSha256)) return false
  if (typeof meta.session !== 'string' || !Number.isSafeInteger(meta.turn) || meta.turn < 0
    || !Number.isSafeInteger(meta.seq) || meta.seq < 0 || typeof meta.at !== 'string') return false
  return metaDigest(meta) === meta.metaSha256
}

function markerLine(meta) {
  const json = JSON.stringify(meta).replace(/</g, '\\u003c')
  return AUTO_BEGIN_PREFIX + json + ' -->'
}

/**
 * Locate and verify the single automatic block, if there is one.
 * An invalid block is deliberately not treated as ours: its current text will
 * be left alone and a future update can append a new, valid block.
 */
export function inspectAutoBlock(content) {
  const text = String(content || '')
  const starts = [...text.matchAll(/^<!-- aurafolio-handoff:auto:begin ([^\n]+) -->$/gm)]
  const ends = [...text.matchAll(/^<!-- aurafolio-handoff:auto:end -->$/gm)]
  if (starts.length === 0 && ends.length === 0) return { state: 'none' }
  if (starts.length !== 1 || ends.length !== 1) return { state: 'invalid' }
  const start = starts[0]
  const end = ends[0]
  if (end.index <= start.index) return { state: 'invalid' }
  if (text.slice(start.index + start[0].length, start.index + start[0].length + 1) !== '\n') return { state: 'invalid' }
  if (text.slice(end.index - 1, end.index) !== '\n') return { state: 'invalid' }
  const body = text.slice(start.index + start[0].length + 1, end.index - 1)
  if (!body.trim()) return { state: 'invalid' }
  let meta
  try { meta = JSON.parse(start[1]) } catch (_badJson) { return { state: 'invalid' } }
  if (!validMeta(meta)) return { state: 'invalid' }
  if (digest(body) !== meta.sha256) return { state: 'invalid' }
  return {
    state: 'managed',
    body,
    meta,
    start: start.index,
    end: end.index + end[0].length,
  }
}

function validateMeta(meta) {
  if (!validMeta(meta)) throw new Error('invalid automatic handoff metadata')
  return meta
}

/** Render exactly one block (no surrounding newlines). */
export function renderAutoBlock(body, meta) {
  const checked = validateMeta(meta)
  const text = String(body || '')
  if (!text.trim()) throw new Error('automatic handoff body is empty')
  if (Buffer.byteLength(text, 'utf8') > MAX_AUTO_BODY_BYTES) throw new Error('automatic handoff body is too large')
  if (text.includes(MARKER_HINT)) throw new Error('automatic handoff body contains a managed-block marker')
  return markerLine(checked) + '\n' + text + '\n' + AUTO_END
}

/** Replace only the verified block; preserve every byte on both sides. */
export function replaceAutoBlock(content, block, body, meta) {
  const text = String(content || '')
  if (!block || block.state !== 'managed') throw new Error('no verified automatic handoff block to replace')
  return text.slice(0, block.start) + renderAutoBlock(body, meta) + text.slice(block.end)
}

/**
 * Retire one recognizable old marker pair while preserving its Markdown text
 * as manual content. Used only when a block is no longer verifiably ours (for
 * example, the reader edited it) before appending the next automatic block.
 * Ambiguous or dangling marker text is never guessed at: leave it all alone
 * and let the caller report the failure, so prose examples or a damaged merge
 * cannot be silently stripped.
 */
export function retireAutoMarkers(content) {
  const text = String(content || '')
  const starts = [...text.matchAll(/^<!-- aurafolio-handoff:auto:begin ([^\n]+) -->$/gm)]
  const ends = [...text.matchAll(/^<!-- aurafolio-handoff:auto:end -->$/gm)]
  if (starts.length === 0 && ends.length === 0) return text
  if (starts.length !== 1 || ends.length !== 1 || ends[0].index <= starts[0].index) {
    throw new Error('自动交接标记不完整或有歧义（automatic handoff markers are ambiguous or incomplete）；HANDOFF.md 未改动。请先修复或删除这些自动标记行。')
  }
  const beginLine = text.slice(starts[0].index, starts[0].index + starts[0][0].length)
  const endLine = text.slice(ends[0].index, ends[0].index + ends[0][0].length)
  return text.split('\n').filter((line) => line !== beginLine && line !== endLine).join('\n')
}

/** Append a fresh block without changing any pre-existing non-marker text. */
export function appendAutoBlock(content, body, meta) {
  const base = retireAutoMarkers(content)
  let separator = ''
  if (base !== '') {
    if (base.endsWith('\n\n')) separator = ''
    else if (base.endsWith('\n')) separator = '\n'
    else separator = '\n\n'
  }
  return base + separator + renderAutoBlock(body, meta) + '\n'
}

/**
 * Use a verified block when possible; otherwise preserve the old prose and
 * append a new managed block. This is the only mutation function the automatic
 * writer uses.
 */
export function applyAutoBlock(content, body, meta) {
  const block = inspectAutoBlock(content)
  const result = block.state === 'managed'
    ? replaceAutoBlock(content, block, body, meta)
    : appendAutoBlock(content, body, meta)
  const check = inspectAutoBlock(result)
  if (check.state !== 'managed' || check.body !== String(body || '')) {
    throw new Error('自动交接区块写入后无法验证；HANDOFF.md 未改动。')
  }
  return result
}

/** Public, content-free description used by the review UI. */
export function describeAutoBlock(content) {
  const block = inspectAutoBlock(content)
  if (block.state === 'managed') {
    return {
      state: 'managed',
      updatedAt: typeof block.meta.at === 'string' ? block.meta.at : null,
      turn: Number.isInteger(block.meta.turn) ? block.meta.turn : null,
      sessionId: typeof block.meta.session === 'string' ? block.meta.session : null,
    }
  }
  return { state: String(content || '').trim() ? 'manual' : 'empty', editedAuto: block.state === 'invalid' }
}

export function autoBlockMeta({ body, sessionId, turn, seq, at = new Date().toISOString() }) {
  const meta = {
    v: 1,
    sha256: digest(body),
    session: String(sessionId || ''),
    turn: Number.isInteger(turn) ? turn : 0,
    seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
    at: typeof at === 'string' ? at : new Date(at).toISOString(),
  }
  return { ...meta, metaSha256: metaDigest(meta) }
}
