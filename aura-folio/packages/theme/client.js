/**
 * AuraFolio theme — Client half.
 *
 * Palette plus the type layers that belong to it. Every DOM resource this
 * module adds is registered through `ctx.effect` — the token override layer, the
 * two `<style>` elements, and the class this module puts on the conversation
 * node — so unloading the plugin retracts them. The font preference is the one
 * deliberate exception: it is an official theme-setting write (so the Appearance
 * row shows the truth), not DOM residue the module can retract.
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
      // 尺度令牌：间距 4/8/12/16、动效 120/180/240、状态层 4%/8%、语义灰。
      // 组件读令牌不读数字：改密度、降动效、换主题都只动这里，不用回头改每一条规则。
      '--auraf-space-1': { light: '4px', dark: '4px' },
      '--auraf-space-2': { light: '8px', dark: '8px' },
      '--auraf-space-3': { light: '12px', dark: '12px' },
      '--auraf-space-4': { light: '16px', dark: '16px' },
      '--auraf-dur-1': { light: '120ms', dark: '120ms' },
      '--auraf-dur-2': { light: '180ms', dark: '180ms' },
      '--auraf-dur-3': { light: '240ms', dark: '240ms' },
      '--auraf-layer-hover': { light: 'rgba(0,0,0,0.04)', dark: 'rgba(255,255,255,0.06)' },
      '--auraf-layer-press': { light: 'rgba(0,0,0,0.08)', dark: 'rgba(255,255,255,0.10)' },
      // 键面：关键组件的"底色突出"。浅色是比纸深一档的灰，深色是比底亮一档的白——两端都不靠阴影。
      '--auraf-surface-2': { light: '#f5f5f7', dark: 'rgba(255,255,255,0.06)' },
      '--auraf-surface-3': { light: '#ececf0', dark: 'rgba(255,255,255,0.12)' },
      '--auraf-label-caption': { light: '#6e6e73', dark: 'rgba(255,255,255,0.62)' },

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
      // 暖灰是纸色系的残渣：在白底上对比度只有 3.8/3.0，且和中性文字并排像两套灰。
      // caption 用 Apple 的次级灰（白底 5.0:1），tertiary 只留给提示性文字。
      '--dsw-alias-label-caption': { light: '#6e6e73', dark: 'rgba(255,255,255,0.62)' },
      '--dsw-alias-label-tertiary': { light: '#86868b', dark: 'rgba(255,255,255,0.45)' },
      '--dsw-alias-markdown-code-block': { light: '#f5f5f7', dark: '#262930' },
    }

    // Typography. The shipped app derives every text style from two variables:
    //   --dsw-font-family     (UI text; rc.5 re-declares it on <body> from the
    //                          official --dsh-font-family-text setting)
    //   --ds-font-family-code (code; re-declared on <body> the same way)
    // AURA uses Sarasa Gothic for the chrome and Sarasa Term for the conversation
    // column's code. Both are installed on this machine (SarasaGothicSC / SarasaTermSC).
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
     *
     * The stylesheet is owned by the plugin fiber: unloading the plugin removes
     * the element, so no tracking/heading override survives it.
     */
    const TYPE_STYLE_ID = 'auraf-type-roles'
    function installTypeRoles(ctx) {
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
      ctx.effect(() => () => style.remove())
    }

    /**
     * Conversation font layer. Only three things actually reach the rendered text:
     *  - the container's own `font-family`, inherited by descendants that set no
     *    font of their own;
     *  - `--ds-font-family-code`, read directly by the markdown `pre` and
     *    inline-code rules, so fences and code spans render in the Term face;
     *  - `--dsw-font-family` / `--dsw-font-markdown-code-font-family`, read
     *    directly by a few components (action cards, slash chips).
     *
     * Markdown body and heading typography does NOT follow the Term face: rc.5
     * declares the `--dsw-font-markdown-*` tokens on <body> with
     * `var(--dsw-font-family)` already substituted there
     * (dsh-client-ui-theme/src/styles/gradient-shadow-text.css:93-161), so those
     * styles keep the body's official text font even inside this container.
     * The settings diagnostics report both layers instead of claiming the body
     * renders in Sarasa Term.
     *
     * Idempotent across HMR reloads; the style element is released on unload.
     */
    function installFonts(ctx) {
      installFontPreference(ctx)
      if (document.getElementById(FONT_STYLE_ID)) return
      const style = document.createElement('style')
      style.id = FONT_STYLE_ID
      style.textContent = [
        // Only the container element: descendants that set their own font
        // (markdown body, headings) keep it, while the markdown code rules read
        // `--ds-font-family-code` / `--dsw-font-markdown-code-font-family`
        // directly and therefore pick up the Term face.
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
     * composer. Poll only until the current column is tagged, then stop; session,
     * panel and visibility changes re-arm a short lookup. The class is removed
     * on unload so removing the plugin leaves no marked node behind.
     */
    function tagConversationFont(ctx) {
      let interval = null
      let retry = null

      const stopInterval = () => {
        if (interval === null) return
        const dispose = interval
        interval = null
        try {
          dispose()
        } catch (_disposeFailed) {}
      }
      const stopRetry = () => {
        if (retry === null) return
        const dispose = retry
        retry = null
        try {
          dispose()
        } catch (_disposeFailed) {}
      }
      const tag = () => {
        if (typeof document === 'undefined') return false
        if (document.visibilityState === 'hidden') return false
        const input =
          document.querySelector('[data-conversation-content] [data-composer-input]') ||
          document.querySelector('[data-conversation-content] [contenteditable="true"]') ||
          document.querySelector('[data-conversation-content] textarea') ||
          document.querySelector('[contenteditable="true"]') ||
          document.querySelector('textarea')
        if (!input) return false
        let node = input
        for (let depth = 0; depth < 10 && node && node !== document.body; depth += 1) {
          node = node.parentElement
          if (!node || node === document.body) break
          const style = window.getComputedStyle(node)
          const scrollable = /(auto|scroll)/.test(style.overflowY) || node.scrollHeight > node.clientHeight + 80
          if (scrollable && node.clientHeight > 240) {
            if (!node.classList.contains(TERM_CLASS)) node.classList.add(TERM_CLASS)
            return true
          }
        }
        return false
      }
      const scan = () => {
        if (tag()) stopInterval()
      }
      const arm = () => {
        if (interval !== null) return
        interval = ctx.timer.interval(scan, 1500)
      }
      const retrigger = () => {
        if (typeof document === 'undefined') return
        stopRetry()
        stopInterval()
        retry = ctx.timer.timeout(() => {
          retry = null
          if (tag()) return
          arm()
        }, 250)
      }

      if (!tag()) arm()
      ctx.effect(() => {
        const onVisible = () => {
          if (document.visibilityState !== 'hidden') retrigger()
        }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          document.removeEventListener('visibilitychange', onVisible)
          stopRetry()
          stopInterval()
          for (const node of document.querySelectorAll('.' + TERM_CLASS)) node.classList.remove(TERM_CLASS)
        }
      })

      // A conversation remounts when the selected Session or the main panel
      // changes. These are optional services: if a composition lacks them the
      // visibility/focus-safe initial lookup still applies.
      try {
        ctx.inject(['uiSession'], (scope) => {
          try {
            const current = scope.uiSession && scope.uiSession.adapter && scope.uiSession.adapter.current
            if (current && typeof current.subscribe === 'function') {
              scope.effect(() => current.subscribe(() => retrigger()), 'aurafolio: retag conversation on session change')
            }
          } catch (_noUiSession) {}
        })
      } catch (_noInject) {}
      try {
        ctx.inject(['layout'], (scope) => {
          try {
            const info = scope.layout && scope.layout.panelInfo
            if (info && typeof info.subscribe === 'function') {
              scope.effect(() => info.subscribe(() => retrigger()), 'aurafolio: retag conversation on panel change')
            }
          } catch (_noLayout) {}
        })
      } catch (_noInject) {}
    }

    return {
      // `timer` must be declared: Cordis refuses property access on services that
      // were not injected, and this plugin tags the composer's scroll column on an
      // interval (the composer only exists once a session is open).
      inject: ['theme', 'timer'],
      apply(ctx) {
        ctx.effect(() => ctx.theme.overrideTokens('@aurafolio/theme', TOKENS))
        installFonts(ctx)
        installTypeRoles(ctx)
        tagConversationFont(ctx)

        // Theme preference: this module writes nothing. `theme.setTheme` is the
        // only entry point and it persists through the Host settings scope — the
        // same field the official Appearance row writes. Replaying a
        // localStorage copy on load is what reverted that choice on the next
        // refresh, so no restore loop runs here.
      },
    }
  },
})
