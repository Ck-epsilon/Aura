/**
 * AuraFolio theme — Client half.
 *
 * Token layer only. The visible receipt moved to `@aurafolio/rail` in M0 so
 * this package stays a pure palette: removing it restores the shipped colors
 * with no other visual trace.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/theme',
  factory() {
    /** Token-name to { light, dark } pairs; a bare string throws at this boundary. */
    // The app's own palette stays neutral. The ocean is the launch screen's scene,
    // not the product's colour scheme — a teal chrome made the panels look like a
    // different app, which is exactly what "don't bring the splash palette in" says.
    const TOKENS = {
      // 浅色 = Apple（纯白/近黑/链接蓝），深色 = xAI（#1f2228/纯白/无强调色）。
      // 两家共同的克制：浅色只有一种强调（链接蓝），深色根本没有强调色。
      '--dsw-alias-bg-base': { light: '#ffffff', dark: '#1f2228' },
      '--dsw-alias-bg-layer-1': { light: '#ffffff', dark: '#24272c' },
      '--dsw-alias-bg-layer-2': { light: '#f5f5f7', dark: '#2a2d33' },
      '--dsw-alias-bg-overlay': { light: '#ffffff', dark: '#24272c' },
      '--dsw-alias-border-l1': { light: '#d2d2d7', dark: 'rgba(255,255,255,0.10)' },
      '--dsw-alias-border-l2': { light: '#c7c7cc', dark: 'rgba(255,255,255,0.20)' },
      '--dsw-alias-brand-primary': { light: '#0066cc', dark: '#ffffff' },
      '--dsw-alias-label-primary': { light: '#1d1d1f', dark: '#ffffff' },
      '--dsw-alias-label-secondary': { light: '#6e6e73', dark: 'rgba(255,255,255,0.70)' },
      '--dsw-alias-state-error-primary': { light: '#d70015', dark: '#ff453a' },
      '--dsw-alias-state-success-primary': { light: '#1e7a3c', dark: '#30d158' },
      '--dsw-alias-state-warn-primary': { light: '#8a6a12', dark: '#ffd60a' },
      '--dsw-alias-state-idle-primary': { light: '#8e8e93', dark: '#8e8e93' },
      '--dsw-specific-sidebar-fill': { light: '#f5f5f7', dark: '#1b1e23' },

      // AuraFolio project-stack materials. These live in the palette, not in the
      // rail, so light and dark are tuned together: a material hardcoded in the
      // component drifts the moment the other theme is switched on.
      //   drawer  — the recessed tray a project owns
      //   paper   — a session slab, lit from above like everything else here
      //   accent  — coral ink for the "newest" dot
      // 纸面材质在两个主题里变成两种形态：浅色是 Apple 的白色卡 + 软阴影，
      // 深色是 xAI 的平面卡（白 3% 面 + 10% 描边，无阴影、无高光）。
      '--auraf-drawer': { light: '#ffffff', dark: '#1f2228' },
      '--auraf-drawer-edge': { light: 'rgba(0,0,0,0.10)', dark: 'rgba(255,255,255,0.10)' },
      '--auraf-drawer-shadow': { light: 'rgba(0,0,0,0.08)', dark: 'rgba(0,0,0,0)' },
      '--auraf-paper': { light: '#ffffff', dark: '#24272c' },
      '--auraf-paper-edge': { light: '#d2d2d7', dark: 'rgba(255,255,255,0.10)' },
      '--auraf-paper-shadow': { light: 'rgba(0,0,0,0.08)', dark: 'rgba(0,0,0,0)' },
      '--auraf-paper-hi': { light: 'rgba(255,255,255,0.0)', dark: 'rgba(255,255,255,0.0)' },
      '--auraf-paper-lo': { light: 'rgba(0,0,0,0.0)', dark: 'rgba(255,255,255,0.0)' },
      '--auraf-paper-face': { light: 'rgba(255,255,255,0.0)', dark: 'rgba(255,255,255,0.0)' },
      '--auraf-paper-face-lo': { light: 'rgba(0,0,0,0.0)', dark: 'rgba(255,255,255,0.0)' },
      '--auraf-ink': { light: '#1d1d1f', dark: '#ffffff' },
      '--auraf-ink-soft': { light: '#6e6e73', dark: 'rgba(255,255,255,0.70)' },
      // 珊瑚橙退场："最新"改用描边表达（浅色近黑、深色白 35%），品牌色只留给链接与焦点。
      '--auraf-accent': { light: '#1d1d1f', dark: 'rgba(255,255,255,0.35)' },
      '--auraf-accent-soft': { light: 'rgba(29,29,31,0.16)', dark: 'rgba(255,255,255,0.16)' },
      // 形状令牌：两套主题的"两种形态"就靠这六个值。
      '--auraf-r-card': { light: '14px', dark: '0px' },
      '--auraf-r-control': { light: '10px', dark: '0px' },
      '--auraf-r-pill': { light: '999px', dark: '0px' },
      '--auraf-shadow-card': { light: '0 4px 24px rgba(0,0,0,0.08)', dark: 'none' },
      '--auraf-shadow-pop': { light: '0 18px 40px -20px rgba(0,0,0,0.35)', dark: 'none' },

      // 三个状态色，一对一对的写：绿=有结果没人看过、蓝=在跑、黄=在等你决定。
      // 深色把亮色给深底，浅色把压下去的饱和色给浅底（提亮値都为 5:1 上下）——
      // 同一套颜色在另一张底上硬拷贝，就是一个绿点在奶油纸上消失、在深底上刺眼。
      '--auraf-state-run': { light: '#1f6fb2', dark: '#7cb8ff' },
      '--auraf-state-new': { light: '#17803c', dark: '#34c759' },
      '--auraf-state-ask': { light: '#8a6a12', dark: '#f2c94c' },
      // 绿灯的晕圈：浅底上得是深环才分得开，深底上就是那个抽屉底色。
      '--auraf-lamp-ring': { light: 'rgba(28,26,22,0.24)', dark: 'rgba(0,0,0,0.55)' },
      '--auraf-lamp-glow': { light: 'rgba(23,128,60,0.28)', dark: 'rgba(52,199,89,0.55)' },

      // The Chat process fold (AuraCardea) reads three more alias tokens. Without
      // them it fell back to the shipped theme and looked foreign inside AuraFolio.
      '--dsw-alias-label-caption': { light: '#8a8175', dark: '#8f887e' },
      '--dsw-alias-label-tertiary': { light: '#9a9187', dark: '#7d766c' },
      '--dsw-alias-markdown-code-block': { light: '#f2eee5', dark: '#1f1f24' },
    }

    // Typography. The shipped app derives every text style from two variables:
    //   --dsw-font-family                (UI and markdown body)
    //   --dsw-font-markdown-code-font-family (code)
    // AURA uses Sarasa Gothic for the chrome and Sarasa Term for the conversation
    // column. Both are installed on this machine (SarasaGothicSC / SarasaTermSC).
    const UI_FONT =
      '"Sarasa Gothic SC", "Sarasa UI SC", "更纱黑体 SC", system-ui, -apple-system, "Segoe UI", sans-serif'
    const TERM_FONT =
      '"Sarasa Term SC", "Sarasa Mono SC", "等距更纱黑体 SC", ui-monospace, "Cascadia Mono", Consolas, monospace'
    const FONT_STYLE_ID = 'aurafolio-fonts'
    const TERM_CLASS = 'aurafont-term'

    /**
     * Fonts: the official setter is the only writer that lands.
     *
     * DSH re-declares `--dsw-font-family` on <body> from `--dsh-font-family-text`
     * (dsh-client-ui-theme/src/styles/base.css:29-31), so writing it on <html> —
     * what this module used to do every 1.5s — never reached the rendered text.
     * Only the theme service's own preference write reaches body, and it also
     * keeps the official Appearance row honest about what is in use.
     *
     * Applied once, then left alone: someone who picks a font in the official
     * settings keeps their choice instead of being reset to Sarasa on every load.
     */
    const FONT_APPLIED_KEY = 'auraf.font.applied'
    function installFontPreference(ctx) {
      let applied = false
      try {
        applied = window.localStorage.getItem(FONT_APPLIED_KEY) === '1'
      } catch (_noStorage) {
        applied = false
      }
      if (applied) return
      const theme = ctx && ctx.theme
      if (!theme || typeof theme.setFontFamily !== 'function') return
      try {
        theme.setFontFamily('text', UI_FONT)
        theme.setFontFamily('code', TERM_FONT)
      } catch (error) {
        console.error('[aurafolio] font preference failed:', error)
        return
      }
      try {
        window.localStorage.setItem(FONT_APPLIED_KEY, '1')
      } catch (_noStorage) {
        /* re-applies next load: harmless, the write is idempotent */
      }
    }

    /**
     * Type roles, per theme. Dark takes xAI's "monospace as display": headings are set
     * in Sarasa Term, body text keeps 更纱's Gothic — mono for impact, sans for reading.
     * Light keeps the UI face and only tightens tracking (Apple's -0.02em at scale).
     *
     * Buttons are deliberately NOT switched to mono: our buttons carry CJK labels
     * (新会话 / 项目栈), where a monospace face adds no typographic voice and costs
     * legibility. xAI's uppercase-mono buttons are a Latin-only convention.
     */
    const TYPE_STYLE_ID = 'auraf-type-roles'
    function installTypeRoles() {
      if (document.getElementById(TYPE_STYLE_ID)) return
      const style = document.createElement('style')
      style.id = TYPE_STYLE_ID
      style.textContent = [
        'body[data-ds-dark-theme] h1, body[data-ds-dark-theme] h2, body[data-ds-dark-theme] h3,',
        'body[data-ds-dark-theme] h4, body[data-ds-dark-theme] h5, body[data-ds-dark-theme] h6 {',
        '  font-family: "Sarasa Term SC", "Sarasa Mono SC", ui-monospace, Consolas, monospace;',
        '  letter-spacing: -0.01em;',
        '}',
        'body:not([data-ds-dark-theme]) h1, body:not([data-ds-dark-theme]) h2, body:not([data-ds-dark-theme]) h3 {',
        '  letter-spacing: -0.02em;',
        '}',
      ].join('\n')
      document.head.appendChild(style)
    }

    /**
     * Material variables, written directly rather than through `overrideTokens`.
     *
     * The theme engine validates token names against its own alias list, so the
     * `--auraf-*` entries above never reached the page: the rail fell back to its
     * literal fallbacks and drew white cards inside a dark app, with light-grey
     * labels on them ("看不清"). These are declared here, resolved per mode and
     * re-asserted with `important` the same way the fonts are.
     */
    const MATERIAL = {
      light: {
        // Apple：纯白卡、发丝线、仅链接蓝一种强调；形状 = 12–18 圆角 + 软阴影。
        '--auraf-drawer': '#ffffff',
        '--auraf-drawer-edge': 'rgba(0,0,0,0.10)',
        '--auraf-drawer-shadow': 'rgba(0,0,0,0.08)',
        '--auraf-paper': '#ffffff',
        '--auraf-paper-edge': '#d2d2d7',
        '--auraf-paper-shadow': 'rgba(0,0,0,0.08)',
        '--auraf-paper-hi': 'rgba(255,255,255,0)',
        '--auraf-paper-lo': 'rgba(0,0,0,0)',
        '--auraf-paper-face': 'rgba(255,255,255,0)',
        '--auraf-paper-face-lo': 'rgba(0,0,0,0)',
        '--auraf-ink': '#1d1d1f',
        '--auraf-ink-soft': '#6e6e73',
        '--auraf-accent': '#1d1d1f',
        '--auraf-accent-soft': 'rgba(29,29,31,0.16)',
        '--auraf-r-card': '14px',
        '--auraf-r-control': '10px',
        '--auraf-r-pill': '999px',
        '--auraf-shadow-card': '0 4px 24px rgba(0,0,0,0.08)',
        '--auraf-shadow-pop': '0 18px 40px -20px rgba(0,0,0,0.35)',
        '--auraf-state-run': '#1f6fb2',
        '--auraf-state-new': '#17803c',
        '--auraf-state-ask': '#8a6a12',
        '--auraf-lamp-ring': 'rgba(28,26,22,0.24)',
        '--auraf-lamp-glow': 'rgba(23,128,60,0.28)',
      },
      dark: {
        // xAI：暖近黑画布、纯白文字、白 alpha 描边；形状 = 直角 + 无阴影。
        '--auraf-drawer': '#1f2228',
        '--auraf-drawer-edge': 'rgba(255,255,255,0.10)',
        '--auraf-drawer-shadow': 'rgba(0,0,0,0)',
        '--auraf-paper': '#24272c',
        '--auraf-paper-edge': 'rgba(255,255,255,0.10)',
        '--auraf-paper-shadow': 'rgba(0,0,0,0)',
        '--auraf-paper-hi': 'rgba(255,255,255,0)',
        '--auraf-paper-lo': 'rgba(255,255,255,0)',
        '--auraf-paper-face': 'rgba(255,255,255,0)',
        '--auraf-paper-face-lo': 'rgba(255,255,255,0)',
        '--auraf-ink': '#ffffff',
        '--auraf-ink-soft': 'rgba(255,255,255,0.70)',
        '--auraf-accent': 'rgba(255,255,255,0.35)',
        '--auraf-accent-soft': 'rgba(255,255,255,0.16)',
        '--auraf-r-card': '0px',
        '--auraf-r-control': '0px',
        '--auraf-r-pill': '0px',
        '--auraf-shadow-card': 'none',
        '--auraf-shadow-pop': 'none',
        '--auraf-state-run': '#7cb8ff',
        '--auraf-state-new': '#34c759',
        '--auraf-state-ask': '#f2c94c',
        '--auraf-lamp-ring': 'rgba(0,0,0,0.55)',
        '--auraf-lamp-glow': 'rgba(52,199,89,0.55)',
      },
    }

    function resolvedMode(ctx) {
      try {
        const preference = ctx.theme.getTheme().preference
        if (preference === 'light' || preference === 'dark') return preference
      } catch (_noTheme) {
        /* fall through to the media query */
      }
      try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      } catch (_noMatchMedia) {
        return 'dark'
      }
    }

    function applyMaterialVars(ctx) {
      const root = document.documentElement
      if (!root) return
      const set = MATERIAL[resolvedMode(ctx)]
      for (const name of Object.keys(set)) {
        root.style.setProperty(name, set[name], 'important')
      }
    }

    /** Install the scoped conversation font once; idempotent across HMR reloads. */
    function installFonts(ctx) {
      installFontPreference(ctx)
      if (document.getElementById(FONT_STYLE_ID)) return
      const style = document.createElement('style')
      style.id = FONT_STYLE_ID
      style.textContent = [
        // Only the container element: descendants that set their own font (icons,
        // code spans) keep it, and markdown picks up the Term family through the
        // custom property it already reads.
        '.' + TERM_CLASS + ' {',
        '  font-family: ' + TERM_FONT + ' !important;',
        '  --dsw-font-family: ' + TERM_FONT + ';',
        '  --dsw-font-markdown-code-font-family: ' + TERM_FONT + ';',
        '  --ds-font-family-code: ' + TERM_FONT + ';',
        '}',
      ].join('\n')
      document.head.appendChild(style)
      ctx.effect(() => () => style.remove())
    }

    /**
     * Tag the conversation column: the closest scrollable ancestor of the
     * composer. Runs on a timer because the composer only exists once a session
     * is open, and again after route changes.
     */
    function tagConversationFont(ctx) {
      const tag = () => {
        if (document.querySelector('.' + TERM_CLASS)) return
        const input =
          document.querySelector('[contenteditable="true"]') ||
          document.querySelector('textarea')
        if (!input) return
        let node = input
        for (let depth = 0; depth < 10 && node && node !== document.body; depth += 1) {
          node = node.parentElement
          if (!node || node === document.body) break
          const style = window.getComputedStyle(node)
          const scrollable = /(auto|scroll)/.test(style.overflowY) || node.scrollHeight > node.clientHeight + 80
          if (scrollable && node.clientHeight > 240) {
            node.classList.add(TERM_CLASS)
            return
          }
        }
      }
      tag()
      ctx.effect(() => ctx.timer.interval(() => {
        // Also re-assert materials: switching the theme re-writes the token sheet,
        // and the 1.5s tick is the cheapest reliable point to follow it.
        try {
          applyMaterialVars(ctx)
        } catch (_noCtx) {
          /* ignore: the next tick retries */
        }
        tag()
      }, 1500))
    }

    return {
    // `timer` must be declared: Cordis refuses property access on services that
    // were not injected, and this plugin polls the composer with ctx.timer.interval.
    inject: ['theme', 'aurafolio', 'timer'],
      apply(ctx) {
        ctx.effect(() => ctx.theme.overrideTokens('@aurafolio/theme', TOKENS))
        applyMaterialVars(ctx)
        installFonts(ctx)
        installTypeRoles()
        tagConversationFont(ctx)

        // Persist the theme preference where AuraFolio can always read it back:
        // the Host settings scope did not survive a reload in an isolated home
        // (see evidence/M4-persistence-defect.md), and a page reload on a fixed
        // origin keeps localStorage. The Host preference remains the fallback.
        const prefs = ctx.aurafolio && ctx.aurafolio.prefs
        if (prefs && typeof prefs.get === 'function') {
          const saved = prefs.get().theme
          if (saved === 'light' || saved === 'dark' || saved === 'system') {
            // The Host settings snapshot can arrive after plugin activation and
            // overwrite an early setTheme, so re-assert the saved preference for
            // a short bounded window and then stop fighting other writers.
            let tries = 0
            let timer = null
            const restore = () => {
              timer = null
              try {
                if (prefs.get().theme !== saved) return
                if (ctx.theme.getTheme().preference !== saved) ctx.theme.setTheme(saved)
              } catch (err) {
                console.error('[aurafolio] theme restore failed', err)
                return
              }
              tries += 1
              if (tries < 8) timer = setTimeout(restore, 250)
            }
            restore()
            ctx.effect(() => () => {
              if (timer) clearTimeout(timer)
            })
          }
        }
      },
    }
  },
})
