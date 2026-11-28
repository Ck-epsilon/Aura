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
    const h = React.createElement

    const PANEL_ID = 'aurafolio'
    const REMOTE_PANEL_ID = 'auraf-remote'
    // Host file reads, captured when the optional Remote namespace activates.
    let filesRemote = null
    let openSessionById = null
    // True between a finished turn (flash) and the acknowledgement (clear). Focus only
    // settles the blink; it must not paint an attention dot when nothing happened.
    let attentionPending = false
    const SIDECAR = '.aurafolio'
    // One separator for every OS: Windows and macOS both accept '/', so building
    // sidecar paths with it keeps this file identical on both platforms.
    function joinPath(base, ...parts) {
      const root = String(base || '').replace(/[\\/]+$/, '')
      const tail = parts.map((part) => String(part || '').replace(/^[\\/]+/, '')).join('/')
      return root + '/' + tail
    }
    const MAX_LAYERS = 6
    const FLIP_THROTTLE_MS = 140
    const TITLE_BLINK_MS = 900
    const BRIDGE_TIMEOUT_MS = 4000
    const SIDECAR_READ_RETRIES = 10
    const SIDECAR_RETRY_MS = 300
    const COMMAND_HISTORY_LIMIT = 40
    const COMMAND_TRIM_CHARS = 90
    const SHORT_ID_CHARS = 6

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
    const RAIL_BUILD = 262

    // The feature registry the settings page renders. The rail owns the list
    // because it is the package that behaves differently per switch; labels and
    // hints are plain Chinese strings in the settings page's voice.
    const FEATURE_DEFS = [
      { id: 'remotePanel', label: '手机远程', hint: '显示手机访问入口（Cloudflare 隧道 / IPv6 直连）；关闭后不展示该面板', default: true },
      { id: 'bunny', label: '会话小兔', hint: '会话区右下角半藏的小白兔，随运行 / 待处理状态变化；关闭后完全移除，不留空位。系统开启「减少动态效果」时保持静态', default: true },
      { id: 'organizer', label: '文件整理', hint: '扫描工作区根目录文件，移入分类子目录；只移动、可撤销；默认关闭', default: false },
    ]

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
      borderRadius: '16px',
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
    }

    const cardBase = {
      boxSizing: 'border-box',
      // A modern sheet: a lit top edge, a hairline outline, one solid bottom edge
      // for thickness and a soft ambient shadow — no fibre texture, no kraft tint.
      // Edge and light are tokens too: a white top highlight on a dark sheet is
      // what made dark mode look like light cards glued onto a black panel.
      borderTop: '1px solid var(--auraf-paper-hi, rgba(255,255,255,0.3))',
      borderLeft: '1px solid var(--auraf-paper-lo, rgba(0,0,0,0.1))',
      borderRight: '1px solid var(--auraf-paper-lo, rgba(0,0,0,0.1))',
      borderBottom: '2px solid var(--auraf-paper-lo, rgba(0,0,0,0.2))',
      background: PAPER.sheet,
      backgroundImage:
        'linear-gradient(178deg, var(--auraf-paper-face, rgba(255,255,255,0.5)) 0%, transparent 55%, var(--auraf-paper-face-lo, rgba(0,0,0,0.05)) 100%)',
      borderRadius: '12px',
      padding: '20px 12px 9px',
      color: PAPER.ink,
      fontSize: '12px',
      lineHeight: '17px',
      textAlign: 'left',
      cursor: 'pointer',
      boxShadow: [
        '0 1px 0 rgba(255,255,255,0.55) inset',
        '0 2px 0 -1px var(--auraf-paper-shadow, rgba(28,26,22,0.16))',
        '0 14px 22px -18px var(--auraf-paper-shadow, rgba(28,26,22,0.22))',
      ].join(', '),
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
    // persisted records; subtracting strings yields NaN and silently disables the
    // sort (the drawer then opens on whatever order the store returned).
    function updatedAtMs(session) {
      const value = session && session.updatedAt
      if (typeof value === 'number') return Number.isFinite(value) ? value : 0
      if (typeof value === 'string') {
        const parsed = Date.parse(value)
        return Number.isFinite(parsed) ? parsed : 0
      }
      return 0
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

    function shortTitle(session, fallbackId) {
      const title = titleOf(session)
      if (title.length > 34) return title.slice(0, 33) + '…'
      if (title !== '未命名会话' && title !== '新会话') return title
      // keep the id available on hover for untitled sessions
      return title
    }

    function fmtTime(value, formatRelative) {
      if (typeof value !== 'number' || !isFinite(value)) return ''
      if (typeof formatRelative === 'function') return formatRelative(value)
      return ''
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
      enqueue(op, timeoutMs) {
        return new Promise((resolve, reject) => {
          const id = 'b' + (bridge.seq += 1)
          bridge.pending.set(id, { resolve, reject, at: Date.now() })
          bridge.queue.push({ id, ...op })
          setTimeout(() => {
            if (bridge.pending.has(id)) {
              bridge.pending.delete(id)
              reject(new Error('bridge timeout'))
            }
          }, timeoutMs || BRIDGE_TIMEOUT_MS)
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

    /** Read one sidecar file (relative to the workspace) through the shell bridge. */
    async function sidecarRead(workspacePath, relativePath) {
      if (!workspacePath) return null
      const target = joinPath(workspacePath, relativePath)
      try {
        const result = await bridge.enqueue({ op: 'read', path: target })
        return typeof result === 'string' ? result : null
      } catch (_readFailed) {
        return null
      }
    }

    /** Write one file through the shell bridge (the page has no fs of its own). */
    async function sidecarWrite(absolutePath, text) {
      if (typeof absolutePath !== 'string' || absolutePath === '') return false
      try {
        await bridge.enqueue({ op: 'write', path: absolutePath, data: String(text) })
        return true
      } catch (_writeFailed) {
        return false
      }
    }

    /**
     * Read one file inside a workspace through the Host Remote namespace.
     * The dossier, the ledger and the state file are ordinary files in
     * `<workspace>/.aurafolio/` — the client only ever reads them here.
     */
    async function readWorkspaceText(workspace, relativePath, sessionId) {
      if (!filesRemote || !workspace || !workspace.path) return null
      try {
        const scope = {
          sessionId: sessionId || (workspace.sessionIds && workspace.sessionIds[0]) || '',
          workspaceRoot: workspace.path,
        }
        if (!scope.sessionId) return null
        const page = await filesRemote.read(scope, relativePath, { offset: 0, limit: 400 }, new AbortController().signal)
        return page && typeof page.text === 'string' ? page.text : null
      } catch (_readFailed) {
        return null
      }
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

    /** Always-mounted watcher for running → stopped transitions (shell.overlay). */
    function AttentionWatcher(props) {
      const useSessions = props && props.useSessions
      const byId = typeof useSessions === 'function' ? useSessions((state) => state && state.byId) : null
      const runningRef = React.useRef(new Set())
      React.useEffect(() => {
        if (!byId || typeof byId !== 'object') return
        const now = new Set()
        for (const session of Object.values(byId)) {
          if (session && session.running === true) now.add(String(session.sessionId || session.id || ''))
        }
        const finished = []
        for (const id of runningRef.current) if (!now.has(id)) finished.push(id)
        runningRef.current = now
        if (finished.length > 0) notifyAttention('flash', finished.length)
      }, [byId])
      React.useEffect(() => {
        window.addEventListener('focus', settleAttention)
        return () => window.removeEventListener('focus', settleAttention)
      }, [])
      return null
    }

    // ── P24: the conversation bunny ───────────────────────────────────────────
    // A small white rabbit half-hidden behind the conversation's bottom edge,
    // only its head, ears and two paws showing. It is a portal rather than a slot
    // child: every seat inside the conversation area is a replacement surface, and
    // the frame-wide `shell.overlay` is the one additive layer that exists. The
    // host is a fixed box in <body>, anchored to the composer's own scroll
    // container, so it can never land on the input, the send button or the
    // scrollbar (the layout guard below refuses to render when the free corner is
    // too narrow). It reads the *current* session from the same `retainedBy.mainView`
    // fact the app's own document title uses, and its state from the standard
    // session-status map: running/pending/unread, nothing else.
    const BUNNY_HOST_ID = 'auraf-bunny-host'
    const BUNNY_STYLE_ID = 'auraf-bunny-style'
    const BUNNY_ATTR = 'data-bunny'
    const BUNNY_FULL_WIDTH = 64
    const BUNNY_SMALL_WIDTH = 52
    const BUNNY_RIGHT_INSET = 22
    const BUNNY_BOTTOM_INSET = 0
    // Height/width of the visible sliver: the SVG is taller, so the body below the
    // edge is genuinely clipped (that is the "half hidden" illusion, not a mask).
    const BUNNY_VISIBLE_RATIO = 76 / 64
    const BUNNY_BLINK_MIN_MS = 4000
    const BUNNY_BLINK_MAX_MS = 6000
    const BUNNY_BLINK_MS = 150
    const BUNNY_TICK_MS = 800

    /**
     * Where the bunny would sit, pure so a probe can exercise the narrow-window
     * branch without resizing the app. The composer card is centred; the free
     * corner right of it is the only safe place. Shrink once, then disappear —
     * never below legibility.
     */
    function bunnyLayoutFor(scrollerRect, cardRect) {
      const right = scrollerRect ? Number(scrollerRect.right) : NaN
      const top = scrollerRect ? Number(scrollerRect.top) : NaN
      const height = scrollerRect ? Number(scrollerRect.height) : NaN
      if (!Number.isFinite(right) || !Number.isFinite(top) || !Number.isFinite(height)) {
        return { hidden: true, reason: 'no-anchor', gap: 0 }
      }
      if (window.innerWidth < 560 || window.innerHeight < 420 || height < 260) {
        return { hidden: true, reason: 'narrow-window', gap: 0 }
      }
      // Peek out of the conversation's right edge: the host's right side sits on the
      // edge and the SVG is wider than the host, so the rabbit's body is clipped by
      // the edge instead of floating in the middle of the messages.
      const width = 62
      const visibleHeight = 74
      const anchor = Math.round(top + Math.max(80, height - 76))
      return {
        hidden: false,
        left: Math.round(right - 50),
        top: anchor,
        width,
        visibleHeight,
        gap: Math.round(right - (cardRect ? Number(cardRect.right) : right)),
      }
    }

    function bunnyReducedMotion() {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches
      } catch (_noMotionQuery) {
        return false
      }
    }

    /**
     * Theme from the rendered surface, not from a preference: the app's theme
     * presenter writes `color-scheme` and the resolved background, so the same
     * evidence the rest of the shell follows decides here too. Preference order is
     * explicit scheme, then background luminance, then the media query.
     */
    function bunnyThemeNow() {
      try {
        const scheme = String(window.getComputedStyle(document.documentElement).colorScheme || '')
        if (scheme === 'dark') return 'dark'
        if (scheme === 'light') return 'light'
      } catch (_noScheme) {
        /* fall through to the measured background */
      }
      try {
        const match = String(window.getComputedStyle(document.body).backgroundColor).match(/rgba?\(([^)]+)\)/)
        if (match) {
          const parts = match[1].split(',').map(Number)
          const luminance = (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255
          return luminance < 0.5 ? 'dark' : 'light'
        }
      } catch (_noBg) {
        /* fall through to the media query */
      }
      try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      } catch (_noSchemeQuery) {
        return 'light'
      }
    }

    function bunnyInput() {
      return document.querySelector('[contenteditable="true"]') || document.querySelector('textarea')
    }

    /** The message viewport: same scrollable-ancestor rule the type layer uses. */
    function bunnyScrollAncestor(input) {
      let node = input
      for (let depth = 0; depth < 12 && node; depth += 1) {
        node = node.parentElement
        if (!node || node === document.body) break
        const style = window.getComputedStyle(node)
        const scrollable = /(auto|scroll)/.test(style.overflowY) || node.scrollHeight > node.clientHeight + 80
        if (scrollable && node.clientHeight > 240) return node
      }
      return null
    }

    /**
     * The composer card, found by material (rounded + opaque) rather than by a
     * hashed class name. Its right edge is the boundary the bunny must stay right
     * of: everything the user may click — input, send button, toolbar — is inside.
     */
    function bunnyCardAncestor(input) {
      let node = input
      for (let depth = 0; depth < 8 && node; depth += 1) {
        node = node.parentElement
        if (!node || node === document.body) break
        const style = window.getComputedStyle(node)
        const radius = parseFloat(style.borderTopLeftRadius || '0')
        const match = String(style.backgroundColor).match(/rgba?\(([^)]+)\)/)
        const parts = match ? match[1].split(',') : []
        // rgb() has no alpha component; only an explicit rgba() may be translucent.
        const alpha = parts.length > 3 ? parseFloat(parts[3]) : match ? 1 : 0
        if (radius >= 8 && alpha > 0.05 && node.getBoundingClientRect().height >= 40) return node
      }
      return null
    }

    function bunnyOverlaps(a, b) {
      if (!a || !b) return false
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
    }

    // The rabbit itself: a plush, round-headed white bunny with one upright ear and
    // one floppy ear, big eyes low on the face, blush and two paws gripping the
    // edge. Every colour is a custom property, so light/dark is a data-attribute
    // change and the two palettes stay tuned together.
    const BUNNY_SVG = [
      '<img class="auraf-bunny-photo" src="data:image/png;base64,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" alt="" draggable="false">',
    ].join('')

    const BUNNY_CSS = [
      '.auraf-bunny-host{',
      '--fur:#fffaf3;--fur-lo:#f8eee2;--line:#4a4038;--ear:#f8c9d5;--ear-in:#f3b2c6;',
      '--blush:#f68fa9;--blush-op:.62;--eye:#332b25;--eye-hi:#fff;--eye-glow:rgba(255,214,150,0);',
      '--nose:#e8809a;--mouth:#6b5a4e;--paw:#efd1c6;--bean:#eab0bd;--rim:rgba(214,196,178,0);',
      '--spark:#ffcf78;--edge:rgba(66,52,40,.20);',
      // The conversation's composer seat is a z-index 9 sticky surface carrying the
      // bottom fade; a portal in <body> must clear it to be visible at all. 10 sits
      // just above that seat and below the app's menus/overlays. The layout guard
      // keeps the bunny's box outside the composer card, so the input, the send
      // button and the scrollbar are never under it.
      'position:fixed;left:0;top:0;z-index:10;width:var(--auraf-bunny-w,64px);height:var(--auraf-bunny-h,128px);',
      'overflow:hidden;pointer-events:none;opacity:0;',
      'transition:opacity .35s ease,left .22s ease,top .22s ease;',
      '}',
      '.auraf-bunny-host[data-bunny-visible="1"]{opacity:1}',
      '.auraf-bunny-host[data-bunny-theme="dark"]{',
      '--fur:#e9edf7;--fur-lo:#ccd5e8;--line:#151a26;--ear:#f0bfd2;--ear-in:#eaa8c2;',
      '--blush:#f489a6;--blush-op:.7;--eye:#0a0f1c;--eye-hi:#eaf6ff;--eye-glow:rgba(150,206,255,.9);',
      '--ink:#e9eef8;',
      '--nose:#f2a0b6;--mouth:#3c3546;--paw:#ecc9d6;--bean:#f0b3c7;--rim:rgba(198,220,255,.6);',
      '--spark:#d9edff;--edge:rgba(0,0,0,.55);',
      '}',
      '.auraf-bunny-peek{pointer-events:none;transform-origin:50% 100%;',
      'animation:aurafBunnyPeekIn .7s cubic-bezier(.22,.95,.3,1.02) both}',
      '@keyframes aurafBunnyPeekIn{0%{transform:translateX(112%)}70%{transform:translateX(-3%)}100%{transform:translateX(0)}}',
      '.auraf-bunny-svg{display:block;width:76px;height:auto;overflow:visible;transform-origin:50% 100%}',
      '.auraf-bunny-photo{display:block;width:84px;height:84px;object-fit:cover;object-position:52% 42%;',
      '.auraf-bunny-photo{display:block;width:84px;height:84px;object-fit:contain;',
      'animation:none!important;transition:none!important;',
      'filter:drop-shadow(0 3px 8px rgba(0,0,0,.45)) saturate(.98)}',
      '.auraf-bunny-line{fill:none;stroke:var(--ink,#3b332c);stroke-width:3.2;stroke-linecap:round;stroke-linejoin:round}',
      // Dark fur on a dark panel needs a hair of moonlight around the silhouette;
      // without it the paws and arms merge into the background.
      '.auraf-bunny-host[data-bunny-theme="dark"] .auraf-bunny-svg{',
      'filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.55)) drop-shadow(0 0 2px rgba(198,224,255,.22))}',
      '.auraf-bunny-face,.auraf-bunny-ear,.auraf-bunny-arm,.auraf-bunny-paw{fill:url(#aurafBunnyFur);',
      'stroke:var(--line);stroke-width:2.6;stroke-linejoin:round}',
      '.auraf-bunny-torso{fill:var(--fur-lo);stroke:var(--line);stroke-width:2.6;stroke-linejoin:round}',
      '.auraf-bunny-torso-shade{fill:var(--fur-lo);opacity:.55}',
      '.auraf-bunny-ear-in{fill:var(--ear-in);stroke:var(--line);stroke-width:1.8;opacity:.95}',
      '.auraf-bunny-tuft{fill:none;stroke:var(--line);stroke-width:2;stroke-linecap:round;opacity:.85}',
      '.auraf-bunny-rim{fill:none;stroke:var(--rim);stroke-width:3.4;stroke-linecap:round}',
      '.auraf-bunny-eye{fill:var(--eye)}',
      '.auraf-bunny-eye-hi{fill:var(--eye-hi)}',
      '.auraf-bunny-eye-glint{fill:var(--eye-hi);opacity:.72}',
      '.auraf-bunny-eyes{transform-box:fill-box;transform-origin:50% 50%;transition:transform .09s ease}',
      '.auraf-bunny-blush{fill:url(#aurafBunnyCheek);opacity:var(--blush-op)}',
      '.auraf-bunny-nose{fill:var(--nose)}',
      '.auraf-bunny-mouth{fill:none;stroke:var(--mouth);stroke-width:1.9;stroke-linecap:round}',
      '.auraf-bunny-dot{fill:var(--line);opacity:.28}',
      '.auraf-bunny-bean{fill:var(--bean);opacity:.85}',
      '.auraf-bunny-spark{fill:var(--spark);opacity:0;transform-box:fill-box;transform-origin:50% 50%}',
      '.auraf-bunny-edge{position:absolute;top:0;right:0;bottom:0;width:9px;pointer-events:none;',
      'background:linear-gradient(to left,var(--edge),transparent)}',
      '.auraf-bunny-head{transform-origin:60px 104px;transform:rotate(-5deg);',
      'transition:transform .6s cubic-bezier(.3,.7,.3,1)}',
      '.auraf-bunny-ear-l{transform-origin:46px 50px}',
      '.auraf-bunny-ear-r{transform-origin:78px 50px}',
      '.auraf-bunny-host[data-bunny-state="idle"] .auraf-bunny-svg{animation:aurafBunnyBreathe 4s ease-in-out infinite}',
      '.auraf-bunny-host[data-bunny-state="idle"] .auraf-bunny-ear-l{animation:aurafBunnySwayL 3.6s ease-in-out infinite}',
      '.auraf-bunny-host[data-bunny-state="idle"] .auraf-bunny-ear-r{animation:aurafBunnySwayR 4.2s ease-in-out infinite}',
      '@keyframes aurafBunnyBreathe{0%,100%{transform:scale(.985)}50%{transform:scale(1.018)}}',
      '@keyframes aurafBunnySwayL{0%,100%{transform:rotate(-1.6deg)}50%{transform:rotate(1.4deg)}}',
      '@keyframes aurafBunnySwayR{0%,100%{transform:rotate(1.4deg)}50%{transform:rotate(-1.4deg)}}',
      '.auraf-bunny-host[data-bunny-state="running"] .auraf-bunny-svg{animation:aurafBunnyBreathe 2.4s ease-in-out infinite}',
      '.auraf-bunny-host[data-bunny-state="running"] .auraf-bunny-head{animation:aurafBunnyBob 1.05s ease-in-out infinite}',
      '.auraf-bunny-host[data-bunny-state="running"] .auraf-bunny-ear-l{transform:rotate(-3deg);',
      'animation:aurafBunnyShiverL .62s ease-in-out infinite}',
      '.auraf-bunny-host[data-bunny-state="running"] .auraf-bunny-ear-r{transform:rotate(-2deg);',
      'animation:aurafBunnyShiverR .74s ease-in-out infinite}',
      '.auraf-bunny-host[data-bunny-state="running"] .auraf-bunny-eyes{filter:drop-shadow(0 0 2.6px var(--eye-glow))}',
      '.auraf-bunny-host[data-bunny-state="running"] .auraf-bunny-spark{opacity:1;',
      'animation:aurafBunnyTwinkle 1.7s ease-in-out infinite}',
      '@keyframes aurafBunnyBob{0%,100%{transform:rotate(-4deg) translateY(0)}50%{transform:rotate(-2.4deg) translateY(2.4px)}}',
      '@keyframes aurafBunnyShiverL{0%,100%{transform:rotate(-2deg)}50%{transform:rotate(-4.8deg)}}',
      '@keyframes aurafBunnyShiverR{0%,100%{transform:rotate(-1deg)}50%{transform:rotate(-4deg)}}',
      '@keyframes aurafBunnyTwinkle{0%,100%{opacity:.15;transform:scale(.7)}50%{opacity:1;transform:scale(1.15)}}',
      '.auraf-bunny-host[data-bunny-state="attention"] .auraf-bunny-head{transform:rotate(6deg)}',
      '.auraf-bunny-host[data-bunny-state="attention"] .auraf-bunny-ear-l{transform:rotate(-6deg)}',
      '.auraf-bunny-host[data-bunny-state="attention"] .auraf-bunny-ear-r{transform:rotate(7deg)}',
      '.auraf-bunny-host[data-bunny-state="attention"] .auraf-bunny-blush{opacity:.95}',
      '.auraf-bunny-host[data-blink="1"] .auraf-bunny-eyes{transform:scaleY(.06)}',
      '@media (prefers-reduced-motion: reduce){',
      '.auraf-bunny-host .auraf-bunny-svg,.auraf-bunny-host .auraf-bunny-head,',
      '.auraf-bunny-host .auraf-bunny-ear-l,.auraf-bunny-host .auraf-bunny-ear-r,',
      '.auraf-bunny-host .auraf-bunny-eyes,.auraf-bunny-host .auraf-bunny-spark{',
      'animation:none!important;transition:none!important}',
      '.auraf-bunny-host .auraf-bunny-peek{animation:none!important}',
      '.auraf-bunny-host[data-bunny-hover="1"] .auraf-bunny-peek{transform:none!important}',
      '}',
    ].join('')

    /** Latest probeable facts; the component keeps them current, the hook reads them. */
    const bunnyRuntime = {
      enabled: false,
      reason: 'init',
      state: 'idle',
      theme: 'light',
      current: '',
      running: false,
      subagents: 0,
      pending: false,
      unread: false,
      visible: false,
      reducedMotion: false,
      layout: null,
    }

    /**
     * The bunny. Registered into `shell.overlay`, but rendered through a body
     * portal because the conversation panel's content tree is not an insertion
     * point. Hooked into the standard session sources:
     *   useSessions        → the session the main view retains + subagent catalogs
     *   useSessionStatus   → running / pendingInteraction / completionUnread
     *   usePanelInfo       → only while the conversation panel is the selected one
     */
    function BunnyCompanion(props) {
      const prefs = props && props.prefs
      const useSessions = props && props.useSessions
      const useSessionStatus = props && props.useSessionStatus
      const usePanelInfo = props && props.usePanelInfo
      const [prefSnap, setPrefSnap] = React.useState(() =>
        prefs && typeof prefs.get === 'function' ? prefs.get() : {},
      )
      React.useEffect(() => {
        if (!prefs || typeof prefs.subscribe !== 'function') return undefined
        return prefs.subscribe(setPrefSnap)
      }, [prefs])
      const byId =
        typeof useSessions === 'function' ? useSessions((state) => (state && state.byId) || null) : null
      const projections =
        typeof useSessions === 'function'
          ? useSessions((state) => (state && state.projectionsBySession) || null)
          : null
      const statusMap =
        typeof useSessionStatus === 'function' ? useSessionStatus((snapshot) => snapshot || null) : null
      const activePanelId =
        typeof usePanelInfo === 'function' ? usePanelInfo((info) => (info ? info.activePanelId : null)) : null
      // The current session is the one retained by the main view — the same fact
      // the app's own document title follows, so this cannot pick a background one.
      const currentId = React.useMemo(() => {
        const sessions = byId && typeof byId === 'object' ? byId : {}
        for (const value of Object.values(sessions)) {
          if (!value || !value.retainedBy) continue
          if (Number(value.retainedBy.mainView) > 0) return String(value.sessionId || value.id || '')
        }
        return ''
      }, [byId])
      const summary = currentId && byId ? byId[currentId] : null
      const status =
        currentId && statusMap && typeof statusMap.get === 'function' ? statusMap.get(currentId) : null
      const subagents = currentId ? runningSubagentCount(projections, byId, statusMap, currentId) : 0
      const pending = !!(status && status.pendingInteraction)
      const unread = !!(status && status.completionUnread === true)
      const running =
        !!(summary && summary.running === true) || !!(status && status.running === true) || subagents > 0
      // Ask/waiting beats work in progress; a finished result still counts as an
      // attention state, but never overrides an active turn.
      const state = pending ? 'attention' : running ? 'running' : unread ? 'attention' : 'idle'
      const [theme, setTheme] = React.useState(() => bunnyThemeNow())
      React.useEffect(() => {
        const sync = () => setTheme(bunnyThemeNow())
        let observer = null
        try {
          observer = new MutationObserver(sync)
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
        } catch (_noObserver) {
          /* no observer: the tick below still follows the theme */
        }
        let media = null
        try {
          media = window.matchMedia('(prefers-color-scheme: dark)')
          if (media && typeof media.addEventListener === 'function') media.addEventListener('change', sync)
        } catch (_noMedia) {
          /* no media query support: measured theme still works */
        }
        const timer = setInterval(sync, 1200)
        return () => {
          try {
            if (observer) observer.disconnect()
          } catch (_observerGone) {}
          try {
            if (media && typeof media.removeEventListener === 'function') media.removeEventListener('change', sync)
          } catch (_mediaGone) {}
          clearInterval(timer)
        }
      }, [])
      // Panel and session gates: the bunny belongs to the conversation, not to a
      // global panel, and to an open session, not to the hero screen.
      const onConversation = activePanelId === null || activePanelId === undefined
      const enabled = prefSnap.bunny !== false && onConversation && currentId !== ''
      const reason =
        prefSnap.bunny === false
          ? 'prefs-off'
          : !onConversation
            ? 'panel-open'
            : currentId === ''
              ? 'no-session'
              : 'on'
      const hostRef = React.useRef(null)

      React.useEffect(() => {
        bunnyRuntime.enabled = enabled
        bunnyRuntime.reason = reason
        bunnyRuntime.state = state
        bunnyRuntime.theme = theme
        bunnyRuntime.current = currentId
        bunnyRuntime.running = running
        bunnyRuntime.subagents = subagents
        bunnyRuntime.pending = pending
        bunnyRuntime.unread = unread
        bunnyRuntime.reducedMotion = bunnyReducedMotion()
        const node = hostRef.current
        if (node) {
          node.setAttribute('data-bunny-state', state)
          node.setAttribute('data-bunny-theme', theme)
        }
      }, [enabled, reason, state, theme, currentId, running, subagents, pending, unread])

      React.useEffect(() => {
        if (!enabled) return undefined
        let host = document.getElementById(BUNNY_HOST_ID)
        if (!host) {
          host = document.createElement('div')
          host.id = BUNNY_HOST_ID
          host.className = 'auraf-bunny-host'
          host.setAttribute(BUNNY_ATTR, '1')
          host.setAttribute('aria-hidden', 'true')
          host.setAttribute('data-bunny-visible', '0')
          host.innerHTML =
            '<div class="auraf-bunny-peek">' + BUNNY_SVG + '</div>' +
            '<div class="auraf-bunny-edge" aria-hidden="true"></div>'
          document.body.appendChild(host)
        }
        hostRef.current = host
        // Creation happens before the state effect in this run, so seed the two
        // attributes from the render that enabled the bunny (later changes are
        // written by the effect above).
        host.setAttribute('data-bunny-state', state)
        host.setAttribute('data-bunny-theme', theme)
        let style = document.getElementById(BUNNY_STYLE_ID)
        if (!style) {
          style = document.createElement('style')
          style.id = BUNNY_STYLE_ID
          style.textContent = BUNNY_CSS
          document.head.appendChild(style)
        }
        const peek = host.querySelector('.auraf-bunny-peek')
        const reduced = bunnyReducedMotion()
        let blinkOff = null
        let blinkTimer = null
        let alive = true
        const blink = () => {
          if (!alive || !hostRef.current) return
          hostRef.current.setAttribute('data-blink', '1')
          if (blinkOff) clearTimeout(blinkOff)
          blinkOff = setTimeout(() => {
            if (alive && hostRef.current) hostRef.current.removeAttribute('data-blink')
          }, BUNNY_BLINK_MS)
        }
        const scheduleBlink = () => {
          if (!alive) return
          const wait = BUNNY_BLINK_MIN_MS + Math.random() * (BUNNY_BLINK_MAX_MS - BUNNY_BLINK_MIN_MS)
          blinkTimer = setTimeout(() => {
            if (!alive) return
            const node = hostRef.current
            if (node && node.getAttribute('data-bunny-state') !== 'running') blink()
            scheduleBlink()
          }, wait)
        }
        if (!reduced) scheduleBlink()
        const onEnter = () => {
          if (!alive || !hostRef.current) return
          hostRef.current.setAttribute('data-bunny-hover', '1')
          if (!reduced) blink()
        }
        const onLeave = () => {
          if (!alive || !hostRef.current) return
          hostRef.current.setAttribute('data-bunny-hover', '0')
        }
        if (peek) {
          peek.addEventListener('mouseenter', onEnter)
          peek.addEventListener('mouseleave', onLeave)
        }
        const reposition = () => {
          const node = hostRef.current
          if (!node) return
          const nextTheme = bunnyThemeNow()
          if (node.getAttribute('data-bunny-theme') !== nextTheme) {
            node.setAttribute('data-bunny-theme', nextTheme)
            bunnyRuntime.theme = nextTheme
          }
          const input = bunnyInput()
          const scroller = input ? bunnyScrollAncestor(input) : null
          const card = input ? bunnyCardAncestor(input) : null
          if (!input || !scroller || !card || document.hidden) {
            node.setAttribute('data-bunny-visible', '0')
            bunnyRuntime.visible = false
            bunnyRuntime.layout = null
            return
          }
          const layout = bunnyLayoutFor(scroller.getBoundingClientRect(), card.getBoundingClientRect())
          bunnyRuntime.layout = layout
          if (layout.hidden) {
            node.setAttribute('data-bunny-visible', '0')
            bunnyRuntime.visible = false
            return
          }
          node.style.left = layout.left + 'px'
          node.style.top = layout.top + 'px'
          node.style.setProperty('--auraf-bunny-w', layout.width + 'px')
          node.style.setProperty('--auraf-bunny-h', layout.visibleHeight + 'px')
          const bunnyRect = {
            left: layout.left,
            right: layout.left + layout.width,
            top: layout.top,
            bottom: layout.top + layout.visibleHeight,
          }
          // Belt and braces: the anchor maths already keeps the bunny right of the
          // card, but a future layout change must not silently cover the input.
          if (bunnyOverlaps(bunnyRect, input.getBoundingClientRect())) {
            node.setAttribute('data-bunny-visible', '0')
            bunnyRuntime.visible = false
            return
          }
          node.setAttribute('data-bunny-visible', '1')
          bunnyRuntime.visible = true
        }
        reposition()
        window.addEventListener('resize', reposition)
        const tick = setInterval(reposition, BUNNY_TICK_MS)
        return () => {
          alive = false
          if (blinkOff) clearTimeout(blinkOff)
          if (blinkTimer) clearTimeout(blinkTimer)
          if (peek) {
            peek.removeEventListener('mouseenter', onEnter)
            peek.removeEventListener('mouseleave', onLeave)
          }
          window.removeEventListener('resize', reposition)
          clearInterval(tick)
          if (host && host.parentNode) host.parentNode.removeChild(host)
          const styleNode = document.getElementById(BUNNY_STYLE_ID)
          if (styleNode && styleNode.parentNode) styleNode.parentNode.removeChild(styleNode)
          hostRef.current = null
          bunnyRuntime.visible = false
          bunnyRuntime.layout = null
        }
      }, [enabled])

      return null
    }

    /** When a workspace was last looked at; stored locally, never sent anywhere. */
    function seenAtOf(workspaceId) {
      try {
        return Number(window.localStorage.getItem('auraf.seen.' + workspaceId) || 0)
      } catch (_noStorage) {
        return 0
      }
    }

    function markSeen(workspaceId) {
      try {
        window.localStorage.setItem('auraf.seen.' + workspaceId, String(Date.now()))
      } catch (_noStorage) {}
    }

    /**
     * How fresh a project's newest session is. Shared by the stack panel chip and
     * the header capsule so both read the same seen baseline.
     */
    function freshnessStatus(latest, seen, now) {
      if (latest === 0) return { kind: 'idle', label: '' }
      // "New" needs a baseline. Without one every project would claim it on first run,
      // which is noise, not a signal.
      if (seen > 0 && latest > seen + 60 * 1000) return { kind: 'new', label: '有新会话' }
      const days = Math.floor((now - latest) / 86400000)
      if (days >= 7) return { kind: 'stale', label: '静默 ' + days + ' 天' }
      return { kind: 'idle', label: '' }
    }

    /**
     * L0 state — one line per project, answering "does this need me?" instead of
     * "what changed most recently". Derived only from the session list plus a local
     * seen timestamp: no extra Host call, no state file required.
     */
    function workspaceStatus(sessions, workspaceId) {
      const list = Array.isArray(sessions) ? sessions : []
      // A session whose own turn is idle but whose subagents are still working is
      // running from the user's point of view: the work is happening in this
      // project right now. `runningSubagents` is attached to the summary by the
      // stack panel from the Session projection catalogue (the same signal the
      // sidebar's 子智能体运行中 spinner reads; see runningSubagentCount below).
      const subagentsRunning = list.some((session) => session && Number(session.runningSubagents) > 0)
      if (subagentsRunning || list.some((session) => session && session.running === true)) {
        return { kind: 'running', label: '运行中' }
      }
      let latest = 0
      for (const session of list) latest = Math.max(latest, updatedAtMs(session))
      return freshnessStatus(latest, seenAtOf(workspaceId), Date.now())
    }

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
     * browser: the workspace, the session summaries, the Session UI status map,
     * and a `{workspaceId: seenAt}` map. `now` is injectable for the stale boundary.
     */
    function indicatorFor(workspace, sessionsById, statusMap, seenMap, now) {
      const ids = workspace && Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
      const byId = sessionsById || {}
      const at = Number.isFinite(now) ? now : Date.now()
      let ask = null
      let running = false
      let latest = 0
      for (const sessionId of ids) {
        const session = byId[sessionId]
        const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(sessionId) : undefined
        const pending = status && status.pendingInteraction
        if (ask === null && pending && ASK_KINDS[pending.kind] === true) {
          ask = { sessionId, interaction: pending }
        }
        if ((session && session.running === true) || (status && status.running === true)) running = true
        if (session) latest = Math.max(latest, updatedAtMs(session))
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
      const seen = Number(seenMap && workspace && seenMap[workspace.workspaceId]) || 0
      const fresh = freshnessStatus(latest, seen, at)
      // The pill's green state means "there is a result you have not looked at",
      // not necessarily a brand-new session: say what the dot means.
      if (fresh.kind === 'new') return { kind: 'new', label: '待查看' }
      return fresh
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

    try {
      // Assertion hooks: the indicator is a pure function, so the launcher can
      // exercise it on a fixture and read the three states back as data.
      window.__aurafIndicatorFor = indicatorFor
      window.__aurafAskOf = askDataOf
      window.__aurafWorkspaceStatus = workspaceStatus
      window.__aurafRunningSubagentCount = runningSubagentCount
    } catch (_noWindow) {
      /* non-browser harness */
    }

    // ── Dossier writes ─────────────────────────────────────────────────────────
    // Edits take effect locally at once and wait in a queue; the shell bridge drains
    // the queue into `<workspace>/.aurafolio/dossier.md` as soon as it is live.
    const OVERRIDE_PREFIX = 'auraf.dossier.'
    const QUEUE_KEY = 'auraf.writes'

    function dossierOverride(workspaceId) {
      try {
        const value = window.localStorage.getItem(OVERRIDE_PREFIX + workspaceId)
        return typeof value === 'string' && value !== '' ? value : null
      } catch (_noStorage) {
        return null
      }
    }

    function queueWrite(path, text, scope) {
      try {
        const raw = window.localStorage.getItem(QUEUE_KEY)
        const list = raw === null ? [] : JSON.parse(raw)
        const next = Array.isArray(list) ? list.filter((item) => item && item.path !== path) : []
        next.push({
          path,
          text,
          at: Date.now(),
          workspaceRoot: (scope && scope.workspaceRoot) || '',
          sessionId: (scope && scope.sessionId) || '',
        })
        window.localStorage.setItem(QUEUE_KEY, JSON.stringify(next))
        return next.length
      } catch (_noStorage) {
        return 0
      }
    }

    function queuedWrites() {
      try {
        const raw = window.localStorage.getItem(QUEUE_KEY)
        const list = raw === null ? [] : JSON.parse(raw)
        return Array.isArray(list) ? list : []
      } catch (_noStorage) {
        return []
      }
    }

    /** Flush counters survive a reload: a number that resets every page load is a lie. */
    function flushStats() {
      try {
        const raw = window.localStorage.getItem('auraf.flush')
        const parsed = raw === null ? null : JSON.parse(raw)
        return parsed && typeof parsed.attempts === 'number'
          ? parsed
          : { attempts: 0, written: 0, at: 0 }
      } catch (_noStorage) {
        return { attempts: 0, written: 0, at: 0 }
      }
    }

    function saveFlushStats(stats) {
      try {
        window.localStorage.setItem('auraf.flush', JSON.stringify(stats))
      } catch (_noStorage) {}
    }

    async function flushWrites() {
      const list = queuedWrites()
      const stats = flushStats()
      stats.attempts += 1
      if (list.length === 0) return 0
      const kept = []
      let written = 0
      for (const item of list) {
        // The shell bridge is the writer that actually works: Host Remote
        // `workspaceFiles.write` never settles from a plugin context.
        const ok = await sidecarWrite(item.path, item.text)
        if (ok) written += 1
        else kept.push(item)
      }
      try {
        window.localStorage.setItem(QUEUE_KEY, JSON.stringify(kept))
      } catch (_noStorage) {}
      stats.written += written
      stats.at = Date.now()
      saveFlushStats(stats)
      return written
    }

    /** Save a dossier edit: local first, disk when the shell can write. */
    function saveDossier(workspace, text) {
      try {
        window.localStorage.setItem(OVERRIDE_PREFIX + workspace.workspaceId, text)
      } catch (_noStorage) {}
      const base = String(workspace.path || '').replace(/[\\/]+$/, '')
      const scope = {
        workspaceRoot: base,
        sessionId: (workspace.sessionIds && workspace.sessionIds[0]) || '',
      }
      // Keep the previous version before it is replaced, so the save is undoable.
      backupSidecarFile(workspace, 'dossier.md').catch(() => {})
      queueWrite(joinPath(base, '.aurafolio/dossier.md'), text, scope)
      // Keep the derived index beside the dossier: it is what a session reads first,
      // so it must be rebuilt on every save rather than drifting.
      // assets.md is the answer to "why did the new session write another script?":
      // a place that says which scripts already exist, before anyone writes a new one.
      sidecarRead(workspace.path, SIDECAR + '/assets.md').then((existingAssets) => {
        if (typeof existingAssets === 'string' && existingAssets.trim() !== '') return
        const assets =
          '# 项目资产\n\n' +
          '新建脚本/工具之前先看这里：能复用的不要再写一份。\n\n' +
          '| 资产 | 路径 | 用途 |\n' +
          '|---|---|---|\n' +
          '| 打包 | scripts/package.ps1 | 同步 packages 到 dist，输出版本号 |\n' +
          '| 热重载 | scripts/reload-aurafolio.ps1 | 让页面加载新构建 |\n' +
          '| 延迟重启 | scripts/restart-aurafolio-now.ps1 | 主进程改动后，经计划任务延迟重启 |\n' +
          '| 切换/重启 | scripts/switch-to-aurafolio.ps1 -Restart | 停宿主并重新拉起应用 |\n' +
          '| 副档验收 | scripts/verify-sidecar.ps1 | 检查 sidecar、文件桥与往返测试 |\n' +
          '| 桥往返测试 | scripts/test-bridge.cjs | 写→读→stat→拒绝未知 op |\n' +
          '| DAG 校验 | scripts/dag-check.cjs | Kahn 拓扑排序判断无环 |\n' +
          '（脚本在 AuraFolio 仓库的 scripts/ 下，路径相对仓库根。）\n'
        sidecarWrite(joinPath(base, '.aurafolio/assets.md'), assets).catch(() => {})
      })
      const index = dossierIndex(text)
      const indexText =
        '# 索引\n\n' +
        '档案：dossier.md · ' + index.lines + ' 行 · ' + index.bytes + ' 字节\n' +
        '更新：' + new Date().toISOString() + '\n\n' +
        (index.sections.length > 0
          ? index.sections.map((section) => '- ' + section.title + ' · ' + section.lines + ' 行').join('\n')
          : '- （没有小节）')
      sidecarWrite(joinPath(base, '.aurafolio/index.md'), indexText).catch(() => {})
      // journal.md holds the detail the dossier deliberately leaves out. Create it with
      // a header on first save; the agent appends, never rewrites.
      sidecarRead(workspace.path, SIDECAR + '/journal.md').then((existing) => {
        if (typeof existing === 'string' && existing.trim() !== '') return
        sidecarWrite(
          joinPath(base, '.aurafolio/journal.md'),
          '# 项目日志\n\n每次实质性进展追加两行（做了什么 / 为什么）。只追加，不改旧行。\n\n',
        ).catch(() => {})
      })
      return queuedWrites().length
    }

    /**
     * Self-check: one panel that answers "is the project's memory actually there?"
     * Every value states where it came from, and unreadable stays unreadable —
     * a guess would be worse than a blank.
     */
    async function openSidecarCheck(workspace, sessions) {
      const readOne = (file) => sidecarRead(workspace.path, SIDECAR + '/' + file)
      const withTimeout = Promise.race([
        Promise.all([readOne('dossier.md'), readOne('state.json'), readOne('ledger.jsonl')]),
        new Promise((resolve) => setTimeout(() => resolve([null, null, null]), 2500)),
      ])
      const [fileDossier, stateText, ledgerText] = await withTimeout
      const override = dossierOverride(workspace.workspaceId)
      let stateSummary = '不可读'
      if (typeof stateText === 'string' && stateText.trim() !== '') {
        try {
          const parsed = JSON.parse(stateText)
          const graph = parsed && parsed.graph ? parsed.graph : {}
          stateSummary =
            (parsed.status || '未知') +
            ' · ' +
            (Array.isArray(graph.nodes) ? graph.nodes.length : 0) +
            ' 节点 / ' +
            (Array.isArray(graph.edges) ? graph.edges.length : 0) +
            ' 边'
        } catch (_badJson) {
          stateSummary = '存在但不是合法 JSON'
        }
      }
      const ledgerLines =
        typeof ledgerText === 'string' && ledgerText.trim() !== ''
          ? ledgerText.split(/\r?\n/).filter((line) => line.trim() !== '').length
          : 0
      const journalText = await readOne('journal.md')
      const journalLines =
        typeof journalText === 'string' && journalText.trim() !== ''
          ? journalText.split(/\r?\n/).filter((line) => line.trim() !== '').length
          : 0
      const queue = queuedWrites().filter((item) => String(item.path || '').indexOf(String(workspace.path || '')) >= 0)
      const flush = flushStats()
      const rows = [
        [
          '档案 dossier.md',
          override !== null
            ? '本地覆盖 · ' + override.length + ' 字' + (override.length > 8192 ? '（偏大，考虑拆分）' : '')
            : typeof fileDossier === 'string'
              ? '文件 · ' + fileDossier.length + ' 字' + (fileDossier.length > 8192 ? '（偏大，考虑拆分）' : '')
              : '不可读（等文件桥）',
        ],
        ['状态 state.json', stateSummary],
        ['回执 ledger.jsonl', ledgerLines > 0 ? ledgerLines + ' 条' : '不可读或为空'],
        ['日志 journal.md', journalLines > 0 ? journalLines + ' 行' : '还没有（保存一次档案会建模板）'],
        ['写盘队列', queue.length > 0 ? queue.length + ' 条待写盘' : '空'],
        ['上次写盘', flush.attempts > 0 ? '尝试 ' + flush.attempts + ' 次 / 成功 ' + flush.written + ' 次' + (flush.at > 0 ? ' · ' + Math.max(1, Math.round((Date.now() - flush.at) / 60000)) + ' 分钟前' : '') : '未尝试'],
        ['会话数', String(Array.isArray(sessions) ? sessions.length : 0)],
      ]
      try {
        const overlay = document.createElement('div')
        overlay.setAttribute('data-auraf-panel-overlay', 'check')
        overlay.style.cssText =
          'position:fixed;inset:0;z-index:950;background:rgba(0,0,0,.42);display:grid;place-items:center'
        const panel = document.createElement('div')
        panel.style.cssText =
          'width:min(640px,calc(100vw - 96px));border-radius:14px;border:1px solid var(--dsw-alias-border-l1);' +
          'background:var(--dsw-alias-bg-layer-1);box-shadow:0 40px 80px -40px rgba(0,0,0,.75);overflow:hidden'
        const head = document.createElement('div')
        head.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;' +
          'border-bottom:1px solid var(--dsw-alias-border-l1)'
        const title = document.createElement('div')
        title.textContent = projectLabel(workspace) + ' · 副档自检'
        title.style.cssText = 'font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)'
        const close = document.createElement('button')
        close.type = 'button'
        close.textContent = '关闭'
        close.style.cssText = 'border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer'
        head.append(title, close)
        const body = document.createElement('div')
        body.style.cssText = 'padding:10px 18px 16px;display:flex;flex-direction:column'
        for (const [label, value] of rows) {
          const row = document.createElement('div')
          row.style.cssText =
            'display:flex;justify-content:space-between;gap:16px;padding:8px 0;' +
            'border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px'
          const left = document.createElement('span')
          left.textContent = label
          left.style.cssText = 'color:var(--dsw-alias-label-secondary)'
          const right = document.createElement('span')
          right.textContent = value
          right.style.cssText = 'color:var(--dsw-alias-label-primary);text-align:right'
          row.append(left, right)
          body.append(row)
        }
        panel.append(head, body)
        overlay.append(panel)
        overlay.addEventListener('click', (event) => {
          if (event.target === overlay) overlay.remove()
        })
        close.addEventListener('click', () => overlay.remove())
        document.body.append(overlay)
      } catch (_checkFailed) {
        console.error('[aurafolio] sidecar check failed', _checkFailed)
      }
    }

    /** A dossier editor: textarea, save, and an honest line about where it went. */
    function openDossierEditor(workspace, currentText, onSaved) {
      try {
        const overlay = document.createElement('div')
        overlay.setAttribute('data-auraf-panel-overlay', 'editor')
        overlay.style.cssText =
          'position:fixed;inset:0;z-index:960;background:rgba(0,0,0,.42);display:grid;place-items:center'
        const panel = document.createElement('div')
        panel.style.cssText =
          'width:min(760px,calc(100vw - 96px));height:min(560px,80vh);display:flex;flex-direction:column;' +
          'border-radius:14px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);' +
          'box-shadow:0 40px 80px -40px rgba(0,0,0,.75)'
        const head = document.createElement('div')
        head.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;' +
          'border-bottom:1px solid var(--dsw-alias-border-l1)'
        const title = document.createElement('div')
        title.textContent = projectLabel(workspace) + ' · 编辑档案'
        title.style.cssText = 'font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)'
        const actions = document.createElement('div')
        actions.style.cssText = 'display:flex;gap:8px;align-items:center'
        const note = document.createElement('span')
        note.style.cssText = 'font-size:11px;color:var(--dsw-alias-label-secondary)'
        const save = document.createElement('button')
        save.type = 'button'
        save.textContent = '保存'
        save.style.cssText =
          'border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);' +
          'color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:4px 12px;cursor:pointer'
        const close = document.createElement('button')
        close.type = 'button'
        close.textContent = '关闭'
        close.style.cssText = 'border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer'
        actions.append(note, save, close)
        head.append(title, actions)
        const area = document.createElement('textarea')
        area.value = currentText
        area.spellcheck = false
        area.style.cssText =
          'flex:1;margin:14px 18px 18px;padding:14px;border-radius:10px;resize:none;' +
          'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);' +
          'color:var(--dsw-alias-label-primary);font:12px/1.7 "Sarasa Term SC", ui-monospace, Consolas, monospace'
        // Size discipline is part of the design, so the editor says it out loud.
        const sizeNote = () => {
          const bytes = area.value.length
          if (bytes > 16 * 1024) return '档案 ' + Math.round(bytes / 1024) + ' KB：太长了，拆到 journal 或分子节'
          if (bytes > 8 * 1024) return '档案 ' + Math.round(bytes / 1024) + ' KB：接近上限，考虑精简'
          return ''
        }
        const sizeBadge = document.createElement('span')
        sizeBadge.style.cssText = 'font-size:11px;color:var(--dsw-alias-label-secondary)'
        sizeBadge.textContent = sizeNote()
        area.addEventListener('input', () => {
          sizeBadge.textContent = sizeNote()
        })
        actions.insertBefore(sizeBadge, note)
        save.addEventListener('click', () => {
          const count = saveDossier(workspace, area.value)
          note.textContent = '已存本地（' + count + ' 待写盘）'
          if (typeof onSaved === 'function') onSaved(area.value)
          // Try the Host write path for real; only claim "written" when it settles.
          Promise.race([
            flushWrites(),
            new Promise((resolve) => setTimeout(() => resolve(0), 1200)),
          ]).then((written) => {
            note.textContent = written > 0 ? '已写入 dossier.md' : '已存本地（' + queuedWrites().length + ' 待写盘）'
          })
        })
        close.addEventListener('click', () => overlay.remove())
        overlay.addEventListener('click', (event) => {
          if (event.target === overlay) overlay.remove()
        })
        panel.append(head, area)
        overlay.append(panel)
        document.body.append(overlay)
      } catch (editorError) {
        console.error('[aurafolio] dossier editor failed', editorError)
      }
    }

    /**
     * Append one receipt line to `<workspace>/.aurafolio/ledger.jsonl`.
     * Append-only by contract: the file is read, one line is added, the whole text is
     * written back through the shell bridge — no other structure is touched.
     */
    async function appendLedger(workspace, entry) {
      const base = String(workspace.path || '').replace(/[\\/]+$/, '')
      if (base === '') return false
      const target = joinPath(base, '.aurafolio/ledger.jsonl')
      const existing = (await sidecarRead(workspace.path, SIDECAR + '/ledger.jsonl')) || ''
      const line = JSON.stringify(entry)
      const next = existing === '' ? line + '\n' : existing.replace(/\s*$/, '\n') + line + '\n'
      return sidecarWrite(target, next)
    }

    /**
     * Save a copy of a sidecar file before it is overwritten, and keep an index so the
     * UI can offer "undo" without listing the directory (the bridge has no list op).
     */
    async function backupSidecarFile(workspace, fileName) {
      const base = String(workspace.path || '').replace(/[\\/]+$/, '')
      if (base === '') return null
      const previous = await sidecarRead(workspace.path, SIDECAR + '/' + fileName)
      if (typeof previous !== 'string' || previous === '') return null
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const name = fileName + '-' + stamp + '.bak'
      const written = await sidecarWrite(joinPath(base, '.aurafolio/backups', name), previous)
      if (!written) return null
      const indexText = await sidecarRead(workspace.path, SIDECAR + '/backups/index.json')
      let index = []
      try {
        index = indexText ? JSON.parse(indexText) : []
      } catch (_badIndex) {
        index = []
      }
      if (!Array.isArray(index)) index = []
      index.unshift({ file: fileName, backup: name, at: new Date().toISOString() })
      await sidecarWrite(joinPath(base, '.aurafolio/backups/index.json'), JSON.stringify(index.slice(0, 20), null, 2))
      return name
    }

    // ── Silent memory protocol: AGENTS.md ─────────────────────────────────────
    // The project's protocol belongs at the workspace root, where DSH loads it as
    // workspace instructions. It is the only memory file outside `.aurafolio/`,
    // and it is written once per project — never into a composer or a session.
    const PROTOCOL_FILE = 'AGENTS.md'
    const PROTOCOL_MARK = '<!-- aurafolio:memory -->'
    const PROTOCOL_END = '<!-- /aurafolio:memory -->'
    const PROTOCOL_SECTION = [
      PROTOCOL_MARK,
      '## 项目记忆（AuraFolio）',
      '',
      '- 开工：读 `.aurafolio/dossier.md` 的摘要（约定 / 决策 / 未决），再读 `.aurafolio/journal.md` 最后一条。',
      '- 收尾：把两行（做了什么 / 为什么）追加到 `.aurafolio/journal.md`；不改写旧行。',
      '- 导入的历史结论见 `dossier.md` 的 `## 历史（导入）`。',
      PROTOCOL_END,
    ].join('\n')
    const protocolAttempted = new Set()
    const protocolRunning = new Set()

    function newProtocolDocument() {
      return '# AGENTS.md — 项目记忆\n\n' + PROTOCOL_SECTION + '\n'
    }

    /**
     * Ensure `<root>/AGENTS.md` carries the memory protocol.
     *
     * Idempotent by the start marker: a file that already has it is left byte for
     * byte alone. An existing file without the marker is backed up to
     * `.aurafolio/backups/` before the section is appended. Projects without a
     * `.aurafolio/` dossier are skipped — no sidecar, no protocol.
     */
    async function ensureMemoryProtocol(workspace) {
      const base = String((workspace && workspace.path) || '').replace(/[\\/]+$/, '')
      if (base === '') return { ok: false, reason: 'no-path' }
      if (protocolRunning.has(base)) return { ok: false, reason: 'busy' }
      protocolRunning.add(base)
      try {
        const dossierStat = await bridge
          .enqueue({ op: 'stat', path: joinPath(base, SIDECAR + '/dossier.md') })
          .catch(() => null)
        if (!dossierStat || !dossierStat.exists) return { ok: false, reason: 'no-sidecar' }
        const current = await sidecarRead(workspace.path, PROTOCOL_FILE)
        if (typeof current === 'string' && current.indexOf(PROTOCOL_MARK) >= 0) {
          return { ok: true, changed: false, mode: 'present' }
        }
        if (typeof current === 'string' && current.trim() !== '') {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const backupName = 'AGENTS-' + stamp + '.md'
          const backup = await sidecarWrite(joinPath(base, SIDECAR + '/backups/' + backupName), current)
          if (!backup) return { ok: false, reason: 'backup-failed' }
          const next = current.replace(/\s*$/, '') + '\n\n' + PROTOCOL_SECTION + '\n'
          const written = await sidecarWrite(joinPath(base, PROTOCOL_FILE), next)
          return { ok: written, changed: written, mode: 'append', backup: backupName }
        }
        const written = await sidecarWrite(joinPath(base, PROTOCOL_FILE), newProtocolDocument())
        return { ok: written, changed: written, mode: 'create' }
      } catch (error) {
        return { ok: false, reason: String((error && error.message) || error) }
      } finally {
        protocolRunning.delete(base)
      }
    }

    /** One automatic attempt per workspace per page; the panel can retry explicitly. */
    function ensureMemoryProtocolOnce(workspace) {
      const base = String((workspace && workspace.path) || '').replace(/[\\/]+$/, '')
      if (base === '') return null
      if (protocolAttempted.has(base)) return null
      protocolAttempted.add(base)
      return ensureMemoryProtocol(workspace)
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

    /** The undo panel: newest backups first, one explicit restore per row. */
    async function openUndoPanel(workspace) {
      const base = String(workspace.path || '').replace(/[\\/]+$/, '')
      if (base === '') return
      const indexText = await sidecarRead(workspace.path, SIDECAR + '/backups/index.json')
      let index = []
      try {
        index = indexText ? JSON.parse(indexText) : []
      } catch (_badIndex) {
        index = []
      }
      const rows = Array.isArray(index) ? index : []
      if (rows.length === 0) {
        openDossierPanel(
          projectLabel(workspace) + ' · 撤销',
          '还没有备份。\n\n每次在面板里保存档案或切换任务状态之前，旧内容会被复制到\n  ' + joinPath(base, '.aurafolio/backups') + '/',
          '撤销只覆盖由本面板写入的文件；agent 用工具改的文件不在其中。',
        )
        return
      }
      try {
        const overlay = document.createElement('div')
        overlay.setAttribute('data-auraf-panel-overlay', 'undo')
        overlay.style.cssText =
          'position:fixed;inset:0;z-index:960;background:rgba(0,0,0,.42);display:grid;place-items:center'
        const panel = document.createElement('div')
        panel.style.cssText =
          'width:min(680px,calc(100vw - 96px));max-height:76vh;display:flex;flex-direction:column;' +
          'border-radius:14px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);' +
          'box-shadow:0 40px 80px -40px rgba(0,0,0,.75)'
        const head = document.createElement('div')
        head.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;padding:14px 18px;' +
          'border-bottom:1px solid var(--dsw-alias-border-l1)'
        const title = document.createElement('div')
        title.textContent = projectLabel(workspace) + ' · 撤销（' + rows.length + ' 个备份）'
        title.style.cssText = 'font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)'
        const close = document.createElement('button')
        close.type = 'button'
        close.textContent = '关闭'
        close.style.cssText = 'border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer'
        head.append(title, close)
        const body = document.createElement('div')
        body.style.cssText = 'overflow:auto;padding:10px 18px 16px'
        for (const entry of rows) {
          const row = document.createElement('div')
          row.style.cssText =
            'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 0;' +
            'border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px'
          const label = document.createElement('span')
          const when = String(entry.at || '').replace('T', ' ').slice(0, 19)
          label.textContent = entry.file + ' · ' + when
          label.style.cssText = 'color:var(--dsw-alias-label-secondary)'
          const restore = document.createElement('button')
          restore.type = 'button'
          restore.textContent = '恢复'
          restore.style.cssText =
            'border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;' +
            'color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:3px 10px;cursor:pointer'
          restore.addEventListener('click', () => {
            restore.textContent = '恢复中…'
            const backupPath = joinPath(base, '.aurafolio/backups', entry.backup)
            sidecarRead(workspace.path, SIDECAR + '/backups/' + entry.backup).then((text) => {
              if (typeof text !== 'string') {
                restore.textContent = '备份不可读'
                return
              }
              const target = joinPath(base, '.aurafolio', entry.file)
              sidecarWrite(target, text).then((ok) => {
                restore.textContent = ok ? '已恢复' : '写入失败'
                if (ok && entry.file === 'dossier.md') {
                  try {
                    window.localStorage.setItem(OVERRIDE_PREFIX + workspace.workspaceId, text)
                  } catch (_noStorage) {}
                }
                void backupPath
              })
            })
          })
          row.append(label, restore)
          body.append(row)
        }
        panel.append(head, body)
        overlay.append(panel)
        overlay.addEventListener('click', (event) => {
          if (event.target === overlay) overlay.remove()
        })
        close.addEventListener('click', () => overlay.remove())
        document.body.append(overlay)
      } catch (_undoFailed) {
        console.error('[aurafolio] undo panel failed', _undoFailed)
      }
    }

    /** A plain modal, built in the body: the header clips its overflow, so everything
     *  that needs to be read lives in a fixed overlay instead of a dropdown. */
    function openDossierPanel(title, bodyText, note, actions) {
      try {
        const overlay = document.createElement('div')
        overlay.setAttribute('data-auraf-panel-overlay', 'true')
        overlay.style.cssText =
          'position:fixed;inset:0;z-index:950;background:rgba(0,0,0,.42);display:grid;place-items:center'
        const panel = document.createElement('div')
        panel.style.cssText =
          'width:min(720px,calc(100vw - 96px));max-height:78vh;display:flex;flex-direction:column;' +
          'border-radius:14px;border:1px solid var(--dsw-alias-border-l1);' +
          'background:var(--dsw-alias-bg-layer-1);box-shadow:0 40px 80px -40px rgba(0,0,0,.75)'
        const head = document.createElement('div')
        head.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;gap:12px;' +
          'padding:14px 18px;border-bottom:1px solid var(--dsw-alias-border-l1)'
        const heading = document.createElement('div')
        heading.textContent = title
        heading.style.cssText = 'font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)'
        const close = document.createElement('button')
        close.type = 'button'
        close.textContent = '关闭'
        close.style.cssText =
          'border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;' +
          'font-size:12px;cursor:pointer'
        const headRight = document.createElement('div')
        headRight.style.cssText = 'display:flex;align-items:center;gap:10px'
        for (const action of Array.isArray(actions) ? actions : []) {
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = action.label
          button.style.cssText =
            'border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;' +
            'color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:3px 10px;cursor:pointer'
          button.addEventListener('click', () => {
            try {
              action.run(button, overlay)
            } catch (_actionFailed) {}
          })
          headRight.append(button)
        }
        headRight.append(close)
        head.append(heading, headRight)
        const body = document.createElement('pre')
        body.textContent = bodyText
        body.style.cssText =
          'margin:0;padding:16px 18px;overflow:auto;white-space:pre-wrap;word-break:break-word;' +
          'font:12px/1.7 "Sarasa Term SC", ui-monospace, Consolas, monospace;color:var(--dsw-alias-label-primary)'
        panel.append(head, body)
        if (note) {
          const foot = document.createElement('div')
          foot.textContent = note
          foot.style.cssText =
            'padding:10px 18px;border-top:1px solid var(--dsw-alias-border-l1);' +
            'font-size:11px;color:var(--dsw-alias-label-secondary)'
          panel.append(foot)
        }
        overlay.append(panel)
        overlay.addEventListener('click', (event) => {
          if (event.target === overlay) overlay.remove()
        })
        close.addEventListener('click', () => overlay.remove())
        document.body.append(overlay)
        return overlay
      } catch (_overlayFailed) {
        return null
      }
    }

    /** Task nodes from `.aurafolio/state.json`, once the shell bridge can read it. */
    function sidecarGraphNodes(workspace) {
      try {
        if (!workspace || !workspace.workspaceId) return []
        const cache = window.__aurafStateCache || {}
        const entry = cache[workspace.workspaceId]
        if (!entry || !entry.graph || !Array.isArray(entry.graph.nodes)) return []
        return entry.graph.nodes
      } catch (_noCache) {
        return []
      }
    }

    /**
     * Merge the two halves of the project graph:
     *   sessions (derived from the session list, always available)
     *   tasks   (from `.aurafolio/state.json` `graph.nodes`, when the shell bridge is live)
     * A cycle must never blank the view: any edge that closes one is dropped, and the
     * result stays a DAG by construction.
     */
    function mergeGraph(sessionNodes, taskNodes) {
      const nodes = []
      const seen = new Set()
      const push = (node) => {
        if (!node || typeof node.id !== 'string' || node.id === '' || seen.has(node.id)) return
        seen.add(node.id)
        nodes.push(node)
      }
      for (const node of Array.isArray(sessionNodes) ? sessionNodes : []) {
        push({ id: 'session:' + node.id, kind: 'session', title: node.label, parent: node.parent ? 'session:' + node.parent : '', depth: node.depth, running: node.running })
      }
      for (const node of Array.isArray(taskNodes) ? taskNodes : []) {
        if (!node || typeof node.id !== 'string' || node.id === '') continue
        push({
          id: 'task:' + node.id,
          kind: 'task',
          title: String(node.title || node.id),
          parent: typeof node.parent === 'string' && node.parent !== '' ? 'task:' + node.parent : 'session:__project__',
          status: String(node.status || ''),
        })
      }
      const edges = []
      const children = new Map()
      for (const node of nodes) {
        if (node.parent === '') continue
        if (!seen.has(node.parent)) continue
        if (!children.has(node.parent)) children.set(node.parent, [])
        children.get(node.parent).push(node.id)
      }
      // Depth-first from every root; anything already on the current path is a cycle.
      const onPath = new Set()
      const walked = new Set()
      const walk = (id) => {
        if (walked.has(id)) return
        walked.add(id)
        onPath.add(id)
        for (const child of children.get(id) || []) {
          if (onPath.has(child)) continue
          edges.push({ from: id, to: child })
          walk(child)
        }
        onPath.delete(id)
      }
      for (const node of nodes) {
        const hasParent = node.parent !== '' && seen.has(node.parent)
        if (!hasParent) walk(node.id)
      }
      for (const node of nodes) walk(node.id)
      return { nodes, edges }
    }

    /**
     * Session lineage as a DAG: a node is a session, an edge is "forked from".
     * This is the read-only view the architecture asked for — and its data already
     * exists in the session list (`parentId`), so it needs no Host call.
     */
    function lineageOf(sessions) {
      const list = Array.isArray(sessions) ? sessions : []
      const byId = new Map()
      for (const session of list) {
        const id = sessionIdOf(session)
        if (id) byId.set(id, session)
      }
      const depth = new Map()
      const depthOf = (id, guard) => {
        if (depth.has(id)) return depth.get(id)
        if (guard.has(id) || guard.size > 64) return 0
        guard.add(id)
        const session = byId.get(id)
        const parent = session && session.parentId ? String(session.parentId) : ''
        const value = parent && byId.has(parent) ? depthOf(parent, guard) + 1 : 0
        depth.set(id, value)
        return value
      }
      const nodes = []
      for (const [id, session] of byId) {
        nodes.push({
          id,
          label: shortTitle(session),
          parent: session.parentId && byId.has(String(session.parentId)) ? String(session.parentId) : '',
          depth: depthOf(id, new Set()),
          running: session.running === true,
          blank: session.blank === true,
        })
      }
      nodes.sort((a, b) => (a.depth - b.depth) || a.label.localeCompare(b.label))
      return nodes
    }

    /** Render that DAG into a fixed overlay; read-only, no drag, no editing. */
    function openLineagePanel(workspace, sessions) {
      // This graph exists to answer two questions a session list cannot:
      // "what can I do next" and "what is blocked, and by what".
      // So it draws the TASK graph from state.json. Sessions appear only as fork
      // branches (a real parent/child relation), never as a second copy of the list.
      // Read on demand: the panel must work even if this project's state.json has not
      // been cached yet (first open after a reload, or a project never visited).
      const cachedState = (window.__aurafStateCache || {})[workspace.workspaceId]
      if (!cachedState) {
        sidecarRead(workspace.path, SIDECAR + '/state.json').then((text) => {
          const store = (window.__aurafStateCache = window.__aurafStateCache || {})
          if (typeof text === 'string' && text.trim() !== '') {
            try {
              store[workspace.workspaceId] = JSON.parse(text)
            } catch (_badState) {
              store[workspace.workspaceId] = { graph: { nodes: [], edges: [] } }
            }
          } else {
            store[workspace.workspaceId] = { graph: { nodes: [], edges: [] } }
          }
          openLineagePanel(workspace, sessions)
        })
        return
      }
      const rawTasks = sidecarGraphNodes(workspace)
      const forks = lineageOf(sessions).filter((node) => node.parent !== '')
      if (rawTasks.length === 0 && forks.length === 0) {
        openDossierPanel(
          projectLabel(workspace) + ' · 工作图',
          [
            '这个项目还没有任务图。',
            '',
            '任务来自项目副档：',
            '  ' + joinPath(workspace.path, '.aurafolio/state.json') + ' 的 graph.nodes',
            '',
            '有任务之后，这里会显示依赖关系、「就绪 / 等待」，以及下一步该做什么。',
          ].join('\n'),
          '只显示任务与 fork 分支；普通会话不在这里重复列出。',
        )
        return
      }
      const root = { id: 'root', title: projectLabel(workspace), kind: 'project', parent: '', status: 'done' }
      const nodes = [root]
      const taskIds = new Set()
      for (const task of rawTasks) {
        if (!task || typeof task.id !== 'string' || task.id === '') continue
        taskIds.add(task.id)
        nodes.push({
          id: 'task:' + task.id,
          title: String(task.title || task.id),
          kind: 'task',
          parent: typeof task.parent === 'string' && taskIds.has(task.parent) ? 'task:' + task.parent : 'root',
          status: String(task.status || 'pending'),
        })
      }
      for (const fork of forks) {
        nodes.push({
          id: 'session:' + fork.id,
          title: fork.label,
          kind: 'session',
          parent: 'root',
          sessionId: fork.id,
          running: fork.running === true,
          status: 'session',
        })
      }
      const byId = new Map(nodes.map((node) => [node.id, node]))
      for (const node of nodes) {
        if (node.parent !== '' && !byId.has(node.parent)) node.parent = 'root'
      }
      const depthCache = new Map()
      const depthOf = (id, guard) => {
        if (depthCache.has(id)) return depthCache.get(id)
        const node = byId.get(id)
        if (!node || node.parent === '' || guard.has(id)) {
          depthCache.set(id, 0)
          return 0
        }
        guard.add(id)
        const value = depthOf(node.parent, guard) + 1
        depthCache.set(id, value)
        return value
      }
      for (const node of nodes) node.depth = depthOf(node.id, new Set())
      const parentsOf = (node) => nodes.filter((other) => other.id === node.parent)
      for (const node of nodes) {
        if (node.kind !== 'task') continue
        node.ready =
          node.status === 'pending' &&
          parentsOf(node).every((parent) => parent.kind !== 'task' || parent.status === 'done')
      }
      const counts = { done: 0, running: 0, ready: 0, pending: 0 }
      for (const node of nodes) {
        if (node.kind !== 'task') continue
        if (node.status === 'done') counts.done += 1
        else if (node.status === 'running') counts.running += 1
        else if (node.ready === true) counts.ready += 1
        else counts.pending += 1
      }
      const nextTask =
        nodes.find((node) => node.kind === 'task' && node.status === 'running') ||
        nodes.find((node) => node.kind === 'task' && node.ready === true) ||
        null
      const columns = new Map()
      for (const node of nodes) {
        if (!columns.has(node.depth)) columns.set(node.depth, [])
        columns.get(node.depth).push(node)
      }
      // Top-down layers: a dependency chain reads as a column of steps, which is
      // what it is. Siblings spread horizontally inside their layer.
      const NODE_W = 176
      const NODE_H = 28
      const GAP_X = 16
      const LAYER_H = 46
      const PAD = 18
      const widest = Math.max(...Array.from(columns.values(), (list) => list.length))
      const width = Math.max(widest * (NODE_W + GAP_X) - GAP_X + PAD * 2, 260)
      const height = Math.max((Math.max(...columns.keys()) + 1) * LAYER_H - LAYER_H + NODE_H + PAD * 2, 110)
      const position = new Map()
      for (const [depth, list] of columns) {
        const layerWidth = list.length * (NODE_W + GAP_X) - GAP_X
        const startX = PAD + (width - PAD * 2 - layerWidth) / 2
        list.forEach((node, index) => {
          position.set(node.id, { x: startX + index * (NODE_W + GAP_X), y: PAD + depth * LAYER_H })
        })
      }
      const colorOf = (node) => {
        if (node.kind === 'project') return 'var(--dsw-alias-label-primary)'
        if (node.kind === 'session') return node.running === true ? '#e0703c' : 'var(--dsw-alias-border-l2)'
        if (node.status === 'done') return '#5fa77c'
        if (node.status === 'running') return '#e0703c'
        if (node.ready === true) return '#6f9df0'
        return 'var(--dsw-alias-border-l2)'
      }
      const svgNs = 'http://www.w3.org/2000/svg'
      try {
        const overlay = document.createElement('div')
        overlay.setAttribute('data-auraf-panel-overlay', 'lineage')
        overlay.style.cssText =
          'position:fixed;inset:0;z-index:950;background:rgba(0,0,0,.42);display:grid;place-items:center'
        const panel = document.createElement('div')
        panel.style.cssText =
          'width:min(900px,calc(100vw - 96px));max-height:80vh;display:flex;flex-direction:column;' +
          'border-radius:14px;border:1px solid var(--dsw-alias-border-l1);' +
          'background:var(--dsw-alias-bg-layer-1);box-shadow:0 40px 80px -40px rgba(0,0,0,.75)'
        const head = document.createElement('div')
        head.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;gap:12px;' +
          'padding:14px 18px;border-bottom:1px solid var(--dsw-alias-border-l1)'
        const title = document.createElement('div')
        title.textContent = projectLabel(workspace) + ' · 工作图'
        title.style.cssText = 'font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)'
        const right = document.createElement('div')
        right.style.cssText = 'display:flex;align-items:center;gap:14px'
        const summary = document.createElement('div')
        summary.textContent = '完成 ' + counts.done + ' · 进行 ' + counts.running + ' · 就绪 ' + counts.ready + ' · 等待 ' + counts.pending
        summary.style.cssText = 'font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums'
        const close = document.createElement('button')
        close.type = 'button'
        close.textContent = '关闭'
        close.style.cssText =
          'border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;' +
          'font-size:12px;cursor:pointer'
        right.append(summary, close)
        head.append(title, right)
        const body = document.createElement('div')
        body.style.cssText = 'overflow:auto;padding:14px 18px 18px'
        const svg = document.createElementNS(svgNs, 'svg')
        svg.setAttribute('width', String(width))
        svg.setAttribute('height', String(height))
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
        for (const node of nodes) {
          if (node.parent === '') continue
          const from = position.get(node.parent)
          const to = position.get(node.id)
          if (!from || !to) continue
          const path = document.createElementNS(svgNs, 'path')
          const x1 = from.x + NODE_W / 2
          const y1 = from.y + NODE_H
          const x2 = to.x + NODE_W / 2
          const y2 = to.y
          const midY = (y1 + y2) / 2
          path.setAttribute('d', 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + midY + ', ' + x2 + ' ' + midY + ', ' + x2 + ' ' + y2)
          path.setAttribute('fill', 'none')
          path.setAttribute('stroke', node.status === 'done' ? 'rgba(95,167,124,.45)' : 'var(--dsw-alias-border-l2)')
          path.setAttribute('stroke-width', '1.2')
          path.setAttribute('data-auraf-edge', node.id)
          svg.appendChild(path)
        }
        for (const node of nodes) {
          const at = position.get(node.id)
          const group = document.createElementNS(svgNs, 'g')
          group.setAttribute('data-auraf-node', node.id)
          group.setAttribute('data-kind', node.kind)
          group.setAttribute('data-state', node.kind === 'task' ? (node.ready === true ? 'ready' : node.status) : node.kind)
          if (node.kind === 'session' || node.kind === 'task') group.style.cursor = 'pointer'
          const rect = document.createElementNS(svgNs, 'rect')
          rect.setAttribute('x', String(at.x))
          rect.setAttribute('y', String(at.y))
          rect.setAttribute('width', String(NODE_W))
          rect.setAttribute('height', String(NODE_H))
          rect.setAttribute('rx', '9')
          rect.setAttribute('fill', node.kind === 'project' ? 'var(--dsw-alias-bg-layer-2)' : 'transparent')
          rect.setAttribute('stroke', colorOf(node))
          rect.setAttribute('stroke-width', '1.2')
          if (node.status === 'done') rect.setAttribute('opacity', '.75')
          group.appendChild(rect)
          const dot = document.createElementNS(svgNs, 'circle')
          dot.setAttribute('cx', String(at.x + 12))
          dot.setAttribute('cy', String(at.y + NODE_H / 2))
          dot.setAttribute('r', '3')
          dot.setAttribute('fill', colorOf(node))
          group.appendChild(dot)
          const text = document.createElementNS(svgNs, 'text')
          text.setAttribute('x', String(at.x + 22))
          text.setAttribute('y', String(at.y + NODE_H / 2 + 4))
          text.setAttribute('fill', node.status === 'done' ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-primary)')
          text.setAttribute('font-size', node.kind === 'project' ? '11.5' : '11')
          const labelText = String(node.title || node.id)
          const limit = node.kind === 'project' ? 18 : node.kind === 'session' ? 20 : 18
          text.textContent = labelText.length > limit ? labelText.slice(0, limit) + '…' : labelText
          group.appendChild(text)
          if (node.kind === 'session') {
            group.addEventListener('click', () => {
              try {
                if (typeof openSessionById === 'function') openSessionById(node.sessionId)
              } catch (_openFailed) {}
              overlay.remove()
            })
          }
          if (node.kind === 'task') {
            // The graph is where the plan is kept: one click flips done/pending and
            // writes it back, so "next step" is decided here instead of in an editor.
            group.addEventListener('click', () => {
              const base = String(workspace.path || '').replace(/[\\/]+$/, '')
              const cache = (window.__aurafStateCache || {})[workspace.workspaceId]
              const graph = cache && cache.graph && Array.isArray(cache.graph.nodes) ? cache.graph : null
              if (graph === null || base === '') return
              const target = graph.nodes.find((task) => task && 'task:' + task.id === node.id)
              if (!target) return
              target.status = target.status === 'done' ? 'pending' : 'done'
              cache.updatedAt = new Date().toISOString()
              backupSidecarFile(workspace, 'state.json').catch(() => {})
              sidecarWrite(joinPath(base, '.aurafolio/state.json'), JSON.stringify(cache, null, 2)).then((ok) => {
                overlay.remove()
                if (ok) openLineagePanel(workspace, sessions)
              })
            })
          }
          svg.appendChild(group)
        }
        body.append(svg)
        const hint = document.createElement('div')
        hint.textContent = nextTask
          ? (nextTask.status === 'running' ? '正在做：' : '可以直接做：') + nextTask.title
          : '没有就绪任务：要么在等依赖，要么该更新 state.json 了。'
        hint.style.cssText = 'margin-top:12px;font-size:12px;color:var(--dsw-alias-label-secondary)'
        body.append(hint)
        panel.append(head, body)
        const note = document.createElement('div')
        note.textContent =
          '点任务切换完成 / 待办（写回 state.json）；颜色：绿=完成，橙=进行，蓝=就绪，灰=等待。只有 fork 出来的会话才作为分支出现，点它打开对话。'
        note.style.cssText =
          'padding:10px 18px;border-top:1px solid var(--dsw-alias-border-l1);' +
          'font-size:11px;color:var(--dsw-alias-label-secondary)'
        panel.append(note)
        overlay.append(panel)
        overlay.addEventListener('click', (event) => {
          if (event.target === overlay) overlay.remove()
        })
        close.addEventListener('click', () => overlay.remove())
        document.body.append(overlay)
      } catch (_lineageFailed) {
        console.error('[aurafolio] lineage panel failed', _lineageFailed)
      }
    }

    /** Section index of a dossier: what is in it, without the content. */
    function dossierIndex(dossier) {
      if (typeof dossier !== 'string' || dossier.trim() === '') return { sections: [], lines: 0, bytes: 0 }
      const lines = dossier.split(/\r?\n/)
      const sections = []
      let current = null
      for (const line of lines) {
        const heading = /^##\s+(.+)$/.exec(line)
        if (heading) {
          current = { title: heading[1].trim(), lines: 0 }
          sections.push(current)
        } else if (current !== null && line.trim() !== '') {
          current.lines += 1
        }
      }
      return { sections, lines: lines.length, bytes: dossier.length }
    }

    /** The dossier's headline: first non-empty line that is not a heading marker. */
    function dossierHeadline(markdown) {
      if (typeof markdown !== 'string') return ''
      for (const raw of markdown.split(/\r?\n/)) {
        const line = raw.trim()
        if (line === '' || line.startsWith('#')) continue
        return line.length > 40 ? line.slice(0, 40) + '…' : line
      }
      return ''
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
      try {
        if (window.__aurafZoomBusy) {
          log('open:skip')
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

    /** Sidebar entry icon for 手机远程: a phone outline. */
    function PhoneIcon(props) {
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
      const { session, formatRelative, onOpen, style, hidden, latest, stackCount, animate, animationName, variant, exiting } = props
      // A slab, not a folder: offset plates lie behind the front one (the app mark
      // in miniature), and the newest slab carries the accent dot.
      
      const width = (style && style.width) || String(CARD_W) + 'px'
      const height = (style && style.height) || String(CARD_H) + 'px'
      // The deck is drawn as one block of paper edges whose height grows with the
      // number of files, instead of N hairline offsets: 41 files and 2 files has to
      // read at a glance, and 6 sheets 3px apart was invisible on a dark tray.
      // Not a folder: a slab. The pile behind it is drawn as offset plates — the
      // same silhouette as the app mark — so "more sessions" reads as "deeper pile"
      // without paper edges, tabs or stamps.
      const plates = Math.max(0, Math.min(5, stackCount || 0))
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
                borderRadius: '9px',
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
                borderRadius: '9px',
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
                  borderRadius: '5px',
                  // The frame is the "emulsion": lighter than the strip base, so the
                  // text sits on something that reads as a photographed frame rather
                  // than on the strip itself.
                  background: 'var(--auraf-film-frame, #f3efe6)',
                  padding: '8px 9px 7px',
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
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: '2',
                    WebkitBoxOrient: 'vertical',
                    wordBreak: 'break-word',
                    color: PAPER.ink,
                  },
                },
                shortTitle(session),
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
              borderRadius: '12px',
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
                  boxShadow:
                    '0 0 0 2px ' + PAPER.accentSoft + ', 0 1px 0 rgba(255,255,255,0.55) inset, 0 14px 22px -18px var(--auraf-paper-shadow, rgba(0,0,0,0.5))',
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
            'div',
            {
              style: {
                fontWeight: latest ? 600 : 500,
                fontSize: '13px',
                lineHeight: '18px',
                overflow: 'hidden',
                display: '-webkit-box',
                WebkitLineClamp: '3',
                WebkitBoxOrient: 'vertical',
                wordBreak: 'break-word',
              },
            },
            shortTitle(session),
          ),
          // a filing rule, like the printed line on a folder's face
          h('div', { 'aria-hidden': 'true', style: { borderTop: '1px solid ' + PAPER.rule, margin: '5px 0 4px' } }),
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
                      color: '#3d6b3f',
                      fontWeight: 600,
                    },
                  },
                  '运行中',
                )
              : null,
          ),
        ),
        // The newest slab carries a small accent dot, not a rubber stamp: the mark
        // this product uses everywhere (icon included) is a dot on a plate, and a
        // stamped "最新" was paper-office language the metaphor no longer has.
        latest
          ? h('span', {
              'aria-hidden': 'true',
              style: {
                position: 'absolute',
                top: '10px',
                right: '10px',
                width: '7px',
                height: '7px',
                borderRadius: '999px',
                background: PAPER.accent,
                boxShadow: '0 0 0 3px var(--auraf-drawer, rgba(0,0,0,0.2))',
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
        ? sessions.filter((session) => shortTitle(session).toLowerCase().includes(needle))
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
            borderRadius: '7px',
            outline: 'none',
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
                      'span',
                      {
                        style: {
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          color: sessionIdOf(session) === latestId ? PAPER.accentSoft : 'inherit',
                          fontWeight: sessionIdOf(session) === latestId ? 600 : 400,
                        },
                      },
                      shortTitle(session),
                    ),
                    sessionIdOf(session) === latestId
                      ? h('span', { style: { flex: '0 0 auto', color: PAPER.accentSoft, fontSize: '10px' } }, '最新')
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
        otherWorkspaces,
        layers,
        motion,
        variant,
      } = props
      // Lifecycle lives where the objects are: the slot knows which workspace it is
      // and which session is on top, so archiving and eviction need no trip to the
      // sidebar. Nothing is touched without a second click for the destructive one.
      const [menu, setMenu] = React.useState(null)
      // The header folds below 720px; StackGroup owns the header, so it needs the flag
      // as well as StackPanel (which owns the grid).
      const narrow = useNarrow(720)
      const [exiting, setExiting] = React.useState(false)
      const status = workspaceStatus(sessions, workspace.workspaceId)
      // Edits can wait for a shell that can write. Saying so is part of the receipt:
      // "saved" and "will be saved" are different states and must not look alike.
      const pendingWrites = queuedWrites().filter((item) => {
        const base = String(workspace.path || '').replace(/[\\/]+$/, '')
        return base !== '' && String(item.path || '').indexOf(base) === 0
      }).length
      const openFromThisSlot = (event, session) => {
        markSeen(workspace.workspaceId)
        if (typeof onOpen === 'function') onOpen(event, session)
      }
      // Project dossier: an ordinary file the client only reads. Its presence is
      // itself the signal that this project has memory beyond its sessions.
      const [dossier, setDossier] = React.useState(null)
      React.useEffect(() => {
        let alive = true
        let tries = 0
        // The Remote namespace may activate a moment after this panel mounts; a few
        // retries are cheaper than a missing badge that never comes back.
        const override = dossierOverride(workspace.workspaceId)
        if (override !== null) setDossier(override)
        // The DAG reads task nodes from here: one read, cached per workspace.
        sidecarRead(workspace.path, SIDECAR + '/state.json').then((text) => {
          if (typeof text !== 'string' || text.trim() === '') return
          try {
            const parsed = JSON.parse(text)
            window.__aurafStateCache = window.__aurafStateCache || {}
            window.__aurafStateCache[workspace.workspaceId] = parsed
          } catch (_badState) {}
        })
        const load = () => {
          sidecarRead(workspace.path, SIDECAR + '/dossier.md').then((text) => {
            if (!alive) return
            if (typeof text === 'string') {
              setDossier(text)
              // A successful disk read makes an unsaved local copy obsolete; keeping it
              // would let a later brief start from old content.
              try {
                const pending = queuedWrites().some((item) =>
                  String((item && item.path) || '').toLowerCase().endsWith('dossier.md'),
                )
                if (!pending) window.localStorage.removeItem(OVERRIDE_PREFIX + workspace.workspaceId)
              } catch (_noStorage) {}
              return
            }
            if (tries < SIDECAR_READ_RETRIES) {
              tries += 1
              setTimeout(load, SIDECAR_RETRY_MS)
            }
          })
        }
        load()
        return () => {
          alive = false
        }
      }, [workspace.workspaceId, sessions.length])
      const [draft, setDraft] = React.useState(projectLabel(workspace))
      React.useEffect(() => {
        if (!menu) return undefined
        const close = () => setMenu(null)
        document.addEventListener('click', close)
        return () => document.removeEventListener('click', close)
      }, [menu])
      const maxLayers = Math.max(1, Math.min(MAX_LAYERS, layers || MAX_LAYERS))
      // Memory health: how old the dossier is, shown read-only. The old
      // "stale → 收尾" action is gone: memory is written in the agent's own loop,
      // never by handing the next session a prompt from the panel.
      const [health, setHealth] = React.useState(null)
      React.useEffect(() => {
        let alive = true
        bridge
          .enqueue({ op: 'stat', path: joinPath(workspace.path, '.aurafolio/dossier.md') })
          .catch(() => null)
          .then((stat) => {
            if (alive) setHealth({ dossierAt: stat && stat.exists ? stat.mtimeMs || 0 : 0 })
          })
        ensureMemoryProtocol(workspace).catch(() => {})
        return () => {
          alive = false
        }
      }, [workspace.path, dossier])
      const sorted = sessions.slice().sort((a, b) => updatedAtMs(b) - updatedAtMs(a))
      const total = sorted.length
      // One folder per project in the collapsed view: the project is the drawer,
      // and a drawer shows one file at a time. `layers` is how many papers sit
      // behind that file, not how many files are laid out in a row.
      const front = total ? sorted[flip % total] : null
      // The deck's physical thickness in pixels. Square-root scaling: 2 files ≈
      // 15px of paper edge, 41 files ≈ 44px — a difference you can see without
      // measuring. The 层数上限 preference scales the whole range.
      const capScale = { 2: 0.36, 3: 0.54, 4: 0.72, 6: 1 }[maxLayers] || 1
      const stackCount = total <= 1 ? 0 : Math.min(6, Math.max(1, Math.round(capScale * Math.ceil(Math.sqrt(total)))))

      // One click on the row toggles the project open/closed. It used to need a
      // double-click on the row or a click on the tiny chevron, which read as
      // "collapsing stopped working".
      const head = h(
        'div',
        {
          role: 'button',
          tabIndex: 0,
          'aria-expanded': expanded ? 'true' : 'false',
          'aria-label': (expanded ? '收起 ' : '展开 ') + projectLabel(workspace),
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
          h('span', null, total ? total + ' 个会话' : '空'),
          // The newest timestamp lives in the drawer label, so "which one is the
          // latest" is answerable even when an older file is on top.
          // The front card already prints its own time; repeating it in the header
          // pushed the page counter past the card edge.
          // Health is a projection of the files, not a stored flag: age comes from
          // mtime. Read-only on purpose — the panel never starts a session for it.
          health && health.dossierAt > 0
            ? (() => {
                const ageMs = Date.now() - health.dossierAt
                // A future mtime means clock skew or a restored backup. Math.max(0)
                // used to turn that into "今天", which hid the very anomaly the chip
                // exists to surface.
                const skew = ageMs < -5 * 60 * 1000
                const days = Math.floor(ageMs / 86400000)
                const label = skew ? '时间异常' : days <= 0 ? '今天' : days + ' 天前'
                return h(
                  'span',
                  {
                    className: 'auraf-status auraf-status-stale',
                    title:
                      (dossierHeadline(dossier) ? dossierHeadline(dossier) + ' · ' : '') +
                      '档案更新：' + label + ' · 只读',
                  },
                  '档案 ' + label,
                )
              })()
            : null,


          pendingWrites > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'auraf-status auraf-status-pending',
                  title: '本地已保存，等待写入 .aurafolio',
                  onClick: (event) => {
                    event.stopPropagation()
                    Promise.race([
                      flushWrites(),
                      new Promise((resolve) => setTimeout(() => resolve(-1), 1500)),
                    ]).then((written) => {
                      if (written > 0) setDossier(dossierOverride(workspace.workspaceId) || dossier)
                      openDossierPanel(
                        '写盘',
                        written > 0 ? '已写入 dossier.md（' + written + ' 个文件）' : '当前仍无法写盘：' + queuedWrites().length + ' 个文件在队列里，应用重启后自动写入。',
                        '队列只在本机，不会上传。',
                      )
                    })
                  },
                },
                '待写盘 ' + pendingWrites,
              )
            : null,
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
                    color: flip % total === 0 ? 'var(--dsw-alias-label-secondary)' : PAPER.accent,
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
      const newSessionButton = h(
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
            h(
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
            ),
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
                  setExiting(true)
                  const id = sessionIdOf(front)
                  const startedAt = Date.now()
                  try {
                    window.__aurafLog = window.__aurafLog || []
                    window.__aurafLog.push({ at: startedAt, ev: 'archive:start', id })
                  } catch (_noWindow) {
                    /* non-browser harness */
                  }
                  setTimeout(() => {
                    try {
                      window.__aurafLog.push({ at: Date.now(), ev: 'archive:call', id, ms: Date.now() - startedAt })
                    } catch (_noWindow) {}
                    onArchive(id)
                    setExiting(false)
                  }, 340)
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
                  setMenu(null)
                  openLineagePanel(workspace, sessions)
                },
              },
              '工作图…',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                onClick: (event) => {
                  event.stopPropagation()
                  setMenu(null)
                  openUndoPanel(workspace)
                },
              },
              '撤销上次保存…',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                onClick: (event) => {
                  event.stopPropagation()
                  setMenu(null)
                  openSidecarCheck(workspace, sessions)
                },
              },
              '副档自检…',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                onClick: (event) => {
                  event.stopPropagation()
                  setMenu(null)
                  openDossierEditor(workspace, dossier || '', (next) => setDossier(next))
                },
              },
              '编辑档案…',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'auraf-menu-item',
                onClick: (event) => {
                  event.stopPropagation()
                  setMenu(null)
                  const body =
                    typeof dossier === 'string' && dossier.trim() !== ''
                      ? dossier
                      : [
                          '# ' + projectLabel(workspace),
                          '',
                          '这个项目还没有档案。',
                          '',
                          '档案是一个普通文件：',
                          '  ' + joinPath(workspace.path, '.aurafolio/dossier.md'),
                          '',
                          '写它（或让一次会话写它）之后，这里会显示它的内容；',
                          '会话按根目录 AGENTS.md 的协议自行读取，不再注入输入框。',
                        ].join('\n')
                  openDossierPanel(
                    projectLabel(workspace) + ' · 项目档案',
                    body,
                    typeof dossier === 'string' && dossier.trim() !== ''
                      ? '档案是普通 markdown 文件，可直接用编辑器修改。'
                      : '还没有档案：直接用编辑器创建，或让一次会话写它。',
                  )
                },
              },
              '项目档案…',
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
                    onKeyDown: (event) => {
                      event.stopPropagation()
                      if (event.key === 'Enter') {
                        const next = draft.trim()
                        if (next && typeof onRename === 'function') onRename(workspace.workspaceId, next)
                        setMenu(null)
                      } else if (event.key === 'Escape') {
                        setMenu(null)
                      }
                    },
                    style: {
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '3px 6px',
                      borderRadius: '6px',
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
            ? h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px' } }, '这个项目还没有会话')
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
          ? h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px' } }, '这个项目还没有会话')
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
      const { workspace, front, total, flip, stackCount, motion, latestId, formatRelative, onOpen, onFlip, onReset, variant, exiting } = props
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
            borderRadius: '10px',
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
              stackCount,
              variant,
              animate,
              animationName,
              style: { width: String(CARD_W) + 'px', height: String(CARD_H) + 'px' },
            })
          : null,
      )
    }

    // Two ways to reach this machine, compared in the hover card. The panel no
    // longer advertises them as two sidebar entries: there is one entry and one
    // panel, and the mode is a choice inside it.
    const REMOTE_NOTES = {
      tunnel: '扫码后保持页面打开；只要不点断开，连接会一直保持',
      direct6: '手机关闭 Wi-Fi 使用蜂窝网络扫码；地址变化后请重新扫码',
    }
    const MODE_LABEL = { tunnel: 'Cloudflare 隧道', direct6: 'IPv6 直连' }
    const HELP_ROWS = {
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

    function durationText(ms) {
      const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
      if (seconds < 60) return seconds + ' 秒'
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return minutes + ' 分钟'
      return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分钟'
    }

    function agoText(ms) {
      const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
      if (seconds < 10) return '刚刚'
      if (seconds < 60) return seconds + ' 秒前'
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return minutes + ' 分钟前'
      return Math.floor(minutes / 60) + ' 小时前'
    }

    /**
     * The QR popup: a large code, one necessary sentence, a close button, and one
     * line underneath for detection/失败 reasons. Closing it is UI-only: it never
     * calls remote-stop, so the phone connection survives.
     */
    function PhoneModal(props) {
      const modal = props.modal
      const close = props.onClose
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') close()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [close])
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
            zIndex: 200,
            background: 'rgba(0, 0, 0, 0.55)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            padding: '24px',
          },
        },
        h(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': MODE_LABEL[modal.mode] + ' 二维码',
            style: {
              width: 'min(92vw, 380px)',
              padding: '18px',
              borderRadius: '16px',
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
                  maxHeight: '78vw',
                  background: '#fff',
                  borderRadius: '12px',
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
                    maxHeight: '78vw',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'var(--dsw-alias-bg-layer-2)',
                    borderRadius: '12px',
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
     * Phone access panel, single entry for both modes. The QR lives in a popup,
     * and closing that popup is UI-only: only the explicit stop button (or the
     * launcher's guard giving up) ends the connection.
     */
    function RemotePanel(props) {
      const [live, setLive] = React.useState({ phase: 'loading' })
      const [modal, setModal] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [line, setLine] = React.useState('')
      const [help, setHelp] = React.useState('')
      const [clock, setClock] = React.useState(Date.now())

      const refresh = React.useCallback(() => {
        try {
          bridge
            .enqueue({ op: 'remote-status' })
            .then((info) => {
              if (!info || typeof info !== 'object') {
                setLive({ phase: 'idle' })
                return
              }
              const phase = info.phase || (info.active ? 'connected' : 'idle')
              setLive({ ...info, phase })
            })
            .catch(() => setLive((prev) => (prev.phase === 'loading' ? { phase: 'idle' } : prev)))
        } catch (_noBridge) {
          setLive({ phase: 'idle' })
        }
      }, [])

      React.useEffect(() => {
        refresh()
        const timer = setInterval(refresh, 3000)
        return () => clearInterval(timer)
      }, [refresh])

      React.useEffect(() => {
        const timer = setInterval(() => setClock(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])

      // IPv6 has a 60-second first-scan verdict in the launcher; poll it while
      // the panel is showing an IPv6 connection. A timeout closes the QR and
      // leaves a one-line reason instead of a link that no longer works.
      const pollingDirect6 = live.mode === 'direct6' && (live.phase === 'waiting' || live.phase === 'connected')
      React.useEffect(() => {
        if (!pollingDirect6) return undefined
        let alive = true
        const poll = setInterval(() => {
          try {
            bridge
              .enqueue({ op: 'ipv6-status' }, 8000)
              .then((info) => {
                if (!alive || !info || !info.ok) return
                if (info.phase === 'timeout' || info.phase === 'failed') {
                  const failure = info.failure || {}
                  setLive((prev) => ({ ...prev, phase: 'disconnected', lastError: failure.message || 'IPv6 测试失败' }))
                  setModal(null)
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
          alive = false
          clearInterval(poll)
        }
      }, [pollingDirect6])

      const openModal = (mode, info) => {
        setModal({
          mode,
          qr: (info && info.qr) || '',
          note: REMOTE_NOTES[mode],
          pending: !(info && info.qr),
          failed: false,
        })
      }

      // A retry can finish while the modal is open: replace the placeholder with
      // the QR as soon as the live state has one, without closing the modal.
      React.useEffect(() => {
        if (!modal || modal.qr || !live.qr || modal.mode !== live.mode) return
        setModal((prev) => (prev && !prev.qr ? { ...prev, qr: live.qr, pending: false, failed: false } : prev))
      }, [live.qr, live.mode, modal])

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
        const request = mode === 'direct6' ? { op: 'ipv6-start' } : { op: 'remote-start', mode: 'tunnel' }
        try {
          bridge
            .enqueue(request, mode === 'direct6' ? 300000 : 90000)
            .then((info) => {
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
                setModal((prev) => (prev ? { ...prev, failed: true } : prev))
                setLine('重连中：' + (info.lastError || 'cloudflared 未就绪'))
                refresh()
                return
              }
              const failure = info.failure
              const remoteInfo = info.remote || info
              if (info.ok === false || info.phase === 'failed' || !remoteInfo.qr) {
                // Keep the modal open with the reason on the line below it; the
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
              setBusy('')
              setModal(null)
              setLive({ phase: 'idle' })
              setLine('已断开')
              refresh()
            })
            .catch((error) => {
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
              setBusy('')
              if (!info) {
                setLine('重试失败：没有返回结果')
                return
              }
              if (info.error && !info.phase) {
                setLine('重试失败：' + info.error)
                return
              }
              setLive(info)
              if (info.qr) openModal(info.mode || live.mode, info)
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
              setBusy('')
              setLine('重试失败：' + String((error && error.message) || error))
            })
        } catch (error) {
          setBusy('')
          setLine('重试失败：' + String((error && error.message) || error))
        }
      }

      // The old IPv6 panel owned this control; it stays reachable here so the
      // one-time UAC grant can still be undone without a second panel.
      const revokeFirewall = () => {
        if (busy) return
        setBusy('firewall')
        setLine('正在撤销防火墙规则（可能再次弹出 UAC）…')
        try {
          bridge
            .enqueue({ op: 'ipv6-firewall-revoke' }, 300000)
            .then((info) => {
              setBusy('')
              if (info && info.ok) setLine('已撤销「AuraFolio IPv6」防火墙规则；下次启用会重新添加。')
              else setLine('撤销失败：' + ((info && (info.message || info.error)) || '未知错误'))
            })
            .catch((error) => {
              setBusy('')
              setLine('撤销失败：' + String((error && error.message) || error))
            })
        } catch (error) {
          setBusy('')
          setLine('撤销失败：' + String((error && error.message) || error))
        }
      }

      const phase = live.phase || 'idle'
      const isWindowsClient =
        (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || '')) || live.platform === 'win32'
      const connected = Boolean(live.active) && (phase === 'connected' || phase === 'waiting')
      const reconnecting = phase === 'reconnecting'
      const disconnected = phase === 'disconnected'
      const statusText = connected
        ? phase === 'waiting'
          ? '已连接 · 等待手机首次扫码'
          : '已连接'
        : reconnecting
          ? '重连中（第 ' + (live.reconnectAttempt || 1) + ' / 3 次）'
          : disconnected
            ? '已断开' + (live.lastError ? '：' + live.lastError : '')
            : '未开启'
      const statusColor = connected
        ? '#5bbf7a'
        : reconnecting
          ? '#e0a83c'
          : disconnected
            ? '#e0703c'
            : 'var(--dsw-alias-label-secondary)'
      const modeText = live.mode === 'direct6' ? 'IPv6 直连' : live.mode === 'tunnel' ? 'Cloudflare 隧道' : '—'
      const duration = live.startedAt ? durationText(clock - live.startedAt) : ''
      const activity = live.lastRequestAt ? agoText(clock - live.lastRequestAt) : '暂无'
      const addressLine =
        live.mode === 'direct6' && live.address
          ? '使用稳定地址 ' +
            live.address +
            (live.addressReason ? '（' + live.addressReason + '）' : '') +
            (live.addressTemporary ? ' · 临时地址，可能过期' : '')
          : ''
      const prompt =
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
        (disconnected || reconnecting ? live.lastError || '' : '')

      const modeCard = (mode, title, subtitle) =>
        h(
          'div',
          { key: mode, style: { position: 'relative', display: 'flex', alignItems: 'stretch', flex: '1 1 260px' } },
          h(
            'button',
            {
              type: 'button',
              'data-auraf-mode': mode,
              disabled: Boolean(busy),
              onClick: () => chooseMode(mode),
              style: {
                flex: '1 1 auto',
                minHeight: '88px',
                padding: '14px 40px 14px 16px',
                textAlign: 'left',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: '4px',
                borderRadius: '12px',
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
                      borderRadius: '10px',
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

      return h(
        'div',
        {
          'data-auraf-remote': phase,
          'data-auraf-remote-mode': live.mode || '',
          'data-auraf-remote-status': statusText,
          'data-auraf-remote-started': String(live.startedAt || 0),
          'data-auraf-remote-url': live.url || '',
          style: { padding: '28px 32px', maxWidth: '860px', color: 'var(--dsw-alias-label-primary)' },
        },
        h('h2', { style: { margin: '0 0 6px', fontSize: '18px', fontWeight: 600 } }, '手机远程'),
        h(
          'p',
          { style: { margin: '0 0 18px', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
          '两种方式二选一；关闭二维码或离开本页都不会断开。',
        ),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px' } },
          modeCard('tunnel', 'Cloudflare 隧道', '任意网络 · 无需公网 IP'),
          modeCard('direct6', 'IPv6 直连', '公网 IPv6 · 需蜂窝网络'),
        ),
        h(
          'div',
          {
            'data-auraf-remote-card': 'status',
            style: {
              marginTop: '18px',
              padding: '14px 16px',
              border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: '12px',
              background: 'var(--dsw-alias-bg-layer-1)',
              fontSize: '12px',
              lineHeight: '1.8',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { style: { fontWeight: 600 } }, '状态：'),
            h('span', { style: { color: statusColor } }, statusText),
          ),
          h(
            'div',
            { style: { color: 'var(--dsw-alias-label-secondary)' } },
            '模式：' +
              modeText +
              (connected && duration ? ' · 已连接 ' + duration : '') +
              ' · 最近活动 ' +
              activity,
          ),
          addressLine
            ? h('div', { style: { color: 'var(--dsw-alias-label-secondary)' } }, addressLine)
            : null,
          prompt
            ? h(
                'div',
                {
                  'data-auraf-remote-prompt': true,
                  style: {
                    color:
                      reconnecting || disconnected || live.addressChanged || live.urlChanged
                        ? '#e0703c'
                        : 'var(--dsw-alias-label-secondary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  },
                },
                prompt,
              )
            : null,
          h(
            'div',
            { style: { display: 'flex', gap: '10px', marginTop: '8px', flexWrap: 'wrap' } },
            connected || reconnecting
              ? h(
                  'button',
                  { type: 'button', className: 'auraf-ghost', onClick: stop, disabled: Boolean(busy) },
                  busy === 'stop' ? '正在断开…' : '断开连接',
                )
              : null,
            disconnected || reconnecting
              ? h(
                  'button',
                  { type: 'button', className: 'auraf-ghost', onClick: retry, disabled: Boolean(busy) },
                  busy === 'retry' ? '正在重试…' : '重试',
                )
              : null,
            isWindowsClient && (live.mode === 'direct6' || live.savedMode === 'direct6')
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'auraf-ghost',
                    onClick: revokeFirewall,
                    disabled: Boolean(busy),
                    style: { fontSize: '11px', marginLeft: 'auto' },
                  },
                  busy === 'firewall' ? '正在撤销…' : '撤销 IPv6 防火墙放行',
                )
              : null,
          ),
        ),
        h(
          'p',
          { style: { margin: '18px 0 0' } },
          h(
            'button',
            { type: 'button', className: 'auraf-ghost', onClick: props && props.openStack ? props.openStack : () => {} },
            '返回项目栈',
          ),
        ),
        modal
          ? h(PhoneModal, {
              key: 'modal',
              modal,
              line,
              live,
              onClose: () => setModal(null),
            })
          : null,
      )
    }

    function StackPanel(props) {
      const { useWorkspaces, useSessions, openSession, formatRelative, prefs } = props
      const archive = props.archiveSession
      const remove = props.removeWorkspace
      const newSession = props.startSession
      const moveSession = props.moveSession
      // Card material. `film` is a preview-only alternative the harness can select
      // with `?style=film`; the shipped default stays the slab.
      const variant = props.variant === 'film' ? 'film' : 'slab'
      const narrow = useNarrow(720)
      // One search box over every project: the sidebar's global search was the last
      // thing the stack could not do, and hunting a session across slots by eye is
      // exactly the case where flipping does not work.
      const [globalQuery, setGlobalQuery] = React.useState('')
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
        } catch (_noWindow) {}
      }, [projections, byId, statusMap])
      const [expandedId, setExpandedId] = React.useState(null)
      const [flips, setFlips] = React.useState({})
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
        if (!prefs || typeof prefs.subscribe !== 'function') return undefined
        return prefs.subscribe(() => forceTick((value) => value + 1))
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

      const groups = items
        .map((workspace) => ({
          workspace,
          // Blank sessions are DRAFTS, not history: they appear the moment a workspace
          // is connected and carry no content. Showing "新会话" as a project's newest
          // file confused the stack with the New Session action.
          sessions: (workspace.sessionIds || [])
            .map((id) => byId[id] || { sessionId: id, id })
            // A session whose own turn is idle but whose subagents are working is
            // running for the card body and for workspaceStatus too. Attach the
            // count from the projection catalogue: the same data the sidebar's
            // 子智能体运行中 spinner reads.
            .map((session) => {
              const id = sessionIdOf(session)
              const runningSubagents = id === '' ? 0 : runningSubagentCount(projections, byId, statusMap, id)
              return runningSubagents > 0 ? Object.assign({}, session, { runningSubagents }) : session
            })
            .filter((session) => session.blank !== true && shortTitle(session) !== '新会话' && shortTitle(session) !== ''),
        }))
        .map((group) => {
          // A small index the header chip can read: which project a session belongs to.
          try {
            window.__aurafMeta = window.__aurafMeta || {}
            const label = projectLabel(group.workspace)
            for (const session of group.sessions) {
              const sessionId = sessionIdOf(session)
              if (sessionId) window.__aurafMeta[sessionId] = { workspace: label, title: shortTitle(session) }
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

      // Each workspace marks its *own* newest file. That is the unit that answers
      // "what is the latest in this project": comparing projects against each other
      // belongs in the sort order, not in the stamp.


      if (groups.length === 0) {
        return h(
          'div',
          { style: panelStyle, 'data-auraf-panel': 'stack' },
          h('div', { style: narrow ? { ...contentStyle, padding: '0 16px 40px' } : contentStyle },
          h('h2', { style: titleStyle }, '项目栈'),
          h(
            'div',
            { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' } },
            '还没有工作区。',
          ),
          ),
        )
      }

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
            value: globalQuery,
            placeholder: '搜索所有项目的会话…',
            'aria-label': '搜索所有项目的会话',
            onChange: (event) => setGlobalQuery(event.target.value),
            style: {
              marginLeft: narrow ? '0' : 'auto',
              width: narrow ? '100%' : '240px',
              padding: '5px 10px',
              fontSize: '12px',
              borderRadius: '8px',
              border: '1px solid var(--dsw-alias-border-l1)',
              background: 'var(--dsw-alias-bg-layer-2)',
              color: 'var(--dsw-alias-label-primary)',
              outline: 'none',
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
                    if (shortTitle(session).toLowerCase().includes(globalNeedle)) {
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
                  h(
                    'button',
                    {
                      key: sessionIdOf(session) + '@' + group.workspace.workspaceId,
                      type: 'button',
                      onClick: (event) => open(event, session),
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
                      { style: { flex: '0 0 auto', width: '150px', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
                      projectLabel(group.workspace),
                    ),
                    h(
                      'span',
                      { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      shortTitle(session),
                    ),
                    h(
                      'span',
                      { style: { flex: '0 0 auto', color: 'var(--dsw-alias-label-secondary)', fontSize: '11px' } },
                      fmtTime(session.updatedAt, formatRelative) || '',
                    ),
                  ),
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
              onArchive: archive,
              onRemove: remove,
              onNewSession: newSession,
              onMove: moveSession,
              otherWorkspaces: (items || []).filter((item) => item.workspaceId !== group.workspace.workspaceId),
              variant,
              layers,
              motion: prefs && typeof prefs.get === 'function' ? prefs.get().motion !== false : true,
            }),
          ),
        ),
        ),
      )
    }

    return {
      // `layout` is what switches the main panel back; without it in the inject
      // list the service is simply absent from `ctx` and the click did nothing.
      inject: ['aurafolio', 'slots', 'uiWorkspace', 'workspaces', 'layout', 'remote'],
      apply(ctx) {
        // Declare the display features the settings page offers. The registry keeps
        // one entry per id, so an HMR re-run refreshes a definition instead of
        // stacking a second row; a missing registry (older core) is not fatal.
        const featureRegistry = ctx.aurafolio && ctx.aurafolio.features
        if (featureRegistry && typeof featureRegistry.register === 'function') {
          for (const def of FEATURE_DEFS) {
            try {
              featureRegistry.register(def)
            } catch (err) {
              console.error('[aurafolio] feature registration failed: ' + def.id, err)
            }
          }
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
          window.__aurafMergeGraph = mergeGraph
          // P22 hook: the protocol writer is idempotent and can be exercised from
          // a probe without clicking through the UI.
          window.__aurafEnsureAgents = (workspacePath) =>
            ensureMemoryProtocol({ path: String(workspacePath || '') })
        } catch (_noWindow) {
          /* non-browser harness */
        }

        // Silent memory: once per page, give every project that already has a
        // sidecar the AGENTS.md protocol. No session, composer or chip is involved.
        try {
          const workspaceStore = ctx.workspaces && ctx.workspaces.list
          const sweep = () => {
            const snapshot =
              workspaceStore && typeof workspaceStore.getSnapshot === 'function'
                ? workspaceStore.getSnapshot()
                : null
            for (const item of (snapshot && snapshot.items) || []) ensureMemoryProtocolOnce(item)
          }
          sweep()
          if (workspaceStore && typeof workspaceStore.subscribe === 'function') workspaceStore.subscribe(sweep)
        } catch (_protocolSweepFailed) {
          /* the read-only card still works when the protocol cannot be ensured */
        }


        // Optional Remote namespaces: a child context activates only if the Host really
        // exposes that key, so asking for one that does not exist cannot stall the rail.
        // Expose the queue to the shell: it polls this object and answers each
        // operation by id. Kept tiny and idempotent so a re-mount is harmless.
        try {
          window.__aurafBridge = {
            take: () => bridge.take(),
            settle: (id, ok, data) => bridge.settle(id, ok, data),
            // Another client package (文件整理) has no queue of its own; the shell
            // already drains this one, so sharing `enqueue` keeps one file-access
            // channel instead of teaching the launcher a second protocol.
            enqueue: (op, timeoutMs) => bridge.enqueue(op, timeoutMs),
          }
          // Verification hooks: trigger the window-level attention ops on demand so a
          // desktop capture can prove the taskbar mark actually appears.
          window.__aurafFlashTest = () => bridge.enqueue({ op: 'flash', count: 1 })
          window.__aurafClearTest = () => bridge.enqueue({ op: 'clear', count: 0 })
        } catch (_noWindow) {}

        // Boot sweep: the desktop shell may become ready after this module loads.
        setTimeout(() => {
          flushWrites().catch(() => {})
        }, 6000)

        try {
          ctx.inject(['remote.workspaceFiles'], (child) => {
            try {
              const value = child.remote ? child.remote.workspaceFiles : undefined
              filesRemote = value || null
              // Whatever was edited while the app had no file access goes out now.
              if (filesRemote) flushWrites().catch(() => {})
            } catch (_noFiles) {
              filesRemote = null
            }
          })
        } catch (_injectFailed) {
          filesRemote = null
        }



        // Sheet motion: a folder is pulled out from below (next) or dropped back
        // from above (previous), then settles — one short, physical move. Gated by
        // the 动效 preference, which also covers prefers-reduced-motion users who
        // switch it off.
        const STYLE_ID = 'auraf-rail-motion'
        if (!document.getElementById(STYLE_ID)) {
          const style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = [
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
            // Objects, not divs: a file lifts when the pointer is over it, and the
            // drawer shows a dashed grab-handle when it has keyboard focus.
            '.auraf-card { transition: transform 120ms cubic-bezier(0.2,0,0,1), box-shadow 120ms }',
            '.auraf-card:hover { transform: translateY(-2px) rotate(-0.4deg) }',
            '.auraf-card:active { transform: translateY(0) rotate(0deg) }',
            '@keyframes auraf-archive-out { 0% { transform: none; opacity: 1 } 55% { transform: scale(.42) translateY(4px); opacity: .75 } 100% { transform: scale(.06) translateY(10px); opacity: 0 } }',
            '.auraf-card:focus-visible { outline: 2px solid ' + PAPER.accent + '; outline-offset: 2px }',
            '.auraf-group:focus-visible { outline: 1px dashed var(--dsw-alias-border-l2); outline-offset: 3px }',
            // The thread: invisible at rest, a line under the pointer, an accent edge
            // when focused. It sits where the project stack would end, so it reads as
            // the same object rather than as another toolbar button.
            '.auraf-thread { position:relative; display:inline-flex; align-items:center; justify-content:center; width:26px; height:100%; min-height:30px; padding:0; border:none; background:transparent; cursor:pointer; opacity: calc(var(--auraf-thread-near, 0) * 1.15); transition: opacity 120ms linear }',
            '.auraf-thread-bar { position:relative; z-index:1; width:3px; border-radius:3px; background: rgba(238, 246, 255, .55); height: calc(16px + var(--auraf-thread-near, 0) * 18px); box-shadow: 0 0 0 1px rgba(210, 236, 255, .10); transition: height 120ms linear, background 160ms ease }',
            '.auraf-thread-glow { position:absolute; width:5px; border-radius:4px; background: #dcefff; filter: blur(7px); opacity: calc(var(--auraf-thread-near, 0) * .55); height: calc(16px + var(--auraf-thread-near, 0) * 18px); animation: auraf-thread-breathe 3.2s ease-in-out infinite }',
            '.auraf-thread[data-armed="true"] { opacity:1 }',
            '.auraf-thread[data-armed="true"] .auraf-thread-bar { height:40px; background: #f4f9ff }',
            '.auraf-thread[data-armed="true"] .auraf-thread-glow { height:40px; opacity:.8 }',
            '.auraf-thread:focus-visible { outline:none }',
            '.auraf-thread:focus-visible .auraf-thread-bar { height:40px; background:#f4f9ff }',
            '@keyframes auraf-thread-breathe { 0%,100% { opacity:.2; transform: translateY(-2px) } 50% { opacity:.6; transform: translateY(2px) } }',
// Manage-workspace is a discovery entry, not a secret: a hover-only 20px dot was
            // invisible in practice. It rests faintly visible and brightens on hover.
            '.auraf-menu-btn { position:absolute; top:8px; right:8px; width:20px; height:20px; padding:0; border:none; border-radius:6px; background:transparent; color: var(--dsw-alias-label-secondary); font-size:14px; line-height:18px; cursor:pointer; opacity:.45; transition: opacity 120ms }',
            '.auraf-group:hover .auraf-menu-btn, .auraf-menu-btn:focus-visible, .auraf-menu-btn[aria-expanded="true"] { opacity:1 }',
'.auraf-menu-btn:hover { background: var(--dsw-alias-bg-layer-2) }',
            // Always visible: the corner is where a new-session action is expected, and
            // a hover-only entry point was not found (user report).
            '.auraf-new-btn { position:absolute; top:8px; right:32px; width:20px; height:20px; padding:0; border:none; border-radius:6px; background:transparent; color: var(--dsw-alias-label-secondary); font-size:14px; line-height:18px; cursor:pointer; opacity:.65; transition: opacity 120ms }',
            '.auraf-new-btn:hover, .auraf-new-btn:focus-visible { opacity:1; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary) }',
            // Touch has no hover: on a phone every affordance must be visible and
            // finger-sized. Measured at 418px, the corner button was 20x20 and the
            // management menu was reachable only by hovering.
            '@media (max-width: 720px) { .auraf-menu-btn { opacity: .8; width: 30px; height: 30px } }',
            '@media (max-width: 720px) { .auraf-new-btn { width: 34px; height: 34px; right: 42px; font-size: 17px; line-height: 30px } }',
            // Built before the base .auraf-status rule, so it needs !important to win.
            '@media (max-width: 720px) { .auraf-status { padding: 5px 9px !important; line-height: 20px !important } }',
            '.auraf-menu { position:absolute; top:30px; right:8px; z-index:6; min-width:136px; padding:4px; border-radius:10px; border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); box-shadow: 0 14px 28px -18px rgba(0,0,0,.55) }',
            '.auraf-menu-item { display:block; width:100%; text-align:left; padding:5px 8px; border:none; border-radius:6px; background:transparent; color: var(--dsw-alias-label-primary); font-size:12px; line-height:18px; cursor:pointer }',
            '.auraf-menu-item:hover { background: var(--dsw-alias-bg-layer-2) }',
            '.auraf-menu-item[disabled] { opacity:.4; cursor:default }',
            '.auraf-ghost { font: inherit; font-size: 12px; line-height: 20px; padding: 2px 10px; border-radius: 999px; border: 1px dashed var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer }',
            '.auraf-ghost:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2) }',
            '.auraf-chip { font: 10px/1.4 "Sarasa Term SC", ui-monospace, Consolas, monospace; letter-spacing: .6px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 2px 8px; cursor: pointer }',
            '.auraf-chip:hover { color: var(--dsw-alias-label-primary) }',
            '.auraf-inject { padding: 1px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; line-height: 18px; cursor: pointer }',
            '.auraf-inject:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2) }',
'.auraf-status { margin-left: 2px; display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; border-radius: 999px; font-size: 10px; line-height: 16px; border: 1px solid transparent; flex: 0 0 auto; white-space: nowrap }',
            '.auraf-status-dot { width: 5px; height: 5px; border-radius: 999px; background: currentColor }',
            '.auraf-status-running { color: var(--auraf-accent, #e0703c); border-color: color-mix(in srgb, var(--auraf-accent, #e0703c) 35%, transparent) }',
            '.auraf-status-new { color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent) }',
            '.auraf-status-stale { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)) }',
            '.auraf-dossier-badge { margin-left: 2px; padding: 0 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 16px }',
            '.auraf-prev { display:inline-flex; align-items:center; gap:6px; max-width:260px; padding:2px 9px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size:12px; line-height:18px; cursor:pointer; white-space:nowrap; overflow:hidden }',
            '.auraf-prev:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2) }',
            '.auraf-prev-ws { flex:none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); max-width:96px; overflow:hidden; text-overflow:ellipsis }',
            '.auraf-prev-ws::after { content:"·"; margin-left:6px; opacity:.6 }',
            '.auraf-prev-title { min-width:0; overflow:hidden; text-overflow:ellipsis }',
            // One declaration per control. These used to be spread across layered
            // overrides, which is how the pills ended up on two lines while every
            // individual rule looked correct on its own.
            '.auraf-minis { display:inline-flex; align-items:center; gap:0; padding:1px 0 1px 1px; flex-wrap:nowrap; white-space:nowrap; overflow:visible }',
            '.auraf-mini { position:relative; display:inline-flex; align-items:center; justify-content:center; height:22px; min-width:78px; max-width:104px; margin-left:-10px; padding:0 7px; border-radius:7px; border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font: 10px/1 "Sarasa Term SC", ui-monospace, Consolas, monospace; cursor:pointer; box-shadow:-3px 0 0 -1px var(--dsw-alias-border-l1) inset, 2px 0 5px -2px rgba(0,0,0,.35); transition: margin-left 220ms cubic-bezier(.2,.8,.3,1), transform 180ms ease, border-color 160ms, color 160ms, max-width 200ms cubic-bezier(.2,.8,.3,1) }',
            '.auraf-mini:first-child { margin-left:0 }',
            '.auraf-mini:hover { transform: translateY(-1px) }',
            '.auraf-mini[data-current="true"] { border-color: var(--auraf-accent, #e0703c); color: var(--auraf-accent, #e0703c) }',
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
            '.auraf-ind[data-kind="running"] { color: var(--auraf-accent, #e0703c); animation: auraf-ind-pulse 1.8s ease-in-out infinite }',
            '.auraf-ind[data-kind="new"] { color: #34c759 }',
            '.auraf-ind[data-kind="ask"] { color: #f2c94c }',
            // The shape, not the motion, has to carry the state for these users.
            '@media (prefers-reduced-motion: reduce) { .auraf-ind[data-kind="running"] { animation:none; background:transparent; box-shadow: inset 0 0 0 1.5px currentColor } }',
            '.auraf-ind[data-kind="running"][data-motion="off"] { animation:none; background:transparent; box-shadow: inset 0 0 0 1.5px currentColor }',
            // Only rows that carry an indicator lose 16px of label width; idle rows
            // keep the old footprint so the deck does not visibly shift per state.
            '.auraf-mini .auraf-ind + .auraf-mini-label { max-width: 80px }',
            '.auraf-minis[data-open="true"] .auraf-mini .auraf-ind + .auraf-mini-label { max-width: 124px }',
          ].join('\n')
          document.head.appendChild(style)
          ctx.effect(() => () => style.remove())
        }

        const openSession = (sessionId) => {
          // Opening a session is the acknowledgement; focus alone keeps the dot lit.
          if (attentionPending) notifyAttention('clear', 0)
          return ctx.uiWorkspace.openSession(sessionId)
        }

        // Back to the previous session, with the same motion as a card click.
        // Alt+Left is the browser-wide "go back" gesture, which is exactly the
        // mental model here.
        try {
          document.addEventListener('keydown', (event) => {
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
          })
        } catch (_noDocument) {}
        // Fill the runtime fallbacks once, from the context that actually owns them.
        // P22: a new session is created empty; no prompt is ever composed here.
        // The first click per workspace also clears a pre-P22 brief draft.
        runtime.startSession = (workspaceId) => startBlankSession(workspaceId, ctx.uiWorkspace)
        const formatRelative = ctx.aurafolio && ctx.aurafolio.formatRelative

        // Temporary crash recorder: a render-time throw in a slot is otherwise silent
        // in this host, which is how a blank panel survived two builds.
        try {
          window.__aurafErrors = window.__aurafErrors || []
          const originalError = console.error
          console.error = (...args) => {
            try {
              window.__aurafErrors.push(args.map((x) => String((x && x.message) || x)).join(' ').slice(0, 400))
              if (window.__aurafErrors.length > 20) window.__aurafErrors.shift()
            } catch (_pushFailed) {}
            originalError.apply(console, args)
          }
          window.addEventListener('error', (event) => {
            try {
              window.__aurafErrors.push('ERR ' + String(event.message).slice(0, 400))
            } catch (_pushFailed) {}
          })
        } catch (_noWindow) {}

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
                  formatRelative,
                  prefs: ctx.aurafolio.prefs,
                  archiveSession: (sessionId) => ctx.uiWorkspace.archiveSession(sessionId),
                  removeWorkspace: (workspaceId) => ctx.workspaces.delete(workspaceId),
                  startSession: (workspaceId) => startBlankSession(workspaceId, ctx.uiWorkspace),
                  moveSession: (sessionId, targetWorkspaceId) => ctx.workspaces.insertSessionBefore(targetWorkspaceId, sessionId),
                  createWorkspace: async () => {
                    const dir = await ctx.uiWorkspace.pickDirectory()
                    if (dir) await ctx.workspaces.create({ path: dir })
                  },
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
          try {
            disposers.push(
              ctx.slots.register(
                { name: 'main', key: REMOTE_PANEL_ID, inject: () => ({ openStack: () => ctx.layout.selectPanel(PANEL_ID) }) },
                RemotePanel,
              ),
            )
            window.__aurafSlots.remote = 'ok'
          } catch (err) {
            window.__aurafSlots.remote = String((err && err.message) || err)
            console.error('[aurafolio] remote panel registration failed', err)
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

        /**
         * L3 v0 — the receipt, read from the conversation the client already has.
         * No Host call, no ledger file: it walks the Tool calls of THIS session and
         * reports what they touched. Read-only by design; undo stays out until the
         * ledger exists.
         */
        const ReceiptChip = (props) => {
          const useChat = props && props.useChat
          // Hooks run unconditionally, before any early return: resolving the project
          // inside the click handler threw (hooks cannot be called from an event).
          const useWorkspaces = props && props.useWorkspaces
          const items = typeof useWorkspaces === 'function' ? useWorkspaces((state) => state.items) || [] : []
          const sessionId = (props && props.sessionId) || ''
          let workspace = null
          for (const item of items) {
            if (Array.isArray(item.sessionIds) && item.sessionIds.indexOf(sessionId) >= 0) {
              workspace = item
              break
            }
          }
          // `snapshot.legacy.nodes` is the flat ConversationNode[]: each settled tool
          // carries `{kind:'tool-result', name, args}` with args already parsed.
          const nodes =
            typeof useChat === 'function' ? useChat((snapshot) => (snapshot && snapshot.legacy ? snapshot.legacy.nodes : null)) : null
          if (!Array.isArray(nodes)) return null
          const files = new Set()
          const commands = []
          // `node.args` is a PartialArguments reader, not a plain object: strings come
          // through text(key). The paired call's argsRaw is the fallback for older rows.
          const readText = (args, key) => {
            if (!args) return undefined
            try {
              if (typeof args.text === 'function') {
                const value = args.text(key)
                return typeof value === 'string' ? value : undefined
              }
            } catch (_textFailed) {}
            if (typeof args[key] === 'string') return args[key]
            return undefined
          }
          for (const node of nodes) {
            if (!node || node.kind !== 'tool-result') continue
            const name = String(node.name || '')
            let args = node.args
            if ((!args || readText(args, 'file_path') === undefined) && node.call && typeof node.call.argsRaw === 'string') {
              try {
                args = JSON.parse(node.call.argsRaw)
              } catch (_badCall) {}
            }
            const path =
              readText(args, 'file_path') || readText(args, 'path') || readText(args, 'target_file')
            if (typeof path === 'string' && path !== '') files.add(path)
            const command = readText(args, 'command') || readText(args, 'cmd')
            if (typeof command === 'string' && command !== '') {
              const firstLine = String(command).split(/\r?\n/)[0].trim()
              // A here-string opener or a bare assignment is source text, not a command:
              // it made the ledger read like a stack trace of the editor.
              const noise = /^(\$[A-Za-z_]\w*\s*=\s*@['"]?|@['"]|\}\s*\)?|\)\s*)$/.test(firstLine)
              if (!noise && firstLine.length >= 3) commands.push({ name, command })
            }
          }
          if (files.size === 0 && commands.length === 0) return null
          const summary = []
          if (files.size > 0) summary.push('改 ' + files.size + ' 文件')
          if (commands.length > 0) summary.push('跑 ' + commands.length + ' 命令')
          return h(
            'button',
            {
              type: 'button',
              className: 'auraf-inject',
              title: '本会话触碰过的文件与命令',
              onClick: () => {
                const lines = []
                lines.push('# 本会话触碰的东西')
                if (files.size > 0) {
                  lines.push('', '## 文件（' + files.size + '）')
                  for (const file of files) lines.push('- ' + file)
                }
                if (commands.length > 0) {
                  lines.push('', '## 命令（' + commands.length + '）')
                  for (const item of commands.slice(-COMMAND_HISTORY_LIMIT)) {
                    const one = String(item.command).split(/\r?\n/)[0]
                    lines.push(
                      '- ' + (one.length > COMMAND_TRIM_CHARS ? one.slice(0, COMMAND_TRIM_CHARS) + '…' : one),
                    )
                  }
                }
                lines.push('', '写入后成为项目回执（ledger.jsonl），撤销将以它为据。')
                openDossierPanel('本会话回执', lines.join('\n'), '从会话事件读取，不是推测。', [
                  {
                    label: '写入 ledger',
                    run: (button) => {
                      if (!workspace) {
                        button.textContent = '找不到项目'
                        return
                      }
                      const entry = {
                        at: new Date().toISOString(),
                        session: sessionId,
                        files: Array.from(files),
                        commands: commands.slice(-COMMAND_HISTORY_LIMIT).map((item) => {
                          const one = String(item.command).split(/\r?\n/)[0]
                          return { name: item.name, command: one.slice(0, 160) }
                        }),
                      }
                      button.textContent = '写入中…'
                      appendLedger(workspace, entry).then((ok) => {
                        button.textContent = ok ? '已写入' : '写入失败'
                      })
                    },
                  },
                ])
              },
            },
            summary.join(' · ') + ' · 查看',
          )
        }

        // Frame-wide, always mounted: this is what makes the end of a turn visible
        // even when the stack panel and the conversation are both off-screen.
        ctx.slots.inject('shell.overlay', () => {
          try {
            return ctx.slots.register({ name: 'shell.overlay', id: 'aurafolio-attn', order: 1000 }, AttentionWatcher)
          } catch (err) {
            console.error('[aurafolio] attention watcher registration failed', err)
            return () => {}
          }
        })

        // The bunny: frame-wide slot, but its host is portaled into <body> and
        // anchored to the conversation area by measurement. It renders nothing
        // (and keeps no node) when the feature is off, another panel is selected,
        // or no session is open.
        ctx.slots.inject('shell.overlay', () => {
          try {
            return ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'aurafolio-bunny',
                order: 1001,
                inject: () => ({ prefs: ctx.aurafolio && ctx.aurafolio.prefs }),
              },
              BunnyCompanion,
            )
          } catch (err) {
            console.error('[aurafolio] bunny registration failed', err)
            return () => {}
          }
        })

        // Assertion hooks: the layout rule is pure, and the live facts are read
        // from the DOM, so a probe can verify "exists / state / theme / does not
        // cover the composer" without clicking through the UI.
        try {
          window.__aurafBunny = () => {
            const host = document.getElementById(BUNNY_HOST_ID)
            const rect = host ? host.getBoundingClientRect() : null
            return {
              enabled: bunnyRuntime.enabled,
              reason: bunnyRuntime.reason,
              state: bunnyRuntime.state,
              theme: bunnyRuntime.theme,
              current: bunnyRuntime.current,
              running: bunnyRuntime.running,
              subagents: bunnyRuntime.subagents,
              pending: bunnyRuntime.pending,
              unread: bunnyRuntime.unread,
              visible: bunnyRuntime.visible,
              reducedMotion: bunnyRuntime.reducedMotion,
              layout: bunnyRuntime.layout,
              host: !!host,
              style: !!document.getElementById(BUNNY_STYLE_ID),
              nodes: document.querySelectorAll('[' + BUNNY_ATTR + ']').length,
              rect: rect
                ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }
                : null,
              hover: host ? host.getAttribute('data-bunny-hover') : null,
            }
          }
          window.__aurafBunnyLayout = bunnyLayoutFor
        } catch (_noWindow) {
          /* non-browser harness */
        }

        ctx.slots.inject('conversation.session.header.actions', () => {
          try {
            return ctx.slots.register(
              { name: 'conversation.session.header.actions', id: 'aurafolio-receipt', order: -10 },
              ReceiptChip,
            )
          } catch (err) {
            console.error('[aurafolio] receipt chip registration failed', err)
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
          const motionOn = !prefs || typeof prefs.get !== 'function' || prefs.get().motion !== false
          let current = ''
          try {
            current = (props && props.sessionId) || window.__aurafLastSession || ''
          } catch (_noWindow) {}
          // One seen baseline per project feeds the green state (a finished result
          // nobody has looked at). Read here, not inside indicatorFor, so the pure
          // function can be tested with a plain object.
          const seenMap = {}
          for (const workspace of items) seenMap[workspace.workspaceId] = seenAtOf(workspace.workspaceId)
          const seenNow = Date.now()
          const rows = items
            .map((workspace) => {
              let latest = null
              for (const sessionId of workspace.sessionIds || []) {
                const session = byId[sessionId]
                if (!session) continue
                // Blank rows say only "新会话": useless in a switcher, so skip them.
                if (session.blank === true) continue
                const title = shortTitle(session)
                if (title === '新会话' || title === '') continue
                const at = updatedAtMs(session)
                if (latest === null || at > latest.at) latest = { id: sessionId, at, session, title }
              }
              return { workspace, latest, indicator: indicatorFor(workspace, byId, statusMap, seenMap, seenNow) }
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
          if (deck.length === 0) return null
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
              })),
            }
          } catch (_noWindow) {}
          const signature = allRows
            .map(
              (row) =>
                row.workspace.workspaceId + ':' + row.latest.id + ':' +
                ((row.indicator && row.indicator.kind) || 'idle'),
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
              'display:flex;align-items:center;gap:6px;margin-bottom:6px;font-weight:600;color:#f2c94c'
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
            if (!open) return undefined
            const anchor = deckRef.current
            if (!anchor) return undefined
            const rect = anchor.getBoundingClientRect()
            const menu = document.createElement('div')
            menu.setAttribute('data-auraf-deck-menu', 'true')
            menu.style.cssText =
              'position:fixed;left:' + Math.round(rect.left) + 'px;top:' + Math.round(rect.bottom + 6) + 'px;' +
              // Exactly six rows fit; a seventh makes the list scroll inside itself.
              'z-index:900;min-width:300px;max-height:188px;overflow-y:auto;' +
              'overscroll-behavior:contain;scrollbar-gutter:stable;' +
              'padding:4px;border-radius:10px;' +
              'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);' +
              'box-shadow:0 18px 32px -22px rgba(0,0,0,.7);color:var(--dsw-alias-label-primary)'
            for (const row of allRows) {
              const indicator = row.indicator || { kind: 'idle', label: '' }
              const item = document.createElement('button')
              item.type = 'button'
              item.title =
                projectLabel(row.workspace) + (indicator.label ? ' · ' + indicator.label : '')
              item.style.cssText =
                'display:flex;gap:10px;align-items:center;width:100%;height:30px;box-sizing:border-box;' +
                'padding:0 8px;border:none;border-radius:6px;background:transparent;' +
                'color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;text-align:left;cursor:pointer'
              // The switcher carries the same three states as the capsule: a list
              // that cannot say "this one is working / waiting / new" makes the
              // user open each session to find out.
              const dot = document.createElement('span')
              dot.className = 'auraf-ind'
              dot.setAttribute('aria-hidden', 'true')
              dot.dataset.kind = indicator.kind
              dot.dataset.motion = motionOn ? 'on' : 'off'
              dot.title = indicator.label || ''
              // Idle/stale rows keep the dot's width (invisible) so the list does
              // not shift when a state changes while the menu is open.
              if (indicator.kind !== 'ask' && indicator.kind !== 'running' && indicator.kind !== 'new') {
                dot.style.visibility = 'hidden'
              }
              item.appendChild(dot)
              const name = document.createElement('span')
              name.textContent = projectLabel(row.workspace)
              name.style.cssText =
                'flex:none;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
                'color:var(--dsw-alias-label-secondary);font-size:11px'
              const title = document.createElement('span')
              title.textContent =
                (indicator.kind === 'ask' ? '待决策 · ' : '') +
                (row.latest.title || shortTitle(row.latest.session))
              title.style.cssText =
                'flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
              item.append(name, title)
              item.addEventListener('mouseenter', () => {
                item.style.background = 'var(--dsw-alias-bg-layer-2)'
              })
              item.addEventListener('mouseleave', () => {
                item.style.background = 'transparent'
              })
              item.addEventListener('click', () => {
                setOpen(false)
                // A yellow row means "answer this", so it opens the waiting
                // session; every other row still opens the newest session.
                const target =
                  indicator.kind === 'ask' && indicator.sessionId ? indicator.sessionId : row.latest.id
                flyIntoView(openSession, anchor.getBoundingClientRect(), target)
              })
              menu.appendChild(item)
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
            document.body.appendChild(menu)
            return () => {
              if (closeTimer.current) clearTimeout(closeTimer.current)
              if (menu.parentNode) menu.parentNode.removeChild(menu)
            }
          }, [open, signature])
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
                if (!hoverAsk.current) setOpen(true)
              },
              onBlur: () => {
                setOpen(false)
                closeAskCard()
              },
              style: { position: 'relative' },
            },
            deck.map((row, index) => {
              // A capsule is the only thing visible before opening the deck, and
              // each pill carries its own workspace state.
              const indicator = row.indicator || { kind: 'idle', label: '' }
              const stateText = indicator.label || ''
              const title =
                projectLabel(row.workspace) + ' · ' + (row.latest.title || shortTitle(row.latest.session)) +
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
                    projectLabel(row.workspace) + '：' + (row.latest.title || shortTitle(row.latest.session)) +
                    (stateText ? '，' + stateText : ''),
                  onMouseEnter: (event) => {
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
                    if (indicator.kind === 'ask') openAsk(indicator, event.currentTarget)
                  },
                  onBlur: () => {
                    if (indicator.kind === 'ask') leaveAsk()
                  },
                  onClick: (event) => {
                    const node = event.currentTarget
                    const rect = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null
                    closeAskCard()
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
                // Every slab names its project: three overlapping pills still have room,
                // and a switcher you cannot read is a switcher you do not use.
                h('span', { className: 'auraf-mini-label' }, projectLabel(row.workspace)),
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

        // Phone access lives where features are looked for: the left rail, right
        // under 项目栈 — not in a tray menu. It is one entry: both connection
        // modes are a choice inside the panel. The `remotePanel` gate disposes and
        // reinjects the row at most once, so a prefs echo cannot duplicate it.
        let phoneEntriesDispose = null
        let phoneEntriesMounted = false
        const phoneEntries = [{ id: REMOTE_PANEL_ID, order: 31, label: '手机远程', icon: PhoneIcon }]
        const mountPhoneEntries = () => {
          if (phoneEntriesMounted) return
          phoneEntriesMounted = true
          try {
            phoneEntriesDispose = ctx.slots.inject('sidebar.panellist', () => {
              const registered = []
              for (const entry of phoneEntries) {
                try {
                  registered.push(
                    ctx.slots.register(
                      { name: 'sidebar.panellist', id: entry.id, order: entry.order, label: () => entry.label },
                      entry.icon,
                    ),
                  )
                } catch (err) {
                  console.error('[aurafolio] ' + entry.label + ' sidebar entry failed', err)
                }
              }
              return () => {
                for (const dispose of registered) {
                  try {
                    dispose()
                  } catch (_disposed) {}
                }
              }
            })
          } catch (err) {
            phoneEntriesDispose = null
            phoneEntriesMounted = false
            console.error('[aurafolio] phone sidebar entries inject failed', err)
          }
        }
        const unmountPhoneEntries = () => {
          if (!phoneEntriesMounted) return
          phoneEntriesMounted = false
          const dispose = phoneEntriesDispose
          phoneEntriesDispose = null
          if (typeof dispose !== 'function') return
          try {
            dispose()
          } catch (err) {
            console.error('[aurafolio] phone sidebar entries dispose failed', err)
          }
        }
        // Without a preference store there is no gate: keep the entries as they were.
        const featurePrefs = ctx.aurafolio && ctx.aurafolio.prefs
        const remotePanelOn = (snapshot) => !snapshot || snapshot.remotePanel !== false
        if (!featurePrefs || typeof featurePrefs.get !== 'function' || remotePanelOn(featurePrefs.get())) {
          mountPhoneEntries()
        }
        if (featurePrefs && typeof featurePrefs.subscribe === 'function') {
          ctx.effect(
            () =>
              featurePrefs.subscribe((snapshot) => {
                if (remotePanelOn(snapshot)) mountPhoneEntries()
                else unmountPhoneEntries()
              }),
            'aurafolio: 手机远程 sidebar gate',
          )
        }
      },
    }
  },
})
