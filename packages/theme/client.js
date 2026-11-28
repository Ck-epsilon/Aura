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
      '--dsw-alias-bg-base': { light: '#f7f4ee', dark: '#141416' },
      '--dsw-alias-bg-layer-1': { light: '#fffdf8', dark: '#1b1b1f' },
      '--dsw-alias-bg-layer-2': { light: '#f2ede4', dark: '#232329' },
      '--dsw-alias-bg-overlay': { light: '#ffffff', dark: '#26262c' },
      '--dsw-alias-border-l1': { light: '#e6dfd2', dark: '#2f2f36' },
      '--dsw-alias-border-l2': { light: '#d7cdbb', dark: '#3b3b44' },
      '--dsw-alias-brand-primary': { light: '#b4682b', dark: '#e0a06a' },
      '--dsw-alias-label-primary': { light: '#2a2622', dark: '#ece8e2' },
      '--dsw-alias-label-secondary': { light: '#6b6257', dark: '#a49c92' },
      '--dsw-alias-state-error-primary': { light: '#c0392b', dark: '#ff7b6b' },
      '--dsw-alias-state-success-primary': { light: '#3d7a4a', dark: '#7fcf9a' },
      '--dsw-alias-state-warn-primary': { light: '#a8721f', dark: '#ecc06a' },
      '--dsw-alias-state-idle-primary': { light: '#9a9187', dark: '#6d6a66' },
      '--dsw-specific-sidebar-fill': { light: '#efe9de', dark: '#18181c' },

      // AuraFolio project-stack materials. These live in the palette, not in the
      // rail, so light and dark are tuned together: a material hardcoded in the
      // component drifts the moment the other theme is switched on.
      //   drawer  — the recessed tray a project owns
      //   paper   — a session slab, lit from above like everything else here
      //   accent  — coral ink for the "newest" dot
      '--auraf-drawer': { light: '#ffffff', dark: '#17181c' },
      '--auraf-drawer-edge': { light: 'rgba(28,26,22,0.10)', dark: 'rgba(255,255,255,0.07)' },
      '--auraf-drawer-shadow': { light: 'rgba(28,26,22,0.10)', dark: 'rgba(0,0,0,0.55)' },
      '--auraf-paper': { light: '#fffdf9', dark: '#26272e' },
      '--auraf-paper-edge': { light: '#e8e2d6', dark: '#3a3b44' },
      '--auraf-paper-shadow': { light: 'rgba(28,26,22,0.16)', dark: 'rgba(0,0,0,0.62)' },
      '--auraf-paper-hi': { light: 'rgba(255,255,255,0.72)', dark: 'rgba(255,255,255,0.10)' },
      '--auraf-paper-lo': { light: 'rgba(0,0,0,0.10)', dark: 'rgba(0,0,0,0.45)' },
      '--auraf-paper-face': { light: 'rgba(255,255,255,0.65)', dark: 'rgba(255,255,255,0.07)' },
      '--auraf-paper-face-lo': { light: 'rgba(0,0,0,0.035)', dark: 'rgba(0,0,0,0.22)' },
      '--auraf-ink': { light: '#221f1a', dark: '#e9e5dd' },
      '--auraf-ink-soft': { light: '#6f675b', dark: '#a49c92' },
      '--auraf-accent': { light: '#b5461d', dark: '#e0703c' },
      '--auraf-accent-soft': { light: '#d98c5f', dark: '#f0a074' },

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
     * The theme engine writes these variables as inline styles on <html>, so a
     * stylesheet rule loses. Write inline too — with priority — and re-assert on
     * the same tick that tags the conversation column.
     */
    function applyFontVars() {
      const root = document.documentElement
      if (!root) return
      root.style.setProperty('--dsw-font-family', UI_FONT, 'important')
      root.style.setProperty('--dsw-font-markdown-code-font-family', TERM_FONT, 'important')
      root.style.setProperty('--ds-font-family-code', TERM_FONT, 'important')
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
        '--auraf-drawer': '#ffffff',
        '--auraf-drawer-edge': 'rgba(28,26,22,0.10)',
        '--auraf-drawer-shadow': 'rgba(28,26,22,0.12)',
        '--auraf-paper': '#fffdf9',
        '--auraf-paper-edge': '#e8e2d6',
        '--auraf-paper-shadow': 'rgba(28,26,22,0.18)',
        '--auraf-paper-hi': 'rgba(255,255,255,0.72)',
        '--auraf-paper-lo': 'rgba(0,0,0,0.10)',
        '--auraf-paper-face': 'rgba(255,255,255,0.65)',
        '--auraf-paper-face-lo': 'rgba(0,0,0,0.035)',
        '--auraf-ink': '#221f1a',
        '--auraf-ink-soft': '#6f675b',
        '--auraf-accent': '#b5461d',
        '--auraf-accent-soft': '#d98c5f',
      },
      dark: {
        '--auraf-drawer': '#17181c',
        '--auraf-drawer-edge': 'rgba(255,255,255,0.06)',
        '--auraf-drawer-shadow': 'rgba(0,0,0,0.55)',
        '--auraf-paper': '#26272e',
        '--auraf-paper-edge': '#3a3b44',
        '--auraf-paper-shadow': 'rgba(0,0,0,0.62)',
        '--auraf-paper-hi': 'rgba(255,255,255,0.10)',
        '--auraf-paper-lo': 'rgba(0,0,0,0.45)',
        '--auraf-paper-face': 'rgba(255,255,255,0.07)',
        '--auraf-paper-face-lo': 'rgba(0,0,0,0.22)',
        '--auraf-ink': '#e9e5dd',
        '--auraf-ink-soft': '#a49c92',
        '--auraf-accent': '#e0703c',
        '--auraf-accent-soft': '#f0a074',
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

    /** Install the font variables once; idempotent across HMR reloads. */
    function installFonts(ctx) {
      applyFontVars()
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
        applyFontVars()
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
