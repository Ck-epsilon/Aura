/**
 * AuraFolio rail — Client half.
 *
 * M3 delivers the project-stack view as a **global panel** (`main` keyed slot)
 * with its own sidebar entry (`sidebar.panellist`). Replacing the shipped
 * `sidebar` / `sidebar.workspaces` was rejected: the sidebar owner hands out only
 * {collapsed,width,drawer}, and every inner seat (settings, brand, search, row
 * actions) disappears with the replaced host — reimplementing all of it is a
 * full navigation rewrite. A panel is additive and keeps every shipped seat.
 *
 * Data comes from the standard slot hooks:
 *   useWorkspaces(state => state.items)  → WorkspaceView[] { path, title, sessionIds }
 *   useSessions(state => state.byId)     → session summaries { sessionId, updatedAt, cwd, ... }
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/rail',
  factory(require) {
    const React = require('react')
    let ReactDOM = null
    try {
      ReactDOM = require('react-dom')
    } catch (_noReactDOM) {}
    const h = React.createElement

    const PANEL_ID = 'aurafolio'
    const REMOTE_PANEL_ID = 'auraf-remote'
    // The phone entry is a control, not a navigable main panel. Its dialog sits
    // in the frame-wide overlay so opening it never replaces or unmounts the
    // conversation/project-stack view behind it.
    const remotePopup = {
      open: false,
      listeners: new Set(),
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
      set(open) {
        if (this.open === open) return
        this.open = open
        for (const listener of [...this.listeners]) {
          try {
            listener()
          } catch (_listenerFailed) {}
        }
      },
    }
    const openRemotePopup = () => remotePopup.set(true)
    const closeRemotePopup = () => remotePopup.set(false)
    // Set by apply(): on a narrow viewport the official sidebar is a modal
    // drawer above shell.overlay, so opening this dialog must close that drawer
    // through the public layout action first.
    let closeRemoteDrawer = () => {}
    // Host file reads, captured when the optional Remote namespace activates.
    let openSessionById = null
    // True between a finished turn (flash) and the acknowledgement (clear). Focus only
    // settles the blink; it must not paint an attention dot when nothing happened.
    let attentionPending = false
    // The one live Escape handler of the ask card (body-level, focus-free); replaced on
    // every open and removed when it fires, so hovering never stacks listeners.
    let askKeyHandler = null
    // One separator for every OS: Windows and macOS both accept '/', so building
    // workspace paths with it keeps this file identical on both platforms.
    function joinPath(base, ...parts) {
      const root = String(base || '').replace(/[\\/]+$/, '')
      const tail = parts.map((part) => String(part || '').replace(/^[\\/]+/, '')).join('/')
      return root + '/' + tail
    }
    const MAX_LAYERS = 8
    const FLIP_THROTTLE_MS = 140
    // Archiving is reversible through the official unarchiveSession entry; keep
    // the undo visible long enough to read the title and act, then let it go.
    const ARCHIVE_UNDO_MS = 7000
    const ARCHIVE_UNDONE_MS = 3200
    const TITLE_BLINK_MS = 900
    const BRIDGE_TIMEOUT_MS = 4000
    const SHORT_ID_CHARS = 6
    // The live preference is provided by the mounted plugin below. The OS
    // setting is always consulted at the moment a motion starts, not cached at
    // module load, so changing it while Folio is open takes effect immediately.
    let motionPreferenceAllows = () => true
    function motionEnabled(prefs) {
      try {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
      } catch (_noMedia) {}
      try {
        if (prefs && typeof prefs.get === 'function' && prefs.get().motion === false) return false
      } catch (_noPrefs) {}
      try {
        return motionPreferenceAllows() !== false
      } catch (_noPreference) {
        return true
      }
    }

    // P22: session injection is gone. Purge the old receipt keys once per page
    // load; a stale record must not survive as a second, contradictory memory.
    try {
      const storage = window.localStorage
      for (const key of Object.keys(storage)) {
        if (key.indexOf('auraf.inject.') === 0) storage.removeItem(key)
      }
    } catch (_noStorage) {
      /* browser-local storage unavailable: nothing to purge */
    }

    // Alignment rule, measured on the running app: the conversation panel's own
    // content starts 31px from the cell's left edge (that inset belongs to the
    // main-panel owner), so a panel that adds padding of its own is *off by that
    // padding*. Inherit the cell inset — zero horizontal padding, no max-width
    // centering — and the title lines up with every shipped panel.
// Copied from the shipped pages' own rules (TaskManagerPage.module.css):
//   .pageContent { max-width: 960px; margin: 0 auto; padding: 0 clamp(24px,4vw,48px) 48px }
//   .pageHeading { padding-top: 28px; margin-bottom: 24px }
//   h1            { font-size: 20px; font-weight: 500; line-height: 28px }
// Matching the numbers, not eyeballing them, is what makes two panels line up.
const panelStyle = {
  overflowY: 'auto',
  // A narrow window must never produce a horizontal page scroll; the grid and the
  // header both fold instead (phone access reports showed exactly that failure).
  overflowX: 'hidden',
  overscrollBehavior: 'contain',
  height: '100%',
  boxSizing: 'border-box',
  fontSize: '14px',
  lineHeight: '1.6',
  color: 'var(--dsw-alias-label-primary)',
}

const contentStyle = {
  maxWidth: '960px',
  margin: '0 auto',
  padding: '0 clamp(24px, 4vw, 48px) 48px',
}

