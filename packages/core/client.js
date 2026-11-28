/**
 * AuraFolio core — Client half.
 *
 * Provides the `aurafolio` client service: version facts, formatting helpers and
 * the display-preference store that every other AuraFolio package reads through.
 * Preferences are browser-local (localStorage) on purpose: they change how the
 * app looks, never what the Host does, so they cost no protocol surface.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/core',
  factory() {
    const VERSION = '0.1.0'
    const MINUTE = 60000
    const HOUR = 3600000
    const DAY = 86400000
    const PREFS_KEY = 'aurafolio.prefs'
// railLayers doubles as the cap on the deck's physical thickness (the rail scales
// it by the number of files in a drawer); 6 lets a 40-file drawer read as a stack.
// Feature toggles live here too: the settings page shows them, the other packages
// read them through prefs. Only switches that still change behavior are listed;
// the P22 silent-memory refactor retired resumeCard / evidenceReceipts /
// skillLibrary / planFirst (they only edited a brief that is no longer composed).
const DEFAULTS = {
  railLayers: 6,
  motion: true,
  remotePanel: true,
}

    /**
     * Relative time in Chinese, matching the rail footer copy.
     *
     * "昨天" is a *calendar* claim, not an elapsed-time one: the old `delta < 2d`
     * rule called a 47-hour-old session "昨天" although it happened two days ago.
     * Compare local calendar days instead, and keep the elapsed wording within
     * the current day.
     */
    function formatRelative(ts, now = Date.now()) {
      if (!Number.isFinite(ts)) return ''
      const delta = now - ts
      if (delta < MINUTE) return '刚刚'
      const startOfDay = (value) => {
        const d = new Date(value)
        return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
      }
      const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY)
      if (days === 0) {
        return delta < HOUR ? Math.floor(delta / MINUTE) + ' 分钟前' : Math.floor(delta / HOUR) + ' 小时前'
      }
      if (days === 1) return '昨天'
      if (days < 7) return days + ' 天前'
      const d = new Date(ts)
      return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
    }

    /** Keep the tail of a long path; the Rail shows the tail, tooltip carries the whole. */
    function shortPath(path, max = 32) {
      if (typeof path !== 'string') return ''
      return path.length <= max ? path : '…' + path.slice(-(max - 1))
    }

    /**
     * Feature registry. Packages declare the display features the settings page
     * lists, so settings renders the registry instead of hardcoding toggles. A
     * repeated id keeps its original position and takes the latest definition.
     */
    function createFeatures() {
      const order = []
      const byId = new Map()
      return {
        register(def) {
          if (!def || typeof def.id !== 'string' || def.id === '') return
          const entry = {
            id: def.id,
            label: typeof def.label === 'string' && def.label !== '' ? def.label : def.id,
            hint: typeof def.hint === 'string' ? def.hint : '',
            default: def.default !== false,
          }
          if (!byId.has(def.id)) order.push(def.id)
          byId.set(def.id, entry)
        },
        list() {
          return order.map((id) => ({ ...byId.get(id) }))
        },
        /** Fallbacks for feature keys the user never chose, in registration order. */
        defaults() {
          const out = {}
          for (const id of order) out[id] = byId.get(id).default
          return out
        },
      }
    }

    /**
     * Browser-local display preferences with a tiny subscribe API. Only values the
     * user chose are persisted: DEFAULTS and the feature registry supply the rest,
     * so a registered feature's declared default applies until its switch is used.
     */
    function createPrefs(featureDefaults) {
      const listeners = new Set()
      let stored = {}
      try {
        const raw = window.localStorage.getItem(PREFS_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object') stored = parsed
        }
      } catch (_read) {
        /* storage unavailable: keep defaults */
      }
      const registeredDefaults = () => {
        try {
          return typeof featureDefaults === 'function' ? featureDefaults() || {} : {}
        } catch (_defaults) {
          return {}
        }
      }
      // A stored choice always wins. Otherwise the registry's declaration wins
      // over DEFAULTS for the keys it owns, and DEFAULTS covers everything else.
      const snapshot = () => {
        const registered = registeredDefaults()
        const base = { ...DEFAULTS }
        for (const key of Object.keys(registered)) delete base[key]
        const next = { ...base, ...stored }
        for (const key of Object.keys(registered)) {
          if (next[key] === undefined) next[key] = registered[key]
        }
        return next
      }
      return {
        get: snapshot,
        set(patch) {
          stored = { ...stored, ...patch }
          try {
            window.localStorage.setItem(PREFS_KEY, JSON.stringify(stored))
          } catch (_write) {
            /* storage unavailable: in-memory only */
          }
          const next = snapshot()
          for (const listener of listeners) {
            try {
              listener(next)
            } catch (_listener) {
              /* a broken listener must not stop the others */
            }
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    return {
      apply(ctx) {
        const features = createFeatures()
        ctx.provide('aurafolio', {
          version: VERSION,
          formatRelative,
          shortPath,
          prefs: createPrefs(() => features.defaults()),
          features: {
            register: (def) => features.register(def),
            list: () => features.list(),
          },
        })
      },
    }
  },
})
