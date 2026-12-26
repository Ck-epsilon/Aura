/**
 * AuraFolio core — Client half.
 *
 * Provides the `aurafolio` client service: version facts, formatting helpers,
 * the browser-local preference store every other AuraFolio package reads, and
 * the synthesized sound cues that Rail and Settings share.
 * Preferences and audio stay in this browser on purpose: they never change what
 * the Host does, so they cost no protocol surface.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/core',
  factory() {
    const VERSION = '0.3.5'
    const MINUTE = 60000
    const HOUR = 3600000
    const DAY = 86400000
    const MAX_DATE_MS = 8640000000000000
    const PREFS_KEY = 'aurafolio.prefs'
// railLayers caps the deck's physical thickness (3..8); six is the default.
// sound/soundVolume gate and scale the two synthesized cues (0..100, 60 default).
// Theme lives in the theme service; workspace documents live in @aurafolio/handoff.
// Unknown keys in an older localStorage snapshot are deliberately ignored.
const DEFAULTS = {
  railLayers: 6,
  motion: true,
  sound: true,
  soundVolume: 60,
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
      // Number.isFinite alone lets enormous values through, then Date returns
      // NaN getters and the UI paints "NaN-NaN". Check the actual Date limits
      // for both operands before doing any date arithmetic.
      const validDateMs = (value) =>
        typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_DATE_MS
      if (!validDateMs(ts) || !validDateMs(now)) return ''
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
     * Browser-local display preferences with a tiny subscribe API. Only values the
     * user chose are persisted; DEFAULTS supply the rest.
     */
    function createPrefs() {
      const listeners = new Set()
      let stored = { motion: true, railLayers: DEFAULTS.railLayers, sound: DEFAULTS.sound, soundVolume: DEFAULTS.soundVolume }
      try {
        const raw = window.localStorage.getItem(PREFS_KEY)
        const parsed = raw ? JSON.parse(raw) : null
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.motion === 'boolean') stored.motion = parsed.motion
          const layers = Number(parsed.railLayers)
          if (Number.isInteger(layers) && layers >= 3 && layers <= 8) stored.railLayers = layers
          if (typeof parsed.sound === 'boolean') stored.sound = parsed.sound
          const volume = Number(parsed.soundVolume)
          if (Number.isInteger(volume) && volume >= 0 && volume <= 100) stored.soundVolume = volume
        }
      } catch (_read) { /* unavailable or malformed storage: defaults */ }
      const snapshot = () => ({ ...stored })
      return {
        get: snapshot,
        set(patch) {
          if (!patch || typeof patch !== 'object') return snapshot()
          if (typeof patch.motion === 'boolean') stored.motion = patch.motion
          const layers = Number(patch.railLayers)
          if (Number.isInteger(layers) && layers >= 3 && layers <= 8) stored.railLayers = layers
          if (typeof patch.sound === 'boolean') stored.sound = patch.sound
          const volume = Number(patch.soundVolume)
          if (Number.isInteger(volume) && volume >= 0 && volume <= 100) stored.soundVolume = volume
          try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(stored)) } catch (_write) {}
          const next = snapshot()
          for (const listener of [...listeners]) { try { listener(next) } catch (_listener) {} }
          return next
        },
        subscribe(listener) {
          if (typeof listener !== 'function') return () => {}
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    // ---- 提示音：两组木槌式三音，全部在浏览器里合成 -----------------------------
    // Apple 的 “Tri-tone” 是上行 1–5–8 的分解三音（Kelly Jacklin 为 SoundJam MP
    // 写的马林巴素材），不是乐理里的增四度。这里借它的三件事：三个音、敲击后的
    // 自然衰减、用简单频率比例构建两种不同的张力。不采样，不加载文件，不联网。
    //
    //   complete  D4–A4–D5  1–5–8。中音是根音与八度频率的算术中点
    //                        (1+2)/2 = 3/2，两段比例是 3:2 与 4:3，最后
    //                        落在根音的八度；节奏较松弛，余韵更长，是“尘埃落定”。
    //   decision  D4–G♯4–D5 1–♯4–8。首尾同上，中间降半音：D–G♯ 是三全音，
    //                        G♯–D 又跨一个三全音。中音改为几何中点 √2，
    //                        把八度正好均分为两个 600 音分的张力。更短、更干的余韵和略多的
    //                        4 倍/9.2 倍非谐分音，给出“还差你一句”的悬停感，
    //                        而不是刺耳报警。它与完成音共享根音、轮廓和音色，
    //                        把“确定”的五度改成“未定”的三全音，同族又绝不混淆。
    //
    // 每个音用正弦基波加非谐分音（约 3.94× 与 9.2×，参考被调校的木槌／
    // 马林巴棒高次模态；是合成近似，不是采样或声学复刻，高次分音衰减更快）。
    // 软起音 4 ms 防咔哒，指数衰减后线性收尾；每音基波
    // 峰值 0.23–0.27，即使三音叠响、音量 100 也离满刻度留有余量。音量是线性
    // 振幅系数，不是经过校准的“响度”承诺；默认 60，可调到静音。
    const CUE_SPECS = {
      complete: {
        notes: [
          { ratio: 1, at: 0, gain: 0.24, tau: 0.22, ring: 0.95 },
          { ratio: 1.5, at: 0.125, gain: 0.23, tau: 0.22, ring: 0.95 },
          { ratio: 2, at: 0.245, gain: 0.27, tau: 0.25, ring: 1.10 },
        ],
        partials: [
          { ratio: 1, gain: 1, tauScale: 1 },
          { ratio: 3.94, gain: 0.15, tauScale: 0.42 },
          { ratio: 9.2, gain: 0.035, tauScale: 0.20 },
        ],
      },
      decision: {
        notes: [
          { ratio: 1, at: 0, gain: 0.24, tau: 0.10, ring: 0.48 },
          { ratio: Math.SQRT2, at: 0.090, gain: 0.23, tau: 0.09, ring: 0.48 },
          { ratio: 2, at: 0.190, gain: 0.26, tau: 0.15, ring: 0.68 },
        ],
        partials: [
          { ratio: 1, gain: 1, tauScale: 1 },
          { ratio: 3.94, gain: 0.22, tauScale: 0.42 },
          { ratio: 9.2, gain: 0.060, tauScale: 0.20 },
        ],
      },
    }
    const CUE_ATTACK = 0.004
    const CUE_RELEASE = 0.02

    function midiFrequency(midi) {
      return 440 * Math.pow(2, (midi - 69) / 12)
    }

    // D4 in the A4=440 equal-tempered reference. The three frequencies are
    // built relative to this root: exact 1 : 3/2 : 2 and 1 : √2 : 2. That keeps
    // the arithmetic/geometric-midpoint contrast audible and verifiable; the
    // completion's "A4" is 440.50 Hz, two cents above the piano's A4.
    const CUE_ROOT_HZ = midiFrequency(62)

    function cueSpec(kind) {
      return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(CUE_SPECS, kind) ? CUE_SPECS[kind] : null
    }

    function cueVolume(snapshot) {
      const value = Number(snapshot && snapshot.soundVolume)
      if (!Number.isFinite(value)) return 0.6
      return Math.max(0, Math.min(1, value / 100))
    }

    /**
     * The shared lazy AudioContext. `play` is for automatic events and never
     * queues a cue for a later gesture; `preview` is called from Settings inside
     * a click, where it may resume the context and then sound. One master gain
     * scales both; turning sound off fades anything still ringing.
     */
    function createSoundService(prefs) {
      let context = null
      let master = null
      let active = null
      let disposed = false
      let unavailable = false

      function audioContextClass() {
        if (typeof window === 'undefined') return null
        const Ctor = window.AudioContext || window.webkitAudioContext
        return typeof Ctor === 'function' ? Ctor : null
      }

      function ensureContext() {
        if (disposed || unavailable) return null
        if (context) return context
        const Ctor = audioContextClass()
        if (!Ctor) { unavailable = true; return null }
        let created = null
        try { created = new Ctor({ latencyHint: 'interactive' }) }
        catch (_options) { try { created = new Ctor() } catch (_unsupported) {} }
        if (!created) { unavailable = true; return null }
        try {
          master = created.createGain()
          master.gain.value = cueVolume(prefs.get())
          master.connect(created.destination)
          context = created
          return context
        } catch (_graph) {
          unavailable = true
          try { created.close() } catch (_close) {}
          master = null
          return null
        }
      }

      function stopVoice(voice, now) {
        if (!voice) return
        try {
          voice.output.gain.cancelScheduledValues(now)
          voice.output.gain.setTargetAtTime(0, now, 0.012)
        } catch (_fade) {}
        for (const osc of voice.oscillators) {
          try { osc.stop(now + 0.06) } catch (_stop) {}
        }
      }

      function cutActive() {
        if (!context || !active) return
        const voice = active
        active = null
        stopVoice(voice, context.currentTime)
      }

      function setMasterVolume() {
        if (!context || !master) return
        const now = context.currentTime
        const value = cueVolume(prefs.get())
        try {
          master.gain.cancelScheduledValues(now)
          master.gain.setValueAtTime(value, now)
        } catch (_set) {
          try { master.gain.value = value } catch (_value) {}
        }
      }

      function schedule(kind) {
        if (disposed || !context || !master || context.state !== 'running') return false
        const spec = cueSpec(kind)
        if (!spec) return false
        setMasterVolume()
        cutActive()
        const ctx = context
        const start = ctx.currentTime + 0.012
        let output = null
        try {
          output = ctx.createGain()
          output.gain.setValueAtTime(1, start)
          output.connect(master)
        } catch (_cueGain) { return false }
        const voice = { output, oscillators: [], remaining: 0 }
        for (const note of spec.notes) {
          for (const partial of spec.partials) {
            try {
              const osc = ctx.createOscillator()
              const gain = ctx.createGain()
              const at = start + note.at
              const peak = note.gain * partial.gain
              const tau = note.tau * partial.tauScale
              const releaseAt = at + note.ring
              osc.type = 'sine'
              osc.frequency.setValueAtTime(CUE_ROOT_HZ * note.ratio * partial.ratio, at)
              gain.gain.setValueAtTime(0, at)
              gain.gain.linearRampToValueAtTime(peak, at + CUE_ATTACK)
              gain.gain.setTargetAtTime(0, at + CUE_ATTACK, tau)
              // setTargetAtTime never reaches zero. Cut at the known envelope
              // value and release linearly; this also lets the oscillator stop.
              gain.gain.setValueAtTime(peak * Math.exp(-(note.ring - CUE_ATTACK) / tau), releaseAt)
              gain.gain.linearRampToValueAtTime(0, releaseAt + CUE_RELEASE)
              osc.connect(gain)
              gain.connect(output)
              osc.start(at)
              osc.stop(releaseAt + CUE_RELEASE + 0.02)
              voice.remaining += 1
              voice.oscillators.push(osc)
              osc.onended = () => {
                try { osc.disconnect() } catch (_oscDisconnect) {}
                try { gain.disconnect() } catch (_gainDisconnect) {}
                voice.remaining -= 1
                if (voice.remaining <= 0) {
                  try { voice.output.disconnect() } catch (_outDisconnect) {}
                  if (active === voice) active = null
                }
              }
            } catch (_partial) { /* a limited Web Audio implementation loses one partial, not the cue */ }
          }
        }
        if (voice.remaining > 0) active = voice
        return voice.remaining > 0
      }

      const stopWatching = prefs.subscribe((next) => {
        if (!context || !master) return
        const target = cueVolume(next)
        try { master.gain.setTargetAtTime(target, context.currentTime, 0.015) } catch (_fade) {}
        if (next.sound === false) cutActive()
      })

      return {
        play(kind) {
          if (disposed || !cueSpec(kind)) return false
          const current = prefs.get()
          if (current.sound === false || cueVolume(current) <= 0) return false
          if (!context) return false
          // If the tab was suspended, ask the browser to resume but do NOT store
          // this event. A cue that arrives after the gesture is worse than none.
          if (context.state !== 'running') {
            try {
              const resumed = context.resume()
              if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
            } catch (_resume) {}
            return false
          }
          return schedule(kind)
        },
        preview(kind) {
          if (disposed || !cueSpec(kind) || cueVolume(prefs.get()) <= 0) return false
          // Preview is allowed while sound is already off. If it was on, turning
          // it off (or reaching zero volume) before a pending resume settles
          // withdraws this preview instead of starting a voice behind the switch.
          const allowedWhileOff = prefs.get().sound === false
          const ctx = ensureContext()
          if (!ctx) return false
          if (ctx.state === 'running') return schedule(kind)
          try {
            const resumed = ctx.resume()
            if (resumed && typeof resumed.then === 'function') {
              resumed.then(() => {
                const current = prefs.get()
                if (!disposed && context === ctx && ctx.state === 'running'
                  && (allowedWhileOff || current.sound !== false) && cueVolume(current) > 0) schedule(kind)
              }, () => {})
            }
          } catch (_resume) { return false }
          return true
        },
        unlock() {
          if (disposed) return false
          const current = prefs.get()
          if (current.sound === false || cueVolume(current) <= 0) return false
          const ctx = ensureContext()
          if (!ctx) return false
          if (ctx.state !== 'running') {
            try {
              const resumed = ctx.resume()
              if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
            } catch (_resume) {}
          }
          return true
        },
        supported() {
          if (disposed || unavailable) return false
          return Boolean(audioContextClass())
        },
        dispose() {
          if (disposed) return
          disposed = true
          try { stopWatching() } catch (_unsubscribe) {}
          cutActive()
          const old = context
          context = null
          master = null
          if (old && typeof old.close === 'function') {
            try {
              const closing = old.close()
              if (closing && typeof closing.catch === 'function') closing.catch(() => {})
            } catch (_close) {}
          }
        },
      }
    }

    /** Browsers need one user gesture before the shared AudioContext may make sound. */
    function installSoundUnlock(sounds) {
      if (typeof document === 'undefined') return () => {}
      const unlock = () => {
        try { sounds.unlock() } catch (_unlock) {}
      }
      document.addEventListener('pointerdown', unlock, true)
      document.addEventListener('keydown', unlock, true)
      return () => {
        document.removeEventListener('pointerdown', unlock, true)
        document.removeEventListener('keydown', unlock, true)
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

    // ---- 官方桌面登录：把授权链接交给系统浏览器 --------------------------------
    // 官方 Desktop 的 main 进程在账号进入 waiting-browser 时用 shell.openExternal
    // 打开授权链接。Folio 的界面直接运行官方 account 插件，主进程这一小段适配
    // 通过官方 account-ui/change 扩展点接回 Tauri 的窄桥；不预开空白窗口，也不在
    // WebView 内再建标签页。URL 的校验和打开都在 Rust 侧完成。
    const DSH_DESKTOP_ACCOUNT_BRIDGE = 'account-browser-open'
    const DSH_DESKTOP_BROWSER_TIMEOUT_MS = 15000

    /** 从官方 accountUi 快照取出当前待授权的尝试，并按官方 Desktop 的规则附上主题。 */
    function desktopLoginAttempt(state, colorScheme) {
      const attempt = state && state.view && state.view.attempt
      if (!attempt || attempt.phase !== 'waiting-browser'
        || typeof attempt.id !== 'string' || typeof attempt.authorizeUrl !== 'string') return null
      let url
      try { url = new URL(attempt.authorizeUrl) } catch (_invalidAuthorizeUrl) { return null }
      url.searchParams.set('theme', colorScheme === 'dark' ? 'dark' : 'light')
      return { id: attempt.id, url: url.href }
    }

    /**
     * 每次登录尝试只交给桥一次；重复的账号快照不会反复打开浏览器。
     * 桥尚未挂载时保留这次尝试，等它可用再打开；等待期间登录已取消或过期就丢弃。
     */
    function createDesktopAccountBrowser({ readBridge, colorScheme, retryMs = 150 }) {
      let opened
      let pending
      let retry
      let active
      let disposed = false

      function forgetAttempt() {
        if (active) {
          active.abort()
          active = undefined
        }
      }

      function flush() {
        if (disposed || pending === undefined) return
        const bridge = readBridge()
        if (!bridge || typeof bridge.enqueue !== 'function') {
          if (retry === undefined) retry = setTimeout(() => { retry = undefined; flush() }, retryMs)
          return
        }
        const attempt = pending
        pending = undefined
        opened = attempt.id
        forgetAttempt()
        const controller = typeof AbortController === 'function' ? new AbortController() : undefined
        active = controller
        try {
          const result = bridge.enqueue({ op: DSH_DESKTOP_ACCOUNT_BRIDGE, url: attempt.url },
            DSH_DESKTOP_BROWSER_TIMEOUT_MS, controller && controller.signal)
          if (result && typeof result.catch === 'function') result.catch(() => {})
        } catch (_bridgeFailed) {}
      }

      return {
        observe(state) {
          const attempt = desktopLoginAttempt(state, colorScheme())
          if (attempt === null) {
            pending = undefined
            if (retry !== undefined) {
              clearTimeout(retry)
              retry = undefined
            }
            forgetAttempt()
          } else if (attempt.id !== opened) {
            forgetAttempt()
            pending = attempt
          }
          flush()
        },
        dispose() {
          disposed = true
          pending = undefined
          if (retry !== undefined) clearTimeout(retry)
          retry = undefined
          forgetAttempt()
        },
      }
    }

    return {
      __test: { desktopLoginAttempt, createDesktopAccountBrowser },
      apply(ctx) {
        const prefs = createPrefs()
        const sounds = createSoundService(prefs)
        ctx.provide('aurafolio', {
          version: VERSION,
          formatRelative,
          shortPath,
          prefs,
          sounds,
        })
        // 手机一打开页面就要生效（core 是 immediately 层），不必等任何面板。
        ctx.effect(() => installMobileComposerEnter())
        ctx.effect(() => installSoundUnlock(sounds))
        ctx.effect(() => () => sounds.dispose())
        if (typeof window !== 'undefined' && window.__AURAFOLIO_DESKTOP__ === true) {
          ctx.inject(['accountUi', 'theme'], (scope) => {
            scope.effect(() => {
              const browser = createDesktopAccountBrowser({
                readBridge: () => window.__aurafBridge,
                colorScheme: () => scope.theme.getTheme().active.colorScheme,
              })
              const update = state => browser.observe(state)
              const off = scope.on('account-ui/change', update)
              update(scope.accountUi.getSnapshot())
              return () => {
                off()
                browser.dispose()
              }
            }, 'aurafolio: official desktop account browser')
          })
        }
      },
    }
  },
})
