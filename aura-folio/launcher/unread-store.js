/**
 * One unread set for every client of this machine.
 *
 * The set used to live in each browser's localStorage, so the desk and the phone
 * each told their own story: a turn that finished while the phone was open was
 * invisible on the desk, and an acknowledgement on the desk never reached the
 * phone. The launcher owns it because it is the only process both surfaces can
 * reach — the desktop window through the file bridge, the phone through the LAN
 * proxy — and because the Host exposes no client-visible key/value store.
 *
 * The file is written atomically (write-then-rename): a crash mid-write must not
 * leave a truncated set, because the set is the only record of "what I have not
 * looked at yet".
 */
const fs = require('fs')
const path = require('path')

// A set larger than this is not a to-do list any more; it is a leak.
const MAX_IDS = 500

/** Session ids, trimmed, de-duplicated, ordered, capped. Anything else is ignored. */
function normalizeIds(value) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(value) ? value : []) {
    // Session ids are strings. A number or an object in the file is corruption,
    // not an id, and coercing it would put junk in the green-dot set forever.
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (id === '' || id.length > 128 || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_IDS) break
  }
  return out
}

/**
 * @param {string} file absolute path of the JSON store
 */
function createUnreadStore(file) {
  /** @returns {{unread: string[], updatedAt: number}} */
  function read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      const updatedAt = Number((parsed && parsed.updatedAt) || 0)
      return {
        unread: normalizeIds(parsed && parsed.unread),
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
      }
    } catch (_missingOrBroken) {
      // Absent and corrupt are the same answer: nobody has marked anything yet.
      return { unread: [], updatedAt: 0 }
    }
  }

  function write(unread) {
    const next = { unread: normalizeIds(unread), updatedAt: Date.now() }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(next), 'utf8')
    fs.renameSync(tmp, file)
    return next
  }

  /**
   * One atomic step for both directions: `mark` adds (a result nobody looked at),
   * `ack` removes (someone has now looked). Doing them together keeps "the phone
   * marked this while the desk acked that" from resolving last-writer-wins on a
   * whole stale array.
   */
  function apply({ mark = [], ack = [] } = {}) {
    const current = read()
    const next = new Set(current.unread)
    for (const id of normalizeIds(mark)) next.add(id)
    for (const id of normalizeIds(ack)) next.delete(id)
    return write(Array.from(next))
  }

  return { read, write, apply, file }
}

module.exports = { createUnreadStore, normalizeIds, MAX_IDS }