const titleStyle = {
  fontSize: '20px',
  fontWeight: 500,
  lineHeight: '28px',
  paddingTop: '28px',
  margin: '0 0 24px',
}

    // No explanatory subtitle: the panel has to show what it is (WYSIWYG), and a
    // sentence teaching the metaphor was doing the design's job with words.

    // Skeuomorphic paper cards: a small block per session, not a full-width row.
    // The "material" comes from four layers stacked on the element itself —
    // warm paper gradient, inked border, a bright top edge (light catching the
    // cut of the sheet) and a two-step drop shadow (the sheet + the stack under
    // it). Nothing here is a flat fill.
    // Bumped together with the settings panel's build number; shown in the panel
    // subtitle so "which build is this window running" needs no clicking.
    const RAIL_BUILD = 298

    // ── The launcher page, and only it, owns the bridge ─────────────────────────
    // The launcher sets this flag before the app's own scripts run. It is the one
    // fact that separates the desktop page (whose shell drains `window.__aurafBridge`)
    // from the phone/LAN page: both load this same bundle, and this bundle installs
    // the bridge object itself. "Bridge exists" therefore cannot mean "desktop" —
    // the phone would enqueue into a queue nobody drains and its unread sync
    // would silently time out.
    function isDesktopPage() {
      try {
        if (typeof window === 'undefined') return false
    if (window.__AURAFOLIO_DESKTOP__ === true) return true
    // The launcher marker can arrive after apply() runs; Electron's own user agent is
    // the timing-independent proof that this is the desktop window, not a phone page.
    return typeof navigator !== 'undefined' && /Electron/i.test(String(navigator.userAgent || ''))
      } catch (_noWindow) {
        return false
      }
    }

    /** The launcher bridge, or undefined on a page the launcher does not own. */
    function desktopBridge() {
      if (!isDesktopPage()) return undefined
      try {
        const bridge = window.__aurafBridge
        return bridge && typeof bridge.enqueue === 'function' ? bridge : undefined
      } catch (_noWindow) {
        return undefined
      }
    }

    // Slot-provided callbacks can silently go missing (the panel still renders, the
    // menu item does nothing). Keep the live ones here as the fallback.
    const runtime = { startSession: null }
    const CARD_W = 176
    const CARD_H = 104

    // Physical cues, in the order the eye reads them:
    //   1. the face is lit from above (a single soft gradient),
    //   2. the top edge catches light,
    //   3. the sheet has thickness (one solid bottom edge),
    //   4. it casts a shadow on the tray, and the pages behind it show as a slab.
    // Their colours live in `cardBase` / the palette, not here.


    // The group is a drawer, made of a modern material: a matte panel with a soft
    // inner shadow at the back, a hairline outline and one long ambient shadow. The
    // earlier wooden tray read as period furniture, which is not what "physical"
    // has to mean.
    /** True when the panel is phone-sized; drives every fold below. */
    function useNarrow(maxWidth) {
      const query = '(max-width: ' + (maxWidth || 720) + 'px)'
      const [narrow, setNarrow] = React.useState(() => {
        try {
          return window.matchMedia(query).matches
        } catch (_noWindow) {
          return false
        }
      })
      React.useEffect(() => {
        try {
          const media = window.matchMedia(query)
          const onChange = (event) => setNarrow(event.matches)
          media.addEventListener('change', onChange)
          return () => media.removeEventListener('change', onChange)
        } catch (_noWindow) {
          return () => {}
        }
      }, [query])
      return narrow
    }

    const groupStyle = {
      // A slot is as wide as the slab it holds, not as wide as the panel: a
      // full-width tray around one 176px card read as a huge empty box.
      width: '208px',
      flex: '0 0 auto',
      margin: '0',
      // Anchor for the per-slot management menu.
      position: 'relative',
      border: '1px solid var(--auraf-drawer-edge, rgba(28,26,22,0.10))',
      backgroundColor: 'var(--auraf-drawer, var(--dsw-alias-bg-layer-1))',
      backgroundImage:
        'linear-gradient(180deg, rgba(0,0,0,0.055) 0%, rgba(0,0,0,0.012) 22%, rgba(255,255,255,0.02) 100%)',
      borderRadius: 'var(--auraf-r-card, 16px)',
      padding: '20px 14px 16px',
      boxShadow: [
        '0 1px 0 rgba(255,255,255,0.35) inset',
        '0 -8px 14px -14px rgba(0,0,0,0.35) inset',
        '0 2px 6px -2px var(--auraf-drawer-shadow, rgba(0,0,0,0.25))',
        '0 22px 34px -30px var(--auraf-drawer-shadow, rgba(0,0,0,0.35))',
      ].join(', '),
    }

    const groupHeadStyle = {
      display: 'flex',
      alignItems: 'baseline',
      gap: '8px',
      cursor: 'pointer',
      userSelect: 'none',
      minWidth: 0,
    }

    // Materials come from the palette (packages/theme), so light and dark are
    // tuned together and switching the theme cannot leave half the panel in the
    // other theme's colours. Fallbacks keep the standalone preview working.
    const PAPER = {
      sheet: 'var(--auraf-paper, var(--dsw-alias-bg-layer-1))',
      sheetEdge: 'var(--auraf-paper-edge, #c9c3b6)',
      tab: 'var(--auraf-paper-edge, #c9c3b6)',
      ink: 'var(--auraf-ink, var(--dsw-alias-label-primary))',
      inkSoft: 'var(--auraf-ink-soft, var(--dsw-alias-label-secondary))',
      rule: 'var(--auraf-paper-edge, rgba(120,105,80,0.24))',
      accent: 'var(--auraf-accent, #c0491f)',
      accentSoft: 'var(--auraf-accent-soft, #e08a5e)',
      accentText: 'var(--auraf-accent-text, #a31b20)',
    }

    // Two materials, one component: Apple's white sheet with a soft shadow in light,
    // xAI's flat plate (hairline outline, no shadow, square) in dark. Shape and depth
    // are tokens now, so switching the theme changes the object, not just the hue.
    const cardBase = {
      boxSizing: 'border-box',
      border: '1px solid var(--auraf-paper-edge, rgba(0,0,0,0.10))',
      background: PAPER.sheet,
      backgroundImage: 'none',
      borderRadius: 'var(--auraf-r-card, 14px)',
      padding: '20px 12px 9px',
      color: PAPER.ink,
      fontSize: '12px',
      lineHeight: '17px',
      textAlign: 'left',
      cursor: 'pointer',
      boxShadow: 'var(--auraf-shadow-card, 0 4px 24px rgba(0,0,0,0.08))',
      transition: 'transform 120ms cubic-bezier(0.2, 0, 0, 1), box-shadow 120ms',
    }

    // The host's session summaries are keyed `id` in the session store, while the
    // controller-side summaries say `sessionId`. Reading only one of them made the
    // id `undefined` on every card, so `front.sessionId === latestId` compared
    // `undefined === undefined` — always true — and every drawer looked "the
    // newest". One accessor, used everywhere, so that class of bug cannot recur.
    function sessionIdOf(session, fallbackId) {
      if (!session) return String(fallbackId || '')
      return String(session.sessionId || session.id || fallbackId || '')
    }

    // updatedAt is a number in the controller summaries and an ISO string in some
    // persisted records. Normalize both before sorting or handing the value to the
    // Host formatter; `Date` rejects anything beyond this inclusive range with
    // "Invalid Date", even though the numeric value is finite.
    const MAX_DATE_MS = 8640000000000000
    function timestampMs(value) {
      let parsed
      if (typeof value === 'number') {
        parsed = value
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed === '') return null
        parsed = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed)
      } else {
        return null
      }
      return Number.isFinite(parsed) && Math.abs(parsed) <= MAX_DATE_MS ? parsed : null
    }

    function updatedAtMs(session) {
      const value = timestampMs(session && session.updatedAt)
      return value === null ? 0 : value
    }

    // A session without a title used to fall back to eight characters of its id,
    // which is what made cards read like "e4b61127". The official sidebar shows
    // `session.untitled` / `session.new`; say that instead of leaking an id.
    function titleOf(session) {
      const title = session && typeof session.title === 'string' ? session.title.trim() : ''
      if (title) return title
      if (session && session.blank) return '新会话'
      return '未命名会话'
    }

    // Search the complete title. Width containers ellipsize visually; keeping
    // the full string also lets a match near the end be found and announced.
    function titleMatches(session, normalizedNeedle) {
      return titleOf(session).toLowerCase().includes(normalizedNeedle)
    }

    function fmtTime(value, formatRelative) {
      const timestamp = timestampMs(value)
      if (timestamp === null || typeof formatRelative !== 'function') return ''
      try {
        const formatted = formatRelative(timestamp)
        // The Host owns locale wording. A malformed record must not turn the
        // whole row into "Invalid Date" or crash a card during render.
        return typeof formatted === 'string' && !/^\s*invalid date\s*$/i.test(formatted) ? formatted : ''
      } catch (_invalidTimestamp) {
        return ''
      }
    }

    // Hovering a truncated session name carries it to the far edge at a steady
    // pace and leaves it there until the pointer leaves. Names that already fit
    // never move. The animation itself lives in the rail stylesheet below, so
    // reduced-motion and AuraFolio's own motion preference can replace travel
    // with an instant reveal.
    const MARQUEE_MIN_REVEAL_PX = 8
    const MARQUEE_PX_PER_MS = 0.03
    function marqueeTravel(text) {
      if (text.dataset.aurafMarquee === 'active') return
      const range = text.scrollWidth - text.clientWidth
      if (!(range > MARQUEE_MIN_REVEAL_PX)) return
      text.style.setProperty('--auraf-marquee-range', `${range}px`)
      text.style.setProperty('--auraf-marquee-duration', `${Math.round(range / MARQUEE_PX_PER_MS)}ms`)
      text.dataset.aurafMarquee = 'active'
    }
    function marqueeRest(text) {
      delete text.dataset.aurafMarquee
      text.style.removeProperty('--auraf-marquee-range')
      text.style.removeProperty('--auraf-marquee-duration')
    }
    function marqueePointerEnter(event) {
      if (event.pointerType === 'touch') return
      marqueeTravel(event.currentTarget)
    }
    function marqueePointerLeave(event) {
      marqueeRest(event.currentTarget)
    }
    function HoverMarqueeText(props) {
      const { children, className, ...rest } = props
      return h(
        'span',
        {
          className: 'auraf-marquee' + (className ? ' ' + className : ''),
          ...rest,
          onPointerEnter: marqueePointerEnter,
          onPointerLeave: marqueePointerLeave,
        },
        h('span', { className: 'auraf-marquee-travel' }, children),
      )
    }
    // The card title rests as a two-line clamp. Only a title the clamp actually
    // cuts off switches to one line and travels; a name that fits in two lines
    // stays still even if it would not fit on one line.
    function cardMarqueeTravel(text) {
      if (text.dataset.aurafMarquee === 'active' || text.dataset.aurafMarquee === 'measure') return
      const inner = text.firstElementChild
      if (!inner || inner.scrollHeight <= text.clientHeight + 1) return
      text.dataset.aurafMarquee = 'measure'
      const range = text.scrollWidth - text.clientWidth
      if (!(range > MARQUEE_MIN_REVEAL_PX)) {
        delete text.dataset.aurafMarquee
        return
      }
      text.style.setProperty('--auraf-marquee-range', `${range}px`)
      text.style.setProperty('--auraf-marquee-duration', `${Math.round(range / MARQUEE_PX_PER_MS)}ms`)
      text.dataset.aurafMarquee = 'active'
    }
    function cardMarqueePointerEnter(event) {
      if (event.pointerType === 'touch') return
      cardMarqueeTravel(event.currentTarget)
    }
    function HoverMarqueeCardTitle(props) {
      const { children, className, ...rest } = props
      return h(
        'span',
        {
          className: 'auraf-card-marquee' + (className ? ' ' + className : ''),
          ...rest,
          onPointerEnter: cardMarqueePointerEnter,
          onPointerLeave: marqueePointerLeave,
        },
        h('span', { className: 'auraf-marquee-travel' }, children),
      )
    }

    // One row of the stack's cross-project title search. The project label is
    // deliberately single-line: a long workspace name must not paint across the
    // session title. Full label/title remain in tooltips and the accessible name.
    function GlobalSearchResultRow(props) {
      const label = String(props.label || '')
      const title = String(props.title || '')
      return h(
        'button',
        {
          type: 'button',
          onClick: props.onOpen,
          style: {
            display: 'flex',
            alignItems: 'baseline',
            gap: '12px',
            padding: '6px 4px',
            background: 'transparent',
            border: 'none',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: '13px',
            textAlign: 'left',
            cursor: 'pointer',
          },
        },
        h(
          'span',
          {
            title: label,
            style: {
              flex: '0 0 150px',
              width: '150px',
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: '12px',
            },
          },
          label,
        ),
        h(
          HoverMarqueeText,
          {
            title,
            style: { flex: '1 1 auto', minWidth: 0 },
          },
          title,
        ),
        h(
          'span',
          { style: { flex: '0 0 auto', color: 'var(--dsw-alias-label-secondary)', fontSize: '11px' } },
          props.time || '',
        ),
      )
    }

    /**
     * File access bridge to the desktop shell.
     *
     * The Client has no filesystem, and `ctx.remote.workspaceFiles.read` never settles
     * from a plugin context (probed: function present, promise pending forever). The
     * launcher already owns this machine's files and polls the page every 300ms, so the
     * page enqueues an operation and the launcher drains it — no Host restart needed.
     */
    const bridge = {
      seq: 0,
      pending: new Map(),
      enqueue(op, timeoutMs, signal) {
        return new Promise((resolve, reject) => {
          const id = 'b' + (bridge.seq += 1)
          if (signal && signal.aborted) {
            reject(new Error('bridge aborted'))
            return
          }
          let timer
          const cancelQueued = (reason) => {
            const index = bridge.queue.findIndex(entry => entry.id === id)
            if (index === -1) return
            bridge.queue.splice(index, 1)
            bridge.pending.delete(id)
            clearTimeout(timer)
            reject(new Error(reason))
          }
          const onAbort = () => cancelQueued('bridge aborted')
          bridge.pending.set(id, { resolve, reject, at: Date.now() })
          bridge.queue.push({ id, ...op })
          timer = setTimeout(() => {
            if (bridge.pending.has(id)) {
              if (bridge.queue.some(entry => entry.id === id)) {
                cancelQueued('bridge timeout')
              } else {
                bridge.pending.delete(id)
                reject(new Error('bridge timeout'))
              }
            }
          }, timeoutMs || BRIDGE_TIMEOUT_MS)
          if (signal) signal.addEventListener('abort', onAbort, { once: true })
        })
      },
      queue: [],
      take() {
        if (bridge.queue.length === 0) return []
        const out = bridge.queue
        bridge.queue = []
        return out
      },
      settle(id, ok, data) {
        const entry = bridge.pending.get(id)
        if (!entry) return
        bridge.pending.delete(id)
        if (ok) entry.resolve(data)
        else entry.reject(new Error(String(data || 'bridge error')))
      },
    }




    /**
     * Window attention: when a turn stops, the taskbar button must say so even if the
     * window is behind everything else. The page cannot touch the taskbar, so it asks
     * the desktop shell over the same file bridge queue (op 'flash' / 'clear').
     */
    function notifyAttention(op, count) {
      // A red dot while the window already has focus is noise: the user is looking at
      // the very turn that finished. Only ask for attention when we do not have it.
      try {
        if (op === 'flash' && document.hasFocus() === true) return
      } catch (_focusUnknown) {}
      try {
        bridge.enqueue({ op, count }).catch(() => {})
      } catch (_queueFailed) {}
      try {
        if (op === 'flash') {
          attentionPending = true
          if (window.__aurafTitleTimer) clearInterval(window.__aurafTitleTimer)
          let on = true
          window.__aurafTitleTimer = setInterval(() => {
            on = !on
            const base = String(document.title || '').replace(/^● /, '')
            document.title = on ? '● ' + base : base
          }, TITLE_BLINK_MS)
        } else if (op === 'clear') {
          attentionPending = false
          if (window.__aurafTitleTimer) clearInterval(window.__aurafTitleTimer)
          window.__aurafTitleTimer = null
          document.title = String(document.title || '').replace(/^● /, '')
        }
      } catch (_titleFailed) {}
    }

    /**
     * Focus arrived: stop the blink but keep the lit state. Clearing here made the
     * attention vanish on the same frame the window came forward, so the icon ended
     * dark; the dot now stays lit until a session is actually opened.
     */
    function settleAttention() {
      if (!attentionPending) return
      try {
        if (window.__aurafTitleTimer) {
          clearInterval(window.__aurafTitleTimer)
          window.__aurafTitleTimer = null
        }
        const base = String(document.title || '').replace(/^● /, '')
        document.title = '● ' + base
      } catch (_settleFailed) {}
    }

    // ── Unseen results ────────────────────────────────────────────────────────────
    // Green means: the session went running → completed while you were not looking at
    // it, and you have not opened it since. A clock window would be a guess; the
    // main view is the fact — the same `retainedBy.mainView` field DSH's own sidebar
    // uses, so every way of opening a Session acknowledges it.
    const UNSEEN_KEY = 'auraf.unread.v2'
    // v1 (`auraf.unseen`) could only be cleared by four click handlers, so every
    // Session whose turn ended while the window was open stayed green for good —
    // 119 records on this machine. It is known-bad data: drop it once, never read it.
    const LEGACY_UNSEEN_KEY = 'auraf.unseen'
    try {
      const storage = window.localStorage
      storage.removeItem(LEGACY_UNSEEN_KEY)
      for (const key of Object.keys(storage)) {
        if (key.indexOf('auraf.seen.') === 0) storage.removeItem(key)
      }
    } catch (_noStorage) {
      /* no storage: the mark simply does not survive a reload */
    }

    // ── Live elapsed ─────────────────────────────────────────────────────────────
    // A running Turn is the one thing on screen that is genuinely moving, so it gets
    // a number that moves. "运行中" is a word you read once; a clock is a thing you
    // can feel.
    //
    // The Host exposes no Turn start, so the only honest number is "how long this
    // client has watched it run". Two rules keep that number from lying:
    //   1. first sighting wins and is persisted — a reload mid-turn no longer
    //      restarts the clock at 0:00 (that is what made two projects tick in
    //      lockstep at the reload moment);
    //   2. a Turn that was ALREADY running when the page loaded was never seen
    //      starting, so it gets no number at all (the word 运行中 instead). 0:00
    //      would be as wrong as any other invented start.
    const RUN_SINCE_KEY = 'auraf.running.v3'
    let runningSince = (() => {
      // v1 stamped whatever was already running on load with "now"; v2 also stamped
      // on a partial snapshot where `running` was not a boolean yet — both produce
      // the same lie (two projects ticking in lockstep from the reload moment), so
      // both are dropped, not migrated.
      try {
        window.localStorage.removeItem('auraf.running.v1')
        window.localStorage.removeItem('auraf.running.v2')
      } catch (_noStorage) {}
      try {
        const raw = window.localStorage.getItem(RUN_SINCE_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        const map = new Map()
        for (const key of Object.keys(parsed || {})) {
          const value = Number(parsed[key])
          // A turn older than a day is not still running; that entry is a leftover.
          if (Number.isFinite(value) && value > 0 && Date.now() - value < 86400000) map.set(String(key), value)
        }
        return map
      } catch (_noStorage) {
        return new Map()
      }
    })()

    function saveRunningSince() {
      try {
        const out = {}
        for (const [id, at] of runningSince) out[id] = at
        window.localStorage.setItem(RUN_SINCE_KEY, JSON.stringify(out))
      } catch (_noStorage) {}
    }


    function clockText(ms) {
      const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
      const seconds = total % 60
      const minutes = Math.floor(total / 60) % 60
      const hours = Math.floor(total / 3600)
      const two = (value) => (value < 10 ? '0' + value : String(value))
      if (hours > 0) return hours + ':' + two(minutes) + ':' + two(seconds)
      return minutes + ':' + two(seconds)
    }

    function runningElapsed(sessionId) {
      const start = runningSince.get(String(sessionId || ''))
      return start === undefined ? 0 : Math.max(0, Date.now() - start)
    }

    /** True only when this client watched the Turn start; otherwise there is no number. */
    function runningClocked(sessionId) {
      return runningSince.has(String(sessionId || ''))
    }

    /**
     * Which sessions can have just stopped, as data. Only a boolean `false` counts:
     * a snapshot where `running` is missing (the row arrives in pieces) used to read
     * as "everything finished", which is how a session that never stopped got a
     * green dot and a clock from 0:00. Callers still verify 2s later — this only
     * decides who is worth checking.
     */
    function stopsToCheck(previousRunning, byId) {
      const out = []
      for (const id of previousRunning || []) {
        const session = byId ? byId[id] : undefined
        if (!session) continue
        if (session.running !== false) continue
        out.push(id)
      }
      return out
    }

    /**
     * One pass over a session snapshot, as data: the clock registry this snapshot
     * justifies, plus the history the next pass needs. Pure, so the shapes that
     * broke it twice — a row where `running` is not a boolean, a stop that is only
     * a gap between snapshots — are testable without a browser.
     *
     * Rules: only a boolean is evidence; a state must hold for `settledMs`; a start
     * is stamped at the last snapshot that saw the Turn idle (short by at most one
     * poll interval, never invented); a Turn already running when first seen keeps
     * no number at all.
     */
    function evolveClock(previousSeen, byId, startedAt, registry, settledMs) {
      const seen = new Map()
      const next = new Map(registry || [])
      let changed = false
      for (const [rawId, session] of Object.entries(byId || {})) {
        const id = String((session && (session.sessionId || session.id)) || rawId)
        const flag =
          session && session.running === true ? true : session && session.running === false ? false : null
        if (flag === null) {
          if (previousSeen.has(id)) seen.set(id, previousSeen.get(id))
          continue
        }
        const before = previousSeen.get(id)
        const settledBefore = Boolean(before) && before.running !== flag && startedAt - before.first >= settledMs
        if (flag === false && next.has(id) && settledBefore) {
          next.delete(id)
          changed = true
        }
        if (flag === true && !next.has(id) && before && before.running === false && settledBefore) {
          next.set(id, before.last)
          changed = true
        }
        seen.set(id, {
          running: flag,
          first: before && before.running === flag ? before.first : startedAt,
          last: startedAt,
        })
      }
      return { seen, registry: next, changed }
    }

    /** Re-render once a second while something is running; silent otherwise. */
    function useSecondTick(active) {
      const [, bump] = React.useState(0)
      React.useEffect(() => {
        if (!active) return undefined
        const timer = setInterval(() => bump((value) => value + 1), 1000)
        return () => clearInterval(timer)
      }, [active])
    }

    // ── Subagent peek ────────────────────────────────────────────────────────────
    // DSH 0.2.2 already ships the peek itself: a `subagentchat` tab in the right
    // sidebar, addressed by a `dsh-resource://` URL. Clicking a subagent in the
    // shipped catalog navigates the whole page instead; opening the same child in
    // the sidebar keeps the desk where it is. The address format is copied from
    // `@deepseek-ai/dsh-client-ui-subagent` (docs/PEEK-DESIGN.md records why).
    let sidebarRightService = null

    function subagentChatAddress(childId, parentId, mode) {
      const query = new URLSearchParams({ parent: String(parentId || ''), mode: String(mode || 'one-shot') })
      return 'dsh-resource://subagentchat/session/' + encodeURIComponent(String(childId || '')) + '?' + query.toString()
    }

    /** Open one child in the right sidebar. False means "no sidebar here": caller falls back. */
    function openSubagentAside(child, parentId) {
      const service = sidebarRightService
      if (!service || typeof service.openResource !== 'function') return false
      if (!child || !child.id) return false
      try {
        service.openResource(subagentChatAddress(child.id, parentId, child.mode), {
          kind: 'subagentchat',
          preferNewPane: true,
        })
        return true
      } catch (_asideFailed) {
        return false
      }
    }

    /** True when this Session is the one the main view is showing. */
    function isMainView(session) {
      const retained = session && session.retainedBy
      if (!retained || typeof retained !== 'object') return false
      return Number(retained.mainView) > 0
    }

    function pageHidden() {
      try {
        return typeof document !== 'undefined' && document.visibilityState === 'hidden'
      } catch (_noDocument) {
        return false
      }
    }

    /**
     * The Host's list of running work from a `workspace/session-active` refusal,
     * or null for any other archive failure. Client bundles do not share error
     * class identity, so the check goes by the public error name and RPC code —
     * the same classification the shipped workspace UI uses.
     */
    function archiveRefusalActivity(error) {
      try {
        if (!error || error.name !== 'WorkspaceArchiveError') return null
        const rpc = error.rpcError
        if (!rpc || rpc.code !== 'workspace/session-active') return null
        const activity = rpc.details && rpc.details.activity
        return Array.isArray(activity) ? activity : []
      } catch (_noRpcError) {
        return null
      }
    }

    const ARCHIVE_ACTIVITY_LABELS = {
      turn: '会话正在运行',
      job: '后台任务',
      subagent: '子智能体',
      schedule: '定时任务',
    }

    /** Human-readable lines for the activity families named by an archive refusal. */
    function describeArchiveActivity(activity) {
      const out = []
      for (const item of Array.isArray(activity) ? activity : []) {
        const kind = String((item && item.kind) || '')
        const label = ARCHIVE_ACTIVITY_LABELS[kind] || kind || '运行中工作'
        const items = Array.isArray(item && item.items) ? item.items : []
        const names = items.map((entry) => String((entry && (entry.label || entry.id)) || '')).filter(Boolean)
        out.push(names.length > 0 ? label + '：' + names.join('、') : label)
      }
      return out
    }

    // One set for every client of this machine.
    //
    // The set used to be browser-local, so the desk and the phone each told their own
    // story. It now lives on the Host machine (launcher `unread.json`): the desktop
    // window writes it through the file bridge, the phone through the LAN proxy's
    // `/__aura/unread` route — one writer, one file, both surfaces read the same fact.
    // Rendering stays synchronous from `unseenCache`; localStorage keeps working as an
    // offline mirror (and as the migration source), so a client that cannot reach the
    // store still shows the last set it knew instead of going blank.
    const UNREAD_ROUTE = '/__aura/unread'
    const UNREAD_MIGRATED = 'auraf.unread.shared'
    const UNREAD_SEEDED = 'auraf.unread.legacy-seeded.v1'
    // Round-12's single shared journal could only be replaced as one value, so
    // two same-origin tabs overwrote each other. Each new intent now has its
    // own key; the old key is read once and converted below.
    const UNREAD_PENDING = 'auraf.unread.pending.v1'
    const UNREAD_INTENT = 'auraf.unread.intent.v1.'
    const UNREAD_LEGACY_INTENT = 'auraf.unread.migrated.v1.'
    const UNREAD_LEGACY_READY = 'auraf.unread.migrated.ready.v1'
    const UNREAD_LOCK = 'auraf.unread.queue.v1'
    const UNREAD_RETRY_MS = 30000
    const UNREAD_TIMEOUT_MS = 4000
    let unseenCache = new Set()
    let unreadMirrorLoaded = false
    unreadMirrorLoaded = reloadLocalUnseen()
    let unreadRecords = []
    let unreadPending = new Map()
    let unreadOrder = 0
    const unreadInstance = Math.random().toString(36).slice(2) + Date.now().toString(36)
    let unreadRetryAt = 0
    let unreadQueue = Promise.resolve(false)
    let unreadMirrorReady = false
    const unreadHasLocks = unreadLocksAvailable()
    if (!unreadHasLocks) {
      // Legacy migration is synchronous only in the per-tab fallback. With
      // Web Locks it runs as this tab's first queued task, so no two updated
      // tabs can read the old journal and then overwrite each other's commit.
      migrateLegacyUnreadPending()
      refreshUnreadRecords()
    }

    function readLocalUnseen() {
      let raw
      try {
        raw = window.localStorage.getItem(UNSEEN_KEY)
      } catch (_noStorage) {
        // An unavailable read is not an empty mirror. Keeping this distinct is
        // what lets initialization retry before an authoritative adoption.
        return null
      }
      if (raw === null) return new Set()
      try {
        const parsed = JSON.parse(raw)
        return new Set(Array.isArray(parsed) ? parsed.map(String) : [])
      } catch (_malformedMirror) {
        return new Set()
      }
    }

    function reloadLocalUnseen() {
      const loaded = readLocalUnseen()
      if (loaded === null) return false
      unseenCache = loaded
      unreadMirrorLoaded = true
      return true
    }

    function writeLocalUnseen(set) {
      // Until the first successful read, the on-disk mirror is unknown. An
      // optimistic write here would destroy legacy marks that have not been
      // sampled yet. Keep local changes in memory/pending until it is loaded.
      if (!unreadMirrorLoaded) return
      try {
        window.localStorage.setItem(UNSEEN_KEY, JSON.stringify(Array.from(set)))
      } catch (_noStorage) {}
    }

    function olderUnreadRecord(first, second) {
      if (first.order !== second.order) return first.order - second.order
      return first.key < second.key ? -1 : first.key > second.key ? 1 : 0
    }

    function rebuildUnreadPending() {
      unreadRecords.sort(olderUnreadRecord)
      const pending = new Map()
      for (const record of unreadRecords) pending.set(record.id, record.wanted)
      unreadPending = pending
    }

    function readStoredUnreadRecords() {
      const records = []
      try {
        const storage = window.localStorage
        const legacyReady = storage.getItem(UNREAD_LEGACY_READY) === '1'
        const keys = []
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index)
          if (typeof key === 'string' && (key.startsWith(UNREAD_INTENT) || legacyReady && key.startsWith(UNREAD_LEGACY_INTENT))) keys.push(key)
        }
        for (const key of keys) {
          let raw
          try {
            raw = storage.getItem(key)
          } catch (_unreadable) {
            return null
          }
          if (raw === null) continue
          try {
            const record = JSON.parse(raw)
            if (
              record &&
              typeof record.id === 'string' &&
              record.id !== '' &&
              typeof record.wanted === 'boolean' &&
              Number.isSafeInteger(record.order) &&
              record.order > 0
            ) {
              records.push({ key, id: record.id, wanted: record.wanted, order: record.order, persisted: true })
            }
          } catch (_badRecord) {}
        }
      } catch (_noStorage) {
        // An unreadable journal is different from an empty one. Keep the
        // intents this tab already holds so an availability blip cannot drop a
        // still-owed write from memory.
        return null
      }
      return records
    }

    // Read back what other tabs committed to the shared journal. Records that
    // could not be persisted stay in this tab's memory so they still retry.
    function refreshUnreadRecords() {
      const merged = new Map()
      const stored = readStoredUnreadRecords()
      if (stored !== null) {
        for (const record of stored) merged.set(record.key, record)
        for (const record of unreadRecords) {
          if (!record.persisted) {
            try {
              window.localStorage.setItem(record.key, JSON.stringify({ id: record.id, wanted: record.wanted, order: record.order }))
              record.persisted = true
              merged.set(record.key, record)
            } catch (_noStorage) {
              if (!merged.has(record.key)) merged.set(record.key, record)
            }
          } else if (merged.has(record.key)) {
            // The scan already read this persisted record. Reuse the memory
            // object (same immutable value); otherwise storage is authoritative
            // and a record observed as deleted by another tab stays deleted.
            merged.set(record.key, record)
          }
        }
        unreadRecords = Array.from(merged.values())
      } else if (unreadRecords.length > 0) {
        for (const record of unreadRecords) merged.set(record.key, record)
      }
      for (const record of unreadRecords) if (record.order > unreadOrder) unreadOrder = record.order
      rebuildUnreadPending()
    }

    function nextUnreadOrder() {
      // Millisecond time gives tabs a common order; the counter distinguishes
      // several intents in one millisecond and never moves backwards on reload.
      unreadOrder = Math.max(unreadOrder + 1, Date.now() * 1024)
      return unreadOrder
    }

    function addUnreadIntent(id, wanted) {
      const order = nextUnreadOrder()
      const key = UNREAD_INTENT + order.toString(36) + '.' + unreadInstance
      const record = { key, id, wanted, order, persisted: false }
      try {
        window.localStorage.setItem(key, JSON.stringify({ id, wanted, order }))
        record.persisted = true
      } catch (_noStorage) {}
      unreadRecords.push(record)
      rebuildUnreadPending()
      return record
    }

    // Stage the round-12 whole-map journal as deterministic, low-order records.
    // The READY key is the commit marker: readers ignore staging keys without
    // it, and a write failure leaves the old journal intact for a later retry.
    // Order numbers are fixed (not wall-clock based), so a repeated migration
    // can never outrank newer intents written after the first attempt.
    function migrateLegacyUnreadPending() {
      try {
        const storage = window.localStorage
        if (storage.getItem(UNREAD_LEGACY_READY) === '1') {
          // READY makes any surviving old key a harmless backup, never input.
          try { storage.removeItem(UNREAD_PENDING) } catch (_noStorage) {}
          return
        }
        const raw = storage.getItem(UNREAD_PENDING)
        if (raw === null) return
        let parsed
        try { parsed = JSON.parse(raw) } catch (_badLegacy) { return }
        const desired = new Map()
        const collect = (list, wanted) => {
          for (const id of Array.isArray(list) ? list : []) {
            if (typeof id === 'string' && id !== '') desired.set(id, wanted)
          }
        }
        // Match round-12's mark-then-ack precedence while retaining the first
        // insertion position of each id in the derived pending view.
        if (parsed && typeof parsed === 'object') {
          collect(parsed.mark, true)
          collect(parsed.ack, false)
        }
        let order = 0
        for (const [id, wanted] of desired) {
          order += 1
          const key = UNREAD_LEGACY_INTENT + order.toString(36) + '.v1'
          try {
            storage.setItem(key, JSON.stringify({ id, wanted, order }))
          } catch (_writeFailed) {
            // No READY marker: none of these uncommitted staged records are
            // visible to this or any other tab. Re-enter migration on refresh.
            return
          }
        }
        try {
          storage.setItem(UNREAD_LEGACY_READY, '1')
        } catch (_commitFailed) {
          return
        }
        try { storage.removeItem(UNREAD_PENDING) } catch (_noStorage) {}
      } catch (_noStorage) {
        return
      }
    }

    function removeConfirmedUnreadRecords(sentRecords) {
      const removedKeys = new Set()
      // sentRecords is in ascending order. Stop at the first failure rather
      // than deleting a newer conflicting record after an older one survived.
      for (const record of sentRecords) {
        if (record.persisted) {
          try {
            window.localStorage.removeItem(record.key)
          } catch (_noStorage) {
            break
          }
        }
        removedKeys.add(record.key)
      }
      unreadRecords = unreadRecords.filter((record) => !removedKeys.has(record.key))
      // Pick up intents written by other tabs while this request was in flight.
      refreshUnreadRecords()
      // A non-standard storage shim may silently ignore removeItem. Check the
      // journal rather than letting drain loop resend that record forever.
      if (sentRecords.some((record) => unreadRecords.some((left) => left.key === record.key))) {
        throw new Error('unread journal cleanup failed')
      }
    }

    function overlayUnreadPending(set) {
      for (const [id, wanted] of unreadPending) {
        if (wanted) set.add(id)
        else set.delete(id)
      }
      return set
    }

    // Another tab's optimistic change may have missed this tab's mirror write.
    // Reapply all observed intents when this tab adds one, without waiting for
    // the next poll; pending marks stay visible until a canonical response says
    // otherwise or a newer intent supersedes them.
    function reconcileUnreadWithPending() {
      refreshUnreadRecords()
      const next = overlayUnreadPending(new Set(unseenCache))
      let changed = next.size !== unseenCache.size
      if (!changed) for (const id of next) if (!unseenCache.has(id)) { changed = true; break }
      if (!changed) return false
      unseenCache = next
      writeLocalUnseen(unseenCache)
      notifyAttentionChanged()
      return true
    }

    function readUnreadFlag(key) {
      try {
        return window.localStorage.getItem(key)
      } catch (_noStorage) {
        // A failed read is not evidence that seeding never happened. Leave the
        // snapshot untouched and retry after storage becomes readable again.
        return undefined
      }
    }

    function markUnreadMigrated() {
      try {
        window.localStorage.setItem(UNREAD_MIGRATED, '1')
      } catch (_noStorage) {}
    }

    function markUnreadSeeded() {
      try {
        window.localStorage.setItem(UNREAD_SEEDED, '1')
      } catch (_noStorage) {}
    }

    function initializeUnreadMirror(notify) {
      if (!unreadMirrorLoaded) {
        if (!reloadLocalUnseen()) return false
        // Marks made while the mirror was unreadable exist only in memory.
        // Merge their durable intents over the newly loaded snapshot before
        // this tab is allowed to publish or overwrite the mirror.
        unseenCache = overlayUnreadPending(new Set(unseenCache))
        writeLocalUnseen(unseenCache)
        if (notify) notifyAttentionChanged()
      }
      const migratedFlag = readUnreadFlag(UNREAD_MIGRATED)
      const seededFlag = readUnreadFlag(UNREAD_SEEDED)
      if (migratedFlag === undefined || seededFlag === undefined) return false
      // Copy the old browser-local set into the pending journal once. This flag
      // records the copy, not a successful upload: if another intent is still
      // pending, a reload must not resample the live mirror (which by then also
      // contains confirmed shared ids) and resurrect marks acknowledged elsewhere.
      if (migratedFlag !== '1' && seededFlag !== '1') {
        let seeded = false
        let copied = true
        for (const id of unseenCache) {
          if (!unreadPending.has(id)) {
            if (!addUnreadIntent(id, true).persisted) copied = false
            seeded = true
          }
        }
        if (!seeded || copied) markUnreadSeeded()
      }
      // Another tab may have optimistically changed an id after this tab last
      // wrote the mirror. The durable pending intents still win on reload.
      const initiallyVisible = overlayUnreadPending(new Set(unseenCache))
      let initialMirrorChanged = initiallyVisible.size !== unseenCache.size
      if (!initialMirrorChanged) {
        for (const id of initiallyVisible) if (!unseenCache.has(id)) { initialMirrorChanged = true; break }
      }
      if (initialMirrorChanged) {
        unseenCache = initiallyVisible
        writeLocalUnseen(unseenCache)
        if (notify) notifyAttentionChanged()
      }
      return true
    }
    if (!unreadHasLocks) unreadMirrorReady = initializeUnreadMirror(false)
    else {
      // Seeding must see migrated acknowledgements before it decides which
      // browser-local marks are absent from pending. Keep it in the locked task.
      enqueueUnread(() => {
        migrateLegacyUnreadPending()
        refreshUnreadRecords()
        if (!unreadMirrorReady && initializeUnreadMirror(true)) unreadMirrorReady = true
        return false
      })
    }

    function unseenSet() {
      return new Set(unseenCache)
    }

    /** The desktop has the launcher bridge; the phone only has the proxy route. */
    function unreadTransport(body) {
      const bridge = desktopBridge()
      if (bridge && typeof bridge.enqueue === 'function') {
        return body === undefined
          ? bridge.enqueue({ op: 'unread-read' }, 4000)
          : bridge.enqueue({ op: 'unread-apply', mark: body.mark || [], ack: body.ack || [] }, 4000)
      }
      const init =
        body === undefined
          ? { credentials: 'same-origin' }
          : {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
      // A serialized queue is only as live as its slowest request. Bound both
      // the headers and the body (res.json is still tied to this signal), and
      // race the timeout too so a runtime that ignores abort cannot wedge it.
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      let timer
      const timedOut = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            if (controller) controller.abort()
          } catch (_noAbort) {}
          reject(new Error('unread timeout'))
        }, UNREAD_TIMEOUT_MS)
      })
      const request = Promise.resolve()
        .then(() => fetch(UNREAD_ROUTE, controller ? Object.assign({}, init, { signal: controller.signal }) : init))
        .then((res) => {
          if (!res.ok) throw new Error('unread ' + res.status)
          return res.json()
        })
      return Promise.race([request, timedOut]).then(
        (value) => {
          clearTimeout(timer)
          return value
        },
        (error) => {
          clearTimeout(timer)
          throw error
        },
      )
    }

    function unreadPayloadSet(payload) {
      const list = payload && Array.isArray(payload.unread) ? payload.unread : null
      return list ? new Set(list.map(String)) : null
    }

    /**
     * Adopt the store's confirmed set while keeping newer, unsent intents on
     * top. Without this overlay a slow POST response could erase a click that
     * happened after its snapshot was taken.
     */
    function adoptUnread(payload) {
      const next = unreadPayloadSet(payload)
      if (!next) return false
      refreshUnreadRecords()
      overlayUnreadPending(next)
      let changed = next.size !== unseenCache.size
      if (!changed) for (const id of next) if (!unseenCache.has(id)) { changed = true; break }
      unseenCache = next
      writeLocalUnseen(next)
      if (changed) notifyAttentionChanged()
      return changed
    }

    // Web Locks extends the same ordering across same-origin tabs: a tab waits
    // for an older request to settle before snapshotting its newer intent.
    // Environments without Web Locks keep the original per-tab ordering only.
    function unreadLockManager() {
      let locks = null
      try {
        if (typeof navigator !== 'undefined') locks = navigator.locks
      } catch (_noLocks) {}
      return locks && typeof locks.request === 'function' ? locks : null
    }

    function unreadLocksAvailable() {
      return Boolean(unreadLockManager())
    }

    function withUnreadLock(task) {
      const locks = unreadLockManager()
      if (!locks) return task()
      let entered = false
      let request
      try {
        request = locks.request(UNREAD_LOCK, () => {
          entered = true
          return task()
        })
      } catch (_lockUnavailable) {
        return task()
      }
      return Promise.resolve(request).catch((error) => {
        // An unusable lock manager falls back exactly like an absent one. Do
        // not rerun a task whose callback already started (it may have sent).
        if (!entered) return task()
        throw error
      })
    }

    // All unread reads and writes share one promise chain in this tab too.
    function enqueueUnread(task) {
      const run = unreadQueue.then(() => {
        if (Date.now() < unreadRetryAt) return false
        return withUnreadLock(task)
      }).catch(() => {
        // A missing store (older launcher, proxy down) must not turn every
        // click into a 4s timeout. Intents stay in the pending journal and the
        // next retry time is shared by reads and writes.
        unreadRetryAt = Date.now() + UNREAD_RETRY_MS
        return false
      })
      unreadQueue = run.catch(() => false)
      return run
    }

    function readUnreadShared() {
      return unreadTransport().then((payload) => {
        if (!unreadPayloadSet(payload)) throw new Error('invalid unread snapshot')
        const changed = adoptUnread(payload)
        unreadRetryAt = 0
        if (unreadPending.size === 0) markUnreadMigrated()
        return changed
      })
    }

    function sendUnreadPending() {
      refreshUnreadRecords()
      const sentRecords = unreadRecords.slice()
      const sent = new Map(unreadPending)
      const body = { mark: [], ack: [] }
      for (const [id, wanted] of sent) (wanted ? body.mark : body.ack).push(id)
      return unreadTransport(body).then((payload) => {
        if (!unreadPayloadSet(payload)) throw new Error('invalid unread snapshot')
        // Only acknowledge what this request carried. A newer opposite intent
        // for the same id stays pending, and ids added meanwhile were not sent.
        removeConfirmedUnreadRecords(sentRecords)
        const changed = adoptUnread(payload)
        unreadRetryAt = 0
        if (unreadPending.size === 0) markUnreadMigrated()
        return changed
      })
    }

    async function drainUnreadPending() {
      let changed = false
      while (unreadPending.size > 0) {
        if (await sendUnreadPending()) changed = true
      }
      return changed
    }

    /** Flush recorded intents first; only a clean queue performs a shared read. */
    function pumpUnread(wantRead) {
      return enqueueUnread(() => {
        // With Web Locks this runs inside the same-origin critical section;
        // without it, it is the same per-tab fallback used by all unread work.
        migrateLegacyUnreadPending()
        refreshUnreadRecords()
        if (!unreadMirrorReady) {
          if (!initializeUnreadMirror(true)) return false
          unreadMirrorReady = true
        }
        // Do not drain or read before seeding has inspected the old mirror.
        // An authoritative adoption would overwrite an unseeded local mark
        // while storage is unreadable, making that legacy intent unrecoverable.
        if (unreadPending.size > 0) return drainUnreadPending()
        return wantRead ? readUnreadShared() : Promise.resolve(false)
      })
    }

    /** Pull the shared set (pending local intents are flushed before the read). */
    function hydrateUnread() {
      return pumpUnread(true)
    }

    function pushUnread(body) {
      refreshUnreadRecords()
      for (const id of Array.isArray(body.mark) ? body.mark : []) addUnreadIntent(String(id), true)
      for (const id of Array.isArray(body.ack) ? body.ack : []) addUnreadIntent(String(id), false)
      reconcileUnreadWithPending()
      return pumpUnread(false)
    }

    // The watcher writes marks from an effect and the deck renders in the header:
    // without this, the dot waits for the next session update to appear. One tiny
    // subscription keeps the reminder in step with the fact.
    const attentionListeners = new Set()
    function notifyAttentionChanged() {
      for (const listener of Array.from(attentionListeners)) {
        try {
          listener()
        } catch (_listenerFailed) {
          /* a listener must never break the write */
        }
      }
    }

    function markUnseen(ids) {
      const added = []
      for (const id of Array.isArray(ids) ? ids : []) {
        const key = String(id || '')
        if (key === '' || unseenCache.has(key)) continue
        unseenCache.add(key)
        added.push(key)
      }
      if (added.length === 0) return Promise.resolve(false)
      writeLocalUnseen(unseenCache)
      notifyAttentionChanged()
      return pushUnread({ mark: added })
    }

    function clearUnseen(ids) {
      const removed = []
      for (const id of Array.isArray(ids) ? ids : []) {
        const key = String(id || '')
        if (key === '' || !unseenCache.has(key)) continue
        unseenCache.delete(key)
        removed.push(key)
      }
      if (removed.length === 0) return Promise.resolve(false)
      writeLocalUnseen(unseenCache)
      notifyAttentionChanged()
      return pushUnread({ ack: removed })
    }

    // ── Composer paste trim ─────────────────────────────────────────────────────
    // A pasted markdown tail renders as real blank lines (measured: 5 blank lines =
    // 84px), so the clipboard payload is rewritten before the composer sees it.
    // The auto-collapse of the composer and the top chrome was removed by request
    // (it made reading dizzy), so nothing else about the layout is touched here.
    function installComposerPasteTrim() {
      if (window.__aurafPasteTrim) return
      window.__aurafPasteTrim = true
      const inComposer = (node) => !!(node && node.closest && node.closest('[class*="composerStack"]'))
      document.addEventListener(
        'paste',
        (event) => {
          if (!inComposer(event.target) || !event.clipboardData) return
          const text = event.clipboardData.getData('text/plain')
          const trimmed = text.replace(/\s+$/, '')
          if (trimmed === text || trimmed === '') return
          try {
            event.clipboardData.setData('text/plain', trimmed)
          } catch (_readOnlyClipboard) {}
        },
        true,
      )
    }

    /**
     * Always-mounted watcher (shell.overlay): it owns both halves of the green dot.
     *
     * Set: a Session that stopped while it was NOT the main view produced a result
     * the user has not seen. A stop observed while the Session is on screen is not
     * an unread result — the answer is already in front of them — which is the one
     * condition v1 was missing.
     *
     * Clear: being the main view is the acknowledgement. Clearing here, instead of
     * in a click handler, is what makes the green go away from the deck, the
     * official sidebar, a deep link or the phone alike.
     */
    // Sound cues follow the Session UI's own status table, not the visual state
    // of the rail: `running` is the Host-backed execution state and
    // `pendingInteraction` is the same blocking request the ask indicator reads.
    // Only ordinary Session rows cue. The table also contains subagent catalog
    // children; a child's own running→idle is not the user's completed turn and
    // must not sound while its parent is still working. `cueStatusFor` keeps
    // rows from the Session list whose durable origin is not `subagent`.
    // A fresh page holds sound for two seconds. Its first ready snapshot is the
    // pending baseline, so reconnecting never replays old results; a distinct
    // request still live at the boundary gets its one delayed decision there.
    // Warm-up cannot expire before a ready baseline, and its boundary snapshot
    // starts running-state detection without backfilling turns already settled.
    // After that:
    //   · a new pendingInteraction (question, plan review, approval, …) → decision;
    //   · running true→false, held for two seconds and still free of a pending
    //     request → complete. Only an explicit false is a stop; an absent
    //     running field or an entire missing status table is unknown, so it
    //     cancels a due cue without replacing the last observed state. A pending
    //     request on that Session wins and cancels its completion; quickly
    //     resuming also cancels it.
    //   · known failed completions (`completionFailed`) do not get the resolving
    //     completion cue. Once a settling candidate is seen failed, that fact is
    //     latched: reading the turn can clear the official field before the
    //     timer fires, but this candidate remains suppressed. A completion that
    //     never becomes unread (the page was focused on that Session) can still
    //     sound; it is a turn-end cue, not a second unread indicator.
    // A new pending key that arrives inside the decision cooldown is rechecked
    // when the cooldown ends: if that request is still live it gets one delayed
    // cue, otherwise it is dropped without backfill. Several new requests in
    // the same cooldown share that delayed cue. Decision may replace a very
    // recent completion, but completion never talks over a decision; a ready
    // completion waits for the cooldown to end and is checked again against the
    // live state. A cue starts the cooldown only when the player accepts it.
    // The sound service is optional here so an older core cannot break the
    // attention watcher.
    /**
     * Keep only ordinary Session rows. The official status table also indexes
     * subagent catalog children; those rows carry `origin: 'subagent'`. A
     * missing table or Session metadata stays unknown (null/undefined) so its
     * cancellations still work; a known table with no eligible rows is an
     * empty Map.
     */
    function cueStatusFor(statusMap, byId) {
      if (!statusMap || typeof statusMap.forEach !== 'function') return statusMap
      if (!byId || typeof byId !== 'object') return null
      const out = new Map()
      statusMap.forEach((status, id) => {
        const key = String(id)
        const row = Object.prototype.hasOwnProperty.call(byId, key) ? byId[key] : null
        if (!row || row.origin === 'subagent') return
        out.set(key, status)
      })
      return out
    }
    const CUE_ARM_MS = 2000
    const CUE_SETTLE_MS = 2000
    const CUE_COOLDOWN_MS = 900

    /**
     * Pure-ish clocked coordinator for the two cues. It owns only the rules
     * above; the AudioContext and preference checks belong to core's service.
     * Tests inject timers/clock and inspect the emitted kinds.
     */
    function createCueTracker(options) {
      const opts = options || {}
      const play = typeof opts.play === 'function' ? opts.play : () => true
      const setTimer = typeof opts.setTimeout === 'function' ? opts.setTimeout : (fn, ms) => setTimeout(fn, ms)
      const clearTimer = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : (timer) => clearTimeout(timer)
      // Wall-clock rollback must not stretch a cooldown or settling window.
      const clock = typeof opts.now === 'function' ? opts.now
        : (typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? () => performance.now()
          : () => Date.now())
      const armMs = Number.isFinite(opts.armMs) ? opts.armMs : CUE_ARM_MS
      const settleMs = Number.isFinite(opts.settleMs) ? opts.settleMs : CUE_SETTLE_MS
      const cooldownMs = Number.isFinite(opts.cooldownMs) ? opts.cooldownMs : CUE_COOLDOWN_MS
      const seenRunning = new Map()
      const seenPending = new Map()
      const due = new Map() // id → { at, failed } — failure stays latched for this candidate
      const decisionDue = new Map()
      let latest = new Map()
      let pendingBaseline = null
      let armed = false
      let disposed = false
      let listReady = true
      let armElapsed = false
      let armTimer = null
      let flushTimer = null
      let decisionTimer = null
      let lastCueAt = -Infinity
      let lastCueKind = ''

      function pendingId(interaction) {
        if (!interaction) return null
        if (typeof interaction.key === 'string' && interaction.key !== '') return 'key:' + interaction.key
        return interaction
      }

      function readSnapshot(statusMap) {
        const out = new Map()
        if (!statusMap || typeof statusMap.forEach !== 'function') return out
        statusMap.forEach((status, id) => {
          if (!status || typeof status !== 'object') return
          out.set(String(id), {
            running: status.running,
            pendingInteraction: status.pendingInteraction,
            completionFailed: status.completionFailed === true,
          })
        })
        return out
      }

      function pendingOf(statuses) {
        const out = new Map()
        for (const [id, status] of statuses) {
          const pending = pendingId(status.pendingInteraction)
          if (pending !== null) out.set(id, pending)
        }
        return out
      }

      function arm() {
        if (disposed) return
        armed = true
        const baseline = pendingBaseline
        seenRunning.clear()
        seenPending.clear()
        for (const [id, status] of latest) {
          seenRunning.set(id, status.running === true)
          const pending = pendingId(status.pendingInteraction)
          if (pending !== null) {
            seenPending.set(id, pending)
            if (baseline !== null && pending !== baseline.get(id)) decisionDue.set(id, pending)
          }
        }
        pendingBaseline = null
        if (decisionDue.size > 0) scheduleDecision()
      }

      function maybeArm() {
        if (disposed || armed || !armElapsed || !listReady || pendingBaseline === null) return
        arm()
      }

      function coolingFor(kind, at) {
        if (kind === 'decision' && lastCueKind !== 'decision') return 0
        const since = at - lastCueAt
        return since < cooldownMs ? cooldownMs - Math.max(0, since) : 0
      }

      function emit(kind) {
        if (disposed) return false
        const at = clock()
        if (coolingFor(kind, at) > 0) return false
        let accepted = false
        try { accepted = play(kind) === true } catch (_play) {}
        if (!accepted) return false
        lastCueAt = at
        lastCueKind = kind
        return true
      }

      function dropDecision(id) {
        if (!decisionDue.delete(id)) return
        if (decisionDue.size === 0 && decisionTimer !== null) {
          clearTimer(decisionTimer)
          decisionTimer = null
        }
      }

      function flushDecision() {
        decisionTimer = null
        if (disposed || decisionDue.size === 0) return
        const at = clock()
        const remaining = coolingFor('decision', at)
        if (remaining > 0) {
          decisionTimer = setTimer(flushDecision, remaining)
          return
        }
        let live = false
        for (const [id, pending] of decisionDue) {
          const status = latest.get(id)
          if (status && pendingId(status.pendingInteraction) === pending) {
            live = true
            break
          }
        }
        decisionDue.clear()
        if (live) emit('decision')
      }

      function scheduleDecision() {
        if (disposed || decisionDue.size === 0) return
        const remaining = coolingFor('decision', clock())
        if (remaining > 0) {
          if (decisionTimer === null) decisionTimer = setTimer(flushDecision, remaining)
          return
        }
        if (decisionTimer !== null) {
          clearTimer(decisionTimer)
          decisionTimer = null
        }
        flushDecision()
      }

      function scheduleFlush() {
        if (flushTimer !== null || due.size === 0) return
        let earliest = Infinity
        for (const entry of due.values()) if (entry.at < earliest) earliest = entry.at
        flushTimer = setTimer(() => {
          flushTimer = null
          if (disposed) return
          const at = clock()
          const ready = []
          for (const [id, entry] of [...due]) {
            if (entry.at > at) continue
            due.delete(id)
            const status = latest.get(id)
            if (!status || status.running !== false) continue
            if (pendingId(status.pendingInteraction) !== null) continue
            if (entry.failed || status.completionFailed) continue
            ready.push(id)
          }
          if (ready.length > 0) {
            const remaining = coolingFor('complete', at)
            if (remaining > 0) {
              for (const id of ready) due.set(id, { at: at + remaining, failed: false })
            } else {
              emit('complete')
            }
          }
          scheduleFlush()
        }, Math.max(0, earliest - clock()))
      }

      function cancelDue(id) {
        if (!due.delete(id)) return
        if (due.size === 0 && flushTimer !== null) {
          clearTimer(flushTimer)
          flushTimer = null
        }
      }

      function observe(statusMap, isListReady) {
        const hasSnapshot = Boolean(statusMap && typeof statusMap.forEach === 'function')
        if (hasSnapshot) latest = readSnapshot(statusMap)
        else if (!armed && pendingBaseline !== null) pendingBaseline = pendingOf(latest)
        listReady = isListReady !== false
        if (!armed && hasSnapshot && listReady && pendingBaseline === null) pendingBaseline = pendingOf(latest)
        maybeArm()
        if (disposed || !armed) return
        if (!hasSnapshot) {
          for (const id of [...due.keys()]) cancelDue(id)
          for (const id of [...decisionDue.keys()]) dropDecision(id)
          return
        }
        const live = new Set()
        for (const [id, status] of latest) {
          live.add(id)
          const wasRunning = seenRunning.get(id) === true
          const isRunning = status.running === true
          if (typeof status.running === 'boolean') seenRunning.set(id, isRunning)
          const pending = pendingId(status.pendingInteraction)
          const previousPending = seenPending.has(id) ? seenPending.get(id) : null
          if (pending !== null) {
            seenPending.set(id, pending)
            if (pending !== previousPending) decisionDue.set(id, pending)
          } else {
            seenPending.delete(id)
            dropDecision(id)
          }
          const entry = due.get(id)
          if (pending !== null || status.running !== false) {
            cancelDue(id)
          } else if (wasRunning && !entry) {
            due.set(id, { at: clock() + settleMs, failed: status.completionFailed })
            scheduleFlush()
          } else if (entry && status.completionFailed) {
            entry.failed = true
          }
        }
        const tracked = new Set([
          ...seenRunning.keys(), ...seenPending.keys(), ...due.keys(), ...decisionDue.keys(),
        ])
        for (const id of tracked) {
          if (live.has(id)) continue
          cancelDue(id)
          seenRunning.delete(id)
          seenPending.delete(id)
          dropDecision(id)
        }
        if (decisionDue.size > 0) scheduleDecision()
      }

      return {
        start() {
          if (disposed || armed || armTimer !== null) return
          armTimer = setTimer(() => {
            armTimer = null
            armElapsed = true
            maybeArm()
          }, armMs)
        },
        observe,
        dispose() {
          if (disposed) return
          disposed = true
          if (armTimer !== null) clearTimer(armTimer)
          if (flushTimer !== null) clearTimer(flushTimer)
          if (decisionTimer !== null) clearTimer(decisionTimer)
          armTimer = null
          flushTimer = null
          decisionTimer = null
          due.clear()
          decisionDue.clear()
          pendingBaseline = null
        },
        state() {
          return {
            armed,
            due: [...due.keys()],
            queuedDecision: [...decisionDue.keys()],
            pending: [...seenPending.keys()],
            running: [...seenRunning].filter(([, on]) => on).map(([id]) => id),
          }
        },
      }
    }

    function AttentionWatcher(props) {
      const useSessions = props && props.useSessions
      const byId = typeof useSessions === 'function' ? useSessions((state) => state && state.byId) : null
      const listPhase = typeof useSessions === 'function' ? useSessions((state) => state && state.phase) : null
      const listReady = listPhase !== 'pending' && Boolean(byId) && typeof byId === 'object'
      const useSessionStatus = props && props.useSessionStatus
      const sessionStatus = typeof useSessionStatus === 'function' ? useSessionStatus((state) => state || null) : null
      const cueStatus = React.useMemo(() => cueStatusFor(sessionStatus, byId), [sessionStatus, byId])
      const runningRef = React.useRef(new Set())
      // Watch history per session: { running: boolean, first: ms, last: ms }. A state
      // must hold for LONG (>= 2s) before it counts as evidence — the session list
      // arrives in snapshots, and a one-tick `running: undefined` / partial row is
      // not an idle Turn.
      const clockSeenRef = React.useRef(new Map())
      const byIdRef = React.useRef(null)
      const pendingStopsRef = React.useRef(new Map())
      const cueTrackerRef = React.useRef(null)
      const playCueRef = React.useRef(null)
      playCueRef.current = (kind) => {
        const sounds = props && props.sounds
        if (!sounds || typeof sounds.play !== 'function') return false
        try { return sounds.play(kind) === true } catch (_sound) { return false }
      }
      React.useEffect(() => {
        const tracker = createCueTracker({ play: (kind) => playCueRef.current(kind) })
        cueTrackerRef.current = tracker
        tracker.start()
        return () => {
          tracker.dispose()
          if (cueTrackerRef.current === tracker) cueTrackerRef.current = null
        }
      }, [])
      React.useEffect(() => {
        if (cueTrackerRef.current) cueTrackerRef.current.observe(cueStatus, listReady)
      }, [cueStatus, listReady])
      React.useEffect(() => {
        if (!byId || typeof byId !== 'object') return
        const now = new Set()
        const main = []
        for (const session of Object.values(byId)) {
          const id = String((session && (session.sessionId || session.id)) || '')
          if (id === '') continue
          if (session.running === true) now.add(id)
          if (isMainView(session)) main.push(id)
        }
        // Own the clock registry here: this effect already walks every Session on
        // every change, so the start time costs one Map write instead of a second pass.
        // The first pass after a page load only prunes: everything already running at
        // that instant has no observed start, and stamping it with "now" is what made
        // the clock restart at 0:00 on every reload.
        const startedAt = Date.now()
        const SETTLED_MS = 2000
        const evolved = evolveClock(clockSeenRef.current, byId, startedAt, runningSince, SETTLED_MS)
        clockSeenRef.current = evolved.seen
        if (evolved.changed) {
          runningSince = evolved.registry
          saveRunningSince()
        }
        // A stop is only a stop once it holds. The session list arrives in snapshots,
        // and a partial one (no `running` field) used to read as "every Turn just
        // finished" — that is how a session that had been running continuously got a
        // green dot on load. Mark it only if it is STILL not running 2s later, and
        // only if it is not the view the person is on.
        byIdRef.current = byId
        const pending = pendingStopsRef.current
        for (const id of stopsToCheck(runningRef.current, byId)) {
          if (now.has(id)) {
            const timer = pending.get(id)
            if (timer !== undefined) {
              clearTimeout(timer)
              pending.delete(id)
            }
            continue
          }
          if (pending.has(id)) continue
          const timer = setTimeout(() => {
            pending.delete(id)
            const live = byIdRef.current ? byIdRef.current[id] : undefined
            if (!live) return
            if (live.running === true) return
            if (isMainView(live)) return
            markUnseen([id])
            // A result that finished elsewhere still deserves the taskbar blink; the
            // dot says where to look, the blink says look now.
            notifyAttention('flash', 1)
          }, SETTLED_MS)
          pending.set(id, timer)
        }
        runningRef.current = now
        if (main.length > 0) clearUnseen(main)
      }, [byId])
      React.useEffect(() => {
        window.addEventListener('focus', settleAttention)
        return () => window.removeEventListener('focus', settleAttention)
      }, [])
      // The other client can mark or ack while this one is idle: pull the shared set
      // on mount, on focus, and on a slow tick. One small JSON, no Host call.
      React.useEffect(() => {
        const refreshShared = () => {
          if (pageHidden()) return
          hydrateUnread()
        }
        refreshShared()
        const timer = setInterval(refreshShared, 5000)
        installComposerPasteTrim()
        const onFocus = () => {
          if (!pageHidden()) hydrateUnread()
        }
        const onVisible = () => {
          if (!pageHidden()) refreshShared()
        }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, [])
      React.useEffect(() => () => {
        // Pending timers outlive the component otherwise, and a stop decided by a
        // dead watcher is a green dot nobody can clear.
        for (const timer of pendingStopsRef.current.values()) clearTimeout(timer)
        pendingStopsRef.current.clear()
      }, [])
      return null
    }

    // There used to be a per-workspace `auraf.seen.<id>` timestamp here, compared
    // against the newest session's `updatedAt` to guess "有新会话". It cannot tell
    // "you were reading it" from "it finished while you were away", so it is gone:
    // unread is a fact this client observed, never a clock comparison.



    // ── P20: the header capsule's three-state indicator ────────────────────────
    // Priority is ask (yellow) > running (pulse) > unread result (green), and the
    // states must never overwrite each other. Ask is read from the Session UI's
    // own status map (the `useSessionStatus` standard prop of the header slot):
    // the `question` / `plan-review` pending interaction published by
    // `@deepseek-ai/dsh-client-ui-user-questions`. That map is global and keyed
    // by session id — every session this client knows, not only the open one — so
    // a waiting workspace can light up while a different workspace is on screen.
    // Known boundary: a *live blocking* ask is only published for a session this
    // client has a context for; continued (timed) asks come from the session
    // projection for every bound session. The map is therefore wider than "current
    // session", but not a guaranteed mirror of every Host-side wait.
    const ASK_KINDS = { question: true, 'plan-review': true }

    /** The ask card's text and at most three options; absent data is never invented. */
    function askDataOf(interaction) {
      const questions = interaction && Array.isArray(interaction.questions) ? interaction.questions : []
      const first = questions[0] || null
      const text = first && typeof first.question === 'string' ? first.question.trim() : ''
      const header = first && typeof first.header === 'string' ? first.header.trim() : ''
      const options = first && Array.isArray(first.options)
        ? first.options
            .map((option) => (option && typeof option.label === 'string' ? option.label.trim() : ''))
            .filter((label) => label !== '')
            .slice(0, 3)
        : []
      return { text, header, options, hasData: text !== '' }
    }

    /**
     * One indicator per workspace, from pure inputs so it can be tested without a
     * browser: the workspace, the session summaries, the Session UI status map and
     * the ids this client currently holds as unread (already filtered by the main
     * view). Priority, and nothing else: pending decision > work in flight > result
     * nobody has read. There is no timestamp branch — "unread" is an observed fact.
     */
    function indicatorFor(workspace, sessionsById, statusMap, unreadIds) {
      const ids = workspace && Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
      const byId = sessionsById || {}
      let ask = null
      let running = false
      for (const sessionId of ids) {
        const session = byId[sessionId]
        const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(sessionId) : undefined
        const pending = status && status.pendingInteraction
        if (ask === null && pending && ASK_KINDS[pending.kind] === true) {
          ask = { sessionId, interaction: pending }
        }
        if (
          (session && (session.running === true || Number(session.runningSubagents) > 0)) ||
          (status && status.running === true)
        ) {
          running = true
        }
      }
      if (ask !== null) {
        return {
          kind: 'ask',
          label: '待决策',
          sessionId: ask.sessionId,
          ask: askDataOf(ask.interaction),
          interaction: ask.interaction,
        }
      }
      if (running) return { kind: 'running', label: '运行中' }
      let unreadCount = 0
      if (unreadIds && typeof unreadIds.has === 'function') {
        for (const sessionId of ids) if (unreadIds.has(String(sessionId))) unreadCount += 1
      }
      if (unreadCount > 0) return { kind: 'new', label: '待查看', unreadCount }
      return { kind: 'idle', label: '' }
    }

    /**
     * 待查看的行：收件箱的计数、chip 的标题、点开后的列表行都出自同一个数组，
     * 所以三处不可能互相矛盾。上一版把标题只拼了前三条、又把 `byId` 里没有的 id
     * 漏在统计之外，两个毛病都来自"同一事实算了两遍"。
     *
     * 纯函数：只认两个已观察事实——这条 id 有 mark，且它不在主视图里。
     */
    function unreadRowsFor(items, byId, unreadIds) {
      const rows = []
      const known = byId || {}
      const marked = (id) =>
        Boolean(unreadIds) && typeof unreadIds.has === 'function' && unreadIds.has(id)
      for (const workspace of items || []) {
        const ids = workspace && Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
        for (const sessionId of ids) {
          const id = String(sessionId)
          const session = known[id]
          if (!session || !marked(id) || isMainView(session)) continue
          rows.push({ id, title: titleOf(session), at: updatedAtMs(session) })
        }
      }
      rows.sort((a, b) => b.at - a.at)
      return rows
    }


    /** Direct subagent children with their live status, from the parent's catalog. */
    function subagentChildren(projectionsBySession, sessionsById, statusMap, sessionId) {
      const projections = projectionsBySession || {}
      const byId = sessionsById || {}
      const projection = projections[String(sessionId || '')]
      const catalog = projection && projection.values ? projection.values.subagentCatalog : undefined
      if (!Array.isArray(catalog)) return []
      const out = []
      for (const entry of catalog.slice(0, 8)) {
        const id = String((entry && entry.id) || '')
        if (id === '') continue
        const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(id) : undefined
        const summary = byId[id]
        out.push({
          id,
          mode: (entry && entry.mode) || 'unknown',
          label:
            (entry && (entry.label || entry.name)) ||
            (summary && (summary.displayTitle || summary.title)) ||
            id.slice(0, 8),
          running: (status && status.running === true) || (summary && summary.running === true),
        })
      }
      return out
    }

    /**
     * Running subagents under one session, from the real projection shape the
     * Workspace browser uses: `useSessions` state has
     * `projectionsBySession[id].values.subagentCatalog` — the direct children
     * (`{id, mode, ...}`) materialized from the parent's catalog facts. A child is
     * running when the Session UI status map says so, falling back to the Host
     * summary's `running` flag exactly like the sidebar's own runningChildCount.
     * Loaded catalogs only: a nested catalog the client has not refreshed is
     * invisible here, as it is to the sidebar.
     */
    function runningSubagentCount(projectionsBySession, sessionsById, statusMap, sessionId, visited) {
      const projections = projectionsBySession || {}
      const byId = sessionsById || {}
      const seen = visited || new Set()
      const root = String(sessionId || '')
      if (root === '' || seen.has(root)) return 0
      seen.add(root)
      const projection = projections[root]
      const catalog = projection && projection.values ? projection.values.subagentCatalog : undefined
      if (!Array.isArray(catalog) || catalog.length === 0) return 0
      let count = 0
      for (const child of catalog) {
        const id = child && child.id !== undefined ? String(child.id) : ''
        if (id === '' || seen.has(id)) continue
        const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(id) : undefined
        const running = status && status.running !== undefined ? status.running : byId[id] && byId[id].running
        if (running === true) count += 1
        // Follow nested catalogs when the client has loaded them; the sidebar only
        // counts what it has, so this is the same contract, one level deeper.
        count += runningSubagentCount(projections, byId, statusMap, id, seen)
      }
      return count
    }

    // ── 回来概览 ────────────────────────────────────────────────────────────────
    // The home page reads only facts the client already has: session summaries,
    // their Timeline projection, and two small local timestamps. It never asks a
    // model to write a progress summary and never presents updatedAt as "opened".
    const HOME_LAST_VISIT_KEY = 'auraf.home.last-visit.v1'
    const HOME_OPENED_KEY = 'auraf.home.opened.v1'
    const HOME_VISIT_STATE_KEY = '__aurafHomeVisitV1'

    function readHomeReturnGap(now) {
      // The record lives with this window, not this module instance: an HMR
      // re-apply must keep the gap captured at page load, while a real reload
      // gets a new window and records its own visit here.
      try {
        const visit = window[HOME_VISIT_STATE_KEY]
        if (visit && typeof visit === 'object') {
          const gap = visit.away
          return typeof gap === 'number' && Number.isFinite(gap) && gap >= 0 ? gap : null
        }
      } catch (_noWindowState) {}
      let gap = null
      try {
        const previous = Number(window.localStorage.getItem(HOME_LAST_VISIT_KEY))
        if (Number.isFinite(previous) && previous > 0 && previous <= now) gap = now - previous
        window.localStorage.setItem(HOME_LAST_VISIT_KEY, String(now))
      } catch (_noStorage) {}
      try {
        window[HOME_VISIT_STATE_KEY] = { away: gap }
      } catch (_noWindowState) {}
      return gap
    }

    function readOpenedSessions() {
      const opened = {}
      try {
        const parsed = JSON.parse(window.localStorage.getItem(HOME_OPENED_KEY) || 'null')
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return opened
        for (const id of Object.keys(parsed)) {
          const at = Number(parsed[id])
          if (id && Number.isFinite(at) && at > 0) opened[id] = at
        }
      } catch (_noStorageOrBadJson) {}
      return opened
    }

    function rememberSessionOpened(sessionId, now) {
      const id = String(sessionId || '')
      if (!id) return
      try {
        const opened = readOpenedSessions()
        opened[id] = typeof now === 'number' ? now : Date.now()
        const recent = Object.keys(opened).sort((a, b) => opened[b] - opened[a]).slice(0, 200)
        const kept = {}
        for (const key of recent) kept[key] = opened[key]
        window.localStorage.setItem(HOME_OPENED_KEY, JSON.stringify(kept))
      } catch (_noStorage) {}
    }

    // Unlike updatedAt, this is elapsed time since the user last opened the page
    // on this device. Round down so "2 小时" never means 1h59m.
    function homeDurationText(ms) {
      const minutes = Math.max(0, Math.floor((Number(ms) || 0) / 60000))
      if (minutes < 1) return '不到 1 分钟'
      if (minutes < 60) return minutes + ' 分钟'
      const hours = Math.floor(minutes / 60)
      if (hours < 24) {
        const rest = minutes % 60
        return hours + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '')
      }
      const days = Math.floor(hours / 24)
      if (days < 365) {
        const rest = hours % 24
        return days + ' 天' + (rest ? ' ' + rest + ' 小时' : '')
      }
      const years = Math.floor(days / 365)
      const rest = days % 365
      return years + ' 年' + (rest ? ' ' + rest + ' 天' : '')
    }

    /**
     * The same weighted roll-up as the official Timeline task shelf: retired
     * tasks are absent, a leaf is done or done[0]/done[1], and a parent weights
     * children by their relative timeShare. A tree can only show 100% when all
     * of its leaves are done. No projection means no invented progress.
     */
    // Match the official next-work queue: a user priority covers its whole
    // subtree unless a child sets its own; only active/pending leaves without
    // a live child are eligible, in stable priority order.
    function prioritizedTimelineEntries(tasks, limit) {
      const all = Array.isArray(tasks)
        ? tasks.filter((task) => task && task.id !== undefined && task.id !== null)
        : []
      const byId = new Map(all.map((task) => [task.id, task]))
      const priorities = new Map()
      const effectivePriority = (task) => {
        if (priorities.has(task.id)) return priorities.get(task.id)
        const parent = task.parent === null || task.parent === undefined ? undefined : byId.get(task.parent)
        const priority = task.priority ?? (parent === undefined ? null : effectivePriority(parent))
        priorities.set(task.id, priority)
        return priority
      }
      for (const task of all) effectivePriority(task)
      const parents = new Set(all.filter((task) => task.status !== 'retired').map((task) => task.parent))
      return all
        .filter((task) =>
          !parents.has(task.id) &&
          (task.status === 'active' || task.status === 'pending') &&
          (priorities.get(task.id) ?? null) !== null)
        .map((task) => ({ task, priority: priorities.get(task.id) }))
        .sort((left, right) => String(left.priority).localeCompare(String(right.priority)))
        .slice(0, limit === undefined ? 12 : limit)
    }

    function prioritizedTimelineTasks(tasks, limit) {
      return prioritizedTimelineEntries(tasks, limit).map((entry) => entry.task)
    }

    // Official prioritizedTasks() orders the candidates from every tree
    // together, not just view.activeTreeId. Choosing each tree's first item
    // and comparing by priority preserves that order, including ties.
    function nextTimelineTask(trees) {
      let best = null
      for (const tree of trees) {
        const entry = prioritizedTimelineEntries(tree.tasks, 1)[0]
        if (entry && (!best || String(entry.priority).localeCompare(String(best.priority)) < 0)) {
          best = { ...entry, tree }
        }
      }
      return best
    }

    function timelineBrief(session, fallbackValues) {
      const raw = session && session.projectionValues ? session.projectionValues.timeline : null
      const view = raw && Array.isArray(raw.trees) ? raw : fallbackValues ? fallbackValues.timeline : null
      if (!view || !Array.isArray(view.trees)) return null
      const trees = view.trees.filter((tree) => tree && Array.isArray(tree.tasks))
      let tree = trees.find((item) => item.id === view.activeTreeId)
      if (!tree) {
        tree = trees.find((item) =>
          item.tasks.some((task) => task && (task.status === 'active' || task.status === 'blocked' || task.status === 'paused' || task.status === 'pending')),
        )
      }
      if (!tree) tree = trees[trees.length - 1]
      if (!tree) return null
      const tasks = tree.tasks.filter((task) => task && task.status !== 'retired' && task.id !== undefined && task.id !== null)
      if (tasks.length === 0) return null

      const children = new Map()
      for (const task of tasks) {
        const parent = task.parent === undefined ? null : task.parent
        if (!children.has(parent)) children.set(parent, [])
        children.get(parent).push(task)
      }
      const measure = (id) => {
        const rows = children.get(id)
        if (!rows || rows.length === 0) return null
        let largest = 0
        for (const task of rows) {
          const share = Number(task.timeShare)
          if (Number.isFinite(share) && share > largest) largest = share
        }
        if (!(largest > 0)) largest = 1
        let total = 0
        let weighted = 0
        const statuses = []
        for (const task of rows) {
          const nested = measure(task.id)
          const share = Number(task.timeShare)
          const weight = (Number.isFinite(share) && share > 0 ? share : 1) / largest
          const done = Array.isArray(task.done) ? task.done : []
          const parts = Number(done[1])
          const completed = Number(done[0])
          const leafProgress =
            task.status === 'done'
              ? 1
              : parts > 0 && Number.isFinite(completed)
                ? Math.max(0, Math.min(1, completed / parts))
                : 0
          const progress = nested ? nested.progress : leafProgress
          const status = nested ? nested.status : task.status
          total += weight
          weighted += weight * progress
          statuses.push(status)
        }
        let status = 'pending'
        if (statuses.every((value) => value === 'done')) status = 'done'
        else if (statuses.includes('active')) status = 'active'
        else if (statuses.includes('blocked')) status = 'blocked'
        else if (statuses.includes('paused')) status = 'paused'
        return { progress: status === 'done' ? 1 : Math.min(0.9999, weighted / total), status }
      }
      const root = measure(null)
      if (!root) return null
      const nextEntry = nextTimelineTask(trees)
      const next = nextEntry && nextEntry.task ? nextEntry.task : null
      const treeId = tree.id === undefined || tree.id === null ? '' : String(tree.id)
      const nextTreeId = nextEntry && nextEntry.tree.id !== undefined && nextEntry.tree.id !== null
        ? String(nextEntry.tree.id)
        : ''
      const labels = { done: '已完成', active: '进行中', blocked: '受阻', paused: '已暂停', pending: '待开始' }
      return {
        title: String(tree.title || '未命名任务树'),
        status: root.status,
        statusLabel: labels[root.status] || '进行中',
        progress: root.progress,
        percent: Math.floor(root.progress * 100),
        next: next && next.title ? String(next.title) : '',
        nextStatus: next ? next.status : '',
        nextTree: nextEntry ? String(nextEntry.tree.title || '未命名任务树') : '',
        nextFromOtherTree: Boolean(nextEntry && nextTreeId !== treeId),
      }
    }

    function goalBrief(session, fallbackValues) {
      const raw = session && session.projectionValues ? session.projectionValues.goal : null
      const fallbackRaw = fallbackValues ? fallbackValues.goal : null
      const value = raw || fallbackRaw
      const goal = value && value.goal ? value.goal : value
      if (!goal || typeof goal.objective !== 'string' || !goal.objective.trim()) return null
      const labels = { active: '进行中', paused: '已暂停', blocked: '受阻', complete: '已完成' }
      return {
        title: goal.objective.trim(),
        status: goal.phase,
        statusLabel: labels[goal.phase] || '目标',
      }
    }

    function homeSpotlightRows(groups, statusMap, opened, limit, projections) {
      const rows = []
      const seen = new Set()
      for (const group of groups || []) {
        for (const session of group.sessions || []) {
          const id = sessionIdOf(session)
          if (!id || seen.has(id)) continue
          seen.add(id)
          const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(id) : undefined
          const lastOpenedAt = Math.max(0, Number(opened && opened[id]) || 0)
          const fallback = projections && projections[id] && projections[id].values
          const timeline = timelineBrief(session, fallback)
          rows.push({
            id,
            session,
            project: projectLabel(group.workspace),
            updatedAt: updatedAtMs(session),
            lastOpenedAt,
            pending: Boolean(status && status.pendingInteraction),
            running: session.running === true || Boolean(status && status.running === true),
            timeline,
            goal: timeline ? null : goalBrief(session, fallback),
          })
        }
      }
      rows.sort((a, b) => Math.max(b.updatedAt, b.lastOpenedAt) - Math.max(a.updatedAt, a.lastOpenedAt))
      return rows.slice(0, limit === undefined ? 3 : limit)
    }

    // An empty result is not still loading just because its workspace lists a
    // blank session. Only a summary the client has not received is unresolved.
    function stackGroupCount(total, unresolved) {
      return total ? total + ' 个会话' : unresolved ? '载入中…' : '空'
    }

    function stackGroupEmpty(unresolved) {
      return unresolved ? '载入中…' : '这个项目还没有会话'
    }

    const HOME_AUTO_STATE_KEY = '__aurafHomeAutoDocumentV1'
    const HOME_MAIN_BINDING_WAIT_MS = 10000

    // One document gets one automatic try at the overview. A real browser
    // reload creates a new window state, while an HMR re-apply shares this
    // document and therefore cannot yank a panel the user has already chosen.
    function armHomeAuto(win, layout, panelId, timers, mainBinding) {
      const clock = timers || {
        setTimeout: (fn, delay) => setTimeout(fn, delay),
        clearTimeout: (handle) => clearTimeout(handle),
      }
      let state
      try {
        state = win[HOME_AUTO_STATE_KEY]
        if (!state || typeof state !== 'object') {
          state = { claimed: false, settled: false }
          win[HOME_AUTO_STATE_KEY] = state
        }
      } catch (_noWindowState) {
        return () => {}
      }
      if (state.claimed || state.settled) return () => {}
      state.claimed = true
      let timer = null
      let cleaned = false
      let locallySettled = false
      let listening = false
      let stopMainBinding = null
      let mainWaitExpired = false
      const settled = () => state.settled || locallySettled
      const stopWaitingForMain = () => {
        if (stopMainBinding === null) return
        try {
          stopMainBinding()
        } catch (_noMainBindingCleanup) {}
        stopMainBinding = null
      }
      const settle = () => {
        locallySettled = true
        state.settled = true
        state.claimed = true
        stopWaitingForMain()
      }
      const onIntent = () => {
        settle()
        if (timer !== null) {
          clock.clearTimeout(timer)
          timer = null
        }
      }
      try {
        for (const type of ['pointerdown', 'keydown', 'touchstart', 'click']) {
          win.addEventListener(type, onIntent, true)
        }
        listening = true
      } catch (_noEvents) {}
      const mainBindingReady = () => {
        try {
          const snapshot = mainBinding && mainBinding.getSnapshot()
          return Boolean(snapshot && typeof snapshot.key === 'string' && snapshot.key)
        } catch (_noMainBinding) {
          return false
        }
      }
      const waitForMainBinding = () => {
        if (stopMainBinding !== null) return true
        if (!mainBinding || typeof mainBinding.subscribe !== 'function') return false
        try {
          stopMainBinding = mainBinding.subscribe(() => {
            // Retain publishes the current binding synchronously before
            // replaceMain() returns and checks its navigation signal. Never
            // select a panel inside that callback: defer past official restore's
            // current work so selectPanel cannot abort it re-entrantly.
            // A not-yet-assigned binding can also notify (a Session source
            // rebuild replaces the absent object). Keep the original deadline
            // instead of treating that notification as a settled attempt.
            if (!mainBindingReady()) return
            if (timer !== null) clock.clearTimeout(timer)
            timer = clock.setTimeout(openHome, 0)
          })
          return true
        } catch (_noMainBindingWatch) {
          stopMainBinding = null
          return false
        }
      }
      const openHome = () => {
        timer = null
        if (settled()) return
        try {
          if (!layout || typeof layout.selectPanel !== 'function') {
            settle()
            return
          }
          // ctx.layout.panelInfo is a HostObservable (getSnapshot), not a
          // getter-style preference store. A missing official snapshot means
          // we cannot prove the main slot is free, so leave the current UI alone.
          const panelInfo = layout.panelInfo
          if (!panelInfo || typeof panelInfo.getSnapshot !== 'function') {
            settle()
            return
          }
          const info = panelInfo.getSnapshot()
          const active = info && info.activePanelId
          if (active) {
            settle()
            return
          }
          // The official startup restore may still be in flight with no active
          // panel (blank Selection restore and first-run creation are async).
          // selectPanel() aborts that navigation, so wait until the official
          // main-session binding proves the restore has produced its target.
          if (!mainBindingReady() && !mainWaitExpired) {
            if (!waitForMainBinding()) {
              settle()
              return
            }
            // A successful official startup need not create a Session (for
            // example no restorable workspaces after default initialization was
            // refused), so waiting for a binding forever would hide the overview
            // permanently. Keep ordinary restores from being aborted, but bound
            // the wait and then treat the startup as having nothing to restore.
            timer = clock.setTimeout(() => {
              mainWaitExpired = true
              openHome()
            }, HOME_MAIN_BINDING_WAIT_MS)
            return
          }
          layout.selectPanel(panelId)
          settle()
        } catch (error) {
          settle()
          try {
            console.warn('[aurafolio] 默认首页未能打开项目栈:', (error && error.message) || error)
          } catch (_noConsole) {}
        }
      }
      timer = clock.setTimeout(openHome, 600)
      return () => {
        if (cleaned) return
        cleaned = true
        if (timer !== null) {
          clock.clearTimeout(timer)
          timer = null
        }
        stopWaitingForMain()
        if (listening) {
          try {
            for (const type of ['pointerdown', 'keydown', 'touchstart', 'click']) {
              win.removeEventListener(type, onIntent, true)
            }
          } catch (_noEvents) {}
        }
        if (!settled()) state.claimed = false
      }
    }

    const HOME_PROJECTION_RETRY_MS = [1500, 5000, 15000]

    // A projection read can end in `error` without rejecting (official
    // remote-failure contract). Keep at most one refresh per session in flight,
    // retry a bounded number of times, and let the next home mount try anew.
    function createHomeProjectionRefresher(refresh, timers) {
      const clock = timers || {
        setTimeout: (fn, delay) => setTimeout(fn, delay),
        clearTimeout: (handle) => clearTimeout(handle),
      }
      let currentRefresh = refresh
      let disposed = false
      const attempts = new Map()
      const pending = new Map()
      let active = new Set()
      const clearPending = (id) => {
        if (!pending.has(id)) return
        clock.clearTimeout(pending.get(id))
        pending.delete(id)
      }
      const schedule = (id) => {
        if (disposed || !active.has(id) || pending.has(id)) return
        const count = attempts.get(id) || 0
        const delay = HOME_PROJECTION_RETRY_MS[count - 1]
        if (delay === undefined) return
        const handle = clock.setTimeout(() => {
          pending.delete(id)
          request(id)
        }, delay)
        pending.set(id, handle)
      }
      const request = (id) => {
        if (disposed || !active.has(id) || typeof currentRefresh !== 'function') return
        clearPending(id)
        attempts.set(id, (attempts.get(id) || 0) + 1)
        try {
          const result = currentRefresh(id)
          if (result && typeof result.then === 'function') {
            Promise.resolve(result).then(undefined, () => schedule(id))
          }
        } catch (_refreshFailed) {
          schedule(id)
        }
      }
      return {
        sync(rows, projections) {
          if (disposed) return
          const next = new Set()
          for (const row of rows || []) {
            if (row && row.id && !row.timeline) next.add(String(row.id))
          }
          for (const id of attempts.keys()) {
            if (!next.has(id)) attempts.delete(id)
          }
          for (const id of pending.keys()) {
            if (!next.has(id)) clearPending(id)
          }
          active = next
          if (typeof currentRefresh !== 'function') return
          for (const id of active) {
            const snapshot = projections && projections[id]
            const state = snapshot && snapshot.state
            if (state === 'ready') {
              clearPending(id)
              attempts.delete(id)
              continue
            }
            if (state === 'loading') continue
            const count = attempts.get(id) || 0
            if (state === 'idle' || state === undefined) {
              if (count === 0) request(id)
              continue
            }
            if (state === 'error' || state === 'migration-required') {
              if (count === 0) request(id)
              else schedule(id)
            }
          }
        },
        dispose() {
          if (disposed) return
          disposed = true
          for (const id of Array.from(pending.keys())) clearPending(id)
          attempts.clear()
          active = new Set()
        },
      }
    }

    try {
      // Assertion hooks: the indicator is a pure function, so the launcher can
      // exercise it on a fixture and read the three states back as data.
      window.__aurafIndicatorFor = indicatorFor
      window.__aurafRemote = {
        chooseCandidate: chooseRemoteCandidate,
        continuityPriority: remoteContinuityPriority,
        originOf: remoteOriginOf,
        installFailover: installTransportFailover,
        RemotePanel,
        RemotePopupHost,
        bindRemoteEntry,
        openPopup: openRemotePopup,
        closePopup: closeRemotePopup,
        isPopupOpen: () => remotePopup.open,
        bridge: {
          take: () => bridge.take(),
          settle: (id, ok, data) => bridge.settle(id, ok, data),
        },
      }
      window.__aurafTitleMatches = titleMatches
      window.__aurafFmtTime = fmtTime
      window.__aurafUpdatedAtMs = updatedAtMs
      window.__aurafGlobalSearchRow = GlobalSearchResultRow
      window.__aurafSessionCard = SessionCard
      window.__aurafSessionList = SessionList
      window.__aurafMarquee = {
        travel: marqueeTravel,
        rest: marqueeRest,
        text: HoverMarqueeText,
        card: HoverMarqueeCardTitle,
        cardTravel: cardMarqueeTravel,
      }
      window.__aurafAskOf = askDataOf
      window.__aurafIsMainView = isMainView
      window.__aurafUnreadRows = unreadRowsFor
      window.__aurafEvolveClock = evolveClock
      window.__aurafUnreadStore = {
        read: () => unseenSet(),
        hydrate: () => hydrateUnread(),
        mark: (ids) => markUnseen(ids),
        clear: (ids) => clearUnseen(ids),
        pending: () => {
          const mark = []
          const ack = []
          for (const [id, wanted] of unreadPending) (wanted ? mark : ack).push(id)
          return { mark, ack }
        },
        retryAt: () => unreadRetryAt,
        route: UNREAD_ROUTE,
        shared: () => Boolean(window.__aurafBridge) || Boolean(window.fetch),
        subscribe: (listener) => {
          attentionListeners.add(listener)
          return () => attentionListeners.delete(listener)
        },
      }
      window.__aurafStopsToCheck = stopsToCheck
      window.__aurafCues = {
        createTracker: createCueTracker,
        statusFor: cueStatusFor,
        armMs: CUE_ARM_MS,
        settleMs: CUE_SETTLE_MS,
        cooldownMs: CUE_COOLDOWN_MS,
      }
      window.__aurafRunningSubagentCount = runningSubagentCount
      window.__aurafArchiveRefusal = archiveRefusalActivity
      window.__aurafDescribeArchiveActivity = describeArchiveActivity
      window.__aurafArchiveUndo = {
        ArchiveUndoToast,
        useArchiveFlow,
        message: archiveUndoMessage,
        actionLabel: archiveUndoActionLabel,
        delay: archiveUndoDelay,
      }
      window.__aurafHome = {
        durationText: homeDurationText,
        timelineBrief,
        prioritizedTimelineTasks,
        armHomeAuto,
        projectionRefresher: createHomeProjectionRefresher,
        projectionRetryDelays: HOME_PROJECTION_RETRY_MS.slice(),
        goalBrief,
        spotlightRows: homeSpotlightRows,
        stackGroupCount,
        stackGroupEmpty,
        readOpenedSessions,
        rememberSessionOpened,
        readReturnGap: readHomeReturnGap,
        resetReturnGap: () => {
          try {
            delete window[HOME_VISIT_STATE_KEY]
          } catch (_noWindowState) {}
        },
        overview: HomeOverview,
        keys: { lastVisit: HOME_LAST_VISIT_KEY, opened: HOME_OPENED_KEY },
      }
      // Record the visit at module load, not when the overview first mounts:
      // even a page where the user enters a conversation before 600 ms counts
      // as having opened Folio, so the next return gap starts from here.
      readHomeReturnGap(Date.now())
    } catch (_noWindow) {
      /* non-browser harness */
    }



    // P22 migration: the old build left a brief as the blank session's unsent
    // draft. Clear that draft once per workspace, then leave the user's own
    // drafts alone (DSH's New Session is supposed to preserve them).
    const DRAFT_CLEARED_PREFIX = 'auraf.p22.draft-cleared.'
    function startBlankSession(workspaceId, uiWorkspace) {
      if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') return undefined
      const key = DRAFT_CLEARED_PREFIX + String(workspaceId || '')
      let migrated = false
      try {
        migrated = window.localStorage.getItem(key) !== null
      } catch (_noStorage) {
        migrated = false
      }
      if (migrated) return uiWorkspace.startSession(workspaceId)
      try {
        window.localStorage.setItem(key, String(Date.now()))
      } catch (_noStorage) {}
      return uiWorkspace.startSession(workspaceId, { clearPreviousDraft: true })
    }






    /**
     * The conversation pane's real rectangle, measured from the sidebar's own edge.
     * Both animation directions need the same box: a card is not the conversation,
     * and a header strip is not the conversation either.
     */
    function conversationRect() {
      let right = 0
      try {
        const entries = Array.from(document.querySelectorAll('span, div, button, a')).filter(
          (el) => el.children.length === 0 && (el.textContent || '').trim() === '项目栈',
        )
        for (const entry of entries) {
          const btn = entry.closest('button, [role="button"], a') || entry
          const box = btn.getBoundingClientRect()
          if (box.width > 0 && box.left < 360) {
            right = Math.max(right, box.right + 8)
          }
        }
      } catch (_measureFailed) {
        /* fall through to the default inset */
      }
      if (right <= 0 || right > window.innerWidth * 0.45) right = 248
      return {
        left: right,
        top: 0,
        width: Math.max(320, window.innerWidth - right),
        height: window.innerHeight,
      }
    }

    /**
     * The element that actually holds the conversation — the thing that can be
     * scaled as a thumbnail. Found by walking up from the thread until an ancestor
     * covers the conversation pane's width and most of its height.
     */
    function conversationPane() {
      const pane = conversationRect()
      let node = null
      try {
        node = document.querySelector('.auraf-thread')
      } catch (_noDocument) {
        return null
      }
      while (node && node !== document.body) {
        const rect = node.getBoundingClientRect()
        if (rect.width >= pane.width * 0.85 && rect.height >= window.innerHeight * 0.5) return node
        node = node.parentElement
      }
      return null
    }

    /**
     * Fly the conversation out of a slab rectangle. Shared by the card click and the
     * back-to-previous-session shortcut, so both directions of navigation use the
     * same motion.
     */
    function flyIntoView(openSessionFn, from, id) {
      const log = (eventName) => {
        try {
          window.__aurafLog = window.__aurafLog || []
          window.__aurafLog.push({ at: Date.now(), ev: eventName })
        } catch (_noWindow) {}
      }
      if (!motionEnabled()) {
        log('open:motion-off')
        openSessionFn(id)
        return
      }
      try {
        if (window.__aurafZoomBusy) {
          log('open:skip')
          // A skipped flight must never turn a click into a no-op.
          openSessionFn(id)
          return
        }
        window.__aurafZoomBusy = true
      } catch (_noWindow) {}
      try {
        document.querySelectorAll('[data-auraf-zoom]').forEach((node) => {
          if (node.getAnimations().length === 0) node.remove()
        })
      } catch (_sweepFailed) {}
      openSessionFn(id)
      let tries = 0
      const run = () => {
        const pane = conversationPane()
        if (!pane) {
          if (tries < 30) {
            tries += 1
            requestAnimationFrame(run)
          } else {
            try {
              window.__aurafZoomBusy = false
            } catch (_noWindow) {}
          }
          return
        }
        const box = pane.getBoundingClientRect()
        if (box.width < 40 || box.height < 40 || !from) {
          try {
            window.__aurafZoomBusy = false
          } catch (_noWindow) {}
          return
        }
        const ox = from.left + from.width / 2 - box.left
        const oy = from.top + from.height / 2 - box.top
        const sx = from.width / box.width
        const sy = from.height / box.height
        const clone = pane.cloneNode(true)
        clone.setAttribute('data-auraf-zoom', 'open')
        clone.style.cssText =
          'position:fixed;left:' + box.left + 'px;top:' + box.top + 'px;' +
          'width:' + box.width + 'px;height:' + box.height + 'px;margin:0;' +
          'z-index:50;pointer-events:none;transform-origin:' + ox + 'px ' + oy + 'px;' +
          'will-change:transform,opacity;overflow:hidden'
        document.body.appendChild(clone)
        pane.style.visibility = 'hidden'
        log('open:zoom')
        const DURATION = 560
        const STEPS = 64
        const frames = []
        for (let step = 0; step < STEPS; step += 1) {
          const ratio = step / (STEPS - 1)
          const seconds = (ratio * DURATION) / 1000
          const settle = 1 - (1 + 16 * seconds) * Math.exp(-16 * seconds)
          const k = Math.max(0, Math.min(1, settle))
          frames.push({
            transform: 'scale(' + (1 - (1 - sx) * (1 - k)) + ', ' + (1 - (1 - sy) * (1 - k)) + ')',
            opacity: Math.min(1, 0.55 + k * 0.9),
            offset: ratio,
          })
        }
        frames[STEPS - 1] = { transform: 'none', opacity: 1, offset: 1 }
        const anim = clone.animate(frames, { duration: DURATION, easing: 'linear' })
        const finish = () => {
          if (clone.parentNode) clone.parentNode.removeChild(clone)
          pane.style.visibility = ''
          try {
            window.__aurafZoomBusy = false
          } catch (_noWindow) {}
          log('open:done')
        }
        anim.onfinish = finish
        setTimeout(finish, DURATION + 320)
      }
      requestAnimationFrame(run)
    }

    function projectLabel(workspace) {
      const title = workspace && typeof workspace.title === 'string' ? workspace.title : ''
      if (title) return title
      const path = (workspace && workspace.path) || ''
      const parts = String(path).split(/[\\/]/).filter(Boolean)
      return parts.length ? parts[parts.length - 1] : String(path)
    }

    /**
     * The official sidebar rows are buttons whose click selects a main panel.
     * Phone remote is a dialog instead, so intercept the click on the row that
     * contains this icon (in the panel list or its More-menu entry) before the
     * sidebar owner can navigate. Keyboard activation produces the same click.
     */
    function bindRemoteEntry(icon) {
      const row = icon && typeof icon.closest === 'function' ? icon.closest('button, [role="menuitem"]') : null
      if (!row || typeof row.addEventListener !== 'function') return undefined
      const open = (event) => {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        closeRemoteDrawer()
        if (
          row.getAttribute('role') === 'menuitem' &&
          typeof KeyboardEvent === 'function'
        ) {
          try {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
          } catch (_menuStillOpen) {}
        }
        openRemotePopup()
      }
      row.addEventListener('click', open, true)
      const previousPopup = row.getAttribute('aria-haspopup')
      row.setAttribute('aria-haspopup', 'dialog')
      row.setAttribute('data-auraf-phone-entry', 'true')
      return () => {
        row.removeEventListener('click', open, true)
        if (previousPopup === null) row.removeAttribute('aria-haspopup')
        else row.setAttribute('aria-haspopup', previousPopup)
        row.removeAttribute('data-auraf-phone-entry')
      }
    }

    /** Sidebar entry icon for 手机远程: a phone outline. */
    function PhoneIcon(props) {
      const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16
      const active = Boolean(props && props.active)
      const iconRef = React.useRef(null)
      React.useEffect(() => {
        return bindRemoteEntry(iconRef.current)
      }, [])
      return h(
        'svg',
        {
          ref: iconRef,
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          focusable: 'false',
          style: { display: 'block', opacity: active ? 1 : 0.85 },
        },
        h('rect', {
          x: 7,
          y: 2.5,
          width: 10,
          height: 19,
          rx: 2.2,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
        }),
        h('line', {
          x1: 10.5,
          y1: 19,
          x2: 13.5,
          y2: 19,
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
      )
    }


    /**
     * Sidebar entry icon: two stacked paper sheets.
     *
     * The owner (`sidebar.panellist` factory "sidebar.panel.icon") passes
     * `{ size, active }` — `size` is the square edge the shipped rows use. A
     * hardcoded size is what made this row's label sit off the shared column.
     */
    function StackIcon(props) {
      const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16
      const active = Boolean(props && props.active)
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          focusable: 'false',
          style: { display: 'block', opacity: active ? 1 : 0.85 },
        },
        h('rect', {
          x: 4,
          y: 3,
          width: 11,
          height: 14,
          rx: 2,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
          opacity: 0.4,
        }),
        h('rect', {
          x: 9,
          y: 7,
          width: 11,
          height: 14,
          rx: 2,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M12 12h5M12 15h5',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          opacity: 0.8,
        }),
      )
    }

    function SessionCard(props) {
      const { session, formatRelative, onOpen, style, hidden, latest, unread, stackCount, animate, animationName, variant, exiting } = props
      // A slab, not a folder: offset plates lie behind the front one (the app mark
      // in miniature). Two marks, two facts, never the same one twice: the accent
      // rim says "newest sheet", the lamp says "a result you have not looked at".
      
      const width = (style && style.width) || String(CARD_W) + 'px'
      const height = (style && style.height) || String(CARD_H) + 'px'
      // The deck is drawn as one block of paper edges whose height grows with the
      // number of files, instead of N hairline offsets: 41 files and 2 files has to
      // read at a glance, and 6 sheets 3px apart was invisible on a dark tray.
      // Not a folder: a slab. The pile behind it is drawn as offset plates — the
      // same silhouette as the app mark — so "more sessions" reads as "deeper pile"
      // without paper edges, tabs or stamps.
      const plates = Math.max(0, Math.min(MAX_LAYERS - 1, stackCount || 0))
      if (variant === 'film') {
        // Film-strip variant (preview only, `?style=film`): a negative strip with
        // sprocket holes top and bottom, the session living in the frame.
        const perfRow = (top) =>
          h('div', {
            key: 'perf-' + top,
            'aria-hidden': 'true',
            style: {
              position: 'absolute',
              left: '8px',
              right: '8px',
              top: top ? '4px' : undefined,
              bottom: top ? undefined : '4px',
              height: '4px',
              backgroundImage:
                'repeating-linear-gradient(90deg, var(--auraf-film-perf, rgba(240,238,232,0.85)) 0 5px, transparent 5px 11px)',
              opacity: 0.9,
              borderRadius: '1px',
            },
          })
        return h(
          'div',
          { style: { position: 'relative', width, height, flex: '0 0 auto' } },
          ...Array.from({ length: plates }, (_, index) => {
            const depth = plates - index
            return h('div', {
              key: 'strip-' + index,
              'aria-hidden': 'true',
              style: {
                position: 'absolute',
                left: String(depth * 4) + 'px',
                top: String(-depth * 4) + 'px',
                width: '100%',
                height: '100%',
                background: 'var(--auraf-film, #17181c)',
                boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.06)',
                opacity: String(0.5 + (index / Math.max(1, plates)) * 0.4),
                borderRadius: 'var(--auraf-r-control, 9px)',
              },
            })
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'auraf-card',
              'data-aura-session-id': sessionIdOf(session),
              'data-latest': latest ? 'true' : undefined,
              'data-exiting': exiting ? 'true' : undefined,
              tabIndex: hidden ? -1 : 0,
              'aria-hidden': hidden ? 'true' : undefined,
              onClick: (event) => onOpen(event, session),
              title: sessionIdOf(session),
              style: {
                position: 'relative',
                boxSizing: 'border-box',
                width: '100%',
                height: '100%',
                padding: '14px 10px',
                border: '1px solid rgba(0,0,0,0.55)',
                borderRadius: 'var(--auraf-r-control, 9px)',
                background: 'var(--auraf-film, #17181c)',
                color: PAPER.ink,
                cursor: 'pointer',
                boxShadow: '0 2px 0 -1px rgba(0,0,0,0.45), 0 14px 22px -18px rgba(0,0,0,0.8)',
                display: 'flex',
                flexDirection: 'column',
                textAlign: 'left',
              },
            },
            perfRow(true),
            perfRow(false),
            h(
              'div',
              {
                style: {
                  position: 'relative',
                  flex: '1 1 auto',
                  minHeight: 0,
                  borderRadius: 'var(--auraf-r-control, 5px)',
                  // The frame is the "emulsion": lighter than the strip base, so the
                  // text sits on something that reads as a photographed frame rather
                  // than on the strip itself.
                  background: 'var(--auraf-film-frame, #f3efe6)',
                  padding: '8px 8px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  boxShadow: '0 1px 0 rgba(255,255,255,0.4) inset',
                },
              },
              h(
                'div',
                {
                  style: {
                    fontWeight: latest ? 600 : 500,
                    fontSize: '12px',
                    lineHeight: '16px',
                    // 尺寸预算：标题永远占两行的高度（34px），一行标题也不塌——
                    // 否则同一列卡片会因标题长短而高低不齐。内容变，盒子不变。
                    minHeight: '34px',
                    flex: '0 0 auto',
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: '2',
                    WebkitBoxOrient: 'vertical',
                    wordBreak: 'break-word',
                    color: PAPER.ink,
                  },
                },
                titleOf(session),
              ),
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: '6px',
                    color: PAPER.inkSoft,
                    fontSize: '11px',
                    // 元信息行固定 16px：相对时间与"最新"点互换、秒表出现，都不改变卡片高度。
                    minHeight: '16px',
                    fontVariantNumeric: 'tabular-nums',
                  },
                },
                fmtTime(session && session.updatedAt, formatRelative) || '—',
                latest
                  ? h('span', {
                      style: {
                        marginLeft: 'auto',
                        width: '6px',
                        height: '6px',
                        borderRadius: '999px',
                        background: PAPER.accent,
                        alignSelf: 'center',
                      },
                    })
                  : null,
              ),
            ),
          ),
        )
      }
      return h(
        'div',
        { style: { position: 'relative', width, height, flex: '0 0 auto' } },
        ...Array.from({ length: plates }, (_, index) => {
          const depth = plates - index
          return h('div', {
            key: 'plate-' + index,
            'aria-hidden': 'true',
            style: {
              position: 'absolute',
              left: String(depth * 3) + 'px',
              top: String(-depth * 3) + 'px',
              width: '100%',
              height: '100%',
              background: PAPER.sheetEdge,
              opacity: String(0.35 + (index / Math.max(1, plates)) * 0.35),
              borderRadius: 'var(--auraf-r-card, 12px)',
              border: '1px solid var(--auraf-drawer-edge, rgba(0,0,0,0.1))',
            },
          })
        }),
        h(
        'button',
        {
          type: 'button',
          className: 'auraf-card',
          'data-aura-session-id': sessionIdOf(session),
          // Which sheet is the newest is not obvious once the deck is flipped, so
          // the most recent session carries a tab in the brand colour.
          'data-latest': latest ? 'true' : undefined,
          // Hidden layers would otherwise stay in the tab order / a11y tree.
          tabIndex: hidden ? -1 : 0,
          'aria-hidden': hidden ? 'true' : undefined,
          onClick: (event) => onOpen(event, session),
          title: sessionIdOf(session),
          style: {
            ...cardBase,
            position: 'relative',
            width: '100%',
            height: '100%',
            // newest folder: a brand rim around the whole sheet, so the eye finds
            // it without reading the timestamp
            ...(latest
              ? {
                  borderColor: PAPER.accent,
                  // The newest sheet is a ring, not a shadow or a lit top edge: xAI has
                  // no highlights, and Apple's depth is already the card shadow below it.
                  boxShadow: '0 0 0 2px ' + PAPER.accentSoft,
                }
              : null),
            // Archiving wins over the flip animation: the slab folds into its slot
            // before the list drops it, so the leave is seen, not skipped.
            ...(exiting
              ? {
                  animation: 'auraf-archive-out 340ms cubic-bezier(0.4, 0, 0.2, 1) forwards',
                  pointerEvents: 'none',
                }
              : animate
                ? { animation: animationName + ' 240ms cubic-bezier(0.2, 0.8, 0.3, 1)' }
                : null),
          },
        },
        // A card face: title on top (two lines max), meta pinned to the bottom
        // edge like a printed footer.
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              height: '100%',
              minWidth: 0,
            },
          },
          h(
            HoverMarqueeCardTitle,
            {
              style: {
                fontWeight: latest ? 600 : 500,
                fontSize: '13px',
                lineHeight: '18px',
                // 尺寸预算：标题固定两行（36px），一行也占两行——三行会把 104px 的
                // 卡面撑破（36+9+16 已贴着 75px 的内容高），所以上限就是两行；
                // 被两行截断的名称只在悬浮时改为单行滚动，卡片高度保持不变。
                height: '36px',
                flex: '0 0 auto',
                minWidth: 0,
              },
            },
            titleOf(session),
          ),
          // a filing rule, like the printed line on a folder's face
          h('div', { 'aria-hidden': 'true', style: { borderTop: '1px solid ' + PAPER.rule, margin: '4px 0' } }),
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'baseline',
                gap: '6px',
                color: PAPER.inkSoft,
                fontSize: '11px',
                whiteSpace: 'nowrap',
                // 元信息固定一行高：相对时间与"最新"点互换、秒表出现，都不改卡片高度。
                minHeight: '16px',
                fontVariantNumeric: 'tabular-nums',
                minWidth: 0,
              },
            },
            h('span', { style: { flex: '0 0 auto' } }, fmtTime(session && session.updatedAt, formatRelative) || '—'),
            // Running means the session's own turn is running OR one of its
            // subagents is: the work is visible on this sheet either way.
            session && (session.running === true || Number(session.runningSubagents) > 0)
              ? h(
                  'span',
                  {
                    style: {
                      marginLeft: 'auto',
                      flex: '0 0 auto',
                      // 运行是蓝的（与胶囊的 running 点同一个色），不是绿：绿已经被
                      // 「有结果没看过」占用了，一张卡上不能有两个绿。
                      color: 'var(--auraf-state-run, #7cb8ff)',
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                    },
                  },
                  // 只有“亲眼看见它开跑”的那一轮才有数字；加载页面时就已在跑的，
                  // 说 运行中 而不编一个从 0 开始的秒表。
                  session.running === true && runningClocked(sessionIdOf(session))
                    ? '运行 ' + clockText(runningElapsed(sessionIdOf(session)))
                    : '运行中',
                )
              : null,
            // 子智能体：点开在右侧栏（不换整页），没有侧栏的组合退回整页。
            // 只有"有在跑的子智能体"时才出现，避免给每张卡加一行噪音。
            session && Array.isArray(session.subagentPeek) && session.subagentPeek.some((child) => child.running)
              ? h(
                  'span',
                  {
                    role: 'button',
                    tabIndex: 0,
                    'aria-label': '子智能体：在侧栏打开',
                    title:
                      '子智能体：' +
                      session.subagentPeek
                        .filter((child) => child.running)
                        .map((child) => child.label)
                        .join('、') +
                      '（点击在侧栏打开）',
                    style: {
                      marginLeft: '6px',
                      flex: '0 0 auto',
                      color: PAPER.accentText,
                      fontWeight: 600,
                      cursor: 'pointer',
                    },
                    onClick: (event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      const first = session.subagentPeek.find((child) => child.running)
                      if (!first) return
                      if (!openSubagentAside(first, sessionIdOf(session)) && typeof onOpen === 'function') {
                        onOpen(event, { sessionId: first.id, id: first.id })
                      }
                    },
                    onKeyDown: (event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      event.stopPropagation()
                      const first = session.subagentPeek.find((child) => child.running)
                      if (first && !openSubagentAside(first, sessionIdOf(session)) && typeof onOpen === 'function') {
                        onOpen(event, { sessionId: first.id, id: first.id })
                      }
                    },
                  },
                  '◈' + session.subagentPeek.filter((child) => child.running).length,
                )
              : null,
          ),
        ),
        // The dot is the one green in the product: "a result nobody has looked at"
        // (P20). It used to carry "newest" instead, which put a red-orange lamp on
        // every project's front sheet and meant nothing — the rim already says
        // newest. Green only ever means 待查看; the moment the sheet is opened its
        // mark is cleared, so the lamp goes out instead of becoming decoration.
        unread
          ? h('span', {
              'data-auraf-unread': 'true',
              'aria-hidden': 'true',
              style: {
                position: 'absolute',
                top: '10px',
                right: '10px',
                width: '7px',
                height: '7px',
                borderRadius: '999px',
                background: 'var(--auraf-state-new, #34c759)',
                // 晕圈和辉光都走 token：浅色主题下白晕圈会把绿点溶进奶油纸里，
                // 深色主题下深晕圈才是那个“洞”。
                boxShadow:
                  '0 0 0 3px var(--auraf-lamp-ring, rgba(0,0,0,0.35)), 0 0 9px -1px var(--auraf-lamp-glow, rgba(52,199,89,0.55))',
                pointerEvents: 'none',
              },
            })
          : null,
        ),
      )
    }

    /**
     * The drawer's contents as a scannable list.
     *
     * Flipping is fine for a handful of files and hopeless for a drawer with
     * hundreds: there is no way to read titles or reach a specific one. This list
     * is the fast path — all titles at once, filter by typing, newest first, one
     * click to open, Escape to close.
     */
    function SessionList(props) {
      const { sessions, latestId, formatRelative, onOpen, onClose, onArchive, onUnarchive, onMove, otherWorkspaces } = props
      const [query, setQuery] = React.useState('')
      // Per-row lifecycle: archive, restore, or move the session to another
      // workspace. The sidebar owns these actions too; a stack slot that cannot do
      // them is a viewer, not a replacement.
      const needle = query.trim().toLowerCase()
      const rows = needle
        ? sessions.filter((session) => titleMatches(session, needle))
        : sessions
      // Rendering every row of a 5,000-session drawer would stall the panel; the
      // first 200 are enough to scan, and the footer says what was cut.
      const LIMIT = 200
      const shown = rows.slice(0, LIMIT)

      return h(
        'div',
        { style: { marginTop: '10px', minWidth: 0 } },
        h('input', {
          type: 'search',
          className: 'auraf-search',
          value: query,
          placeholder: '搜索标题…（Esc 关闭）',
          'aria-label': '搜索本项目会话',
          onChange: (event) => setQuery(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              onClose()
            }
          },
          style: {
            boxSizing: 'border-box',
            width: '100%',
            padding: '6px 9px',
            fontSize: '12px',
            color: 'var(--dsw-alias-label-primary)',
            background: 'var(--dsw-alias-bg-layer-2)',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: 'var(--auraf-r-control, 7px)',
          },
        }),
        h(
          'div',
          { style: { maxHeight: '264px', overflowY: 'auto', marginTop: '8px', overscrollBehavior: 'contain' } },
          rows.length === 0
            ? h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', padding: '8px 2px' } }, '没有匹配的会话')
            : shown.map((session) =>
                h(
                  'button',
                  {
                    key: sessionIdOf(session),
                    type: 'button',
                    // The id is on the element so a probe can compare what the panel
                    // *thinks* the session is with what the host can open.
                    'data-aura-session-id': sessionIdOf(session),
                    onClick: (event) => onOpen(event, session),
                    title: titleOf(session),
                    style: {
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: '10px',
                      width: '100%',
                      maxWidth: '760px',
                      padding: '5px 6px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: '1px dashed var(--dsw-alias-border-l1)',
                      color: 'var(--dsw-alias-label-primary)',
                      fontSize: '12px',
                      textAlign: 'left',
                      cursor: 'pointer',
                    },
                  },
                  h(
                    'span',
                    {
                      style: {
                        flex: '0 0 auto',
                        width: '58px',
                        color: 'var(--dsw-alias-label-secondary)',
                        fontSize: '11px',
                        fontVariantNumeric: 'tabular-nums',
                      },
                    },
                    fmtTime(session && session.updatedAt, formatRelative) || '—',
                  ),
                  h(
                    'span',
                    { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', gap: '8px', alignItems: 'baseline' } },
                    h(
                      HoverMarqueeText,
                      {
                        style: {
                          color: sessionIdOf(session) === latestId ? PAPER.accentText : 'inherit',
                          fontWeight: sessionIdOf(session) === latestId ? 600 : 400,
                        },
                      },
                      titleOf(session),
                    ),
                    sessionIdOf(session) === latestId
                      ? h('span', { style: { flex: '0 0 auto', color: PAPER.accentText, fontSize: '10px' } }, '最新')
                      : null,
                  ),
                ),
              ),
        ),
        h(
          'div',
          { style: { marginTop: '6px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
          shown.length + ' / ' + sessions.length + ' 条' + (rows.length > shown.length ? '（只显示前 ' + LIMIT + ' 条）' : ''),
        ),
      )
    }

    function StackGroup(props) {
      const {
        workspace,
        sessions,
        expanded,
        flip,
        formatRelative,
        onOpen,
        onToggleGroup,
        onFlip,
        onReset,
        onArchive,
        onRemove,
        onNewSession,
        onRename,
        onUnarchive,
        onMove,
        canStartSession = true,
        otherWorkspaces,
        layers,
        unreadIds,
        motion,
        variant,
        unresolved = false,
      } = props
      // Lifecycle lives where the objects are: the slot knows which workspace it is
      // and which session is on top, so archiving and eviction need no trip to the
      // sidebar. Nothing is touched without a second click for the destructive one.
      const [menu, setMenu] = React.useState(null)
      // The header folds below 720px; StackGroup owns the header, so it needs the flag
      // as well as StackPanel (which owns the grid).
      const narrow = useNarrow(720)
      const [exiting, setExiting] = React.useState(false)
      const openFromThisSlot = (event, session) => {
        // Opening a card is the click that clears its green dot; the main-view
        // watcher clears it too, but doing it here removes the dot on this frame
        // instead of one render later.
        try {
          const id = session && (session.id || session.sessionId)
          if (id) clearUnseen([String(id)])
        } catch (_noSession) {}
        if (typeof onOpen === 'function') onOpen(event, session)
      }
      const [draft, setDraft] = React.useState(projectLabel(workspace))
      React.useEffect(() => {
        if (!menu) return undefined
        const close = () => setMenu(null)
        // 键盘同样能收起：点外部之外没有第二条关闭路径，浮层就成了"必须用鼠标"的陷阱。
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setMenu(null)
        }
        document.addEventListener('click', close)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('click', close)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [menu])
      const maxLayers = Math.max(1, Math.min(MAX_LAYERS, layers || MAX_LAYERS))
      const sorted = sessions.slice().sort((a, b) => updatedAtMs(b) - updatedAtMs(a))
      const total = sorted.length
      // The card face carries the same live clock as the capsule. Subagent-only work
      // has no observed start, so it keeps the word rather than a fake 0:00.
      useSecondTick(sorted.some((entry) => entry && entry.running === true))
      // One folder per project in the collapsed view: the project is the drawer,
      // and a drawer shows one file at a time. `layers` is how many papers sit
      // behind that file, not how many files are laid out in a row.
      const front = total ? sorted[flip % total] : null
      // 项目级的灯：牌堆顶上那张卡不一定是有未读的那张（最多 55 个会话一个牌堆），
      // 只看卡面的灯，未读就会“时隐时现”。组头这盏灯回答的是“哪个项目有事”，
      // 与卡面上的灯分工：一个管项目，一个管具体哪张。
      const unreadCount =
        unreadIds && typeof unreadIds.has === 'function'
          ? sorted.reduce((count, entry) => count + (unreadIds.has(sessionIdOf(entry)) ? 1 : 0), 0)
          : 0

      // The deck's physical thickness in pixels. Square-root scaling: 2 files ≈
      // 15px of paper edge, 41 files ≈ 44px — a difference you can see without
      // measuring. The 层数上限 preference scales the whole range.
      const capScale = { 3: 0.54, 4: 0.72, 5: 0.84, 6: 1, 7: 1.12, 8: 1.24 }[maxLayers] || 1
      const stackCount = total <= 1 ? 0 : Math.min(maxLayers, Math.max(1, Math.round(capScale * Math.ceil(Math.sqrt(total)))))

      // One click on the row toggles the project open/closed. It used to need a
      // double-click on the row or a click on the tiny chevron, which read as
      // "collapsing stopped working".
      const head = h(
        'div',
        {
          role: 'button',
          tabIndex: 0,
          'aria-expanded': expanded ? 'true' : 'false',
          'aria-label':
            (expanded ? '收起 ' : '展开 ')
            + projectLabel(workspace)
            + (unreadCount > 0 ? '，' + unreadCount + ' 待查看' : ''),
          onClick: () => onToggleGroup(workspace),
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onToggleGroup(workspace)
            }
          },
          style: {
            ...groupHeadStyle,
            cursor: 'pointer',
            padding: '2px 0',
            paddingRight: '22px',
            flexDirection: 'column',
            alignItems: 'stretch',
            gap: '1px',
          },
        },
        // Two lines inside a 208px drawer: the name, then the counters.
        h(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
          h(
            'span',
            { 'aria-hidden': true, style: { flex: '0 0 auto', color: 'var(--dsw-alias-brand-primary)', fontSize: '11px' } },
            expanded ? '▾' : '▸',
          ),
          h(
            'span',
            {
              style: {
                fontWeight: 600,
                fontSize: '12px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              },
            },
            projectLabel(workspace),
          ),
          unreadCount > 0
            ? h('span', {
                key: 'lamp',
                className: 'auraf-group-lamp',
                title: unreadCount + ' 待查看',
                'aria-hidden': 'true',
              })
            : null,

        ),
        h(
          'span',
          {
            style: {
              display: 'flex',
              alignItems: 'baseline',
              gap: '6px',
              paddingLeft: '16px',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: '11px',
              whiteSpace: 'nowrap',
              // The card is ~170px wide: the counts give way with an ellipsis so the
              // health chip keeps its full text instead of being clipped to "档案 今".
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              fontVariantNumeric: 'tabular-nums',
            },
          },
          // Unresolved ≠ empty. A client that paints before the summaries arrive (the
          // phone on a busy host: ~1900 sessions) used to say "空" here while the
          // workspace clearly has ids — the same lie as the placeholder cards.
          h(
            'span',
            null,
            stackGroupCount(total, unresolved),
          ),
          // The newest timestamp lives in the drawer label, so "which one is the
          // latest" is answerable even when an older file is on top.
          // The front card already prints its own time; repeating it in the header
          // pushed the page counter past the card edge.
          // The card body already shows the running dot and label; repeating the
          // status here printed "运行中" twice on the same card.
          // Page 1 needs no counter: the "back to newest" affordance is only useful
          // after a flip, and the row is too narrow to carry a constant 1/42.
          total > 1 && !expanded && flip % total !== 0
            ? h(
                'span',
                {
                  // Clicking the page counter jumps back to the newest file, and the
                  // affordance is visible exactly when it is useful: away from page 1.
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': '回到最新（第 1 张）',
                  title: '回到最新',
                  onClick: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onReset(workspace)
                  },
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      event.stopPropagation()
                      onReset(workspace)
                    }
                  },
                  style: {
                    marginLeft: 'auto',
                    padding: '0 4px',
                    borderRadius: '4px',
                    color: flip % total === 0 ? 'var(--dsw-alias-label-secondary)' : PAPER.accentText,
                    borderBottom: flip % total === 0 ? '1px solid transparent' : '1px dashed currentColor',
                    cursor: 'pointer',
                  },
                },
                ((flip % total) + 1) + '/' + total,
                flip % total === 0 ? null : ' ⟲',
              )
            : null,
        ),
      )

      // The new-session action sits in the corner people actually reach for and is
      // always visible; ⋯ still appears with the pointer, for management only.
      // P22: it opens an EMPTY session. Memory lives in files, not in a composer.
      const newSessionButton = canStartSession
        ? h(
            'button',
            {
              type: 'button',
              className: 'auraf-new-btn',
              title: '新建会话',
              'aria-label': '新建会话',
              onClick: (event) => {
                event.preventDefault()
                event.stopPropagation()
                const start = typeof onNewSession === 'function' ? onNewSession : runtime.startSession
                if (typeof start === 'function') {
                  try {
                    start(workspace.workspaceId)
                  } catch (error) {
                    console.error('[aurafolio] new session failed:', error)
                  }
                }
              },
            },
            '＋',
          )
        : null

      // Per-slot lifecycle: ⋯ appears with the pointer, the destructive item needs a
      // second click, and both actions come from the services the shell already owns.
      const menuButton = h(
        'button',
        {
          type: 'button',
          className: 'auraf-menu-btn',
          title: '管理工作区',
          'aria-label': '管理工作区',
          'aria-expanded': menu ? 'true' : 'false',
          onClick: (event) => {
            event.preventDefault()
            event.stopPropagation()
            setMenu((current) => (current ? null : 'menu'))
          },
        },
        '⋯',
      )
      const menuPopover = menu
        ? h(
            'div',
            { className: 'auraf-menu', onClick: (event) => event.stopPropagation() },
            canStartSession
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'auraf-menu-item',
                    onClick: (event) => {
                      event.stopPropagation()
                      const start = typeof onNewSession === 'function' ? onNewSession : runtime.startSession
                      if (typeof start === 'function') {
                        try {
                          start(workspace.workspaceId)
                        } catch (error) {
                          console.error('[aurafolio] new session failed:', error)
                        }
                      }
                      setMenu(null)
                    },
                  },
                  '新建会话',
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                disabled: !front,
                onClick: (event) => {
                  event.stopPropagation()
                  setMenu(null)
                  if (!front || typeof onArchive !== 'function') return
                  // The slab folds into its slot before it leaves the list: the
                  // archive call lands after the motion, so the card is never
                  // yanked out from under the animation.
                  setExiting(motion !== false)
                  const id = sessionIdOf(front)
                  const startedAt = Date.now()
                  try {
                    window.__aurafLog = window.__aurafLog || []
                    window.__aurafLog.push({ at: startedAt, ev: 'archive:start', id })
                  } catch (_noWindow) {
                    /* non-browser harness */
                  }
                  const finishArchive = () => {
                    try {
                      window.__aurafLog.push({ at: Date.now(), ev: 'archive:call', id, ms: Date.now() - startedAt })
                    } catch (_noWindow) {}
                    onArchive(id)
                    setExiting(false)
                  }
                  if (motion === false) finishArchive()
                  else setTimeout(finishArchive, 340)
                },
              },
              '归档当前会话',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                onClick: (event) => {
                  event.stopPropagation()
                  setDraft(projectLabel(workspace))
                  setMenu('rename')
                },
              },
              '重命名工作区',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                disabled: !front,
                onClick: (event) => {
                  event.stopPropagation()
                  setMenu((current) => (current === 'move' ? 'menu' : 'move'))
                },
              },
              '移动当前会话…',
            ),
            menu === 'move' && front
              ? (otherWorkspaces || []).map((target) =>
                  h(
                    'button',
                    {
                      key: 'move-' + target.workspaceId,
                      type: 'button',
                      className: 'auraf-menu-item',
                      style: { paddingLeft: '18px', opacity: 0.9 },
                      onClick: (event) => {
                        event.stopPropagation()
                        if (typeof onMove === 'function') onMove(sessionIdOf(front), target.workspaceId)
                        setMenu(null)
                      },
                    },
                    '→ ' + projectLabel(target),
                  ),
                )
              : null,
            menu === 'rename'
              ? h(
                  'div',
                  { style: { padding: '4px 6px 6px' } },
                  h('input', {
                    autoFocus: true,
                    value: draft,
                    onChange: (event) => setDraft(event.target.value),
                    // 手机上「点空白收键盘」是最常见的收尾动作，那一下会把输入框卸掉：
                    // 不接 onBlur，改好的名字就静默丢了。Enter/Escape 先给自己打标记，
                    // 同一份草稿不会提交两次。
                    onBlur: (event) => {
                      if (event.target.dataset.committed === '1') return
                      event.target.dataset.committed = '1'
                      const next = String(event.target.value || '').trim()
                      if (next && typeof onRename === 'function') onRename(workspace.workspaceId, next)
                      setMenu(null)
                    },
                    onKeyDown: (event) => {
                      event.stopPropagation()
                      if (event.key === 'Enter') {
                        event.currentTarget.dataset.committed = '1'
                        const next = draft.trim()
                        if (next && typeof onRename === 'function') onRename(workspace.workspaceId, next)
                        setMenu(null)
                      } else if (event.key === 'Escape') {
                        event.currentTarget.dataset.committed = '1'
                        setMenu(null)
                      }
                    },
                    style: {
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '3px 6px',
                      borderRadius: 'var(--auraf-r-control, 6px)',
                      border: '1px solid var(--dsw-alias-border-l2)',
                      background: 'var(--dsw-alias-bg-layer-2)',
                      color: 'var(--dsw-alias-label-primary)',
                      fontSize: '12px',
                    },
                  }),
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                onClick: (event) => {
                  event.stopPropagation()
                  if (menu === 'confirm') {
                    if (typeof onRemove === 'function') onRemove(workspace.workspaceId)
                    setMenu(null)
                  } else {
                    setMenu('confirm')
                  }
                },
              },
              menu === 'confirm' ? '再点一次移除' : '移除工作区',
            ),
          )
        : null

      if (expanded) {
        return h(
          'div',
          { style: { ...groupStyle, width: '100%', flex: '1 1 100%' } },
          head,
          newSessionButton,
          menuButton,
          menuPopover,
          total === 0
            ? h(
                'div',
                { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px' } },
                stackGroupEmpty(unresolved),
              )
            : h(SessionList, {
                sessions: sorted,
                latestId: sorted.length ? sessionIdOf(sorted[0]) : null,
                formatRelative,
                onOpen: openFromThisSlot,
                onArchive,
                onUnarchive,
                onMove,
                otherWorkspaces,
                onClose: () => onToggleGroup(workspace),
              }),
        )
      }

      return h(
        'div',
        // The drawer grows upward for a fat stack, so the paper block never covers
        { style: narrow ? { ...groupStyle, width: '100%' } : groupStyle },
        head,
        newSessionButton,
        menuButton,
        menuPopover,
        total === 0
          ? h(
              'div',
              { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px' } },
              stackGroupEmpty(unresolved),
            )
          : // The stack rises *above* the folder, so its height is reserved here as
            // padding: the header keeps its place and the papers never cover it.
            h(
              'div',
            { style: { paddingTop: String(stackCount * 3 + 2) + 'px', paddingLeft: String(stackCount * 3) + 'px' } },
              h(StackLayers, {
                workspace,
                front,
                total,
                flip,
              motion,
              stackCount,
              variant,
              exiting,
              latestId: sorted.length ? sessionIdOf(sorted[0]) : null,
              unreadIds,
              formatRelative,
              onOpen: openFromThisSlot,
              onFlip,
              onReset,
            }),
            ),
      )
    }

    /**
     * The paper stack. Wheel handling is attached natively with
     * `{ passive: false }`: React routes `onWheel` through a passive root
     * listener, so `event.preventDefault()` there is ignored and the panel
     * scrolls instead of flipping — which is exactly the reported bug.
     */
    function StackLayers(props) {
      // 手机单列：卡片整宽要由这里决定——桌面的 176px 在 411px 视口里会空掉半屏。
      // （上一轮把这个判断写在牌堆组件外，作用域里没有 narrow，直接把面板打崩了。）
      const narrow = useNarrow(720)
      const { workspace, front, total, flip, stackCount, motion, latestId, unreadIds, formatRelative, onOpen, onFlip, onReset, variant, exiting } = props
      const nodeRef = React.useRef(null)
      const flipRef = React.useRef(onFlip)
      flipRef.current = onFlip
      // Direction of the last flip decides which way the sheet slides in.
      const prevFlip = React.useRef(flip)
      const forward = flip >= prevFlip.current
      React.useEffect(() => {
        prevFlip.current = flip
      }, [flip])
      const animate = motion !== false && total > 1
      const animationName = forward ? 'auraf-sheet-up' : 'auraf-sheet-down'

      React.useEffect(() => {
        const node = nodeRef.current
        if (!node || total < 2) return undefined
        const onWheelNative = (event) => {
          if (Math.abs(event.deltaY) < 4) return
          event.preventDefault()
          event.stopPropagation()
          flipRef.current(workspace, event.deltaY > 0 ? 1 : -1, total)
        }
        node.addEventListener('wheel', onWheelNative, { passive: false })
        return () => node.removeEventListener('wheel', onWheelNative)
      }, [workspace, total])

      return h(
        'div',
        {
          ref: nodeRef,
          role: 'group',
          className: 'auraf-group',
          tabIndex: 0,
          'aria-label': projectLabel(workspace) + ' 会话卡，第 ' + ((flip % total) + 1) + '/' + total + ' 张',
          onKeyDown: (event) => {
            // Alt+↑/↓ 跨组移动：普通方向键是"在抽屉里翻页"，跨项目此前只能靠鼠标。
            // 用 Alt 而不是单独 ↑/↓，是为了不抢掉组内翻卡。
            if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
              event.preventDefault()
              const node = event.currentTarget
              const all = Array.from(document.querySelectorAll('[data-auraf-panel="stack"] .auraf-group'))
              const index = all.indexOf(node)
              const next = all[event.key === 'ArrowUp' ? index - 1 : index + 1]
              if (next && typeof next.focus === 'function') next.focus()
              return
            }
            if (total < 2) return
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
              event.preventDefault()
              onFlip(workspace, 1, total)
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
              event.preventDefault()
              onFlip(workspace, -1, total)
            } else if (event.key === 'Home') {
              // Home = back to the newest file, the same gesture the counter offers.
              event.preventDefault()
              onReset(workspace)
            } else if (event.key === 'Enter' || event.key === ' ') {
              if (front) {
                event.preventDefault()
                onOpen(event, front)
              }
            }
          },
          style: {
            position: 'relative',
            marginTop: '10px',
            // A single folder per project; the sheets behind it (the "卡片层数"
            // preference) give the depth.
            display: 'flex',
            gap: '10px',
            borderRadius: 'var(--auraf-r-control, 10px)',
            outlineOffset: '2px',
            overscrollBehavior: 'contain',
          },
        },
        front
          ? h(SessionCard, {
              key: sessionIdOf(front) || 'front',
              session: front,
              formatRelative,
              onOpen,
              latest: Boolean(latestId) && sessionIdOf(front) === latestId,
              // The lamp belongs to the sheet on top, not to the drawer: flipping to
              // an unread sheet lights it, flipping away puts it out.
              unread: Boolean(unreadIds && typeof unreadIds.has === 'function' && unreadIds.has(sessionIdOf(front))),
              stackCount,
              variant,
              animate,
              animationName,
              style: narrow
                ? { width: '100%', height: String(CARD_H) + 'px' }
                : { width: String(CARD_W) + 'px', height: String(CARD_H) + 'px' },
            })
          : null,
      )
    }

    // The normal path is one automatic, single-QR connection. Fixed transports
    // stay available below it as a troubleshooting fallback.
    const REMOTE_NOTES = {
      lan: '固定使用局域网；手机离开这个 Wi-Fi 后旧的二维码地址会不可达',
      auto: '一个二维码；隧道可达时换 Wi‑Fi／蜂窝或刷新后无需重扫。隧道不可用且浏览器无法探测局域网时，旧地址可能失效',
      tunnel: '固定使用 Cloudflare 隧道；保持页面打开，但快速隧道重连换发地址后需要重新扫码',
      direct6: '手机关闭 Wi-Fi 使用蜂窝网络扫码；地址变化后请重新扫码',
      relay: '需要自备一台中继服务器和域名；当前版本尚未接入',
    }
    const MODE_LABEL = {
      lan: '局域网',
      auto: '自动连接',
      tunnel: 'Cloudflare 隧道',
      direct6: 'IPv6 直连',
      relay: '自建中继 + 域名',
    }
    const HELP_ROWS = {
      lan: [
        ['依赖', '同一个局域网'],
        ['网络', '手机与电脑在同一 Wi-Fi；离开就打不开'],
        ['适用', '在家快速连接，零中间人'],
      ],
      relay: [
        ['依赖', '一台中继服务器 + 一个域名'],
        ['网络', '任意网络（经中继）'],
        ['状态', '当前版本尚未实现'],
      ],
      auto: [
        ['线路', '公网隧道（跨网络稳定）优先；仅浏览器允许时才回退局域网'],
        ['二维码', '只有一个；隧道可达时换 Wi‑Fi／蜂窝或刷新后自动恢复，无需重扫'],
        ['边界', '只有局域网入口时，离开该网络后需要重新取得入口'],
        ['适用', '家里 Wi-Fi 与外出共用一个码'],
      ],
      tunnel: [
        ['依赖', 'Cloudflare 服务（无需账号、无需公网 IP）'],
        ['网络', '任意网络；手机用 Wi-Fi 或蜂窝都可'],
        ['适用', '外出、移动网络、家里没有公网 IPv6'],
      ],
      direct6: [
        ['依赖', '公网 IPv6 稳定地址'],
        ['网络', '需 IPv6 入站；手机必须用蜂窝网络'],
        ['适用', '有稳定公网 IPv6 且能放行入站'],
      ],
    }

    /**
     * The QR popup: a large code, one necessary sentence, a close button, and one
     * line underneath for detection/失败 reasons. Closing it is UI-only: it never
     * calls remote-stop, so the phone connection survives.
     */
    function PhoneModal(props) {
      const modal = props.modal
      const close = props.onClose
      const dialogRef = React.useRef(null)
      const closeRef = React.useRef(close)
      closeRef.current = close
      React.useEffect(() => {
        const dialog = dialogRef.current
        const previous = document.activeElement
        const focusable = () =>
          dialog
            ? [...dialog.querySelectorAll(
                'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]',
              )].filter(
                (item) =>
                  item.getAttribute('aria-disabled') !== 'true' &&
                  !item.hidden &&
                  !item.closest('[inert], [hidden]') &&
                  (item.tagName === 'SUMMARY' || !item.closest('details:not([open])')),
              )
            : []
        const items = focusable()
        const initial = (dialog && dialog.querySelector('[data-auraf-modal-close]')) || items[0] || dialog
        if (dialog && !dialog.contains(document.activeElement) && initial && typeof initial.focus === 'function') {
          try {
            initial.focus({ preventScroll: true })
          } catch (_noFocusOptions) {
            initial.focus()
          }
        }
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            closeRef.current()
            return
          }
          if (event.key !== 'Tab') return
          const available = focusable()
          if (!dialog || available.length === 0) {
            event.preventDefault()
            if (dialog) dialog.focus()
            return
          }
          const first = available[0]
          const last = available[available.length - 1]
          const current = document.activeElement
          const leaving =
            current === dialog ||
            !dialog.contains(current) ||
            (event.shiftKey ? current === first : current === last)
          if (!leaving) return
          event.preventDefault()
          const target = event.shiftKey ? last : first
          if (typeof target.focus === 'function') target.focus()
        }
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('keydown', onKey, true)
          if (
            previous &&
            previous !== document.body &&
            previous.isConnected !== false &&
            typeof previous.focus === 'function'
          ) {
            try {
              previous.focus({ preventScroll: true })
            } catch (_noRestoreFocus) {}
          }
        }
      }, [])
      const extra =
        (props.line || '') ||
        (props.live && props.live.addressChanged ? 'IPv6 地址已变化，请重新扫码' : '')
      return h(
        'div',
        {
          'data-auraf-remote-modal': modal.mode,
          role: 'presentation',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) close()
          },
          style: {
            position: 'fixed',
            inset: 0,
            // Portaled to document.body: the shell.overlay layer itself is z20,
            // below the mobile drawer (70/71) and DSH's right floating panels
            // (60) and fullscreen right panel (40). This is a top-level dialog.
            zIndex: 1300,
            background: 'rgba(0, 0, 0, 0.55)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            // 手机横屏/矮屏时二维码比视口还高：遮罩必须能滚，而且用 safe 居中，
            // 否则 flex 居中会把顶部推出可滚动区，关闭按钮点不到。
            justifyContent: 'safe center',
            overflow: 'auto',
            gap: '10px',
            padding: '24px',
          },
        },
        h(
          'div',
          {
            role: 'dialog',
            ref: dialogRef,
            tabIndex: -1,
            'aria-modal': 'true',
            'aria-label': MODE_LABEL[modal.mode] + ' 二维码',
            style: {
              width: 'min(92vw, 380px)',
              padding: '18px',
              borderRadius: 'var(--auraf-r-card, 16px)',
              background: 'var(--dsw-alias-bg-layer-1)',
              color: 'var(--dsw-alias-label-primary)',
              boxShadow: '0 30px 80px -30px rgba(0, 0, 0, 0.8)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
            },
          },
          modal.qr
            ? h('img', {
                key: 'qr',
                'data-auraf-modal-qr': true,
                src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(modal.qr),
                alt: '手机配对二维码',
                style: {
                  width: '300px',
                  height: '300px',
                  maxWidth: '78vw',
                  maxHeight: 'min(78vw, 46vh)',
                  background: '#fff',
                  borderRadius: 'var(--auraf-r-card, 12px)',
                  padding: '8px',
                  boxSizing: 'content-box',
                },
              })
            : h(
                'div',
                {
                  key: 'pending',
                  'data-auraf-modal-pending': true,
                  style: {
                    width: '300px',
                    height: '300px',
                    maxWidth: '78vw',
                    maxHeight: 'min(78vw, 46vh)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'var(--dsw-alias-bg-layer-2)',
                    borderRadius: 'var(--auraf-r-card, 12px)',
                    color: 'var(--dsw-alias-label-secondary)',
                    fontSize: '12px',
                  },
                },
                modal.failed ? '未生成二维码' : '二维码准备中…',
              ),
          h(
            'p',
            { key: 'note', style: { margin: 0, textAlign: 'center', fontSize: '13px', lineHeight: '1.5' } },
            modal.note,
          ),
          props.advanced || null,
          h(
            'div',
            {
              key: 'actions',
              role: 'group',
              style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' },
            },
            props.actions || null,
            h(
              'button',
              {
                key: 'close',
                type: 'button',
                'data-auraf-modal-close': true,
                className: 'auraf-ghost',
                onClick: close,
                style: { fontSize: '13px' },
              },
              '关闭',
            ),
          ),
        ),
        extra
          ? h(
              'div',
              {
                'data-auraf-modal-line': true,
                style: {
                  maxWidth: '520px',
                  fontSize: '12px',
                  color: '#fff',
                  opacity: 0.9,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
              },
              extra,
            )
          : null,
      )
    }

    /**
     * Phone access is a popup, not a destination page. Clicking the sidebar
     * entry mounts this component, opens the single auto QR immediately, and
     * closing the popup returns to the view that was active beforehand. Closing
     * the popup is UI-only: remote-stop remains an explicit action.
     */
    function RemotePanel(props) {
      const [live, setLive] = React.useState({ phase: 'loading' })
      const [modal, setModal] = React.useState({
        mode: 'auto',
        qr: '',
        note: REMOTE_NOTES.auto,
        pending: true,
        failed: false,
      })
      const [busy, setBusy] = React.useState('')
      const [line, setLine] = React.useState('')
      const [help, setHelp] = React.useState('')
      const alive = React.useRef(true)
      const decided = React.useRef(false)

      const refresh = React.useCallback(() => {
        const receive = (info) => {
          if (!alive.current) return null
          if (!info || typeof info !== 'object') {
            setLive({ phase: 'idle' })
            return null
          }
          const phase = info.phase || (info.active ? 'connected' : 'idle')
          const next = { ...info, phase }
          setLive(next)
          return next
        }
        try {
          return bridge
            .enqueue({ op: 'remote-status' })
            .then(receive)
            .catch(() => null)
        } catch (_noBridge) {
          return Promise.resolve(null)
        }
      }, [])

      const closeDialog = React.useCallback(() => {
        if (!alive.current) return
        alive.current = false
        setModal(null)
        try {
          if (props && typeof props.onClose === 'function') props.onClose()
        } catch (_closeFailed) {}
      }, [props])

      const openModal = (mode, info, failed) => {
        const nextMode = mode || 'auto'
        const isFailure = Boolean(failed)
        const qr = isFailure ? '' : (info && info.qr) || ''
        setModal({
          mode: nextMode,
          qr,
          note: REMOTE_NOTES[nextMode] || REMOTE_NOTES.auto,
          pending: !isFailure && !qr,
          failed: isFailure,
        })
      }

      // Read the real snapshot before deciding to start anything. In particular,
      // reconnecting and retry-exhausted sessions are still active/failed work:
      // issuing remote-start here would stop them and discard their retry state.
      React.useEffect(() => {
        alive.current = true
        const timer = setInterval(() => {
          refresh()
        }, 3000)
        refresh()
        return () => {
          alive.current = false
          clearInterval(timer)
        }
      }, [refresh])

      // Decide exactly once, from a known status rather than from a failed read.
      React.useEffect(() => {
        if (decided.current || live.phase === 'loading') return
        decided.current = true
        const mode = live.mode || live.savedMode || 'auto'
        if (live.phase === 'disconnected' || live.retryExhausted) {
          openModal(mode, null, true)
          return
        }
        if (
          live.active ||
          live.phase === 'connected' ||
          live.phase === 'waiting' ||
          live.phase === 'reconnecting'
        ) {
          openModal(mode, live)
          return
        }
        if (live.phase === 'idle') {
          chooseMode('auto')
          return
        }
        openModal(mode, null, true)
      }, [live])

      const pollingDirect6 = live.mode === 'direct6' && (live.phase === 'waiting' || live.phase === 'connected')
      React.useEffect(() => {
        if (!pollingDirect6) return undefined
        let current = true
        const poll = setInterval(() => {
          try {
            bridge
              .enqueue({ op: 'ipv6-status' }, 8000)
              .then((info) => {
                if (!current || !info || !info.ok) return
                if (info.phase === 'timeout' || info.phase === 'failed') {
                  const failure = info.failure || {}
                  setLive((prev) => ({
                    ...prev,
                    active: false,
                    phase: 'disconnected',
                    lastError: failure.message || 'IPv6 测试失败',
                    qr: '',
                  }))
                  setModal((prev) => (prev ? { ...prev, qr: '', pending: false, failed: true } : prev))
                  setLine('失败：' + (failure.message || '未收到手机的配对请求'))
                } else if (info.phase === 'verified') {
                  setLive((prev) => ({
                    ...prev,
                    phase: 'connected',
                    pairedAt: info.verifiedAt || prev.pairedAt,
                  }))
                }
              })
              .catch(() => {})
          } catch (_noBridge) {}
        }, 2000)
        return () => {
          current = false
          clearInterval(poll)
        }
      }, [pollingDirect6])

      // A retry can finish while the popup is open: replace the placeholder with
      // the QR as soon as the live state has one, without closing the popup.
      React.useEffect(() => {
        if (!modal || !live.qr || modal.mode !== live.mode) return
        if (live.phase === 'disconnected' || live.phase === 'idle') return
        if (!modal.failed && !modal.pending && modal.qr === live.qr) return
        setModal((prev) => {
          if (!prev) return prev
          if (!prev.failed && !prev.pending && prev.qr === live.qr) return prev
          return { ...prev, qr: live.qr, pending: false, failed: false }
        })
      }, [live.qr, live.mode, live.phase, modal])

      // A dead connection must not leave a stale QR on screen. The retry
      // action stays visible (from `live.phase`) after the code is cleared.
      React.useEffect(() => {
        if (!modal || !modal.qr) return
        if (live.phase === 'disconnected' || live.phase === 'idle' || (live.phase === 'reconnecting' && !live.qr)) {
          setModal((prev) => (prev && prev.qr ? { ...prev, qr: '', pending: false, failed: true } : prev))
        }
      }, [live.phase, live.qr, modal])

      const chooseMode = (mode) => {
        if (busy) return
        setHelp('')
        setLine('')
        const alreadyOn = live.mode === mode && live.qr && (live.phase === 'connected' || live.phase === 'waiting' || live.active)
        if (alreadyOn) {
          // Re-opening the QR is a UI action; it must not restart the connection.
          openModal(mode, live)
          if (mode === 'direct6' && (live.addressChanged || live.addressWarning)) {
            try {
              bridge.enqueue({ op: 'remote-ack' }).catch(() => {})
            } catch (_noBridge) {}
            setLive((prev) => ({ ...prev, addressChanged: false, addressWarning: '' }))
          }
          return
        }
        setBusy(mode)
        openModal(mode, null)
        // `auto` is the one-QR mode: LAN + tunnel behind /__aura/smart.
        const request =
          mode === 'direct6'
            ? { op: 'ipv6-start' }
            : {
                op: 'remote-start',
                mode: mode === 'auto' ? 'auto' : mode === 'lan' ? 'lan' : 'tunnel',
              }
        try {
          bridge
            .enqueue(request, mode === 'direct6' ? 300000 : 90000)
            .then((info) => {
              if (!alive.current) return
              setBusy('')
              if (!info) {
                setModal((prev) => (prev ? { ...prev, failed: true } : prev))
                setLine('启动失败：没有返回结果')
                return
              }
              if (info.error) {
                setModal((prev) => (prev ? { ...prev, failed: true } : prev))
                setLine('启动失败：' + info.error)
                return
              }
              if (info.phase === 'reconnecting') {
                setLive(info)
                // The tunnel can be down while the LAN entry is already useful; a
                // "failed" card would hide a working code.
                if (info.qr) {
                  openModal(mode, info)
                  setLine(
                    '重连中：' + (info.lastError || 'cloudflared 未就绪') +
                      (info.lan && info.lan.length > 0 ? ' · 局域网仍可用' : ''),
                  )
                } else {
                  setModal((prev) => (prev ? { ...prev, failed: true } : prev))
                  setLine('重连中：' + (info.lastError || 'cloudflared 未就绪'))
                }
                refresh()
                return
              }
              const failure = info.failure
              const remoteInfo = info.remote || info
              if (info.ok === false || info.phase === 'failed' || !remoteInfo.qr) {
                // Keep the popup open with the reason on the line below it; the
                // close button is the only way out, and closing never stops a
                // connection.
                setModal((prev) => (prev ? { ...prev, failed: true } : prev))
                setLine('失败：' + (failure ? failure.message || failure.code : '没有拿到二维码'))
                refresh()
                return
              }
              const phase = info.phase === 'waiting' ? 'waiting' : remoteInfo.phase || 'connected'
              setLive({ ...remoteInfo, phase, mode: remoteInfo.mode || mode })
              openModal(mode, remoteInfo)
              if (mode === 'direct6') {
                const detection = info.detection || null
                const chosen =
                  detection && (detection.chosen || (detection.addresses && detection.addresses[0]))
                if (detection && detection.supported && chosen) {
                  setLine(
                    '使用稳定地址 ' +
                      chosen.address +
                      '（' +
                      (chosen.originLabel || chosen.suffixOrigin || '稳定') +
                      '）',
                  )
                } else if (failure) {
                  setLine(
                    '失败：' +
                      (failure.message || 'IPv6 不可用') +
                      (failure.hint ? ' · ' + failure.hint : ''),
                  )
                }
              }
              refresh()
            })
            .catch((error) => {
              if (!alive.current) return
              setBusy('')
              setModal((prev) => (prev ? { ...prev, failed: true } : prev))
              setLine('启动失败：' + String((error && error.message) || error))
            })
        } catch (error) {
          setBusy('')
          setModal((prev) => (prev ? { ...prev, failed: true } : prev))
          setLine('启动失败：' + String((error && error.message) || error))
        }
      }

      const stop = () => {
        if (busy) return
        setBusy('stop')
        try {
          bridge
            .enqueue({ op: 'remote-stop' }, 15000)
            .then(() => {
              // The user may close the dialog while stop is in flight. They
              // have already returned to their work; a late acknowledgement
              // must not call onClose again or move the page.
              if (!alive.current) return
              setBusy('')
              setLive({ phase: 'idle' })
              setLine('已断开')
              closeDialog()
            })
            .catch((error) => {
              if (!alive.current) return
              setBusy('')
              setLine('断开失败：' + String((error && error.message) || error))
            })
        } catch (error) {
          setBusy('')
          setLine('断开失败：' + String((error && error.message) || error))
        }
      }

      const retry = () => {
        if (busy) return
        setBusy('retry')
        setLine('正在重试…')
        try {
          bridge
            .enqueue({ op: 'remote-retry' }, 90000)
            .then((info) => {
              if (!alive.current) return
              setBusy('')
              if (!info) {
                setLine('重试失败：没有返回结果')
                return
              }
              if (info.error) {
                if (info.phase) setLive(info)
                setLine('重试失败：' + info.error)
                return
              }
              setLive(info)
              if (info.qr) openModal(info.mode || live.mode || modal.mode, info)
              if (info.phase === 'reconnecting') {
                setLine('重连中：第 ' + (info.reconnectAttempt || 1) + ' 次')
              } else if (info.phase === 'disconnected') {
                setLine('重试失败：' + (info.lastError || '未知原因'))
              } else {
                setLine('')
              }
              refresh()
            })
            .catch((error) => {
              if (!alive.current) return
              setBusy('')
              setLine('重试失败：' + String((error && error.message) || error))
            })
        } catch (error) {
          setBusy('')
          setLine('重试失败：' + String((error && error.message) || error))
        }
      }

      // Legacy IPv6 route: the one-time UAC grant still has an undo action when
      // a previous session is resumed in that mode.
      const revokeFirewall = () => {
        if (busy) return
        setBusy('firewall')
        setLine('正在撤销防火墙规则（可能再次弹出 UAC）…')
        try {
          bridge
            .enqueue({ op: 'ipv6-firewall-revoke' }, 300000)
            .then((info) => {
              if (!alive.current) return
              setBusy('')
              if (info && info.ok) setLine('已撤销「AuraFolio IPv6」防火墙规则；下次启用会重新添加。')
              else setLine('撤销失败：' + ((info && (info.message || info.error)) || '未知错误'))
            })
            .catch((error) => {
              if (!alive.current) return
              setBusy('')
              setLine('撤销失败：' + String((error && error.message) || error))
            })
        } catch (error) {
          setBusy('')
          setLine('撤销失败：' + String((error && error.message) || error))
        }
      }

      const phase = live.phase || 'idle'
      const connected = Boolean(live.active) && (phase === 'connected' || phase === 'waiting')
      const reconnecting = phase === 'reconnecting'
      const disconnected = phase === 'disconnected'
      const isWindowsClient =
        (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || '')) || live.platform === 'win32'
      const statusText = connected
        ? phase === 'waiting'
          ? '已连接 · 等待手机首次扫码'
          : live.lanOnly
            ? '已连接 · 仅局域网可用（公网隧道暂时不可用）'
            : '已连接'
        : reconnecting
          ? '重连中（第 ' + (live.reconnectAttempt || 1) + ' / 3 次）'
          : disconnected
            ? '已断开' + (live.lastError ? '：' + live.lastError : '')
            : ''
      const lanWarningText = live.lanWarning
        ? live.lanWarning +
          (connected
            ? '（断开手机远程后重新开启可重试）'
            : disconnected
              ? '（点击重试会重新开启并再次申请防火墙）'
              : '')
        : ''
      const statusLine =
        line ||
        (live.addressChanged
          ? 'IPv6 地址已变化，请重新扫码' +
            (live.addressChangedFrom && live.addressChangedTo
              ? '（' + live.addressChangedFrom + ' → ' + live.addressChangedTo + '）'
              : '')
          : '') ||
        live.addressWarning ||
        (live.urlChanged ? '隧道已重连，地址已更新，请重新扫码' : '') ||
        (live.resumeError ? '自动恢复失败：' + live.resumeError : '') ||
        [statusText, lanWarningText].filter(Boolean).join(' · ')

      const modeCard = (mode, title, subtitle, locked) =>
        h(
          'div',
          { key: mode, style: { position: 'relative', display: 'flex', alignItems: 'stretch', flex: '1 1 260px' } },
          h(
            'button',
            {
              type: 'button',
              'data-auraf-mode': mode,
              disabled: Boolean(busy) || Boolean(locked),
              title: locked ? '需要重启应用后生效' : undefined,
              onClick: () => {
                if (locked) {
                  setLine(
                    mode === 'relay'
                      ? '自建中继需要先部署中继服务器（当前版本未实现）'
                      : '需要重启应用后生效',
                  )
                  return
                }
                chooseMode(mode)
              },
              style: {
                flex: '1 1 auto',
                minHeight: '88px',
                padding: '14px 40px 14px 16px',
                textAlign: 'left',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: '4px',
                borderRadius: 'var(--auraf-r-card, 12px)',
                border:
                  '1px solid ' +
                  (live.mode === mode && connected ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
                background:
                  live.mode === mode && connected
                    ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-1))'
                    : 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-primary)',
                font: 'inherit',
                cursor: busy ? 'default' : 'pointer',
                opacity: busy && busy !== mode ? 0.55 : 1,
              },
            },
            h('span', { style: { fontSize: '15px', fontWeight: 600 } }, title),
            h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, subtitle),
            live.mode === mode && connected
              ? h('span', { style: { fontSize: '11px', color: '#5bbf7a' } }, '● 当前连接')
              : null,
          ),
          h(
            'div',
            { style: { position: 'absolute', top: '6px', right: '6px' } },
            h(
              'button',
              {
                type: 'button',
                'data-auraf-help': mode,
                'aria-label': title + ' 说明',
                'aria-expanded': help === mode,
                onMouseEnter: () => setHelp(mode),
                onMouseLeave: () => setHelp(''),
                onFocus: () => setHelp(mode),
                onBlur: () => setHelp(''),
                onClick: () => setHelp((current) => (current === mode ? '' : mode)),
                style: {
                  width: '18px',
                  height: '18px',
                  padding: 0,
                  borderRadius: '999px',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-secondary)',
                  fontSize: '11px',
                  lineHeight: '16px',
                  cursor: 'help',
                },
              },
              '?',
            ),
            help === mode
              ? h(
                  'div',
                  {
                    role: 'tooltip',
                    'data-auraf-help-card': mode,
                    style: {
                      position: 'absolute',
                      top: '30px',
                      right: 0,
                      zIndex: 40,
                      width: '300px',
                      maxWidth: '80vw',
                      padding: '12px 14px',
                      borderRadius: 'var(--auraf-r-control, 10px)',
                      border: '1px solid var(--dsw-alias-border-l1)',
                      background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1))',
                      boxShadow: '0 18px 40px -24px rgba(0, 0, 0, 0.65)',
                      fontSize: '12px',
                      lineHeight: '1.7',
                    },
                  },
                  h(
                    'div',
                    { style: { fontWeight: 600, marginBottom: '6px' } },
                    MODE_LABEL[mode],
                  ),
                  HELP_ROWS[mode].map(([key, value]) =>
                    h(
                      'div',
                      { key, style: { display: 'flex', gap: '8px' } },
                      h('span', { style: { width: '40px', flex: '0 0 auto', color: 'var(--dsw-alias-label-secondary)' } }, key),
                      h('span', null, value),
                    ),
                  ),
                )
              : null,
          ),
        )

      const legacyCards = [
        modeCard('lan', '局域网', '同一 Wi-Fi · 零中间人'),
        modeCard('direct6', 'IPv6 直连', '公网 IPv6 · 任意网络'),
        modeCard('tunnel', 'Cloudflare 隧道', '任意网络 · 免费 quick tunnel'),
        modeCard('relay', '自建中继 + 域名', '需要自备中继服务器', true),
      ]
      const smartReady = Boolean(live && live.capabilities && live.capabilities.auto)
      const advanced = smartReady
        ? h(
            'details',
            {
              'data-auraf-remote-advanced': true,
              style: { marginTop: '4px', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', alignSelf: 'stretch' },
            },
            h('summary', { style: { cursor: 'pointer', color: 'var(--dsw-alias-label-primary)', textAlign: 'center' } }, '高级：固定单条线路（排查用）'),
            h(
              'p',
              { style: { margin: '8px 0', lineHeight: '1.6' } },
              '这些线路只使用一个固定地址，不建议作为手机切换 Wi-Fi 与蜂窝网络时的日常入口。',
            ),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px' } }, legacyCards),
          )
        : null
      const actions = []
      if (connected || reconnecting) {
        actions.push(
          h(
            'button',
            {
              key: 'stop',
              type: 'button',
              'data-auraf-remote-stop': true,
              className: 'auraf-ghost',
              onClick: stop,
              disabled: Boolean(busy),
              style: { fontSize: '13px' },
            },
            busy === 'stop' ? '正在断开…' : '断开连接',
          ),
        )
      }
      if (modal && (modal.failed || disconnected || reconnecting || live.lanOnly)) {
        actions.push(
          h(
            'button',
            {
              key: 'retry',
              type: 'button',
              'data-auraf-remote-retry': true,
              className: 'auraf-ghost',
              onClick: () => {
                if (busy) return
                // A direct6 timeout stops its one-shot session on the backend,
                // so remote-retry would answer "no recoverable connection";
                // start a fresh IPv6 test instead.
                if (modal.mode === 'direct6') chooseMode('direct6')
                else if (disconnected || reconnecting || live.lanOnly || live.retryExhausted) retry()
                else chooseMode('auto')
              },
              disabled: Boolean(busy),
              style: { fontSize: '13px' },
            },
            busy === 'retry' ? '正在重试…' : live.lanOnly && connected ? '重试公网隧道' : '重试',
          ),
        )
      }
      if (isWindowsClient && (live.mode === 'direct6' || live.savedMode === 'direct6')) {
        actions.push(
          h(
            'button',
            {
              key: 'firewall',
              type: 'button',
              className: 'auraf-ghost',
              onClick: revokeFirewall,
              disabled: Boolean(busy),
              style: { fontSize: '13px' },
            },
            busy === 'firewall' ? '正在撤销…' : '撤销 IPv6 防火墙放行',
          ),
        )
      }

      return modal
        ? h(PhoneModal, {
            key: 'modal',
            modal,
            line: statusLine,
            live,
            actions,
            advanced,
            onClose: closeDialog,
          })
        : null
    }

    /**
     * Frame-wide overlay host for the phone QR dialog. It is mounted even while
     * the phone modal is closed, so every route (the sidebar row, its More-menu
     * entry, keyboard activation) can open the same dialog without changing the
     * main panel or unmounting the conversation behind it.
     */
    function RemotePopupHost() {
      const [open, setOpen] = React.useState(remotePopup.open)
      React.useEffect(() => {
        let alive = true
        const sync = () => {
          if (alive) setOpen(remotePopup.open)
        }
        sync()
        const unsubscribe = remotePopup.subscribe(sync)
        return () => {
          alive = false
          unsubscribe()
        }
      }, [])
      if (!open) return null
      const dialog = h(RemotePanel, { key: 'remote-popup', onClose: closeRemotePopup })
      if (ReactDOM && typeof ReactDOM.createPortal === 'function' && document.body) {
        return ReactDOM.createPortal(dialog, document.body)
      }
      return dialog
    }

    // One notice for the last successful archive. It carries the archived id
    // explicitly: a second archive replaces the first notice (and its timer), and
    // an old click can never unarchive whichever session happens to be newest.
    function archiveUndoMessage(notice) {
      if (!notice) return ''
      const title = notice.title || notice.id
      if (notice.state === 'archived') return '已归档「' + title + '」'
      if (notice.state === 'undoing') return '正在恢复「' + title + '」…'
      if (notice.state === 'undone') return '已恢复「' + title + '」'
      if (notice.state === 'failed') return '恢复「' + title + '」失败：' + (notice.error || '未知错误')
      return ''
    }

    function archiveUndoActionLabel(notice) {
      if (!notice) return ''
      if (notice.state === 'archived') return '撤销'
      if (notice.state === 'failed') return '重试'
      if (notice.state === 'undoing') return '撤销中…'
      return ''
    }

    function archiveUndoDelay(notice) {
      if (!notice) return 0
      if (notice.state === 'archived' || notice.state === 'failed') return ARCHIVE_UNDO_MS
      if (notice.state === 'undone') return ARCHIVE_UNDONE_MS
      return 0
    }

    // Non-modal, fixed to the lower-right corner instead of covering the page or
    // stealing focus. The theme aliases keep it readable in light, dark and skin
    // themes; hovering or focusing the notice pauses its dismissal timer.
    function ArchiveUndoToast(props) {
      const notice = props.notice
      if (!notice) return null
      const message = archiveUndoMessage(notice)
      const label = archiveUndoActionLabel(notice)
      const undoing = notice.state === 'undoing'
      return h(
        'div',
        {
          'data-auraf-archive-undo': notice.state,
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
          style: {
            position: 'fixed',
            right: '18px',
            bottom: '18px',
            zIndex: 955,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            maxWidth: 'min(440px, calc(100vw - 36px))',
            boxSizing: 'border-box',
            padding: '8px 10px 8px 14px',
            borderRadius: 'var(--auraf-r-card, 12px)',
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1))',
            color: 'var(--dsw-alias-label-primary)',
            boxShadow: 'var(--auraf-shadow-pop, 0 18px 40px -20px rgba(0,0,0,.35))',
            font: '13px/1.45 ui-sans-serif, system-ui, "Segoe UI", sans-serif',
          },
          onMouseEnter: props.onHoverChange ? () => props.onHoverChange(true) : undefined,
          onMouseLeave: props.onHoverChange ? () => props.onHoverChange(false) : undefined,
          onFocus: props.onFocusChange ? () => props.onFocusChange(true) : undefined,
          onBlur: props.onFocusChange ? () => props.onFocusChange(false) : undefined,
        },
        h(
          'span',
          {
            title: message,
            style: {
              flex: '1 1 auto',
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            },
          },
          message,
        ),
        label
          ? h(
              'button',
              {
                type: 'button',
                className: 'auraf-undo-btn',
                'data-auraf-archive-undo-action': 'true',
                disabled: undoing,
                onClick: props.onUndo ? () => props.onUndo(notice.token) : undefined,
                style: {
                  flex: '0 0 auto',
                  padding: '3px 10px',
                  borderRadius: 'var(--auraf-r-pill, 999px)',
                  border: '1px solid var(--dsw-alias-border-l1)',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  font: 'inherit',
                  fontWeight: 600,
                  cursor: undoing ? 'default' : 'pointer',
                  opacity: undoing ? 0.6 : 1,
                },
              },
              label,
            )
          : null,
      )
    }

    function useArchiveFlow(input) {
      const archive = input.archive
      const unarchive = typeof input.unarchive === 'function' ? input.unarchive : null
      const byId = input.byId || {}
      const notify = typeof input.notify === 'function' ? input.notify : null
      const [archiveConfirm, setArchiveConfirm] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [hovered, setHovered] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      const noticeRef = React.useRef(null)
      const seqRef = React.useRef(0)
      const inFlightRef = React.useRef(0)
      const aliveRef = React.useRef(true)
      noticeRef.current = notice

      React.useEffect(() => {
        aliveRef.current = true
        return () => {
          aliveRef.current = false
          inFlightRef.current = 0
          noticeRef.current = null
          seqRef.current += 1
        }
      }, [])

      const showArchiveUndo = React.useCallback(
        (id, title) => {
          if (!unarchive) return
          if (id === undefined || id === null || String(id) === '') return
          const token = ++seqRef.current
          const next = {
            token,
            id: String(id),
            title: String(title === undefined || title === null || title === '' ? id : title),
            state: 'archived',
            error: '',
          }
          inFlightRef.current = 0
          noticeRef.current = next
          setHovered(false)
          setFocused(false)
          setNotice(next)
        },
        [unarchive],
      )

      const undoArchive = React.useCallback(
        (token) => {
          const current = noticeRef.current
          if (!current || !unarchive) return
          if (token !== undefined && current.token !== token) return
          if (current.state !== 'archived' && current.state !== 'failed') return
          if (inFlightRef.current !== 0) return
          const activeToken = current.token
          inFlightRef.current = activeToken
          const pendingNotice = { ...current, state: 'undoing', error: '' }
          noticeRef.current = pendingNotice
          setNotice(pendingNotice)
          let request
          try {
            request = Promise.resolve(unarchive(current.id))
          } catch (error) {
            request = Promise.reject(error)
          }
          return request.then(
            () => {
              if (inFlightRef.current === activeToken) inFlightRef.current = 0
              if (!aliveRef.current) return
              const visible = noticeRef.current
              if (!visible || visible.token !== activeToken) return
              // The action (and its focus) is gone once restored: let the short
              // confirmation dismiss itself even if the browser kept no blur event.
              setFocused(false)
              const done = { ...visible, state: 'undone', error: '' }
              noticeRef.current = done
              setNotice(done)
            },
            (error) => {
              if (inFlightRef.current === activeToken) inFlightRef.current = 0
              if (aliveRef.current) {
                const visible = noticeRef.current
                if (visible && visible.token === activeToken) {
                  const message = String((error && error.message) || error || '未知错误').slice(0, 160)
                  const failed = { ...visible, state: 'failed', error: message }
                  noticeRef.current = failed
                  setNotice(failed)
                }
              }
              try {
                console.error('[aurafolio] unarchive failed:', error)
              } catch (_noConsole) {}
            },
          )
        },
        [unarchive],
      )

      const noticeToken = notice ? notice.token : 0
      const noticeState = notice ? notice.state : ''
      const paused = hovered || focused
      React.useEffect(() => {
        if (!notice || paused) return undefined
        const delay = archiveUndoDelay(notice)
        if (!delay) return undefined
        const token = notice.token
        const timer = setTimeout(() => {
          if (!aliveRef.current) return
          const current = noticeRef.current
          if (!current || current.token !== token) return
          if (current.state === 'undoing') return
          noticeRef.current = null
          setNotice(null)
        }, delay)
        return () => clearTimeout(timer)
      }, [noticeToken, noticeState, paused])

      // Archiving a Session with running work is refused by DSH 0.3. Surface the
      // refusal and ask before stopping that work; never turn the refusal into a
      // silent no-op by dropping the rejected promise.
      const requestArchive = React.useCallback(
        (sessionId) => {
          if (!sessionId || typeof archive !== 'function') return
          const id = String(sessionId)
          const session = byId && byId[id]
          const title = session ? titleOf(session) : id
          const report = (error) => {
            const activity = archiveRefusalActivity(error)
            if (activity !== null) {
              setArchiveConfirm({ sessionId: id, title, activity })
              return
            }
            console.error('[aurafolio] archive failed:', error)
            try {
              if (notify) notify('归档失败：' + String((error && error.message) || error))
            } catch (_noToast) {}
          }
          const archived = () => {
            try {
              showArchiveUndo(id, title)
            } catch (_noUndo) {}
          }
          try {
            Promise.resolve(archive(id)).then(archived, report)
          } catch (error) {
            report(error)
          }
        },
        [archive, byId, notify, showArchiveUndo],
      )

      const archiveAfterStop = React.useCallback(() => {
        if (!archiveConfirm) return
        const target = archiveConfirm
        setArchiveConfirm(null)
        const report = (error) => {
          console.error('[aurafolio] archive after stop failed:', error)
          try {
            if (notify) notify('归档失败：' + String((error && error.message) || error))
          } catch (_noToast) {}
        }
        const archived = () => {
          try {
            showArchiveUndo(target.sessionId, target.title || target.sessionId)
          } catch (_noUndo) {}
        }
        try {
          Promise.resolve(archive(target.sessionId, { stopActivity: true })).then(archived, report)
        } catch (error) {
          report(error)
        }
      }, [archive, archiveConfirm, notify, showArchiveUndo])

      React.useEffect(() => {
        if (!archiveConfirm) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setArchiveConfirm(null)
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [archiveConfirm])

      return {
        archiveConfirm,
        setArchiveConfirm,
        requestArchive,
        archiveAfterStop,
        undoNotice: unarchive ? notice : null,
        undoArchive,
        setUndoHovered: setHovered,
        setUndoFocused: setFocused,
      }
    }

    function HomeOverview(props) {
      const rows = Array.isArray(props.rows) ? props.rows : []
      const away = props.awayMs === null || props.awayMs === undefined
        ? '第一次打开这里'
        : '距上次打开：' + homeDurationText(props.awayMs)
      const now = typeof props.now === 'number' ? props.now : Date.now()
      const columns = props.narrow ? '1fr' : 'repeat(' + Math.min(rows.length, 3) + ', minmax(0, 1fr))'
      return h(
        'section',
        {
          className: 'auraf-home',
          'data-auraf-home': 'true',
          'aria-labelledby': 'auraf-home-title',
        },
        h(
          'div',
          { className: 'auraf-home-head' },
          h(
            'div',
            { className: 'auraf-home-copy' },
            h('div', { className: 'auraf-home-kicker' }, '回到工作台'),
            h('h3', { id: 'auraf-home-title', className: 'auraf-home-title' }, rows.length ? '回来接着做' : '从这里开始'),
            h(
              'p',
              { className: 'auraf-home-sub' },
              h('span', { 'data-auraf-home-away': 'true' }, away),
              rows.length ? ' · 下面是最近有动静的会话和它们的任务进度。' : ' · 还没有可继续的会话。',
            ),
          ),
          rows.length === 0 && typeof props.onWelcome === 'function'
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'auraf-ghost',
                  'data-auraf-home-welcome': 'true',
                  onClick: props.onWelcome,
                },
                '去官方首页开始',
              )
            : null,
        ),
        rows.length
          ? h(
              'div',
              { className: 'auraf-home-grid', style: { gridTemplateColumns: columns } },
              rows.map((row) => {
                const session = row.session
                const title = titleOf(session)
                const state = row.pending ? '等你回应' : row.running ? '正在运行' : ''
                const lastOpened =
                  row.lastOpenedAt > 0
                    ? '上次打开 ' + homeDurationText(Math.max(0, now - row.lastOpenedAt)) + '前'
                    : ''
                const activity = fmtTime(session.updatedAt, props.formatRelative) || ''
                const meta = [lastOpened, activity ? '最后活动 ' + activity : ''].filter(Boolean).join(' · ')
                const timeline = row.timeline
                const goal = row.goal
                const nextPrefix = timeline && timeline.nextStatus === 'active' ? '进行中：' : '下一步：'
                const nextLabel = timeline && timeline.next
                  ? timeline.nextFromOtherTree
                    ? timeline.nextTree + ' · ' + timeline.next
                    : timeline.next
                  : ''
                return h(
                  'button',
                  {
                    key: row.id,
                    type: 'button',
                    className: 'auraf-home-card',
                    'data-auraf-home-session': row.id,
                    // No aria-label: the visible title, state, task progress and
                    // next task must all remain part of the button's accessible name.
                    title: '打开会话：' + title,
                    onClick: (event) => props.onOpen(event, session),
                  },
                  h(
                    'span',
                    { className: 'auraf-home-card-top' },
                    h('span', { className: 'auraf-home-project' }, row.project),
                    state
                      ? h('span', { className: 'auraf-home-now', 'data-auraf-home-state': state }, state)
                      : null,
                  ),
                  h('span', { className: 'auraf-home-session-title' }, title),
                  timeline
                    ? h(
                        'span',
                        { className: 'auraf-home-task' },
                        h(
                          'span',
                          { className: 'auraf-home-task-line' },
                          h('span', { className: 'auraf-home-task-title' }, timeline.title),
                          h(
                            'span',
                            { className: 'auraf-home-percent' },
                            timeline.statusLabel + ' · ' + String(timeline.percent) + '%',
                          ),
                        ),
                        h(
                          'span',
                          { className: 'auraf-home-track', 'aria-hidden': 'true' },
                          h('span', { className: 'auraf-home-fill', style: { width: String(timeline.percent) + '%' } }),
                        ),
                        nextLabel
                          ? h('span', { className: 'auraf-home-next' }, nextPrefix + nextLabel)
                          : null,
                      )
                    : goal
                      ? h(
                          'span',
                          { className: 'auraf-home-task' },
                          h(
                            'span',
                            { className: 'auraf-home-task-line' },
                            h('span', { className: 'auraf-home-task-title' }, '目标 · ' + goal.title),
                            h('span', { className: 'auraf-home-percent' }, goal.statusLabel),
                          ),
                        )
                      : null,
                  h('span', { className: 'auraf-home-meta' }, meta || '时间未记录'),
                  h('span', { className: 'auraf-home-cta' }, '打开会话 →'),
                )
              }),
            )
          : null,
      )
    }

    function StackPanel(props) {
      const { useWorkspaces, useSessions, openSession, formatRelative, prefs } = props
      const archive = props.archiveSession
      const remove = props.removeWorkspace
      const newSession = props.startSession
      const moveSession = props.moveSession
      const notify = typeof props.notify === 'function' ? props.notify : null
      const canStartSession =
        typeof props.useRemoteAccess === 'function' ? props.useRemoteAccess('session/create') : true
      // Card material. `film` is a preview-only alternative the harness can select
      // with `?style=film`; the shipped default stays the slab.
      const variant = props.variant === 'film' ? 'film' : 'slab'
      const narrow = useNarrow(720)
      // One search box over every project: the sidebar's global search was the last
      // thing the stack could not do, and hunting a session across slots by eye is
      // exactly the case where flipping does not work.
      const [globalQuery, setGlobalQuery] = React.useState('')
      // Capture the previous visit once per page load, not once per render or
      // panel switch: the ordinary 30s clock tick must not reset "刚刚".
      const [homeAway] = React.useState(() => readHomeReturnGap(Date.now()))
      const searchRef = React.useRef(null)
      // `/` 与 Ctrl/Cmd+K 直接落到搜索框：键盘用户要去搜一个会话，眼下得先 Tab 过
      // 整串停靠点（每组 4 个）。正在输入时不抢键，避免把 `/` 从正文里偷走。
      React.useEffect(() => {
        const onKey = (event) => {
          const target = event.target
          const typing =
            Boolean(target) &&
            (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable === true)
          const slash = event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey
          const commandK = (event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 'k'
          if (!slash && !commandK) return
          if (!searchRef.current || typeof searchRef.current.focus !== 'function') return
          event.preventDefault()
          event.stopPropagation()
          searchRef.current.focus()
          if (typeof searchRef.current.select === 'function') searchRef.current.select()
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [])
      const globalNeedle = globalQuery.trim().toLowerCase()
      const workspaceOrder = React.useRef(null)
      const items = useWorkspaces((state) => state.items) || []
      const byId = useSessions((state) => state.byId) || {}
      // A running child keeps its parent session looking active, exactly as the
      // sidebar's 子智能体运行中 spinner does. The panel reads the same status map
      // and projection catalogue the rest of the client uses; both are standard
      // sources, so this needs no new Host call.
      const useSessionStatus = props.useSessionStatus
      const statusMap =
        typeof useSessionStatus === 'function' ? useSessionStatus((snapshot) => snapshot || null) : null
      const projections = useSessions((state) => state.projectionsBySession) || {}
      // Verification hook: after a turn the children finish and this must drop to
      // 0 without a reload — the probe reads exactly the maps this render reads.
      React.useEffect(() => {
        try {
          window.__aurafSubagentCountFor = (sessionId) =>
            runningSubagentCount(projections, byId, statusMap, sessionId)
          // Assertion surface for the peek: the same list the card renders, plus the
          // aside opener, so the sidebar path can be exercised without a running child.
          window.__aurafSubagentListFor = (sessionId) =>
            subagentChildren(projections, byId, statusMap, sessionId)
          window.__aurafOpenSubagentAside = (sessionId, index) => {
            const list = subagentChildren(projections, byId, statusMap, sessionId)
            const child = list[index === undefined ? 0 : index]
            return openSubagentAside(child, sessionId)
          }
        } catch (_noWindow) {}
      }, [projections, byId, statusMap])
      const [expandedId, setExpandedId] = React.useState(null)
      const [flips, setFlips] = React.useState({})
      const {
        archiveConfirm,
        setArchiveConfirm,
        requestArchive,
        archiveAfterStop,
        undoNotice,
        undoArchive,
        setUndoHovered,
        setUndoFocused,
      } = useArchiveFlow({ archive, unarchive: props.unarchiveSession, byId, notify })
      const layers = prefs && typeof prefs.get === 'function' ? prefs.get().railLayers : MAX_LAYERS
      const [, forceTick] = React.useState(0)
      const lastFlip = React.useRef(0)

      // One 30s tick refreshes every relative time at once.
      React.useEffect(() => {
        const timer = setInterval(() => forceTick((value) => value + 1), 30000)
        return () => clearInterval(timer)
      }, [])

      // Display preferences live in the core service; re-render when they change.
      React.useEffect(() => {
        const applyMotionAttribute = () => {
          try {
            document.body.dataset.aurafMotion = motionEnabled(prefs) ? 'on' : 'off'
          } catch (_noBody) {}
        }
        applyMotionAttribute()
        if (!prefs || typeof prefs.subscribe !== 'function') return undefined
        return prefs.subscribe(() => {
          applyMotionAttribute()
          forceTick((value) => value + 1)
        })
      }, [prefs])

      // Opening is immediate: the 250ms disambiguation delay only existed to
      // separate single from double clicks, and the header no longer uses
      // double-click to expand.
        const open = React.useCallback(
          (_event, session) => {
            try {
              window.__aurafLog = window.__aurafLog || []
              window.__aurafLog.push({ at: Date.now(), ev: 'open:enter', hasSession: !!session, openType: typeof openSession })
            } catch (_noWindow) {}
            if (!session || typeof openSession !== 'function') return
            const id = sessionIdOf(session)
            try {
              window.__aurafLog.push({ at: Date.now(), ev: 'open:id', id: String(id).slice(0, 12) })
            } catch (_noWindow) {}
            const log = (eventName) => {
              try {
                window.__aurafLog = window.__aurafLog || []
                window.__aurafLog.push({ at: Date.now(), ev: eventName })
              } catch (_noWindow) {}
            }
            if (!motionEnabled(prefs)) {
              log('open:motion-off')
              openSession(id)
              return
            }
            try {
              const target = _event && _event.currentTarget
              if (target && typeof target.getBoundingClientRect === 'function') {
                const rect = target.getBoundingClientRect()
                if (rect.width > 10 && rect.height > 10) window.__aurafLastCardRect = rect
              }
              window.__aurafLastSession = id
              // Visit order, most recent last: Alt+Left walks back through it.
              window.__aurafHistory = (window.__aurafHistory || []).filter((entry) => entry !== id)
              window.__aurafHistory.push(id)
              if (window.__aurafHistory.length > 20) window.__aurafHistory.shift()
            } catch (_noWindow) {
              /* non-browser harness */
            }
            // One flight at a time. Repeated starts were resetting the clone back to
            // card size mid-motion — that read as the stutter.
            try {
              if (window.__aurafZoomBusy) {
                // Skip the MOTION, never the navigation: a stuck flight must not make
                // clicking a slab do nothing.
                log('open:skip')
                openSession(id)
                return
              }
              window.__aurafZoomBusy = true
              // Watchdog: a thrown frame leaves the flag set, and every later click
              // would be silently ignored.
              setTimeout(() => {
                try {
                  window.__aurafZoomBusy = false
                } catch (_noWindow) {}
              }, 1400)
            } catch (_noWindow) {}
            // Drop any finished clone from a previous flight.
            try {
              document.querySelectorAll('[data-auraf-zoom]').forEach((node) => { if (node.getAnimations().length === 0) node.remove() })
            } catch (_sweepFailed) {}
            try {
              window.__aurafLog.push({ at: Date.now(), ev: 'open:call' })
            } catch (_noWindow) {}
            try {
              openSession(id)
            } catch (openError) {
              try {
                window.__aurafLog.push({ at: Date.now(), ev: 'open:error', message: String(openError && openError.message || openError) })
              } catch (_noWindow) {}
            }
            // A CLONE of the pane carries the motion. Animating the live pane lost its
            // animation: React replaced the element right after mount, so the matrix
            // was gone by the time the first frame painted. The clone is detached from
            // React, keeps the same CSS, and is removed when the flight lands.
            let tries = 0
            const run = () => {
              const pane = conversationPane()
              if (!pane) {
                if (tries < 30) {
                  tries += 1
                  requestAnimationFrame(run)
                }
                return
              }
              const from = (() => {
                try {
                  return window.__aurafLastCardRect || null
                } catch (_noWindow) {
                  return null
                }
              })()
              if (!from) return
              const box = pane.getBoundingClientRect()
              if (box.width < 40 || box.height < 40) return
              // One origin, two directions: the card's centre expressed in the pane's
              // own coordinates. Scaling about it means no translate is involved, so
              // the motion cannot run backwards when a measurement is off by a frame.
              const ox = from.left + from.width / 2 - box.left
              const oy = from.top + from.height / 2 - box.top
              const sxOpen = from.width / box.width
              const syOpen = from.height / box.height
              const clone = pane.cloneNode(true)
              clone.setAttribute('data-auraf-zoom', 'open')
              clone.style.cssText =
                'position:fixed;left:' + box.left + 'px;top:' + box.top + 'px;' +
                'width:' + box.width + 'px;height:' + box.height + 'px;margin:0;' +
                'z-index:50;pointer-events:none;' +
                'transform-origin:' + ox + 'px ' + oy + 'px;' +
                'will-change:transform,opacity;overflow:hidden'
              document.body.appendChild(clone)
              pane.style.visibility = 'hidden'
              log('open:zoom')
              const DURATION = 560
              const STEPS = 64
              const frames = []
              for (let step = 0; step < STEPS; step += 1) {
                const ratio = step / (STEPS - 1)
                const seconds = (ratio * DURATION) / 1000
                const settle = 1 - (1 + 16 * seconds) * Math.exp(-16 * seconds)
                const k = Math.max(0, Math.min(1, settle))
                frames.push({
                  transform: 'scale(' + (1 - (1 - sxOpen) * (1 - k)) + ', ' + (1 - (1 - syOpen) * (1 - k)) + ')',
                  opacity: Math.min(1, 0.55 + k * 0.9),
                  offset: ratio,
                })
              }
              frames[STEPS - 1] = { transform: 'none', opacity: 1, offset: 1 }
              const anim = clone.animate(frames, { duration: DURATION, easing: 'linear' })
              setTimeout(() => {
                try {
                  window.__aurafZoomBusy = false
                } catch (_noWindow) {}
              }, DURATION + 400)
              anim.onfinish = () => {
                if (clone.parentNode) clone.parentNode.removeChild(clone)
                pane.style.visibility = ''
                log('open:done')
              }
              setTimeout(() => {
                if (clone.parentNode) clone.parentNode.removeChild(clone)
                pane.style.visibility = ''
              }, 960)
            }
            requestAnimationFrame(run)
          },
          [openSession],
        )
      const toggleGroup = React.useCallback((workspace) => {
        const id = workspace.workspaceId
        setExpandedId((current) => (current === id ? null : id))
      }, [])

      const resetFlip = React.useCallback((workspace) => {
        setFlips((current) => ({ ...current, [workspace.workspaceId]: 0 }))
      }, [])

      const flip = React.useCallback((workspace, direction, total) => {
        const now = Date.now()
        if (now - lastFlip.current < FLIP_THROTTLE_MS) return
        lastFlip.current = now
        setFlips((current) => {
          const key = workspace.workspaceId
          const next = ((current[key] || 0) + direction + total) % total
          return { ...current, [key]: next }
        })
      }, [])

      const rename = React.useCallback(
        (workspaceId, title) => {
          if (typeof props.renameWorkspace !== 'function') return
          const report = (error) => {
            console.error('[aurafolio] workspace rename failed:', error)
            try {
              if (notify) notify('重命名失败：' + String((error && error.message) || error))
            } catch (_noToast) {}
          }
          try {
            const pending = props.renameWorkspace(workspaceId, title)
            if (pending && typeof pending.catch === 'function') pending.catch(report)
          } catch (error) {
            report(error)
          }
        },
        [notify, props.renameWorkspace],
      )

      // Read-only probe for clients with no devtools (the phone): `?probe=aur`
      // renders exactly the numbers this panel just computed, so one screenshot can
      // answer "is this the new bundle, and where did the sessions go".
      React.useEffect(() => {
        try {
          const read = () => ({
            narrow,
            byIdKeys: Object.keys(byId).length,
            items: items.length,
            workspaces: groups.map((group) => ({
              ws: projectLabel(group.workspace),
              ids: (group.workspace.sessionIds || []).length,
              resolved: (group.workspace.sessionIds || []).filter((id) => Boolean(byId[String(id)])).length,
              sessions: group.sessions.length,
              titled: group.sessions.filter((s) => s && (s.title || s.displayTitle)).length,
              front: group.sessions[0]
                ? { t: titleOf(group.sessions[0]).slice(0, 10), at: group.sessions[0].updatedAt || 0, keys: Object.keys(group.sessions[0]).length }
                : null,
            })),
            running: Object.values(byId).filter((s) => s && s.running === true).length,
            unread: unseenSet().size,
            // Is the Host's own "finished while you were not looking" flag available to
            // this client? If it is, the green dot can read one fact both surfaces
            // agree on instead of a per-client localStorage set.
            completion: (() => {
              const out = { withStatus: 0, completionTrue: 0, samples: [] }
              for (const group of groups) {
                for (const session of group.sessions) {
                  const id = sessionIdOf(session)
                  const st = statusMap && typeof statusMap.get === 'function' ? statusMap.get(id) : undefined
                  if (!st) continue
                  out.withStatus += 1
                  if (st.completionUnread === true) out.completionTrue += 1
                  if (out.samples.length < 6) {
                    out.samples.push({
                      id: id.slice(8, 14),
                      keys: Object.keys(st).length,
                      completionUnread: st.completionUnread === undefined ? 'abs' : st.completionUnread,
                      run: st.running === undefined ? 'abs' : st.running,
                    })
                  }
                }
              }
              return out
            })(),
          })
          window.__aurafStackProbe = read
          if (new URLSearchParams(window.location.search).get('probe') !== 'aur') return
          let node = document.querySelector('[data-auraf-probe]')
          if (!node) {
            node = document.createElement('pre')
            node.setAttribute('data-auraf-probe', 'true')
            node.style.cssText =
              'position:fixed;left:0;top:0;z-index:9999;max-width:100vw;max-height:72vh;overflow:auto;' +
              'margin:0;padding:6px;background:rgba(0,0,0,.88);color:#9f9;font:9px/1.25 monospace;white-space:pre-wrap'
            document.body.appendChild(node)
          }
          const view = read()
          const lines = [
            'AURPROBE narrow=' + view.narrow + ' byId=' + view.byIdKeys + ' items=' + view.items +
              ' run=' + view.running + ' unread=' + view.unread,
            'ws  ids/res/ses/titled  front@time  keys',
          ]
          for (const w of view.workspaces) {
            const front = w.front
            const at = front && front.at ? new Date(front.at).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5) : '0'
            lines.push(w.ws.slice(0, 14) + '  ' + w.ids + '/' + w.resolved + '/' + w.sessions + '/' + w.titled +
              '  ' + (front ? front.t : '-') + '@' + at + '  k' + (front ? front.keys : 0))
          }
          node.textContent = lines.join('\n')
        } catch (_noProbe) {}
      })

      const groups = items
        .map((workspace) => ({
          workspace,
          // Blank sessions are DRAFTS, not history: they appear the moment a workspace
          // is connected and carry no content. Showing "新会话" as a project's newest
          // file confused the stack with the New Session action.
          //
          // An id whose summary has not arrived yet is NOT a session. It used to become
          // a placeholder card ("未命名会话 / —") that also escaped the blank filter,
          // so a client that paints before hydration — the phone on a busy host — showed
          // a wall of unnamed projects and a count that did not match the desk.
          sessions: (workspace.sessionIds || [])
            .map((id) => byId[id])
            .filter(Boolean)
            // A session whose own turn is idle but whose subagents are working is
            // still running from the user's point of view. Attach the count from the
            // projection catalogue: the same data the sidebar's 子智能体运行中
            // spinner reads.
            .map((session) => {
              const id = sessionIdOf(session)
              if (id === '') return session
              const children = subagentChildren(projections, byId, statusMap, id)
              if (children.length === 0) return session
              // Same projection the header catalog reads; carrying the list lets the
              // card open one child aside without a second Host call.
              const runningSubagents = children.filter((child) => child.running).length
              return Object.assign({}, session, { runningSubagents, subagentPeek: children })
            })
            .filter((session) => session.blank !== true && titleOf(session) !== '新会话' && titleOf(session) !== ''),
        }))
        .map((group) => {
          // A small index the header chip can read: which project a session belongs to.
          try {
            window.__aurafMeta = window.__aurafMeta || {}
            const label = projectLabel(group.workspace)
            for (const session of group.sessions) {
              const sessionId = sessionIdOf(session)
              if (sessionId) window.__aurafMeta[sessionId] = { workspace: label, title: titleOf(session) }
            }
          } catch (_noWindow) {}
          return group
        })
        .sort((a, b) => {
          const latest = (group) => group.sessions.reduce((max, session) => Math.max(max, updatedAtMs(session)), 0)
          return latest(b) - latest(a)
        })
        // Sort ONCE, then keep each project where it is. Re-sorting on every update
        // moved the card the moment a session was opened (its updatedAt changed), so
        // the closing flight aimed at the card's NEW slot while the eye was still on
        // the old one — which reads as landing somewhere else entirely.
        .sort((a, b) => {
          const order = workspaceOrder.current
          if (!order) return 0
          const ia = order.indexOf(a.workspace.workspaceId)
          const ib = order.indexOf(b.workspace.workspaceId)
          return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib)
        })

      if (workspaceOrder.current === null) {
        workspaceOrder.current = groups.map((group) => group.workspace.workspaceId)
      }
      const homeNow = Date.now()
      const homeRows = homeSpotlightRows(groups, statusMap, readOpenedSessions(), 3, projections)
      // Timeline is not part of the list summary on current DSH. Load the
      // official projection only for the three rows the overview may show;
      // absence of that projection still means no percentage, never 0%.
      // The refresher owns timers so a failed read can retry without changing
      // this component's render dependencies or duplicating an in-flight read.
      const homeRefresher = React.useRef(null)
      React.useEffect(() => {
        if (!homeRefresher.current && typeof props.refreshProjections === 'function') {
          homeRefresher.current = createHomeProjectionRefresher(props.refreshProjections)
        }
        if (homeRefresher.current) homeRefresher.current.sync(globalNeedle ? [] : homeRows, projections)
      }, [homeRows, projections, globalNeedle, props.refreshProjections])
      React.useEffect(() => {
        return () => {
          if (homeRefresher.current) {
            homeRefresher.current.dispose()
            homeRefresher.current = null
          }
        }
      }, [])

      // Each workspace marks its *own* newest file. That is the unit that answers
      // "what is the latest in this project": comparing projects against each other
      // belongs in the sort order, not in the stamp.


      // ── 收件箱 ────────────────────────────────────────────────────────────────
      // 跨项目的一行：待决策 / 待查看 / 运行中。桌子最该先回答的是"现在有没有事需要我"，
      // 而不是"最近改了什么"。三样都来自已有信号，没有额外 Host 调用。
      const unseen = unseenSet()
      // 待查看的行只算一次：chip 上的计数、chip 的 title、点开后的列表行都读这个数组。
      const unreadRows = unreadRowsFor(items, byId, unseen)
      const inbox = (() => {
        let ask = null
        let askCount = 0
        let running = 0
        // 每类保留"最近一条"作为可点目标，同时记总数：只显示一条会让 N 条待办看起来只有一件。
        const keepNewest = (current, candidate) => (current === null || candidate.at > current.at ? candidate : current)
        for (const workspace of items) {
          for (const sessionId of workspace.sessionIds || []) {
            const id = String(sessionId)
            const session = byId[id]
            if (!session) continue
            const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(id) : undefined
            const pending = status && status.pendingInteraction
            const at = updatedAtMs(session)
            if (pending && ASK_KINDS[pending.kind] === true) {
              askCount += 1
              ask = keepNewest(ask, { id, title: titleOf(session), at })
            }
            if (session.running === true) running += 1
          }
        }
        return {
          ask,
          askCount,
          unread: unreadRows.length > 0 ? unreadRows[0] : null,
          unreadCount: unreadRows.length,
          unreadRows,
          unreadTitles: unreadRows.slice(0, 3).map((row) => row.title),
          running,
        }
      })()
      // 绿点数据变了要重绘：watcher 是兄弟组件，它写 mark 的时候不会叫醒这一页。
      const [, bumpInbox] = React.useState(0)
      React.useEffect(() => {
        const listener = () => bumpInbox((value) => value + 1)
        attentionListeners.add(listener)
        return () => attentionListeners.delete(listener)
      }, [])
      // 收件箱只装"需要我的事"：待决策 / 待查看。运行中是背景状态，不算收件——
      // 否则任何一轮在跑时这条 band 都会常驻，变成又一行常亮 chrome。
      const inboxTotal = inbox.askCount + inbox.unreadCount
      // 10b：点「待查看 N」打开列表，而不是直接跳到最近一条。列表最多 8 行，
      // 超出的报个数——popover 里塞 200 行等于把收件箱变成第二个项目栈。
      const INBOX_ROWS = 8
      const [inboxOpen, setInboxOpen] = React.useState(false)
      const inboxWrapRef = React.useRef(null)
      const closeInboxMenu = React.useCallback(() => {
        setInboxOpen(false)
        // 焦点回到把它打开的那个 chip：键盘用户不因收起而坐回文档开头。
        const chip = document.querySelector('[data-auraf-panel="stack"] [data-auraf-inbox="new"]')
        if (chip && typeof chip.focus === 'function') chip.focus()
      }, [])
      React.useEffect(() => {
        if (!inboxOpen) return undefined
        // 点在列表外面、或按 Escape，都要能收起：没有第二条关闭路径时，键盘用户
        // 会困在一个只能用鼠标关的浮层里。
        const onDown = (event) => {
          if (inboxWrapRef.current && inboxWrapRef.current.contains(event.target)) return
          setInboxOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          closeInboxMenu()
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [inboxOpen, closeInboxMenu])
      React.useEffect(() => {
        if (!inboxOpen || !inboxWrapRef.current) return
        // 打开即落在第一行：否则按了 Enter 之后焦点还停在 chip 上，列表等于画上去的。
        const first = inboxWrapRef.current.querySelector('[data-auraf-inbox-row]')
        if (first && typeof first.focus === 'function') first.focus()
      }, [inboxOpen])
      const inboxPopover =
        inboxOpen && inbox.unreadCount > 0
          ? h(
              'div',
              {
                key: 'new-pop',
                className: 'auraf-inbox-pop',
                role: 'menu',
                'aria-label': '待查看会话',
                // 列表本身不参与播报：band 的 aria-live 只该念"有几件事"，
                // 不该在开合浮层时把八条标题念一遍。
                'aria-live': 'off',
                'data-auraf-inbox-pop': 'true',
                onKeyDown: (event) => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                  const list = event.currentTarget.querySelectorAll('[data-auraf-inbox-row]')
                  if (list.length === 0) return
                  event.preventDefault()
                  const at = Array.prototype.indexOf.call(list, document.activeElement)
                  const step = event.key === 'ArrowDown' ? 1 : -1
                  list[(at + step + list.length) % list.length].focus()
                },
              },
              inbox.unreadRows.slice(0, INBOX_ROWS).map((row) =>
                h(
                  'button',
                  {
                    key: row.id,
                    type: 'button',
                    role: 'menuitem',
                    className: 'auraf-inbox-row',
                    'data-auraf-inbox-row': row.id,
                    title: row.title,
                    onClick: (event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      setInboxOpen(false)
                      clearUnseen([row.id])
                      open(event, { sessionId: row.id, id: row.id })
                    },
                  },
                  h('span', { className: 'auraf-inbox-time' }, fmtTime(row.at, formatRelative) || '—'),
                  h('span', { className: 'auraf-inbox-dot', 'aria-hidden': 'true' }),
                  h('span', { className: 'auraf-inbox-title' }, row.title),
                ),
              ),
              inbox.unreadRows.length > INBOX_ROWS
                ? h(
                    'div',
                    { className: 'auraf-inbox-more' },
                    '还有 ' + String(inbox.unreadRows.length - INBOX_ROWS) + ' 条未显示',
                  )
                : null,
            )
          : null
      // 没有跳转目标的 chip 不能渲染成 button：可点的样子点了没反应，等于骗一次点击。
      const inboxChip = (key, label, tone, id, hint, extra) =>
        h(
          id ? 'button' : 'span',
          {
            ...(id ? {} : { 'aria-disabled': 'true' }),
            ...(extra || {}),
            key,
            type: 'button',
            className: 'auraf-ghost',
            'data-auraf-inbox': key,
            title: hint || undefined,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '4px 10px',
              borderRadius: 'var(--auraf-r-pill, 999px)',
              border: '1px solid var(--dsw-alias-border-l1)',
              background: 'transparent',
              color: tone,
              fontSize: '12px',
              cursor: id ? 'pointer' : 'default',
            },
            onClick: (event) => {
              if (extra && typeof extra.onClick === 'function') {
                extra.onClick(event)
                return
              }
              if (!id) return
              // 先确认再跳转：等主视图 watcher 清位要多一帧，用户会看到 chip 在跳转后
              // 还亮着一下。这里同步清掉，点完这条就从收件箱消失。
              clearUnseen([String(id)])
              open(event, { sessionId: id, id })
            },
          },
          label,
        )

      return h(
        'div',
        { style: panelStyle, 'data-auraf-panel': 'stack' },
        h('div', { style: narrow ? { ...contentStyle, padding: '0 16px 40px' } : contentStyle },
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: narrow ? 'column' : 'row',
              alignItems: narrow ? 'stretch' : 'baseline',
              gap: narrow ? '10px' : '12px',
            },
          },
          h('h2', { style: { ...titleStyle, marginBottom: '0' } }, '项目栈'),
          h('input', {
            type: 'search',
            className: 'auraf-search',
            value: globalQuery,
            placeholder: '搜索所有项目的会话…',
            'aria-label': '搜索所有项目的会话',
            ref: searchRef,
            onChange: (event) => setGlobalQuery(event.target.value),
            style: {
              marginLeft: narrow ? '0' : 'auto',
              width: narrow ? '100%' : '240px',
              padding: '5px 10px',
              fontSize: '12px',
              borderRadius: 'var(--auraf-r-control, 8px)',
              border: '1px solid var(--dsw-alias-border-l1)',
              background: 'var(--dsw-alias-bg-layer-2)',
              color: 'var(--dsw-alias-label-primary)',
            },
          }),
          props.createWorkspace
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'auraf-ghost',
                  onClick: () => props.createWorkspace(),
                  title: '添加工作区',
                  style: narrow ? { alignSelf: 'flex-start' } : undefined,
                },
                '＋ 工作区',
              )
            : null,
        ),
        !globalNeedle
          ? h(HomeOverview, {
              rows: homeRows,
              awayMs: homeAway,
              now: homeNow,
              narrow,
              formatRelative,
              onOpen: open,
              onWelcome: props.openWelcome,
            })
          : null,
        inboxTotal > 0
          ? h(
              'div',
              {
                'data-auraf-inbox-band': 'true',
                // 新的待办出现时要被读屏播报一次，而不是只能靠眼睛发现。
                role: 'status',
                'aria-live': 'polite',
                style: {
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: '8px',
                  marginTop: '14px',
                },
              },
              h(
                'span',
                { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                '收件箱',
              ),
              inbox.ask
                ? inboxChip(
                    'ask',
                    '待决策 ' + inbox.askCount + ' · ' + String(inbox.ask.title).slice(0, 16),
                    'var(--auraf-state-ask, #f2c94c)',
                    inbox.ask.id,
                    '待决策 ' + inbox.askCount + ' · ' + String(inbox.ask.title),
                    { 'aria-label': '待决策 ' + inbox.askCount + ' · ' + String(inbox.ask.title) },
                  )
                : null,
              inbox.unread
                ? h(
                    'span',
                    { key: 'new-wrap', className: 'auraf-inbox-wrap', ref: inboxWrapRef },
                    inboxChip(
                      'new',
                      '待查看 ' + inbox.unreadCount + ' · ' + String(inbox.unread.title).slice(0, 16),
                      'var(--auraf-state-new, #34c759)',
                      inbox.unread.id,
                      '未读：' + inbox.unreadTitles.join('、')
                        + (inbox.unreadCount > 3 ? ' 等 ' + inbox.unreadCount + ' 条' : ''),
                      {
                      'aria-haspopup': 'menu',
                      'aria-expanded': inboxOpen ? 'true' : 'false',
                      'aria-label':
                        '待查看 ' + inbox.unreadCount + ' · ' + inbox.unreadTitles.join('、') +
                        (inbox.unreadCount > 3 ? ' 等 ' + inbox.unreadCount + ' 条' : ''),
                        onClick: (event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          setInboxOpen((current) => !current)
                        },
                      },
                    ),
                    inboxPopover,
                  )
                : null,
              inbox.running > 0
                ? inboxChip('running', '运行中 ' + inbox.running, 'var(--auraf-state-run, #7cb8ff)', null)
                : null,
            )
          : null,
        h('div', { style: { height: '24px' } }),
        // A wall of cabinet drawers: each project block is as wide as its slab, so
        // the grid reads as furniture instead of a wide empty tray per row.
        globalNeedle
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', maxWidth: '760px' } },
              (() => {
                const found = []
                for (const group of groups) {
                  for (const session of group.sessions) {
                    if (titleMatches(session, globalNeedle)) {
                      found.push({ session, group })
                    }
                  }
                }
                if (found.length === 0) {
                  return h(
                    'div',
                    { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' } },
                    '没有匹配的会话',
                  )
                }
                return found.map(({ session, group }) =>
                  h(GlobalSearchResultRow, {
                    key: sessionIdOf(session) + '@' + group.workspace.workspaceId,
                    label: projectLabel(group.workspace),
                    title: titleOf(session),
                    time: fmtTime(session.updatedAt, formatRelative) || '—',
                    onOpen: (event) => open(event, session),
                  }),
                )
              })(),
            )
          : h(
          'div',
        {
          style: {
            display: 'flex',
            flexDirection: narrow ? 'column' : 'row',
            flexWrap: 'wrap',
            gap: narrow ? '12px' : '14px',
            alignItems: 'flex-start',
            width: '100%',
          },
        },
          groups.length === 0
            ? h(
                'div',
                { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' } },
                items.length === 0 ? '还没有工作区。' : '还没有可继续的会话。',
              )
            : null,
          groups.map((group) =>
            h(StackGroup, {
              key: group.workspace.workspaceId,
              workspace: group.workspace,
              sessions: group.sessions,
              expanded: expandedId === group.workspace.workspaceId,
              flip: flips[group.workspace.workspaceId] || 0,
              formatRelative,
              onOpen: open,
              onToggleGroup: toggleGroup,
              onFlip: flip,
              onReset: resetFlip,
              onArchive: requestArchive,
              onRemove: remove,
              onNewSession: newSession,
              onMove: moveSession,
              onRename: rename,
              canStartSession,
              otherWorkspaces: (items || []).filter((item) => item.workspaceId !== group.workspace.workspaceId),
              variant,
              layers,
              unreadIds: unseen,
              motion: motionEnabled(prefs),
              // A completed load can still have nothing to show here: a blank
              // session is not history. Only a summary that has not arrived is
              // "loading".
              unresolved: (group.workspace.sessionIds || []).some((id) => byId[String(id)] === undefined),
            }),
          ),
        ),
        ),
        archiveConfirm
          ? h(
              'div',
              {
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': '确认停止并归档会话',
                style: {
                  position: 'fixed',
                  inset: 0,
                  zIndex: 960,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '16px',
                  background: 'rgba(0,0,0,0.32)',
                },
                onClick: (event) => {
                  if (event.target === event.currentTarget) setArchiveConfirm(null)
                },
              },
              h(
                'div',
                {
                  style: {
                    width: 'min(420px, 100%)',
                    boxSizing: 'border-box',
                    padding: '16px',
                    borderRadius: 'var(--auraf-r-card, 12px)',
                    border: '1px solid var(--dsw-alias-border-l1)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    color: 'var(--dsw-alias-label-primary)',
                    boxShadow: 'var(--auraf-shadow-pop, 0 18px 40px -20px rgba(0,0,0,.35))',
                    font: '13px/1.5 ui-sans-serif, system-ui, "Segoe UI", sans-serif',
                  },
                },
                h('h3', { style: { margin: '0 0 8px', fontSize: '14px' } }, '停止并归档会话？'),
                h(
                  'div',
                  { style: { color: 'var(--dsw-alias-label-secondary)' } },
                  '“' + String(archiveConfirm.title || archiveConfirm.sessionId) + '” 正在运行，归档前必须先停止它。',
                ),
                h(
                  'div',
                  { style: { marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '2px' } },
                  describeArchiveActivity(archiveConfirm.activity).map((line, index) =>
                    h('div', { key: index, style: { fontSize: '12px' } }, line),
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      autoFocus: true,
                      onClick: () => setArchiveConfirm(null),
                      style: {
                        padding: '5px 12px',
                        borderRadius: 'var(--auraf-r-pill, 999px)',
                        border: '1px solid var(--dsw-alias-border-l1)',
                        background: 'transparent',
                        color: 'var(--dsw-alias-label-primary)',
                        font: 'inherit',
                        cursor: 'pointer',
                      },
                    },
                    '取消',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: archiveAfterStop,
                      style: {
                        padding: '5px 12px',
                        borderRadius: 'var(--auraf-r-pill, 999px)',
                        border: '1px solid transparent',
                        background: 'var(--dsw-alias-state-error-primary, #d70015)',
                        color: 'var(--auraf-on-error, #fff4df)',
                        font: 'inherit',
                        cursor: 'pointer',
                      },
                    },
                    '停止并归档',
                  ),
                ),
              ),
            )
          : null,
        undoNotice
          ? h(ArchiveUndoToast, {
              key: 'archive-undo-' + undoNotice.token,
              notice: undoNotice,
              onUndo: undoArchive,
              onHoverChange: setUndoHovered,
              onFocusChange: setUndoFocused,
            })
          : null,
      )
    }

    function remoteOriginOf(raw) {
      try {
        const parsed = new URL(String(raw || ''), location.href)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : ''
      } catch (_) {
        return ''
      }
    }

    // A tunnel or stable IPv6 origin can survive a phone changing from Wi-Fi to
    // cellular. A LAN-only origin cannot: once the phone leaves that LAN the old
    // page cannot even be loaded again to ask for a fallback. Keep the stable
    // tier first, then prefer the current origin inside the same tier, then the
    // measured latency.
    function remoteContinuityPriority(item) {
      if (!item) return -1
      if (item.kind === 'tunnel') return 2
      if (item.kind === 'ipv6') return 1
      return 0
    }

    function chooseRemoteCandidate(results, currentOrigin) {
      const reachable = (Array.isArray(results) ? results : []).filter(
        (entry) => entry && entry.item && entry.item.url && entry.ms !== null,
      )
      reachable.sort((a, b) => {
        const continuity = remoteContinuityPriority(b.item) - remoteContinuityPriority(a.item)
        if (continuity !== 0) return continuity
        const aHere = remoteOriginOf(a.item.url) === currentOrigin
        const bHere = remoteOriginOf(b.item.url) === currentOrigin
        if (aHere !== bHere) return aHere ? -1 : 1
        if (a.ms !== b.ms) return a.ms - b.ms
        return (b.item.priority || 0) - (a.item.priority || 0)
      })
      return reachable[0] || null
    }

    /**
     * Phone-only transport watchdog. The QR entry probes once; after that this
     * keeps the selected route honest when the phone changes networks, reloads
     * from the BF cache, or wakes from the background. It uses the official
     * reusable login link (owner API) to move an existing session to another
     * origin. No custom cross-origin credential is involved.
     */
    function installTransportFailover(api) {
      if (typeof window === 'undefined' || isDesktopPage()) return () => {}
      if (!api || typeof api.loginUrl !== 'function') return () => {}
      let disposed = false
      let candidates = []
      let token = ''
      let failures = 0
      let checking = false
      let lastSwitch = 0
      let lastRefresh = 0
      let networkState = 'starting'
      const currentOrigin = () => remoteOriginOf(location.href)
      const probe = (url) =>
        new Promise((resolve) => {
          if (!url) { resolve(null); return }
          const started = Date.now()
          const controller = new AbortController()
          const timer = setTimeout(() => { controller.abort(); resolve(null) }, 1400)
          fetch(String(url).replace(/\/+$/, '') + '/__aura/ping?t=' + Date.now(), {
            mode: 'no-cors',
            cache: 'no-store',
            signal: controller.signal,
          })
            .then(() => { clearTimeout(timer); resolve(Date.now() - started) })
            .catch(() => { clearTimeout(timer); resolve(null) })
        })

      async function refreshToken() {
        if (token) return true
        try {
          const result = await api.loginUrl()
          if (result && result.ok === true) {
            const link = String(result.value || '')
            token = new URL(link).searchParams.get('token') || ''
          }
        } catch (_noLoginUrl) {}
        return Boolean(token)
      }

      async function load() {
        try {
          const controller = new AbortController()
          const timer = setTimeout(() => { controller.abort() }, 1600)
          let res
          try {
            res = await fetch('/__aura/candidates?t=' + Date.now(), {
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            })
          } finally {
            clearTimeout(timer)
          }
          if (!res || !res.ok) return false
          const data = await res.json()
          const list = Array.isArray(data && data.candidates) ? data.candidates : []
          const usable = list.filter(
            (item) => item && typeof item.url === 'string' && remoteOriginOf(item.url) !== '',
          )
          if (usable.length > 0) candidates = usable
          lastRefresh = Date.now()
          // Do not read the owner login link for a single-route page. The
          // existing failover needed it only when there was another candidate
          // origin to move to, and that narrow condition stays in effect.
          if (candidates.length > 1) await refreshToken()
          return usable.length > 0
        } catch (_noCandidates) {
          return false
        }
      }

      async function switchBest() {
        if (disposed || candidates.length === 0 || !token) return false
        const now = Date.now()
        if (now - lastSwitch < 8000) return false
        const results = await Promise.all(
          candidates.map(async (item) => ({ item, ms: await probe(item.url) })),
        )
        const best = chooseRemoteCandidate(results, currentOrigin())
        if (!best) return false
        const target = remoteOriginOf(best.item.url)
        if (!target || target === currentOrigin()) return false
        lastSwitch = Date.now()
        networkState = 'recovering'
        location.replace(target + '/?token=' + encodeURIComponent(token))
        return true
      }

      async function check(trigger) {
        if (disposed || checking) return
        if (trigger === 'interval' && pageHidden()) return
        checking = true
        try {
          let loaded = false
          if (candidates.length === 0) {
            await load()
            loaded = true
          }
          const current = await probe(currentOrigin())
          if (current !== null) {
            failures = 0
            networkState = 'online'
            if (trigger !== 'interval' && !loaded) await load()
            if (!token && candidates.length > 1) await refreshToken()
            const now = Date.now()
            const currentItem = candidates.find((item) => remoteOriginOf(item.url) === currentOrigin())
            const top = candidates.reduce(
              (best, item) => Math.max(best, remoteContinuityPriority(item)),
              -1,
            )
            // Do not leave a healthy stable origin for a faster LAN endpoint.
            // The only voluntary move is the reverse: if an earlier fallback is
            // still on a LAN-only origin, move back once a stable route is reachable.
            const wantsStable = top > 0 && remoteContinuityPriority(currentItem) < top
            const staleWithoutStable = top <= 0 && now - lastRefresh > 60000
            if (wantsStable || staleWithoutStable) {
              if (now - lastRefresh > 60000) await load()
              const refreshedItem = candidates.find((item) => remoteOriginOf(item.url) === currentOrigin())
              const refreshedTop = candidates.reduce(
                (best, item) => Math.max(best, remoteContinuityPriority(item)),
                -1,
              )
              if (refreshedTop > 0 && remoteContinuityPriority(refreshedItem) < refreshedTop) await switchBest()
            }
            return
          }
          failures += 1
          networkState = 'unreachable'
          if (trigger === 'interval' && failures < 2) return
          failures = 0
          // The current origin failing is exactly when a fresh request to it is
          // impossible. Use the candidate list cached while it was still alive.
          if (candidates.length === 0) await load()
          if (!token && candidates.length > 1) await refreshToken()
          await switchBest()
        } finally {
          checking = false
        }
      }

      const timer = setInterval(() => { check('interval').catch(() => {}) }, 5000)
      const onOnline = () => { failures = 0; check('online').catch(() => {}) }
      const onPageShow = () => { check('pageshow').catch(() => {}) }
      const onVisible = () => {
        if (document.visibilityState === 'visible') check('visibility').catch(() => {})
      }
      const connection = typeof navigator !== 'undefined' ? navigator.connection : null
      const onConnection = () => { check('connection').catch(() => {}) }
      window.addEventListener('online', onOnline)
      window.addEventListener('pageshow', onPageShow)
      document.addEventListener('visibilitychange', onVisible)
      if (connection && typeof connection.addEventListener === 'function') {
        connection.addEventListener('change', onConnection)
      }
      check('load').catch(() => {})
      const cleanup = () => {
        disposed = true
        clearInterval(timer)
        window.removeEventListener('online', onOnline)
        window.removeEventListener('pageshow', onPageShow)
        document.removeEventListener('visibilitychange', onVisible)
        if (connection && typeof connection.removeEventListener === 'function') {
          connection.removeEventListener('change', onConnection)
        }
      }
      cleanup.state = () => ({
        phase: networkState,
        origin: currentOrigin(),
        failures,
        candidates: candidates.map((item) => ({ kind: item.kind, url: item.url })),
        hasToken: Boolean(token),
      })
      cleanup.check = (trigger) => check(trigger)
      return cleanup
    }

    return {
      // `layout` is what switches the main panel back; without it in the inject
      // list the service is simply absent from `ctx` and the click did nothing.
      inject: ['aurafolio', 'slots', 'uiWorkspace', 'workspaces', 'layout', 'remote', 'sessions', 'uiSession'],
      apply(ctx) {
        // The sidebar is a modal drawer below 768px (except when the Windows
        // titlebar owns it), and its mask sits above shell.overlay. Opening the
        // phone dialog therefore dismisses the open drawer via the same layout
        // action the official drawer mask uses; no main-panel selection occurs.
        closeRemoteDrawer = () => {
          try {
            const drawer = document.querySelector('[data-sidebar-drawer]:not([data-sidebar-collapsed])')
            if (drawer) ctx.layout.toggleSidebar()
          } catch (_noDrawer) {}
        }

        // Optional: the right sidebar is how a subagent is read without leaving the
        // desk. Older compositions do not mount it; the caller falls back to a page.
        try {
          ctx.inject(['sidebarRight'], (scoped) => {
            sidebarRightService = scoped.sidebarRight
          })
        } catch (_noSidebarRight) {
          /* no sidebar service in this composition */
        }

        // The work graph opens a forked session on click; keep one entry point.
        openSessionById = (sessionId) => {
          try {
            if (attentionPending) notifyAttention('clear', 0)
            ctx.uiWorkspace.openSession(sessionId)
          } catch (_openFailed) {}
        }
        // Publish the loaded build so the launcher can log what the page really
        // runs, instead of anyone judging by appearance.
        try {
          window.__aurafolioBuild = RAIL_BUILD
          // Assertion hook: the DAG merge is a pure function, so the launcher can
          // exercise it on a fixture and read the counts back as data.
        } catch (_noWindow) {
          /* non-browser harness */
        }



        // Optional Remote namespaces: a child context activates only if the Host really
        // exposes that key, so asking for one that does not exist cannot stall the rail.
        // Expose the queue to the shell: it polls this object and answers each
        // operation by id. Kept tiny and idempotent so a re-mount is harmless.
        // Desktop only: on the phone/LAN page this bundle has the same object but no
        // shell drains it, and the transports above must fall back to the proxy routes.
        if (isDesktopPage()) {
          try {
            window.__aurafBridge = {
              take: () => bridge.take(),
              settle: (id, ok, data) => bridge.settle(id, ok, data),
              // The shell polls this queue and answers each operation by id; sharing
              // `enqueue` keeps one file-access channel instead of teaching the
              // launcher a second protocol.
              enqueue: (op, timeoutMs, signal) => bridge.enqueue(op, timeoutMs, signal),
            }
            // Verification hooks: trigger the window-level attention ops on demand so a
            // desktop capture can prove the taskbar mark actually appears.
            window.__aurafFlashTest = () => bridge.enqueue({ op: 'flash', count: 1 })
            window.__aurafClearTest = () => bridge.enqueue({ op: 'clear', count: 0 })
          } catch (_noWindow) {}
        }

        // Phone pages keep their own transport honest. The official Remote
        // namespace supplies the login link for a candidate origin; the helper
        // route supplies the candidate list and ping endpoint.
        if (!isDesktopPage()) {
          try {
            ctx.inject(['remote:remoteConnection'], (scoped) => {
              try {
                scoped.effect(
                  () => installTransportFailover(scoped.remote.remoteConnection),
                  'aurafolio: phone transport failover',
                )
              } catch (error) {
                console.error('[aurafolio] phone transport failover failed', error)
              }
            })
          } catch (_noRemoteFailover) {
            /* older settings: no official remote namespace, no failover */
          }
        }

        /**
         * Double-click a local path in the transcript to open it with the OS default
         * app (an .html path opens in the browser). The page cannot launch anything
         * itself, so the request goes through the shell bridge as `op: 'open'`.
         */
        /** One-line, self-dismissing confirmation for path actions. */
        const showPathToast = (message) => {
          try {
            const toast = document.createElement('div')
            toast.setAttribute('data-auraf-toast', 'true')
            toast.textContent = message
            toast.style.cssText =
              'position:fixed;left:50%;bottom:72px;transform:translateX(-50%);z-index:950;' +
              'padding:6px 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);' +
              'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);' +
              'font:12px/1.4 ui-sans-serif,system-ui,"Segoe UI",sans-serif;pointer-events:none'
            document.body.appendChild(toast)
            setTimeout(() => {
              if (toast.parentNode) toast.parentNode.removeChild(toast)
            }, 2200)
          } catch (_noToast) {}
        }
        // Only ask the shell to open a file a transcript could name and that is safe
        // to hand to the OS: a drive-absolute path with a normal file extension. URLs
        // (including `file://`) belong to the browser, UNC/device paths can reach
        // another machine, and executable extensions are refused outright. The
        // launcher hardens its own side; this is the page's filter. An unrecognised
        // candidate emits nothing, so the row simply stays non-clickable.
        const SAFE_OPEN_DENY_EXT = ['.exe', '.bat', '.cmd', '.ps1', '.msi', '.com', '.scr']
        const safeOpenPath = (raw) => {
          if (typeof raw !== 'string') return null
          const text = raw.trim().replace(/^[`'"]+|[`'",;]+$/g, '')
          if (text === '' || text.length > 300 || /[\r\n\u0000-\u001f\u007f]/.test(text)) return null
          // Any URL scheme is opened by the browser, never by the desktop shell.
          if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) return null
          // UNC and device paths: `\\server\share`, `//server/share`, `\\.\`, `\\?\`.
          if (/^[\\/]{2}/.test(text)) return null
          // Drive-absolute only (`C:relative` is not absolute).
          if (!/^[A-Za-z]:[\\/]/.test(text)) return null
          // A directory is not a file: nothing to open in its default app.
          if (/[\\/]$/.test(text)) return null
          const base = text.split(/[\\/]/).pop() || ''
          // A colon in the basename is an alternate data stream (`name:stream`), not
          // a file a reader meant to open.
          if (base.indexOf(':') >= 0) return null
          const extension = /\.([A-Za-z0-9]{1,10})$/.exec(base)
          if (extension === null) return null
          if (SAFE_OPEN_DENY_EXT.indexOf('.' + extension[1].toLowerCase()) >= 0) return null
          return text
        }
        ctx.effect(() => {
          const onDblClick = (event) => {
            const target = event.target
            const code = target && typeof target.closest === 'function' ? target.closest('code') : null
            if (!code) return
            const path = safeOpenPath(code.textContent)
            if (path === null) return
            event.preventDefault()
            event.stopPropagation()
            const previousOutline = code.style.outline
            bridge
              .enqueue({ op: 'open', path })
              .then(() => {
                code.style.outline = '1px solid var(--dsw-alias-state-success-primary, #3d7a4a)'
                setTimeout(() => {
                  code.style.outline = previousOutline
                }, 700)
              })
              .catch(() => {
                // No shell handler yet (the running main predates `op: open`), or
                // the OS refused. Copying is the useful thing a page can still do.
                code.style.outline = '1px solid var(--dsw-alias-border-l2)'
                setTimeout(() => {
                  code.style.outline = previousOutline
                }, 900)
                const copy =
                  navigator.clipboard && typeof navigator.clipboard.writeText === 'function'
                    ? navigator.clipboard.writeText(path)
                    : Promise.reject(new Error('no clipboard'))
                copy.then(() => showPathToast('已复制路径 · 粘到浏览器地址栏')).catch(() => {
                  code.title = '无法打开，也无法复制：' + path
                })
              })
          }
          try {
            document.addEventListener('dblclick', onDblClick, true)
          } catch (_noDocument) {
            return undefined
          }
          return () => {
            try {
              document.removeEventListener('dblclick', onDblClick, true)
            } catch (_noDocument) {}
          }
        }, 'aurafolio: 转写路径双击打开')




        // Sheet motion: a folder is pulled out from below (next) or dropped back
        // from above (previous), then settles — one short, physical move. Gated by
        // the 动效 preference, which also covers prefers-reduced-motion users who
        // switch it off.
        motionPreferenceAllows = () => {
          try {
            const prefs = ctx.aurafolio && ctx.aurafolio.prefs
            return !(prefs && typeof prefs.get === 'function' && prefs.get().motion === false)
          } catch (_noPrefs) {
            return true
          }
        }
        const STYLE_ID = 'auraf-rail-motion'
        if (!document.getElementById(STYLE_ID)) {
          const style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = [
      '@keyframes dcg-label-key{0%,100%{opacity:.55;transform:translateY(0);text-shadow:rgba(255,214,150,0) 0 0 0}28%{opacity:1;color:rgb(255,236,205);transform:translateY(-1.5px);text-shadow:rgba(255,214,150,.5) 0 0 6px}52%{opacity:.95;transform:translateY(0);text-shadow:rgba(178,132,255,0) 0 0 0}}',
            '@keyframes auraf-sheet-up {',
            '  from { transform: translateY(14px) rotate(-1.6deg); opacity: 0.25 }',
            '  60% { opacity: 1 }',
            '  to { transform: none; opacity: 1 }',
            '}',
            '@keyframes auraf-sheet-down {',
            '  from { transform: translateY(-14px) rotate(1.6deg); opacity: 0.25 }',
            '  60% { opacity: 1 }',
            '  to { transform: none; opacity: 1 }',
            '}',
            // A clipped session name rests with its ellipsis. While hovered, the
            // inner run carries it to the measured far edge, then holds there.
            // Both ends fade while text still hides; the trailing fade lifts on
            // arrival so the last character reads at full strength.
            '@keyframes auraf-marquee-arrive { to { mask-image: linear-gradient(to right, transparent, #000 12px) } }',
            '@keyframes auraf-marquee-travel { to { transform: translateX(calc(-1 * var(--auraf-marquee-range))) } }',
            '.auraf-marquee { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }',
            '.auraf-marquee[data-auraf-marquee="active"] { text-overflow:clip; -webkit-mask-image:linear-gradient(to right, transparent, #000 12px, #000 calc(100% - 12px), transparent); mask-image:linear-gradient(to right, transparent, #000 12px, #000 calc(100% - 12px), transparent); animation:auraf-marquee-arrive 0s var(--auraf-marquee-duration) forwards }',
            '.auraf-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { display:inline-block; animation:auraf-marquee-travel var(--auraf-marquee-duration) linear forwards }',
            '.auraf-card-marquee { display:block; min-width:0; height:36px; overflow:hidden }',
            '.auraf-card-marquee > .auraf-marquee-travel { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; white-space:normal; overflow-wrap:anywhere }',
            '.auraf-card-marquee[data-auraf-marquee="measure"] > .auraf-marquee-travel, .auraf-card-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { display:inline-block; overflow:visible; white-space:nowrap; -webkit-line-clamp:unset }',
            '.auraf-card-marquee[data-auraf-marquee="measure"] { white-space:nowrap }',
            '.auraf-card-marquee[data-auraf-marquee="active"] { text-overflow:clip; -webkit-mask-image:linear-gradient(to right, transparent, #000 12px, #000 calc(100% - 12px), transparent); mask-image:linear-gradient(to right, transparent, #000 12px, #000 calc(100% - 12px), transparent); animation:auraf-marquee-arrive 0s var(--auraf-marquee-duration) forwards }',
            '.auraf-card-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { animation:auraf-marquee-travel var(--auraf-marquee-duration) linear forwards }',
            '@media (prefers-reduced-motion: reduce) { .auraf-marquee[data-auraf-marquee="active"] { -webkit-mask-image:linear-gradient(to right, transparent, #000 12px); mask-image:linear-gradient(to right, transparent, #000 12px); animation:none } .auraf-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { animation:none; transform:translateX(calc(-1 * var(--auraf-marquee-range))) } }',
            'html[data-auraf-theme-motion="off"] .auraf-marquee[data-auraf-marquee="active"] { -webkit-mask-image:linear-gradient(to right, transparent, #000 12px); mask-image:linear-gradient(to right, transparent, #000 12px); animation:none }',
            'html[data-auraf-theme-motion="off"] .auraf-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { animation:none; transform:translateX(calc(-1 * var(--auraf-marquee-range))) }',
            '@media (prefers-reduced-motion: reduce) { .auraf-card-marquee[data-auraf-marquee="active"] { -webkit-mask-image:linear-gradient(to right, transparent, #000 12px); mask-image:linear-gradient(to right, transparent, #000 12px); animation:none } .auraf-card-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { animation:none; transform:translateX(calc(-1 * var(--auraf-marquee-range))) } }',
            'html[data-auraf-theme-motion="off"] .auraf-card-marquee[data-auraf-marquee="active"] { -webkit-mask-image:linear-gradient(to right, transparent, #000 12px); mask-image:linear-gradient(to right, transparent, #000 12px); animation:none }',
            'html[data-auraf-theme-motion="off"] .auraf-card-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { animation:none; transform:translateX(calc(-1 * var(--auraf-marquee-range))) }',
            // Objects, not divs: a file lifts when the pointer is over it, and the
            // drawer shows a dashed grab-handle when it has keyboard focus.
            '.auraf-card { transition: transform var(--auraf-dur-1,120ms) cubic-bezier(0.2,0,0,1), box-shadow var(--auraf-dur-1,120ms) }',
            '.auraf-card:hover { transform: translateY(-2px) rotate(-0.4deg) }',
            '.auraf-card:active { transform: translateY(0) rotate(0deg) }',
            '@keyframes auraf-archive-out { 0% { transform: none; opacity: 1 } 55% { transform: scale(.42) translateY(4px); opacity: .75 } 100% { transform: scale(.06) translateY(10px); opacity: 0 } }',
            '.auraf-card:focus-visible { outline: 2px solid ' + PAPER.accent + '; outline-offset: 2px }',
            '.auraf-group:focus-visible { outline: 2px solid var(--auraf-accent, currentColor); outline-offset: 2px }',
            // The thread: invisible at rest, a line under the pointer, an accent edge
            // when focused. It sits where the project stack would end, so it reads as
            // the same object rather than as another toolbar button.
            '.auraf-thread { position:relative; display:inline-flex; align-items:center; justify-content:center; width:26px; height:100%; min-height:30px; padding:0; border:none; background:transparent; cursor:pointer; opacity: calc(var(--auraf-thread-near, 0) * 1.15); transition: opacity 120ms linear }',
            '.auraf-thread-bar { position:relative; z-index:1; width:3px; border-radius:3px; background: rgba(238, 246, 255, .55); height: calc(16px + var(--auraf-thread-near, 0) * 18px); box-shadow: 0 0 0 1px rgba(210, 236, 255, .10); transition: height 120ms linear, background 160ms ease }',
            '.auraf-thread-glow { position:absolute; width:5px; border-radius:4px; background: #dcefff; filter: blur(7px); opacity: calc(var(--auraf-thread-near, 0) * .55); height: calc(16px + var(--auraf-thread-near, 0) * 18px); animation: auraf-thread-breathe 3.2s ease-in-out infinite }',
            '.auraf-thread[data-armed="true"] { opacity:1 }',
            '.auraf-thread[data-armed="true"] .auraf-thread-bar { height:40px; background: #f4f9ff }',
	'.auraf-thread[data-armed="true"] .auraf-thread-glow { height:40px; opacity:.8 }',
            '.auraf-search:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px }',
            '.auraf-thread:focus-visible { opacity:1; outline:2px solid ' + PAPER.accentText + '; outline-offset:2px; border-radius:4px }',
            '.auraf-thread:focus-visible .auraf-thread-bar { height:40px; background:' + PAPER.accentText + ' }',
            '@keyframes auraf-thread-breathe { 0%,100% { opacity:.2; transform: translateY(-2px) } 50% { opacity:.6; transform: translateY(2px) } }',
            // Quiet motion is not merely a slower animation. Pointer lifts, the
            // breathing thread and running-title letter waves stop entirely; the
            // static outlined dot and current-colour title still carry state.
            'body[data-auraf-motion="off"] .auraf-card, body[data-auraf-motion="off"] .auraf-thread, body[data-auraf-motion="off"] .auraf-thread-bar, body[data-auraf-motion="off"] .auraf-menu-btn, body[data-auraf-motion="off"] .auraf-new-btn, body[data-auraf-motion="off"] .auraf-mini { transition:none !important }',
            'body[data-auraf-motion="off"] .auraf-card:hover, body[data-auraf-motion="off"] .auraf-card:active, body[data-auraf-motion="off"] .auraf-mini:hover, body[data-auraf-motion="off"] .auraf-mini:active { transform:none !important }',
            'body[data-auraf-motion="off"] .auraf-card, body[data-auraf-motion="off"] .auraf-thread-glow, body[data-auraf-motion="off"] .auraf-run-title i { animation:none !important }',
// Manage-workspace is a discovery entry, not a secret: a hover-only 20px dot was
            // invisible in practice. It rests faintly visible and brightens on hover.
            '.auraf-menu-btn { position:absolute; top:8px; right:8px; width:20px; height:20px; padding:0; border:none; border-radius:6px; background:transparent; color: var(--dsw-alias-label-secondary); font-size:14px; line-height:18px; cursor:pointer; opacity:.45; transition: opacity var(--auraf-dur-1,120ms) }',
            '.auraf-group:hover .auraf-menu-btn, .auraf-menu-btn:focus-visible, .auraf-menu-btn[aria-expanded="true"] { opacity:1 }',
'.auraf-menu-btn:hover { background: var(--auraf-layer-hover, rgba(0,0,0,0.04)) }',
            // Always visible: the corner is where a new-session action is expected, and
            // a hover-only entry point was not found (user report).
            '.auraf-new-btn { position:absolute; top:8px; right:32px; width:20px; height:20px; padding:0; border:none; border-radius:6px; background:transparent; color: var(--dsw-alias-label-secondary); font-size:14px; line-height:18px; cursor:pointer; opacity:.65; transition: opacity var(--auraf-dur-1,120ms) }',
            '.auraf-new-btn:hover, .auraf-new-btn:focus-visible { opacity:1; background: var(--auraf-layer-hover, rgba(0,0,0,0.04)); color: var(--dsw-alias-label-primary) }',
            // Touch has no hover: on a phone every affordance must be visible and
            // finger-sized. Measured at 418px, the corner button was 20x20 and the
            // management menu was reachable only by hovering.
            '@media (max-width: 720px) { .auraf-menu-btn { opacity: .8; width: 30px; height: 30px } }',
            '@media (max-width: 720px) { .auraf-new-btn { width: 34px; height: 34px; right: 42px; font-size: 17px; line-height: 30px } }',
            // Built before the base .auraf-status rule, so it needs !important to win.
            '@media (max-width: 720px) { .auraf-status { padding: 5px 9px !important; line-height: 20px !important } }',
            '.auraf-menu { position:absolute; top:30px; right:8px; z-index:6; min-width:136px; padding:4px; border-radius:var(--auraf-r-control,10px); border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); box-shadow: var(--auraf-shadow-pop, none) }',
            '.auraf-menu-item { display:block; width:100%; text-align:left; padding:4px 8px; border:none; border-radius:6px; background:transparent; color: var(--dsw-alias-label-primary); font-size:13px; line-height:18px; cursor:pointer }',
            '.auraf-menu-item:hover { background: var(--auraf-layer-hover, rgba(0,0,0,0.04)) }',
            '.auraf-menu-item:active { background: var(--auraf-layer-press, rgba(0,0,0,0.08)) }',
            '.auraf-menu-item[disabled] { opacity:.4; cursor:default }',
            // 10b — 待查看列表。位置跟着 chip（relative 包裹），宽度受视口限制；
            // 层级高于 ⋯ 菜单：它是当下唯一打开的软浮层，被卡片压住就没意义了。
            '.auraf-inbox-wrap { position:relative; display:inline-flex }',
            '.auraf-inbox-pop { position:absolute; top:calc(100% + 6px); left:0; z-index:9; width:min(340px, calc(100vw - 64px)); padding:4px; border-radius:var(--auraf-r-control,10px); border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); box-shadow: var(--auraf-shadow-pop, none) }',
            '.auraf-inbox-row { display:flex; align-items:baseline; gap:8px; width:100%; padding:4px 8px; border:none; border-radius:var(--auraf-r-control,6px); background:transparent; color: var(--dsw-alias-label-primary); font-size:13px; line-height:18px; text-align:left; cursor:pointer }',
            '.auraf-inbox-row:hover, .auraf-inbox-row:focus-visible { background: var(--auraf-layer-hover, rgba(0,0,0,0.04)) }',
            '.auraf-inbox-row:active { background: var(--auraf-layer-press, rgba(0,0,0,0.08)) }',
            '.auraf-inbox-time { flex:0 0 auto; width:52px; color: var(--dsw-alias-label-secondary); font-size:11px; font-variant-numeric:tabular-nums }',
            '.auraf-group-lamp { flex:0 0 auto; width:6px; height:6px; border-radius:999px; background:var(--auraf-state-new,#34c759); box-shadow:0 0 8px -1px var(--auraf-lamp-glow, rgba(52,199,89,.55)) }',
            '.auraf-inbox-dot { flex:0 0 auto; width:6px; height:6px; border-radius:999px; background:var(--auraf-state-new,#34c759); box-shadow:0 0 6px -1px var(--auraf-lamp-glow, rgba(52,199,89,.55)) }',
            '.auraf-inbox-title { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }',
            '.auraf-inbox-more { padding:4px 8px; color: var(--dsw-alias-label-secondary); font-size:11px }',
            '.auraf-ghost { font: inherit; font-size: 13px; line-height: 20px; padding: 2px 8px; border-radius: var(--auraf-r-pill, 999px); border: 1px dashed var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer }',
            '.auraf-ghost:hover { color: var(--dsw-alias-label-primary); background: var(--auraf-layer-hover, rgba(0,0,0,0.04)) }',
            '.auraf-undo-btn:hover:not(:disabled) { background: var(--auraf-layer-hover, rgba(0,0,0,0.04)) }',
            '.auraf-undo-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px }',
            '.auraf-chip { font: 10px/1.4 "Sarasa Term SC", ui-monospace, Consolas, monospace; letter-spacing: .6px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 2px 8px; cursor: pointer }',
            '.auraf-chip:hover { color: var(--dsw-alias-label-primary) }',
'.auraf-status { margin-left: 2px; display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; border-radius: 999px; font-size: 10px; line-height: 16px; border: 1px solid transparent; flex: 0 0 auto; white-space: nowrap }',
            '.auraf-status-dot { width: 5px; height: 5px; border-radius: 999px; background: currentColor }',
            '.auraf-status-running { color: var(--auraf-state-run, #1e5b78); border-color: color-mix(in srgb, var(--auraf-state-run, #1e5b78) 35%, transparent) }',
            '.auraf-status-new { color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent) }',
            '.auraf-prev { display:inline-flex; align-items:center; gap:6px; max-width:260px; padding:2px 8px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size:12px; line-height:18px; cursor:pointer; white-space:nowrap; overflow:hidden }',
            '.auraf-prev:hover { color: var(--dsw-alias-label-primary); background: var(--auraf-layer-hover, rgba(0,0,0,0.04)) }',
            '.auraf-prev-ws { flex:none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); max-width:96px; overflow:hidden; text-overflow:ellipsis }',
            '.auraf-prev-ws::after { content:"·"; margin-left:6px; opacity:.6 }',
            '.auraf-prev-title { min-width:0; overflow:hidden; text-overflow:ellipsis }',
            // One declaration per control. These used to be spread across layered
            // overrides, which is how the pills ended up on two lines while every
            // individual rule looked correct on its own.
            '.auraf-minis { display:inline-flex; align-items:center; gap:0; padding:1px 0 1px 1px; flex-wrap:nowrap; white-space:nowrap; overflow:visible }',
            // 叠片量从 -10px 收到 -4px：后一枚的前 10px 原本被前一枚盖掉，而状态点正好在
            // padding 7px 处——于是“在跑还是在等我”最该被看见的那个点，被压掉一半。
            '.auraf-mini { position:relative; display:inline-flex; align-items:center; justify-content:center; height:22px; min-width:88px; max-width:104px; margin-left:-4px; padding:0 8px; border-radius:7px; border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font: 10px/1 "Sarasa Term SC", ui-monospace, Consolas, monospace; cursor:pointer; box-shadow:-3px 0 0 -1px var(--dsw-alias-border-l1) inset, 2px 0 5px -2px rgba(0,0,0,.35); transition: margin-left var(--auraf-dur-3,240ms) cubic-bezier(.2,.8,.3,1), transform var(--auraf-dur-2,180ms) ease, border-color var(--auraf-dur-1,120ms), color var(--auraf-dur-1,120ms), max-width var(--auraf-dur-3,240ms) cubic-bezier(.2,.8,.3,1) }',
            '.auraf-mini:first-child { margin-left:0 }',
            '.auraf-mini:hover { transform: translateY(-1px); background: var(--auraf-surface-3, rgba(255,255,255,0.12)) }',
            // 蓝色只表示“在跑”：之前这抹蓝还兼着“当前会话”，于是没在跑的当前会话也在说
            // “运行中”，而在跑的其它项目却是灰的。当前用边框表达，状态用颜色表达。
            '.auraf-mini[data-current="true"] { border-color: var(--auraf-state-run, #1e5b78); font-weight: 600; background: var(--auraf-surface-2, rgba(255,255,255,0.06)) }',
            '.auraf-mini[data-state="running"] { color: var(--auraf-state-run, #7cb8ff) }',
            '.auraf-mini[data-state="ask"] { color: var(--auraf-state-ask, #f2c94c) }',
            '.auraf-mini[data-state="new"] { color: var(--auraf-state-new, #34c759) }',
            '.auraf-mini:active { transform: scale(.94) }',
            '.auraf-minis[data-open="true"] .auraf-mini { margin-left:6px; max-width:150px }',
            '.auraf-minis[data-open="true"] .auraf-mini:first-child { margin-left:0 }',
            '.auraf-minis[data-open="true"] .auraf-mini-label { max-width:132px }',
            '.auraf-mini-label { display:inline-block; max-width:96px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; letter-spacing:.2px }',
            // P20 — one dot, three meanings. Green must never mean "running" again:
            // running pulses (or degrades to a hollow ring), green is a result nobody
            // has looked at, yellow is a pending decision.
            '@keyframes auraf-ind-pulse { 0%,100% { opacity:.55; transform:scale(.82) } 50% { opacity:1; transform:scale(1.14) } }',
            '.auraf-ind { display:inline-block; flex:none; width:6px; height:6px; margin-right:4px; border-radius:999px; box-sizing:border-box; vertical-align:middle; background: currentColor }',
	// Running uses light blue, not the warm accent: the accent reads as "selected"
	// and the two meanings were competing on the same pill.
	'.auraf-ind[data-kind="running"] { color: var(--auraf-state-run, #7cb8ff); animation: auraf-ind-pulse 1.8s ease-in-out infinite }',
	// Running titles copy the compressed-process label: each character jumps in
	// sequence with a warm halo. The title keeps the theme's own running ink;
	// forcing white made it vanish on light paper and fight reduced motion.
	'.auraf-run-title i { display:inline-block; white-space:pre; font-style:inherit; animation: auraf-run-char 2.3s ease-in-out infinite }',
'@keyframes auraf-run-char { 0%,100% { opacity:.6; transform:translateY(0); text-shadow:0 0 0 rgba(255,214,150,0) } 28% { opacity:1; transform:translateY(-1.5px); text-shadow:0 0 10px rgba(255,214,150,.9) } 52% { opacity:.92; transform:translateY(0); text-shadow:0 0 0 rgba(255,214,150,0) } }',
            '.auraf-ind[data-kind="new"] { color: var(--auraf-state-new, #34c759) }',
            '.auraf-ind[data-kind="ask"] { color: var(--auraf-state-ask, #f2c94c) }',
            // The shape, not the motion, has to carry the state for these users.
// Reduced motion drops the pulse and leaves the outlined dot plus the state
// title. It is a preference, not an invitation to keep animating the title.
            '@media (prefers-reduced-motion: reduce) { .auraf-card, .auraf-thread, .auraf-thread-bar, .auraf-menu-btn, .auraf-new-btn, .auraf-mini { transition:none !important } .auraf-card:hover, .auraf-card:active, .auraf-mini:hover, .auraf-mini:active { transform:none !important } .auraf-card, .auraf-thread-glow, .auraf-run-title i { animation:none !important } .auraf-ind[data-kind="running"] { animation:none; background:transparent; box-shadow: inset 0 0 0 1.5px currentColor } }',
            '.auraf-ind[data-kind="running"][data-motion="off"] { animation:none; background:transparent; box-shadow: inset 0 0 0 1.5px currentColor }',
            '.auraf-run-title[data-motion="off"] i { animation:none !important }',
            // Only rows that carry an indicator lose 16px of label width; idle rows
            // keep the old footprint so the deck does not visibly shift per state.
'.auraf-mini-n { margin:0 4px 0 1px; font-size:10px; line-height:1; color:var(--auraf-state-run,#7cb8ff); font-variant-numeric:tabular-nums; opacity:.95 }',
            // The live clock is tabular so the digits do not jitter the pill's width
            // once a second; it is muted because the dot already carries the state.
            // 秒表是状态的一部分，跟着胶囊的颜色走；它原来是灰的，于是“在跑”只剩一粒
            // 1.5px 的空心点（减动画时）能说。名字与秒表之间也补了 4px，不再粘成
            // “aura-mural0:31”。
            '.auraf-mini-clock { flex:none; margin-left:4px; font:10.5px/1 ui-monospace,Consolas,monospace; font-variant-numeric:tabular-nums; letter-spacing:.02em; color:inherit; opacity:.9 }',
            // 390px 上胶囊只有 96px：数字留给会话头里的秒表，这里先让给项目名。
            '@media (max-width: 720px) { .auraf-mini-clock { display:none } }',
        '.auraf-mini .auraf-ind + .auraf-mini-label { max-width: 80px }',
'.auraf-minis[data-open="true"] .auraf-mini .auraf-ind + .auraf-mini-label { max-width: 124px }',
            // A running pill carries a clock, so it needs the width the clock costs:
            // without this the project name collapses to "deepseek…" the moment a
            // Turn starts — the number would eat the label it belongs to.
            '.auraf-minis .auraf-mini[data-state="running"] { max-width: 168px }',
            '.auraf-minis .auraf-mini[data-state="running"] .auraf-mini-label { max-width: 112px }',
            '.auraf-minis .auraf-mini[data-state="running"] .auraf-ind + .auraf-mini-label { max-width: 112px }',
            // 手机/窄行：会话头把这一行塞满，胶囊排在后面会被 titleCluster 的
            // overflow:clip 裁掉；而“悬停才散开”的设计在触屏上不存在，胶囊永远
            // 叠着、标签读不全，也没有任何拖动入口。窄行改成：排在动作区最前、
            // 不再重叠、定宽并可横向拖动（触屏直接滑），溢出靠滚动而不是被裁。
            // 用容器查询而不是 media：判据是这一行实际分到多宽（手机 390、窄窗
            // 口都一样），桌面宽行完全不受影响。
            '@container (max-width: 560px) {',
            '  .auraf-minis, .auraf-minis[data-open="true"] { order: -1; flex: 0 0 auto; width: min(72vw, 320px); width: min(82cqw, 330px); gap: 4px; padding: 2px 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; -ms-overflow-style: none; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain; touch-action: pan-x }',
            '  .auraf-minis::-webkit-scrollbar { display: none; width: 0; height: 0 }',
            '  .auraf-minis .auraf-mini, .auraf-minis[data-open="true"] .auraf-mini { flex: 0 0 auto; margin-left: 0; height: 28px; min-width: 0; max-width: 96px; padding: 0 8px }',
            '  .auraf-minis .auraf-mini .auraf-mini-label, .auraf-minis[data-open="true"] .auraf-mini .auraf-mini-label { max-width: 72px }',
            '  .auraf-minis .auraf-mini .auraf-ind + .auraf-mini-label, .auraf-minis[data-open="true"] .auraf-mini .auraf-ind + .auraf-mini-label { max-width: 64px }',
            '}',
            // 触屏平板/横屏也够不着 hover：同一套布局再挂一条「主输入是触摸」的入口。
            // 两条入口规则必须一致，改一处就要改另一处。
            '@media (pointer: coarse) {',
            '  .auraf-minis, .auraf-minis[data-open="true"] { order: -1; flex: 0 0 auto; width: min(72vw, 320px); width: min(82cqw, 330px); gap: 4px; padding: 2px 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; -ms-overflow-style: none; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain; touch-action: pan-x }',
            '  .auraf-minis::-webkit-scrollbar { display: none; width: 0; height: 0 }',
            '  .auraf-minis .auraf-mini, .auraf-minis[data-open="true"] .auraf-mini { flex: 0 0 auto; margin-left: 0; height: 28px; min-width: 0; max-width: 96px; padding: 0 8px }',
            '  .auraf-minis .auraf-mini .auraf-mini-label, .auraf-minis[data-open="true"] .auraf-mini .auraf-mini-label { max-width: 72px }',
            '  .auraf-minis .auraf-mini .auraf-ind + .auraf-mini-label, .auraf-minis[data-open="true"] .auraf-mini .auraf-ind + .auraf-mini-label { max-width: 64px }',
            '}',
            // 触屏命中区与可见性：hover 驱动的线程在手机上要么看不见（却仍可点，
            // 26px 宽隐身按钮一碰就退出会话），要么永远点不亮；`?` 只有 18px、菜单行
            // 28px、幽灵按钮 26px，都低于手指能稳点的 34px 底线。
            '@media (pointer: coarse) {',
            '  .auraf-thread { opacity: .55; width: 34px }',
            '  .auraf-thread[data-armed="true"] { opacity: 1 }',
            '  .auraf-menu-item { padding: 9px 10px; font-size: 13px }',
            '  .auraf-ghost { min-height: 34px; padding: 6px 14px }',
            '  [data-auraf-help] { width: 30px !important; height: 30px !important; font-size: 14px !important }',
            '}',
            '.auraf-home { margin:16px 0 0; padding:16px 18px 17px; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); background:var(--dsw-alias-bg-layer-1) }',
            '.auraf-home-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap }',
            '.auraf-home-copy { flex:1 1 240px; min-width:0 }',
            '.auraf-home-kicker { color:var(--dsw-alias-label-secondary); font-size:10px; font-weight:700; letter-spacing:.09em }',
            '.auraf-home-title { margin:4px 0 3px; color:var(--dsw-alias-label-primary); font-size:21px; line-height:1.3; font-weight:650 }',
            '.auraf-home-sub { margin:0; color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.65 }',
            '.auraf-home-sub [data-auraf-home-away="true"] { color:var(--dsw-alias-label-primary); font-weight:600 }',
            '.auraf-home-grid { display:grid; gap:10px; margin-top:14px }',
            '.auraf-home-card { display:flex; flex-direction:column; align-items:stretch; gap:7px; min-width:0; width:100%; margin:0; padding:13px 14px; text-align:left; font:inherit; color:inherit; cursor:pointer; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--auraf-r-card,12px); background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1)); transition:border-color .16s ease, background-color .16s ease }',
            '.auraf-home-card:hover { border-color:var(--auraf-accent,currentColor); background:var(--dsw-alias-bg-layer-2) }',
            '.auraf-home-card:focus-visible { outline:2px solid var(--auraf-accent,currentColor); outline-offset:2px }',
            '.auraf-home-card-top { display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0 }',
            '.auraf-home-project { color:var(--dsw-alias-label-secondary); font-size:10px; font-weight:650; letter-spacing:.04em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }',
            '.auraf-home-now { flex:none; color:var(--auraf-accent-text,var(--dsw-alias-label-primary)); font-size:10px; line-height:1.4 }',
            '.auraf-home-session-title { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; color:var(--dsw-alias-label-primary); font-size:14px; font-weight:650; line-height:1.5; overflow-wrap:anywhere }',
            '.auraf-home-task { display:flex; flex-direction:column; gap:5px; min-width:0 }',
            '.auraf-home-task-line { display:flex; align-items:baseline; justify-content:space-between; gap:8px; min-width:0 }',
            '.auraf-home-task-title { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--dsw-alias-label-secondary); font-size:11.5px }',
            '.auraf-home-percent { flex:none; color:var(--dsw-alias-label-primary); font-size:11px; font-variant-numeric:tabular-nums }',
            '.auraf-home-track { display:block; height:4px; overflow:hidden; border-radius:99px; background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2)) }',
            '.auraf-home-fill { display:block; height:100%; border-radius:inherit; background:var(--auraf-accent,#c0491f) }',
            '.auraf-home-next { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.55 }',
            '.auraf-home-meta { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--dsw-alias-label-secondary); font-size:10.5px; line-height:1.5 }',
            '.auraf-home-cta { margin-top:auto; color:var(--auraf-accent-text,var(--dsw-alias-label-primary)); font-size:11.5px; font-weight:600; line-height:1.5 }',
            '@media (max-width:720px) { .auraf-home { padding:14px 14px 15px } .auraf-home-title { font-size:19px } }',
          ].join('\n')
          document.head.appendChild(style)
          ctx.effect(() => () => style.remove())
        }

        const openSession = (sessionId) => {
          // Opening a session is the acknowledgement; focus alone keeps the dot lit.
          if (attentionPending) notifyAttention('clear', 0)
          rememberSessionOpened(sessionId)
          return ctx.uiWorkspace.openSession(sessionId)
        }

        // Back to the previous session, with the same motion as a card click.
        // Alt+Left is the browser-wide "go back" gesture, which is exactly the
        // mental model here.
        ctx.effect(() => {
          const onKeyDown = (event) => {
            if (!event.altKey || event.key !== 'ArrowLeft') return
            const history = window.__aurafHistory || []
            if (history.length < 2) return
            event.preventDefault()
            const previous = history[history.length - 2]
            if (!previous) return
            try {
              window.__aurafLog = window.__aurafLog || []
              window.__aurafLog.push({ at: Date.now(), ev: 'shortcut:prev' })
            } catch (_noWindow) {}
            flyIntoView(openSession, window.__aurafLastCardRect || null, previous)
          }
          try {
            document.addEventListener('keydown', onKeyDown)
          } catch (_noDocument) {
            return undefined
          }
          return () => {
            try {
              document.removeEventListener('keydown', onKeyDown)
            } catch (_noDocument) {}
          }
        }, 'aurafolio: Alt+Left 上一会话')
        // Fill the runtime fallbacks once, from the context that actually owns them.
        // P22: a new session is created empty; no prompt is ever composed here.
        // The first click per workspace also clears a pre-P22 brief draft.
        runtime.startSession = (workspaceId) => startBlankSession(workspaceId, ctx.uiWorkspace)
        const formatRelative = ctx.aurafolio && ctx.aurafolio.formatRelative

        // Temporary crash recorder: a render-time throw in a slot is otherwise silent
        // in this host, which is how a blank panel survived two builds.
        // Disposed with the plugin: one console.error wrapper at a time, and the
        // window listener goes away instead of surviving an HMR re-apply.
        ctx.effect(() => {
          window.__aurafErrors = window.__aurafErrors || []
          const originalError = console.error
          const recordError = (...args) => {
            try {
              window.__aurafErrors.push(args.map((x) => String((x && x.message) || x)).join(' ').slice(0, 400))
              if (window.__aurafErrors.length > 20) window.__aurafErrors.shift()
            } catch (_pushFailed) {}
            originalError.apply(console, args)
          }
          const onWindowError = (event) => {
            try {
              window.__aurafErrors.push('ERR ' + String(event.message).slice(0, 400))
            } catch (_pushFailed) {}
          }
          console.error = recordError
          try {
            window.addEventListener('error', onWindowError)
          } catch (_noWindow) {
            console.error = originalError
            return undefined
          }
          return () => {
            if (console.error === recordError) console.error = originalError
            try {
              window.removeEventListener('error', onWindowError)
            } catch (_noWindow) {}
          }
        }, 'aurafolio: 崩溃记录')

        // The official sidebar, restore and our cards all change this same
        // current binding. Keep the local "last opened" fact independent of
        // which door the user entered through.
        if (ctx.uiSession && ctx.uiSession.adapter && ctx.uiSession.adapter.current) {
          const currentBinding = ctx.uiSession.adapter.current
          const rememberCurrentSession = () => {
            try {
              const key = currentBinding.getSnapshot().key
              if (typeof key === 'string' && key) rememberSessionOpened(key)
            } catch (_noBinding) {}
          }
          ctx.effect(() => {
            rememberCurrentSession()
            return currentBinding.subscribe(rememberCurrentSession)
          }, 'aurafolio: 记录实际打开的会话')
        }

        ctx.slots.inject('main', () => {
          const disposers = []
          window.__aurafSlots = { stack: 'pending', remote: 'pending', ipv6: 'pending' }
          try {
            disposers.push(
              ctx.slots.register(
                {
                  name: 'main',
                  key: PANEL_ID,
                  inject: () => ({
                    openSession,
                    openWelcome: () => ctx.layout.selectPanel(null),
                    refreshProjections:
                      ctx.sessions && typeof ctx.sessions.refreshProjections === 'function'
                        ? (sessionId) => ctx.sessions.refreshProjections(sessionId)
                        : undefined,
                    formatRelative,
                    prefs: ctx.aurafolio.prefs,
                    archiveSession: (sessionId, options) => ctx.uiWorkspace.archiveSession(sessionId, options),
                    unarchiveSession:
                      typeof ctx.uiWorkspace.unarchiveSession === 'function'
                        ? (sessionId) => ctx.uiWorkspace.unarchiveSession(sessionId)
                        : undefined,
                    renameWorkspace: async (workspaceId, title) => {
                      try {
                        await ctx.workspaces.rename(workspaceId, title)
                        return true
                      } catch (error) {
                        console.error('[aurafolio] workspace rename failed:', error)
                        showPathToast('重命名失败：' + String((error && error.message) || error))
                        return false
                      }
                    },
                    removeWorkspace: (workspaceId) => ctx.workspaces.delete(workspaceId),
                    startSession: (workspaceId) => startBlankSession(workspaceId, ctx.uiWorkspace),
                    moveSession: (sessionId, targetWorkspaceId) => ctx.workspaces.insertSessionBefore(targetWorkspaceId, sessionId),
                    createWorkspace: async () => {
                      const dir = await ctx.uiWorkspace.pickDirectory()
                      if (dir) await ctx.workspaces.create({ path: dir })
                    },
                    notify: showPathToast,
                  }),
                },
                StackPanel,
              ),
            )
            window.__aurafSlots.stack = 'ok'
          } catch (err) {
            window.__aurafSlots.stack = String((err && err.message) || err)
            console.error('[aurafolio] stack panel registration failed', err)
          }
          return () => {
            for (const dispose of disposers) {
              try {
                dispose()
              } catch (_disposed) {}
            }
          }
        })

        // The way back is a thread, not a button: a hairline in the header's leading
        // seat that reads as the edge of the project stack, and lights up only when
        // the pointer or the keyboard arrives. An arrow icon was too easy to miss; a
        // labelled pill was too loud. This is present without asking for attention.
        const StackThread = () => {
          // Hidden at rest. It appears when the pointer is anywhere in the app
          // except over the stack itself — the two zones the line connects — and
          // fades back out after a moment of stillness.
          // Proximity, not presence: the thread breathes from the distance between
          // the pointer and itself, so it behaves like something that notices you
          // coming rather than a button that pops.
          const [near, setNear] = React.useState(0)
          const [armed, setArmed] = React.useState(false)
          const nodeRef = React.useRef(null)
          const stateRef = React.useRef({ near: 0, armed: false })
          stateRef.current = { near, armed }
          React.useEffect(() => {
            let frame = 0
            let pending = null
            let timer = null
            const apply = () => {
              frame = 0
              if (pending === null) return
              const { dist, inStack } = pending
              const next = inStack ? 0 : Math.max(0, Math.min(1, 1 - dist / 260))
              if (Math.abs(next - stateRef.current.near) >= 0.04) setNear(next)
              if (next > 0.02) {
                if (timer) clearTimeout(timer)
                timer = setTimeout(() => setNear(0), 1400)
              }
            }
            const move = (event) => {
              const target = event.target
              const inStack = target && target.closest && target.closest('[data-auraf-panel="stack"]')
              let dist = 999
              const node = nodeRef.current
              if (node) {
                const rect = node.getBoundingClientRect()
                const dx = Math.max(rect.left - event.clientX, 0, event.clientX - rect.right)
                const dy = Math.max(rect.top - event.clientY, 0, event.clientY - rect.bottom)
                dist = Math.sqrt(dx * dx + dy * dy)
              }
              pending = { dist, inStack }
              if (!frame) frame = requestAnimationFrame(apply)
            }
            document.addEventListener('pointermove', move, { passive: true })
            return () => {
              document.removeEventListener('pointermove', move)
              if (frame) cancelAnimationFrame(frame)
              if (timer) clearTimeout(timer)
            }
          }, [])
          // Closing is the same zoom run backwards on the same element: the
          // conversation shrinks to the thumbnail it came from, then the panel swaps.
          // The clone shrinks into the slab while the panel is already underneath, so
          // the endpoint is a real card on screen at every frame of the motion.
          const closeIntoSlot = () => {
            const log = (eventName) => {
              try {
                window.__aurafLog = window.__aurafLog || []
                window.__aurafLog.push({ at: Date.now(), ev: eventName })
              } catch (_noWindow) {}
            }
            if (!motionEnabled()) {
              try {
                ctx.layout.selectPanel(PANEL_ID)
              } catch (err) {
                console.error('[aurafolio] selectPanel failed', err)
              }
              log('close:motion-off')
              return
            }
            const pane = conversationPane()
            const stored = (() => {
              try {
                return window.__aurafLastCardRect || null
              } catch (_noWindow) {
                return null
              }
            })()
            if (!pane) {
              try {
                ctx.layout.selectPanel(PANEL_ID)
              } catch (err) {
                console.error('[aurafolio] selectPanel failed', err)
              }
              log('close:no-pane')
              return
            }
            const box = pane.getBoundingClientRect()
            const clone = pane.cloneNode(true)
            clone.setAttribute('data-auraf-zoom', 'close')
            clone.style.cssText =
              'position:fixed;left:' + box.left + 'px;top:' + box.top + 'px;' +
              'width:' + box.width + 'px;height:' + box.height + 'px;margin:0;' +
              'z-index:50;pointer-events:none;' +
              'will-change:transform,opacity;overflow:hidden;' +
              'background: var(--auraf-paper, #26272e);border-radius: 12px;' +
              'outline: 1px solid var(--auraf-paper-edge, #3a3b44);outline-offset:-1px'
            document.body.appendChild(clone)
            log('close:zoom')
            try {
              ctx.layout.selectPanel(PANEL_ID)
            } catch (err) {
              console.error('[aurafolio] selectPanel failed', err)
            }
            // Land on the card that is ACTUALLY on screen after the swap. The rect
            // captured at open time belongs to the layout before the panel re-laid
            // itself out, which is why the flight ended in the middle of the view.
            let tries = 0
            const land = () => {
              let from = stored
              let card = null
              try {
                const id = window.__aurafLastSession || ''
                // Every card in a stack carries the id, including the plates underneath.
                // Taking the first match landed the flight on the BOTTOM plate; the
                // front slab is the one that is not aria-hidden.
                const matches = id
                  ? Array.from(document.querySelectorAll('[data-aura-session-id="' + String(id).replace(/"/g, '') + '"]'))
                  : []
                card = matches.find((node) => node.getAttribute('aria-hidden') !== 'true') || matches[0] || null
              } catch (_noWindow) {}
              if (card) {
                // A card still playing its entry animation reports a transformed rect
                // (a few pixels off). Measure the settled box, not the moving one.
                let running = 0
                try {
                  running = card.getAnimations().filter((a) => a.playState === 'running').length
                } catch (_noAnimations) {}
                if (running > 0 && tries < 20) {
                  tries += 1
                  requestAnimationFrame(land)
                  return
                }
                const measured = card.getBoundingClientRect()
                if (measured.width > 10 && measured.height > 10) from = measured
              } else if (tries < 12) {
                tries += 1
                requestAnimationFrame(land)
                return
              }
              if (!from) {
                if (clone.parentNode) clone.parentNode.removeChild(clone)
                try {
                  window.__aurafZoomBusy = false
                } catch (_noWindow) {}
                log('close:no-target')
                return
              }
              log(card ? 'close:card' : 'close:stale')
              const ox = from.left + from.width / 2 - box.left
              const oy = from.top + from.height / 2 - box.top
              const sxClose = from.width / box.width
              const syClose = from.height / box.height
              log(
                'close:geom ' + JSON.stringify({
                  from: [Math.round(from.left), Math.round(from.top), Math.round(from.width), Math.round(from.height)],
                  box: [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)],
                  sx: Math.round(sxClose * 1000) / 1000,
                  sy: Math.round(syClose * 1000) / 1000,
                }),
              )
              // Animate the RECT, not a scale about a computed origin. A scale is only
              // exact if its origin is exact; the rectangle cannot be wrong — at k=1
              // the clone literally IS the card's box.
              const DURATION = 260
              const STEPS = 64
              // A veil of slab paper fades over the shrinking conversation, so by the
              // time it is small it LOOKS like a card instead of a mini window.
              let veil = null
              try {
                veil = document.createElement('div')
                veil.style.cssText =
                  'position:absolute;inset:0;pointer-events:none;opacity:0;' +
                  'background:var(--auraf-paper, #26272e);border-radius:12px'
                clone.appendChild(veil)
              } catch (_noWindow) {}
              const frames = []
              for (let step = 0; step < STEPS; step += 1) {
                const ratio = step / (STEPS - 1)
                // Half the duration for the shrink, half for gliding at card size.
                const k = Math.max(0, Math.min(1, Math.pow(Math.min(ratio / 0.45, 1), 0.8)))
                frames.push({
                  left: (box.left + (from.left - box.left) * k) + 'px',
                  top: (box.top + (from.top - box.top) * k) + 'px',
                  width: (box.width + (from.width - box.width) * k) + 'px',
                  height: (box.height + (from.height - box.height) * k) + 'px',
                  opacity: 1,
                  offset: ratio,
                })
              }
              frames[STEPS - 1] = {
                left: from.left + 'px',
                top: from.top + 'px',
                width: from.width + 'px',
                height: from.height + 'px',
                opacity: 0,
                offset: 1,
              }
              const anim = clone.animate(frames, { duration: DURATION, easing: 'linear', fill: 'forwards' })
              if (veil) {
                veil.animate(
                  [
                    { opacity: 0, offset: 0 },
                    { opacity: 0.55, offset: 0.35 },
                    { opacity: 0.92, offset: 0.55 },
                    { opacity: 0.92, offset: 1 },
                  ],
                  { duration: DURATION, easing: 'linear', fill: 'forwards' },
                )
              }
              setTimeout(() => {
                try {
                  window.__aurafZoomBusy = false
                } catch (_noWindow) {}
              }, DURATION + 400)
              anim.onfinish = () => {
                // Snap the clone onto the card's LIVE rect, then fade. Measuring the
                // target once at the start left a visible offset whenever the panel
                // was still settling; the last hop must use the settled box.
                let live = null
                try {
                  const id = window.__aurafLastSession || ''
                  const nodes = id
                    ? Array.from(document.querySelectorAll('[data-aura-session-id="' + String(id).replace(/"/g, '') + '"]'))
                    : []
                  const node =
                    nodes.find((candidate) => candidate.getAttribute('aria-hidden') !== 'true') || nodes[0] || null
                  if (node) live = node.getBoundingClientRect()
                } catch (_noWindow) {}
                if (live && live.width > 10) {
                  clone.style.transform = 'none'
                  clone.style.left = live.left + 'px'
                  clone.style.top = live.top + 'px'
                  clone.style.width = live.width + 'px'
                  clone.style.height = live.height + 'px'
                  clone.style.borderRadius = '10px'
                }
                const fade = clone.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 130, fill: 'forwards' })
                fade.onfinish = () => {
                  if (clone.parentNode) clone.parentNode.removeChild(clone)
                  log('close:done')
                }
              }
              setTimeout(() => {
                if (clone.parentNode) clone.parentNode.removeChild(clone)
              }, DURATION + 320)
            }
            // Do not start shrinking until the PANEL IS ACTUALLY ON SCREEN. Before
            // this the clone shrank over the conversation mirror, so the flight
            // happened against a screen with no cards on it — the landing looked
            // random even though the coordinates were right.
            let panelWaits = 0
            const waitForPanel = () => {
              const panel = document.querySelector('[data-auraf-panel="stack"]')
              if (panel || panelWaits > 40) {
                land()
                return
              }
              panelWaits += 1
              requestAnimationFrame(waitForPanel)
            }
            requestAnimationFrame(waitForPanel)
          }

          return h(
            'button',
            {
              type: 'button',
              ref: nodeRef,
              className: 'auraf-thread',
              'data-near': near.toFixed(2),
              'data-armed': armed ? 'true' : 'false',
              title: '返回项目栈',
              'aria-label': '返回项目栈',
              onMouseEnter: () => setArmed(true),
              onMouseLeave: () => setArmed(false),
              onClick: () => {
                // Closing the conversation is not archiving it: the session keeps
                // its place in the workspace. Only the view goes away — and it goes
                // away as a slab folding into its slot.
                closeIntoSlot()
              },
              style: { '--auraf-thread-near': String(near) },
            },
            h('span', { className: 'auraf-thread-bar', 'aria-hidden': 'true' }),
            h('span', { className: 'auraf-thread-glow', 'aria-hidden': 'true' }),
          )
        }

        ctx.slots.inject('conversation.header.leading', () => {
          try {
            return ctx.slots.register({ name: 'conversation.header.leading' }, StackThread)
          } catch (err) {
            console.error('[aurafolio] stack thread registration failed', err)
            return () => {}
          }
        })

        // Identity chip: which session this actually is, one click from the id.
        // Tiny, but it is the first of the five the user asked for — the interface
        // stops being a transcript and starts naming the thing it is showing.
        const SessionChip = (props) => {
          const raw =
            props.sessionId ||
            (props.session && (props.session.sessionId || props.session.id)) ||
            (() => {
              try {
                return window.__aurafLastSession || ''
              } catch (_noWindow) {
                return ''
              }
            })()
          const id = String(raw)
          if (id === '') return null
          const short = id.replace(/^session-/, '').slice(0, SHORT_ID_CHARS)
          return h(
            'button',
            {
              type: 'button',
              className: 'auraf-chip',
              title: '点击复制会话 ID：' + id,
              onClick: () => {
                try {
                  navigator.clipboard.writeText(id)
                } catch (_noClipboard) {
                  /* the title still shows the id */
                }
              },
            },
            short,
          )
        }

        // Quick switch: the most recent session from a DIFFERENT project, one click
        // away in the header. It uses the same zoom, starting from its own pill, so
        // the motion still explains where the session came from.
        const PrevSessionChip = () => {
          const ref = React.useRef(null)
          const [, bump] = React.useState(0)
          React.useEffect(() => {
            const onHistory = () => bump((value) => value + 1)
            try {
              window.addEventListener('auraf:history', onHistory)
            } catch (_noWindow) {}
            return () => {
              try {
                window.removeEventListener('auraf:history', onHistory)
              } catch (_noWindow) {}
            }
          }, [])
          let current = ''
          let history = []
          let meta = {}
          try {
            current = props.sessionId || window.__aurafLastSession || ''
            history = window.__aurafHistory || []
            meta = window.__aurafMeta || {}
          } catch (_noWindow) {}
          const currentWorkspace = (meta[current] && meta[current].workspace) || ''
          let previous = ''
          for (let index = history.length - 1; index >= 0; index -= 1) {
            const candidate = history[index]
            if (!candidate || candidate === current) continue
            const entry = meta[candidate]
            if (!entry) continue
            if (entry.workspace !== currentWorkspace) {
              previous = candidate
              break
            }
          }
          // Fall back to any other visited session rather than disappearing: the
          // affordance is useful even when every visit so far was in one project.
          if (previous === '') {
            for (let index = history.length - 1; index >= 0; index -= 1) {
              const candidate = history[index]
              if (candidate && candidate !== current && meta[candidate]) {
                previous = candidate
                break
              }
            }
          }
          if (previous === '') return null
          const entry = meta[previous] || {}
          const label = entry.workspace || '其他工作区'
          const title = entry.title || '上一个会话'
          return h(
            'button',
            {
              ref,
              type: 'button',
              className: 'auraf-prev',
              title: '切换到上一个其他工作区的会话：' + label + ' · ' + title,
              'aria-label': '切换到上一个其他工作区的会话',
              onClick: () => {
                const node = ref.current
                const rect = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null
                try {
                  window.__aurafTitles = window.__aurafTitles || {}
                } catch (_noWindow) {}
                flyIntoView(openSession, rect, previous)
                try {
                  window.dispatchEvent(new Event('auraf:history'))
                } catch (_noWindow) {}
              },
            },
            h('span', { className: 'auraf-prev-ws' }, label),
            h('span', { className: 'auraf-prev-title' }, title),
          )
        }


        // Frame-wide, always mounted: this is what makes the end of a turn visible
        // even when the stack panel and the conversation are both off-screen.
        ctx.slots.inject('shell.overlay', () => {
          try {
            return ctx.slots.register({
              name: 'shell.overlay', id: 'aurafolio-attn', order: 1000,
              inject: () => ({ sounds: ctx.aurafolio && ctx.aurafolio.sounds }),
            }, AttentionWatcher)
          } catch (err) {
            console.error('[aurafolio] attention watcher registration failed', err)
            return () => {}
          }
        })

        // The phone dialog is not a route. Keep its host at frame level so the
        // selected main panel (conversation, project stack, anything else)
        // remains mounted, with its scroll position and local state intact.
        ctx.slots.inject('shell.overlay', () => {
          try {
            const dispose = ctx.slots.register(
              { name: 'shell.overlay', id: 'aurafolio-remote', order: 900 },
              RemotePopupHost,
            )
            window.__aurafSlots.remote = 'ok'
            return dispose
          } catch (err) {
            window.__aurafSlots.remote = String((err && err.message) || err)
            console.error('[aurafolio] remote popup host registration failed', err)
            return () => {}
          }
        })

        // P22: the injection receipt chip is gone. There is no injected context to
        // show, and the `auraf.inject.*` records are purged when this module loads.


        ctx.slots.inject('conversation.session.header.actions', () => {
          try {
            return ctx.slots.register(
              { name: 'conversation.session.header.actions', id: 'aurafolio-chip', order: -4 },
              SessionChip,
            )
          } catch (err) {
            console.error('[aurafolio] identity chip registration failed', err)
            return () => {}
          }
        })

        // A miniature of the project stack, in the header: one slab per project,
        // showing only that project's newest session. Clicking a slab opens it with
        // the same zoom, starting from the slab itself.
        const MiniWorkspaceSwitch = (props) => {
        const [open, setOpen] = React.useState(false)
        const deckRef = React.useRef(null)
          // The deck menu is a real body-portal menu. Keyboard focus has to be
          // able to enter it, move inside it, and return to the pill that opened it.
          const deckMenuRef = React.useRef(null)
          const deckMenuOpenerRef = React.useRef(null)
          const deckMenuFocusRef = React.useRef(0)
          const deckMenuFocusAfterRenderRef = React.useRef(null)
          const suppressDeckFocusOpenRef = React.useRef(false)
          const deckMenuOpenRef = React.useRef(open)
          deckMenuOpenRef.current = open
          const closeTimer = React.useRef(null)
          // The ask card is a body-level fixed overlay (the header clips in-flow
          // children), so its lifetime is managed by hand.
          const askCardRef = React.useRef(null)
          const askCloseTimer = React.useRef(null)
          const askOpenTimer = React.useRef(null)
          // While a yellow pill owns the pointer, the deck must not drop its menu
          // over the decision card. Cleared as soon as another pill is hovered.
          const hoverAsk = React.useRef(false)
          const useWorkspaces = props && props.useWorkspaces
          const useSessions = props && props.useSessions
          const useSessionStatus = props && props.useSessionStatus
          const items =
            typeof useWorkspaces === 'function' ? useWorkspaces((state) => state.items) || [] : []
          const byId = typeof useSessions === 'function' ? useSessions((state) => state.byId) || {} : []
          // Pending decisions: the Session UI status map is the only Client signal
          // for "a Session is waiting on the user". It is global and keyed by
          // session id, so it is not tied to the open Session (see indicatorFor).
          const statusMap =
            typeof useSessionStatus === 'function' ? useSessionStatus((snapshot) => snapshot || null) : null
          // Motion is a display preference, not a feature switch: with it off the
          // running dot keeps its shape (a hollow ring) and loses the animation.
          const prefs = ctx.aurafolio && ctx.aurafolio.prefs
          const [, bumpPrefs] = React.useState(0)
          React.useEffect(() => {
            const unsubscribe =
              prefs && typeof prefs.subscribe === 'function'
                ? prefs.subscribe(() => bumpPrefs((value) => value + 1))
                : undefined
            // The ask card lives in <body>, outside this component's tree, so an
            // unmount has to take it (and its timers) down explicitly.
            return () => {
              if (typeof unsubscribe === 'function') unsubscribe()
              if (askOpenTimer.current) clearTimeout(askOpenTimer.current)
              if (askCloseTimer.current) clearTimeout(askCloseTimer.current)
              const node = askCardRef.current
              askCardRef.current = null
              if (node && node.parentNode) node.parentNode.removeChild(node)
            }
          }, [prefs])
          const motionOn = motionEnabled(prefs)
          let current = ''
          try {
            // Only a real slot prop counts. A cached "last opened" id marks the wrong
            // pill as current as soon as the session is switched from the sidebar,
            // and there is no DOM marker for the active conversation to fall back to.
            current = (props && props.sessionId) || ''
          } catch (_noWindow) {}
          // The green state has exactly one source: the marks written by
          // AttentionWatcher, minus the Sessions the main view is showing. No
          // timestamps, no per-project baseline, nothing that can fall out of sync.
          const unseen = unseenSet()
          const unreadOf = (sessionId) => {
            const id = String(sessionId || '')
            if (id === '' || !unseen.has(id)) return false
            // A Session on screen has been acknowledged even before the watcher's
            // next effect gets to clear the stored record.
            return !isMainView(byId[id])
          }
          // Repaint when a mark is written: the watcher is a sibling component and
          // its effect cannot repaint this header by itself.
          const [, bumpAttention] = React.useState(0)
          React.useEffect(() => {
            const listener = () => bumpAttention((value) => value + 1)
            attentionListeners.add(listener)
            return () => attentionListeners.delete(listener)
          }, [])
          // The capsules are the most-seen surface in the app: while anything is
          // running, they get a one-second heartbeat so the clock moves.
          const anyRunning = (() => {
            for (const workspace of items) {
              for (const sessionId of workspace.sessionIds || []) {
                const session = byId[sessionId]
                if (session && (session.running === true || Number(session.runningSubagents) > 0)) return true
              }
            }
            return false
          })()
          useSecondTick(anyRunning)
          const rows = items
            .map((workspace) => {
              let latest = null
              for (const sessionId of workspace.sessionIds || []) {
                const session = byId[sessionId]
                if (!session) continue
                // Blank rows say only "新会话": useless in a switcher, so skip them.
                if (session.blank === true) continue
                const title = titleOf(session)
                if (title === '新会话' || title === '') continue
                const at = updatedAtMs(session)
                if (latest === null || at > latest.at) latest = { id: sessionId, at, session, title }
              }
              // Level 2 of the switcher: one row per session that deserves a row —
              // every running one, every finished-but-unread one, and the newest one.
              // The workspace row itself never carries a session title.
              const children = []
              for (const sessionId of workspace.sessionIds || []) {
                const session = byId[sessionId]
                if (!session) continue
                const status =
                  statusMap && typeof statusMap.get === 'function' ? statusMap.get(sessionId) : undefined
                const pending = status && status.pendingInteraction
                const isAsk = !!(pending && ASK_KINDS[pending.kind] === true)
                const isRunning =
                  (session.running === true) ||
                  Number(session.runningSubagents) > 0 ||
                  (status && status.running === true)
                const sessionAt = updatedAtMs(session)
                const isCurrent = sessionId === current
                // Green = a turn finished while this Session was not the main view,
                // and nothing has acknowledged it since. Both halves are facts: the
                // watcher writes the mark, the main view clears it.
                const unread = unreadOf(sessionId)
                let state = 'idle'
                if (isAsk) state = 'ask'
                else if (isRunning) state = 'running'
                else if (unread) state = 'new'
                const title = titleOf(session)
                const isLatest = latest !== null && latest.id === sessionId
                // Blank sessions and "新会话" titles are noise in a switcher, but a
                // running one still belongs here.
                const blank = session.blank === true || title === '新会话' || title === ''
                if (blank && state !== 'running' && state !== 'ask') continue
                if (state === 'idle' && !isLatest) continue
                children.push({
                  id: sessionId,
                  title: title === '' ? sessionId.slice(0, 8) : title,
                  state,
                  at: updatedAtMs(session),
                  current: sessionId === current,
                })
              }
              const STATE_RANK = { ask: 0, running: 1, new: 2, idle: 3 }
              children.sort(
                (a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || b.at - a.at,
              )
              const running = children.filter((child) => child.state === 'running')
              // One authority for the workspace state: the same predicate the rows
              // above used, so the pill and its own list cannot disagree. The count
              // is what makes "why is this still green" answerable at a glance.
              const unreadIds = new Set()
              for (const sessionId of workspace.sessionIds || []) {
                if (unreadOf(sessionId)) unreadIds.add(String(sessionId))
              }
              const indicator = indicatorFor(workspace, byId, statusMap, unreadIds)
              return {
                workspace,
                latest,
                running,
                children: children.slice(0, 5),
                unreadIds: Array.from(unreadIds),
                indicator,
              }
            })
            .filter((row) => row.latest !== null)
            .sort((a, b) => b.latest.at - a.latest.at)
          // Cache, so a remount that briefly lacks the hooks cannot blank the deck out.
          if (items.length > 0) {
            try {
              window.__aurafMiniCache = rows
            } catch (_noWindow) {}
          }
          const allRows = rows.length > 0
            ? rows
            : (() => {
                try {
                  return window.__aurafMiniCache || []
                } catch (_noWindow) {
                  return []
                }
              })()
          // Three pills in the header, but the menu lists EVERY project: a switcher
          // that hides half the workspaces is not a switcher.
          const deck = allRows.slice(0, 3)
          // Probe channel: acceptance is data, not a screenshot. The launcher's
          // eval.request channel reads this object, so each state is a field.
          try {
            // Only the sessions these capsules speak for: the global status map
            // also carries every session the Host has ever listed (1.7k here), and
            // copying all of it per render is waste, not information.
            const statuses = []
            const watched = new Set()
            for (const row of allRows) {
              for (const sessionId of row.workspace.sessionIds || []) {
                if (watched.has(sessionId)) continue
                watched.add(sessionId)
                const status =
                  statusMap && typeof statusMap.get === 'function' ? statusMap.get(sessionId) : undefined
                if (!status) continue
                statuses.push({
                  sessionId,
                  running: status.running === true,
                  pending: status.pendingInteraction ? status.pendingInteraction.kind : null,
                  unread: status.completionUnread === true,
                })
              }
            }
            window.__aurafIndicator = {
              at: Date.now(),
              hasStatusHook: typeof useSessionStatus === 'function',
              statusCount: statusMap && typeof statusMap.size === 'number' ? statusMap.size : statuses.length,
              statuses,
              reduce: (() => {
                try {
                  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
                } catch (_noMedia) {
                  return null
                }
              })(),
              motionOn,
              rows: allRows.map((row) => ({
                workspaceId: row.workspace.workspaceId,
                label: projectLabel(row.workspace),
                kind: (row.indicator && row.indicator.kind) || 'idle',
                askSessionId: (row.indicator && row.indicator.sessionId) || null,
                ask: row.indicator && row.indicator.ask
                  ? { text: row.indicator.ask.text, options: row.indicator.ask.options }
                  : null,
                current: !!(row.latest && row.latest.id === current),
                runningCount: row.running ? row.running.length : 0,
                running: row.running ? row.running.map((entry) => entry.title || entry.id) : [],
                children: (row.children || []).map((child) => child.state + ':' + child.title),
                unread: row.unreadIds ? row.unreadIds.length : 0,
                unreadIds: row.unreadIds || [],
                childTimes: (row.children || []).map((child) => ({
                  title: child.title,
                  state: child.state,
                  at: child.at,
                })),
              })),
            }
          } catch (_noWindow) {}
          const signature = allRows
            .map(
              (row) =>
                row.workspace.workspaceId + ':' + row.latest.id + ':' +
                ((row.indicator && row.indicator.kind) || 'idle') +
                ':' + (row.running || []).map((entry) => entry.id).join(','),
            )
            .join('|') + (motionOn ? '|m' : '|s')
          // ── P20 hover card: yellow state only ─────────────────────────────────
          // Fixed positioning, like the deck menu: the header clips in-flow
          // children, so the card is portaled to <body> and positioned by hand.
          const closeAskCard = () => {
            if (askCloseTimer.current) {
              clearTimeout(askCloseTimer.current)
              askCloseTimer.current = null
            }
            const node = askCardRef.current
            askCardRef.current = null
            if (node && node.parentNode) node.parentNode.removeChild(node)
            hoverAsk.current = false
          }
          const scheduleAskClose = () => {
            if (askCloseTimer.current) clearTimeout(askCloseTimer.current)
            askCloseTimer.current = setTimeout(() => {
              askCloseTimer.current = null
              closeAskCard()
            }, 180)
          }
          const showAskCard = (indicator, anchor) => {
            const rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null
            if (!rect) return
            closeAskCard()
            const ask = (indicator && indicator.ask) || { text: '', header: '', options: [], hasData: false }
            const card = document.createElement('div')
            card.setAttribute('data-auraf-ask-card', 'true')
            const width = 280
            let left = Math.round(rect.left)
            try {
              left = Math.max(8, Math.min(left, window.innerWidth - width - 8))
            } catch (_noWindow) {}
            card.style.cssText =
              'position:fixed;left:' + left + 'px;top:' + Math.round(rect.bottom + 6) + 'px;' +
              'z-index:920;width:' + width + 'px;box-sizing:border-box;padding:10px 12px;border-radius:10px;' +
              'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);' +
              'box-shadow:0 18px 32px -22px rgba(0,0,0,.7);color:var(--dsw-alias-label-primary);' +
              'font:12px/1.5 ui-sans-serif,system-ui,"Segoe UI",sans-serif;text-align:left'
            const head = document.createElement('div')
            head.style.cssText =
        'display:flex;align-items:center;gap:6px;margin-bottom:6px;font-weight:600;color:var(--auraf-state-ask, #75540f)'
            const headDot = document.createElement('span')
            headDot.className = 'auraf-ind'
            headDot.dataset.kind = 'ask'
            headDot.style.marginRight = '0'
            const headText = document.createElement('span')
            headText.textContent = '待决策'
            head.append(headDot, headText)
            card.appendChild(head)
            if (ask.hasData) {
              if (ask.header) {
                const eyebrow = document.createElement('div')
                eyebrow.textContent = ask.header
                eyebrow.style.cssText =
                  'font-size:11px;color:var(--dsw-alias-label-secondary);margin-bottom:2px'
                card.appendChild(eyebrow)
              }
              const question = document.createElement('div')
              question.textContent = ask.text
              question.setAttribute('data-auraf-ask-question', 'true')
              // Four lines, then ellipsis: the card is a reminder, not the answer UI.
              question.style.cssText =
                'display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;' +
                'white-space:pre-wrap;word-break:break-word'
              card.appendChild(question)
              if (ask.options.length > 0) {
                const list = document.createElement('div')
                list.style.cssText =
                  'margin-top:6px;display:flex;flex-direction:column;gap:2px;color:var(--dsw-alias-label-secondary)'
                for (const label of ask.options) {
                  const option = document.createElement('div')
                  option.textContent = '· ' + label
                  option.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
                  list.appendChild(option)
                }
                card.appendChild(list)
              }
            } else {
              // No question data: say only what is known, never invent a prompt.
              const fallback = document.createElement('div')
              fallback.textContent = '这个会话在等你的回答'
              fallback.style.cssText = 'color:var(--dsw-alias-label-secondary)'
              card.appendChild(fallback)
            }
            const go = document.createElement('button')
            go.type = 'button'
            go.textContent = ask.hasData ? '去回答 →' : '去查看 →'
            go.style.cssText =
              'margin-top:8px;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);' +
              'background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;cursor:pointer'
            go.addEventListener('click', () => {
              const target = indicator && indicator.sessionId
              closeAskCard()
              if (target) flyIntoView(openSession, rect, target)
            })
            card.appendChild(go)
            card.addEventListener('mouseenter', () => {
              if (askCloseTimer.current) {
                clearTimeout(askCloseTimer.current)
                askCloseTimer.current = null
              }
            })
            card.addEventListener('mouseleave', scheduleAskClose)
            document.body.appendChild(card)
            askCardRef.current = card
            // Esc 也能收起这张卡。它挂在 body 上、不抢焦点（抢焦点会把光标从输入框
            // 拽走），所以用 document 捕获阶段；模块级只保留一个句柄，下一次展开时
            // 先摘掉旧的，避免悬停多次堆监听。
            if (askKeyHandler !== null) document.removeEventListener('keydown', askKeyHandler, true)
            askKeyHandler = (event) => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              event.stopPropagation()
              if (askKeyHandler !== null) document.removeEventListener('keydown', askKeyHandler, true)
              askKeyHandler = null
              closeAskCard()
            }
            document.addEventListener('keydown', askKeyHandler, true)
            hoverAsk.current = true
          }
          const openAsk = (indicator, anchor) => {
            if (!indicator || indicator.kind !== 'ask') return
            if (closeTimer.current) {
              clearTimeout(closeTimer.current)
              closeTimer.current = null
            }
            setOpen(false)
            if (askOpenTimer.current) clearTimeout(askOpenTimer.current)
            if (askCardRef.current) closeAskCard()
            hoverAsk.current = true
            // A short intent delay: passing over a pill must not flash a card.
            askOpenTimer.current = setTimeout(() => {
              askOpenTimer.current = null
              showAskCard(indicator, anchor)
            }, 120)
          }
          const leaveAsk = () => {
            if (askOpenTimer.current) {
              clearTimeout(askOpenTimer.current)
              askOpenTimer.current = null
            }
            scheduleAskClose()
          }
          // The menu is rendered into <body> with fixed coordinates: the header clips
          // its overflow, so an in-flow dropdown is cut in half (that is exactly what
          // the first attempt did).
          React.useEffect(() => {
            deckMenuRef.current = null
            if (!open) return undefined
            const anchor = deckRef.current
            if (!anchor) return undefined
            const rect = anchor.getBoundingClientRect()
            const menu = document.createElement('div')
            menu.setAttribute('data-auraf-deck-menu', 'true')
            menu.id = 'auraf-deck-menu'
            // 一个浮层菜单要有名字和角色，读屏才不是"一组匿名按钮"。
            menu.setAttribute('role', 'menu')
            menu.setAttribute('aria-label', '按项目切换最近会话')
            // 窄屏夹紧：只夹左边会把右沿推出 390px 视口；下方空间不够时自己缩高度
            // 并内部滚动，别把最后一行顶到屏幕外。
            const menuTop = Math.round(rect.bottom + 6)
            const menuLeft = Math.max(8, Math.min(Math.round(rect.left), window.innerWidth - Math.min(300, window.innerWidth - 16) - 8))
            menu.style.cssText =
              'position:fixed;left:' + menuLeft + 'px;top:' + menuTop + 'px;' +
              // Exactly six rows fit; a seventh makes the list scroll inside itself.
              'z-index:900;box-sizing:border-box;width:min(300px,calc(100vw - 16px));min-width:min(300px,calc(100vw - 16px));' +
              'max-height:min(330px,calc(100vh - ' + menuTop + 'px - 12px));overflow-y:auto;' +
              'overscroll-behavior:contain;scrollbar-gutter:stable;' +
              'padding:4px;border-radius:10px;' +
              'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);' +
              'box-shadow:0 18px 32px -22px rgba(0,0,0,.7);color:var(--dsw-alias-label-primary)'
            // Two levels, fixed: the workspace is the row, its sessions hang under it.
            // A workspace never carries a session title inline — three running sessions
            // are three parallel rows, not one row plus a remainder.
            // 触屏行高：30/26px 的手指命中区太窄，且二级会话行还带缩进。
            const touchRows = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
            const addRow = (label, state, current, onClick, level) => {
              const row = document.createElement('button')
              row.type = 'button'
              row.setAttribute('role', 'menuitem')
              row.tabIndex = -1
              // The parent must read as the parent. Level 1 is the strong row
              // (12px, 600, primary); the sessions hang under it with a guide line,
              // lighter type and an indent, so the shape says which is which.
              row.style.cssText =
                'display:flex;gap:8px;align-items:center;box-sizing:border-box;' +
                (level === 0
                  ? 'width:100%;height:' + (touchRows ? '40' : '30') + 'px;margin-top:2px;padding:0 8px;' +
                    'border:none;border-radius:6px;background:transparent;' +
                    'color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:600;'
                  : 'width:calc(100% - 10px);height:' + (touchRows ? '36' : '26') + 'px;margin-left:10px;padding:0 6px 0 14px;' +
                    'border:none;border-left:1px solid var(--dsw-alias-border-l1);border-radius:0 6px 6px 0;' +
                    'background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;') +
                'text-align:left;cursor:pointer'
              const dot = document.createElement('span')
              dot.className = 'auraf-ind'
              dot.dataset.kind = state
              dot.dataset.motion = motionOn ? 'on' : 'off'
              dot.setAttribute('aria-hidden', 'true')
              if (state !== 'ask' && state !== 'running' && state !== 'new') dot.style.visibility = 'hidden'
              const titleWrap = document.createElement('span')
              titleWrap.className = 'auraf-marquee'
              // A running title owns its own colour through the animation; letting the
              // "current session" tint through made the crest interpolate from blue to
              // warm white — which is why it still looked blue.
              titleWrap.style.cssText =
                'flex:1 1 auto;min-width:0' +
                (current && state !== 'running' ? ';color:var(--auraf-state-run, #1e5b78)' : '')
              const text = document.createElement('span')
              text.className = 'auraf-marquee-travel'
              text.dataset.motion = motionOn ? 'on' : 'off'
              // Only the SESSION row pulses: the workspace row is the container, and
              // its state is an aggregate (it says "this project has work", not "this
              // row is working"). Animating both made the whole list look alive.
              if (state === 'running' && level === 1) {
                // Same gesture as the fold's category labels: characters pressed in
                // sequence, warm-white halo at the crest.
                text.classList.add('auraf-run-title')
                const chars = Array.from(String(label))
                chars.forEach((character, index) => {
                  const glyph = document.createElement('i')
                  glyph.textContent = character
                  glyph.style.animationDelay = index * 300 + 'ms'
                  text.appendChild(glyph)
                })
              } else {
                text.textContent = label
              }
              titleWrap.append(text)
              if (level === 1) {
                titleWrap.addEventListener('pointerenter', marqueePointerEnter)
                titleWrap.addEventListener('pointerleave', marqueePointerLeave)
              }
              row.append(dot, titleWrap)
              row.addEventListener('mouseenter', () => {
                row.style.background = 'var(--dsw-alias-bg-layer-2)'
              })
              row.addEventListener('mouseleave', () => {
                row.style.background = 'transparent'
              })
              row.addEventListener('click', onClick)
              menu.appendChild(row)
              return row
            }
            for (const row of allRows) {
              const indicator = row.indicator || { kind: 'idle', label: '' }
              const firstUnread = (row.children || []).find((child) => child.state === 'new')
              // Landing on the unread Session is the point: opening the newest one
              // while the green belongs to an older one is why a project could stay
              // green no matter how often its row was clicked.
              const primary =
                indicator.kind === 'ask' && indicator.sessionId
                  ? indicator.sessionId
                  : (firstUnread && firstUnread.id) || row.latest.id
              const head = addRow(
                projectLabel(row.workspace) +
                  (indicator.kind === 'new' && indicator.unreadCount
                    ? ' · ' + indicator.unreadCount + ' 待查看'
                    : ''),
                indicator.kind,
                row.latest.id === current,
                () => {
                  setOpen(false)
                  // Clicking the project means "I have seen this project": clear every
                  // green it owns, not just the session this row happens to open.
                  clearUnseen(row.workspace.sessionIds || [])
                  flyIntoView(openSession, anchor.getBoundingClientRect(), primary)
                },
                0,
              )
              if (indicator.label) head.title = projectLabel(row.workspace) + ' · ' + indicator.label
              for (const child of row.children || []) {
                const childRow = addRow(
                  child.title,
                  child.state,
                  child.current === true,
                  () => {
                    setOpen(false)
                    clearUnseen([child.id])
                    flyIntoView(openSession, anchor.getBoundingClientRect(), child.id)
                  },
                  1,
                )
                childRow.setAttribute('data-auraf-deck-session', child.id)
                childRow.title =
                  child.title + (child.state === 'running' ? ' · 运行中' : child.state === 'new' ? ' · 待查看' : '')
              }
            }
menu.addEventListener('mouseenter', () => {
              if (closeTimer.current) {
                clearTimeout(closeTimer.current)
                closeTimer.current = null
              }
              setOpen(true)
            })
            menu.addEventListener('mouseleave', () => {
              if (closeTimer.current) clearTimeout(closeTimer.current)
              closeTimer.current = setTimeout(() => setOpen(false), 220)
            })
            const menuItems = () => Array.from(menu.querySelectorAll('[role="menuitem"]'))
            const setRoving = (items, index) => {
              deckMenuFocusRef.current = index
              items.forEach((item, itemIndex) => { item.tabIndex = itemIndex === index ? 0 : -1 })
            }
            const itemList = menuItems()
            itemList.forEach((item, index) => {
              item.addEventListener('focus', () => setRoving(itemList, index))
            })
            menu.addEventListener('keydown', (event) => {
              const items = menuItems()
              const index = items.indexOf(document.activeElement)
              if (index < 0) return
              let next = -1
              if (event.key === 'ArrowDown') next = (index + 1) % items.length
              else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
              else if (event.key === 'Home') next = 0
              else if (event.key === 'End') next = items.length - 1
              if (next < 0) return
              event.preventDefault()
              event.stopPropagation()
              setRoving(items, next)
              items[next].focus()
            })
            // 触屏没有 mouseleave：点在菜单外的地方必须收起，否则菜单会一直停在屏幕上。
            const onOutsidePointerDown = (event) => {
              const target = event.target
              if (!(target instanceof Node)) return
              if (menu.contains(target)) return
              if (deckRef.current && deckRef.current.contains(target)) return
              setOpen(false)
            }
            document.addEventListener('pointerdown', onOutsidePointerDown, true)
            // 键盘也要能收起：这组菜单只认"指针离开"和"点外部"，用键盘走到这里的人
            // 之前只能靠移动鼠标才能关闭它。Esc 是这类浮层的通行约定。
            const onMenuKeyDown = (event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeAskCard()
                setOpen(false)
                return
              }
              if (event.key === 'Tab' && menu.contains(document.activeElement)) {
                // A menu is not a modal. Tab leaves it and returns the reader to
                // the control that opened it; a second Tab continues from there.
                event.preventDefault()
                event.stopPropagation()
                setOpen(false)
              }
            }
            document.addEventListener('keydown', onMenuKeyDown, true)
            document.body.appendChild(menu)
            deckMenuRef.current = menu
            const wanted = deckMenuFocusAfterRenderRef.current
            if (wanted !== null) {
              deckMenuFocusAfterRenderRef.current = null
              const index = wanted === 'first' ? 0 : wanted === 'last' ? itemList.length - 1 : Math.max(0, Math.min(wanted, itemList.length - 1))
              if (itemList[index]) {
                setRoving(itemList, index)
                itemList[index].focus()
              }
            }
            return () => {
              document.removeEventListener('pointerdown', onOutsidePointerDown, true)
              document.removeEventListener('keydown', onMenuKeyDown, true)
              if (closeTimer.current) clearTimeout(closeTimer.current)
              const activeIndex = itemList.indexOf(document.activeElement)
              if (activeIndex >= 0) {
                if (deckMenuOpenRef.current) deckMenuFocusAfterRenderRef.current = activeIndex
                else {
                  const opener = deckMenuOpenerRef.current
                  if (opener && opener.isConnected) {
                    suppressDeckFocusOpenRef.current = true
                    opener.focus()
                  }
                }
              }
              if (deckMenuRef.current === menu) deckMenuRef.current = null
              if (menu.parentNode) menu.parentNode.removeChild(menu)
            }
          }, [open, signature])
          // Every hook above runs on every render. The empty-deck early return must
          // therefore come after the last hook: returning before it made the deck
          // menu effect conditional, so React threw the moment the deck emptied and
          // removed the header entry.
          if (deck.length === 0) return null
          return h(
            'div',
            {
              className: 'auraf-minis',
              'data-open': open ? 'true' : 'false',
              'aria-label': '按项目切换最近会话',
              // Hover fans the deck: the slabs separate and each shows more of its
              // project name. Driven by state (not :hover) so it can be inspected.
              ref: deckRef,
              // A short grace period: without it, moving the pointer from the pills
              // down to the menu leaves the deck and the menu vanishes before it can
              // be clicked.
              onMouseEnter: () => {
                if (closeTimer.current) {
                  clearTimeout(closeTimer.current)
                  closeTimer.current = null
                }
                // A yellow pill owns the pointer until it is left; do not drop the
                // deck menu over the decision card.
                if (hoverAsk.current) return
                setOpen(true)
              },
              onMouseLeave: () => {
                if (closeTimer.current) clearTimeout(closeTimer.current)
                closeTimer.current = setTimeout(() => setOpen(false), 220)
              },
              onFocus: () => {
                if (suppressDeckFocusOpenRef.current) {
                  suppressDeckFocusOpenRef.current = false
                  return
                }
                if (!hoverAsk.current) setOpen(true)
              },
              onBlur: (event) => {
                const next = event.relatedTarget
                if (next && ((deckRef.current && deckRef.current.contains(next)) ||
                    (deckMenuRef.current && deckMenuRef.current.contains(next)))) return
                setOpen(false)
                closeAskCard()
              },
              style: { position: 'relative' },
            },
          deck.map((row, index) => {
              // A capsule is the only thing visible before opening the deck, and
              // each pill carries its own workspace state.
              const indicator = row.indicator || { kind: 'idle', label: '' }
              const stateText =
                indicator.kind === 'new' && indicator.unreadCount
                  ? indicator.unreadCount + ' 待查看'
                  : indicator.label || ''
              // Longest-running child: the one that has been going the longest is the
              // one the number is worth on. Subagent-only work has no observed start,
              // so it keeps the word instead of a lying 0:00.
              const pillElapsed = (row.running || []).reduce(
                (longest, entry) => Math.max(longest, runningElapsed(entry.id)),
                0,
              )
              // 同一张底：只有这一轮是本次页面看着开跑的，秒表才出场。
              const pillClocked = (row.running || []).some((entry) => runningClocked(entry.id))
              const title =
                projectLabel(row.workspace) + ' · ' + (row.latest.title || titleOf(row.latest.session)) +
                (stateText ? ' · ' + stateText : '')
              const visible = indicator.kind === 'ask' || indicator.kind === 'running' || indicator.kind === 'new'
              return h(
                'button',
                {
                  key: row.workspace.workspaceId,
                  type: 'button',
                  className: 'auraf-mini',
                  'data-current': row.latest.id === current ? 'true' : undefined,
                  'data-state': indicator.kind,
                  style: { zIndex: String(40 - index) },
                  title,
                  'aria-label':
                    projectLabel(row.workspace) + '：' + (row.latest.title || titleOf(row.latest.session)) +
                    (stateText ? '，' + stateText : ''),
                  'aria-haspopup': 'menu',
                  'aria-expanded': open ? 'true' : 'false',
                  'aria-controls': open ? 'auraf-deck-menu' : undefined,
                  onMouseEnter: (event) => {
                    deckMenuOpenerRef.current = event.currentTarget
                    if (indicator.kind === 'ask') openAsk(indicator, event.currentTarget)
                    else {
                      hoverAsk.current = false
                      setOpen(true)
                    }
                  },
                  onMouseLeave: () => {
                    if (indicator.kind === 'ask') leaveAsk()
                  },
                  onFocus: (event) => {
                    if (suppressDeckFocusOpenRef.current) return
                    deckMenuOpenerRef.current = event.currentTarget
                    if (indicator.kind === 'ask') openAsk(indicator, event.currentTarget)
                  },
                  onBlur: (event) => {
                    const next = event.relatedTarget
                    if (next && ((deckRef.current && deckRef.current.contains(next)) ||
                        (deckMenuRef.current && deckMenuRef.current.contains(next)))) return
                    if (indicator.kind === 'ask') leaveAsk()
                  },
                  onKeyDown: (event) => {
                    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                    event.preventDefault()
                    event.stopPropagation()
                    deckMenuOpenerRef.current = event.currentTarget
                    if (indicator.kind === 'ask') {
                      hoverAsk.current = false
                      closeAskCard()
                    }
                    const menu = deckMenuRef.current
                    const items = menu ? Array.from(menu.querySelectorAll('[role="menuitem"]')) : []
                    if (items.length > 0) {
                      const index = event.key === 'ArrowDown' ? 0 : items.length - 1
                      items.forEach((item, itemIndex) => { item.tabIndex = itemIndex === index ? 0 : -1 })
                      deckMenuFocusRef.current = index
                      items[index].focus()
                    } else {
                      deckMenuFocusAfterRenderRef.current = event.key === 'ArrowDown' ? 'first' : 'last'
                      setOpen(true)
                    }
                  },
                  // 触屏没有 hover：点一枚「在等你回答」的胶囊，第一下必须打开决策卡
                  // （否则 iPhone 上那张卡永远不出现、Android 上刚出现就被跳转掐掉），
                  // 再点一次或点卡片里的「去回答 →」才进会话。
                  onClick: (event) => {
                    const node = event.currentTarget
                    const rect = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null
                    if (indicator.kind === 'ask') {
                      if (askCardRef.current) closeAskCard()
                      else openAsk(indicator, event.currentTarget)
                      return
                    }
                    closeAskCard()
                    clearUnseen([row.latest.id])
                    flyIntoView(openSession, rect, row.latest.id)
                  },
                },
                // Status first, then the name: the state is readable without
                // hovering. Idle/stale rows have no dot at all.
                visible
                  ? h('span', {
                      className: 'auraf-ind',
                      'data-kind': indicator.kind,
                      'data-motion': motionOn ? 'on' : 'off',
                      'aria-hidden': 'true',
                      title: indicator.label,
                    })
                  : null,
                // More than one running session in this project: say how many, so the
                // pill does not look identical to the single-running case.
                (row.running || []).length > 1
                  ? h('span', { className: 'auraf-mini-n', 'aria-hidden': 'true' }, '×' + row.running.length)
                  : null,
                // Every slab names its project: three overlapping pills still have room,
                // and a switcher you cannot read is a switcher you do not use.
                h('span', { className: 'auraf-mini-label' }, projectLabel(row.workspace)),
                // The one thing on this header that is genuinely moving gets a number
                // that moves: "运行中" is read once, a clock is felt.
                indicator.kind === 'running' && pillClocked
                  ? h('span', { className: 'auraf-mini-clock', 'aria-hidden': 'true' }, clockText(pillElapsed))
                  : null,
              )
            }),
          )
        }



        ctx.slots.inject('conversation.session.header.actions', () => {
          try {
            return ctx.slots.register(
              { name: 'conversation.session.header.actions', id: 'aurafolio-prev', order: -6 },
              MiniWorkspaceSwitch,
            )
          } catch (err) {
            console.error('[aurafolio] prev-session chip registration failed', err)
            return () => {}
          }
        })

        ctx.slots.inject('sidebar.panellist', () => {
          try {
            return ctx.slots.register(
              { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => '项目栈' },
              StackIcon,
            )
          } catch (err) {
            console.error('[aurafolio] stack panel sidebar entry failed', err)
            return () => {}
          }
        })

        // Probe channel: prove the panel transition from this exact apply scope, and
        // let the phone-first-screen path be exercised by hand when a device needs it.
        try {
          // No argument = open the desk; `null` = back to the Conversation (the aside
          // needs a Session on screen, so this is also how a test returns to it).
          window.__aurafSelectDesk = (panelId) => {
            try {
              ctx.layout.selectPanel(panelId === undefined ? PANEL_ID : panelId)
              return 'ok'
            } catch (error) {
              return String((error && error.message) || error)
            }
          }
          window.__aurafDeskInfo = () => ({
            narrow: Boolean(window.matchMedia && window.matchMedia('(max-width: 720px)').matches),
            width: window.innerWidth,
            hasConversationContent: Boolean(document.querySelector('[data-conversation-content]')),
            hasStackPanel: Boolean(document.querySelector('[data-auraf-panel="stack"]')),
            activePanel: (() => {
              try {
                return ctx.layout.panelInfo && ctx.layout.panelInfo.get ? ctx.layout.panelInfo.get().activePanelId : null
              } catch (_noInfo) {
                return null
              }
            })(),
          })
        } catch (_noWindow) {
          /* non-browser harness */
        }

        // 默认首页：官方首屏在桌面是一间只有输入框的空房间，在手机连入口都收在侧栏。
        // 每次真实页面加载/刷新（新的 window）给「项目栈」一次机会；同一文档内
        // HMR 重跑不再抢，用户先有输入或已选其它主面板时让位。文档级状态由
        // armHomeAuto 持有，清理发生在定时器未触发时会释放本次认领。
        ctx.effect(
          () => armHomeAuto(
            window,
            ctx.layout,
            PANEL_ID,
            undefined,
            ctx.uiSession && ctx.uiSession.adapter ? ctx.uiSession.adapter.current : null,
          ),
          'aurafolio: 每次页面加载自动打开项目栈首页',
        )

        // 侧栏项目色点已下线（用户：太丑）。侧栏回到官方布局：标题直接占满行，
        // “这条属于哪个项目”改由项目栈面板表达，不再用人盯一排小圆点。

        // Phone access is a real entry, not a cosmetic visibility preference.
        // Its former display switch was removed with the generic feature registry.
        try {
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              { name: 'sidebar.panellist', id: REMOTE_PANEL_ID, order: 31, label: () => '手机远程' },
              PhoneIcon,
            ),
          )
        } catch (err) {
          console.error('[aurafolio] phone sidebar entry failed', err)
        }
      },
    }
  },
})
