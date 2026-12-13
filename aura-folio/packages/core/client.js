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

    // ---- 移动端 Enter：换行而不是提交 -----------------------------------------
    // DSH 的 composer 只有两条 Enter 语义：提交，与 Shift+Enter 换行
    // （dsh-client-ui-conversation/src/client/input/editor/keymap.ts:258-281）。
    // 手机软键盘没有 Shift 修饰键，于是它的换行键永远落进提交分支——手机上写不出
    // 第二行。这里在捕获阶段把那一下按键接管下来，原样改写成一次 Shift+Enter
    // 交给编辑器自己的换行路径；发送只留 ▶ 按钮，桌面行为一点不动。
    const COMPOSER_INPUT = '[data-composer-input]'
    const COMPOSER_OVERLAY = '[data-composer-overlay]'
    const MOBILE_UA = /Android|iPhone|iPad|iPod/i
    // Safari 在 compositionend 之后才投递“收尾”的那一次 Enter；多守一会儿，
    // 免得选词用的回车变成换行（DSH 自己的 keymap 用 10ms，移动端时序更慢）。
    const COMPOSITION_GRACE_MS = 20

    /** 与 DSH 的 isMobileDevice 同一判据，按每次按键求值（不缓存，便于换机同页）。 */
    function isMobileDevice() {
      if (typeof navigator === 'undefined') return false
      if (MOBILE_UA.test(navigator.userAgent || '')) return true
      return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
    }

    /** 命令菜单/提及列表打开时 Enter 属于那一层（选中高亮项），不归这里管。 */
    function composerMenuOpen() {
      const overlay = document.querySelector(COMPOSER_OVERLAY)
      if (overlay === null) return false
      // 槽位本身常驻（里面有个 hidden 占位 span），所以不能按子节点数量判断；
      // 弹层要么带 listbox/menu 角色，要么至少挂出看得见的文字。
      if (overlay.querySelector('[role="listbox"], [role="menu"]') !== null) return true
      return overlay.innerText.trim() !== ''
    }

    /** 软键盘的“纯换行键”：没有 Shift/Ctrl/Alt/Meta 修饰。 */
    function isPlainReturn(event) {
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
      // 少数输入法把回车报成 Unidentified，但 keyCode 仍是 13。
      return event.key === 'Enter' || (event.key === 'Unidentified' && event.keyCode === 13)
    }

    /**
     * 把移动设备上的 Enter 改写成 Shift+Enter（DSH 自己的换行手势）。
     *
     * 捕获阶段：composer 的 keymap 挂在编辑器根节点的冒泡监听上，冒泡阶段再拦
     * 就已经提交了。改写出来的事件复用同一个 key，`shiftKey` 置真，让 composer
     * 沿自己的“Shift+Enter 放行”分支走到 @lexical/plain-text 的换行默认。
     *
     * @returns 卸载函数
     */
    function installMobileComposerEnter() {
      if (typeof document === 'undefined') return () => {}
      let composingUntil = 0
      let replaying = false
      const onCompositionEnd = () => { composingUntil = Date.now() + COMPOSITION_GRACE_MS }
      const onKeyDown = (event) => {
        if (replaying || event.defaultPrevented) return
        if (!isPlainReturn(event) || event.isComposing || event.keyCode === 229) return
        if (Date.now() < composingUntil) return
        if (!isMobileDevice() || composerMenuOpen()) return
        const target = event.target
        if (!(target instanceof HTMLElement) || target.closest(COMPOSER_INPUT) === null) return
        event.preventDefault()
        // 同时挡住冒泡路径：编辑器根节点上的 keymap 不能再看到这一下。
        event.stopImmediatePropagation()
        replaying = true
        try {
          target.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter',
            code: event.code === '' ? 'Enter' : event.code,
            keyCode: 13,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
            composed: true,
          }))
        } finally {
          replaying = false
        }
      }
      document.addEventListener('compositionend', onCompositionEnd, true)
      document.addEventListener('keydown', onKeyDown, true)
      return () => {
        document.removeEventListener('compositionend', onCompositionEnd, true)
        document.removeEventListener('keydown', onKeyDown, true)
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
        // 手机一打开页面就要生效（core 是 immediately 层），不必等任何面板。
        ctx.effect(() => installMobileComposerEnter())
      },
    }
  },
})
