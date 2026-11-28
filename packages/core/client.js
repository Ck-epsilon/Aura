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
// read them through prefs. Defaults: the safe/visible ones are on; planFirst
// changes the agent's first reply, so it starts off.
const DEFAULTS = {
  railLayers: 6,
  motion: true,
  resumeCard: true,
  evidenceReceipts: true,
  skillLibrary: true,
  planFirst: false,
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

    /** Browser-local display preferences with a tiny subscribe API. */
    function createPrefs() {
      const listeners = new Set()
      let current = { ...DEFAULTS }
      try {
        const raw = window.localStorage.getItem(PREFS_KEY)
        if (raw) current = { ...DEFAULTS, ...JSON.parse(raw) }
      } catch (_read) {
        /* storage unavailable: keep defaults */
      }
      const snapshot = () => current
      return {
        get: snapshot,
        set(patch) {
          current = { ...current, ...patch }
          try {
            window.localStorage.setItem(PREFS_KEY, JSON.stringify(current))
          } catch (_write) {
            /* storage unavailable: in-memory only */
          }
          for (const listener of listeners) {
            try {
              listener(current)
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
        ctx.provide('aurafolio', {
          version: VERSION,
          formatRelative,
          shortPath,
          prefs: createPrefs(),
        })
      },
    }
  },
})
