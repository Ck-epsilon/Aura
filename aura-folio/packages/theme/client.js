/**
 * AuraFolio theme — Client half. Constructivist, the single theme.
 *
 * CONSTRUCTIVIST / 构成主义: industrial ink, bone type, a cinnabar main command,
 * brass micro-labels, square geometry, condensed display type and one asymmetric
 * red field. Light is the warm-bone edition of the same hard geometry; dark is
 * the industrial plate. There is no skin picker: only the official light/dark
 * appearance changes the palette.
 *
 * One registered theme package with non-colour official token overrides, one
 * stylesheet, and the conversation type class. Every DOM resource this module adds is
 * registered through `ctx.effect` — the token override, the `<style>` elements,
 * the `<html data-auraf-theme-motion>` opt-out and the class it puts on the
 * conversation node — so unloading the plugin retracts them. Official colour
 * and font settings are never written. The retired three-study prototype key
 * `auraf.aesthetic.study` is ignored and cleared once on install.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/theme',
  factory() {
    /**
     * Non-colour tokens registered through the official theme service. Every
     * palette role lives once in CONSTRUCTIVIST_CSS below; no second palette is
     * registered underneath it.
     */
    const TOKENS = {
      '--auraf-space-1': { light: '4px', dark: '4px' },
      '--auraf-space-2': { light: '8px', dark: '8px' },
      '--auraf-space-3': { light: '12px', dark: '12px' },
      '--auraf-space-4': { light: '16px', dark: '16px' },
      '--auraf-dur-1': { light: '120ms', dark: '120ms' },
      '--auraf-dur-2': { light: '180ms', dark: '180ms' },
      '--auraf-dur-3': { light: '240ms', dark: '240ms' },
    }

    // Typography. The shipped app derives every text style from two variables:
    //   --dsw-font-family     (UI text; rc.5 re-declares it on <body> from the
    //                          official --dsh-font-family-text setting)
    //   --ds-font-family-code (code; re-declared on <body> the same way)
    // Constructivist sets the chrome in DIN-like Bahnschrift, with Microsoft YaHei UI
    // for CJK, and keeps Sarasa Term for the conversation column's code. The
    // fallbacks below cover non-Windows systems without those installed faces.
    const UI_FONT =
      '"Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Sarasa Gothic SC", sans-serif'
    const TERM_FONT =
      '"Sarasa Term SC", "Sarasa Mono SC", "等距更纱黑体 SC", ui-monospace, "Cascadia Mono", Consolas, monospace'
    const FONT_STYLE_ID = 'aurafolio-fonts'
    const TERM_CLASS = 'aurafont-term'

    // Typography never writes the official font settings. Constructivist uses
    // its own heading face and keeps the conversation's code face scoped; the
    // reader's official UI and Markdown font choices remain authoritative.

    /**
     * Constructivist display roles: first- and second-level headings use 800,
     * h3–h6 use 700. Body copy stays at the official reading weight and is never
     * swept into bold. Headings keep the display face; welcome titles live in
     * the CSS below.
     * The stylesheet belongs to the plugin fiber, so unloading removes it.
     */
    const TYPE_STYLE_ID = 'auraf-type-roles'
    function installTypeRoles(ctx) {
      if (document.getElementById(TYPE_STYLE_ID)) return
      const style = document.createElement('style')
      style.id = TYPE_STYLE_ID
      style.textContent = [
        'body h1, body h2 {',
        '  font-family: "Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Sarasa Gothic SC", sans-serif;',
        '  font-weight: 800 !important;',
        '  letter-spacing: -0.015em !important;',
        '}',
        'body h3, body h4, body h5, body h6 {',
        '  font-family: "Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Sarasa Gothic SC", sans-serif;',
        '  font-weight: 700 !important;',
        '  letter-spacing: -0.005em !important;',
        '}',
      ].join('\n')
      document.head.appendChild(style)
      ctx.effect(() => () => style.remove())
    }

    const AESTHETIC_STYLE_ID = 'auraf-aesthetic'
    // Retired in round four. Kept only so installAesthetic can clear it; the
    // theme never reads this value to choose a look and never writes it back.
    const RETIRED_STUDY_KEY = 'auraf.aesthetic.study'

    /**
     * CONSTRUCTIVIST is the only AuraFolio theme. The stylesheet begins with the
     * shared editorial foundation and then paints the industrial ink plate,
     * cinnabar command keyline, square controls and condensed display type in
     * both official polarities. `auraf.aesthetic.study` is not consulted: old
     * values (redfield, stone, constructivist or anything else) all land here.
     */
    const CONSTRUCTIVIST_FOUNDATION_CSS = `
/* Shared editorial foundation for layout, controls and motion. Constructivist
   owns the palette, typography and reading-room composition below. */
body {
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary);
  caret-color: var(--auraf-accent);
  accent-color: var(--auraf-accent);
}
::selection { background: var(--dsw-alias-bg-document-selection); color: inherit; }

/* One consistent keyboard ring for native controls and the hosted plugins. */
:where(button, a, input, textarea, select, [role='button'], [role='tab'], [contenteditable='true']):focus-visible {
  outline: 2px solid var(--auraf-focus) !important;
  outline-offset: 2px !important;
}

/* Shared sidebar structure; the Constructivist block paints its sky and rail. */
[class*='_sidebarCol'] {
  background-color: var(--dsw-specific-sidebar-fill) !important;
  background-image: linear-gradient(90deg, var(--auraf-accent) 0 3px, transparent 3px) !important;
  box-shadow: inset -1px 0 0 var(--dsw-alias-border-l1) !important;
}
[data-slot='sidebar'] { color: var(--dsw-alias-label-primary); }
[data-slot='sidebar'] button[class*='_panelRow'] {
  border-radius: var(--auraf-r-control) !important;
  font-weight: 500 !important;
  letter-spacing: 0.01em !important;
}
[data-slot='sidebar'] button[class*='_panelRow']:hover,
[data-slot='sidebar'] button[class*='_searchButton']:hover {
  background-color: var(--auraf-layer-hover) !important;
}
[data-slot='sidebar'] [class*='_sessionRow'] { border-radius: var(--auraf-r-control) !important; }
[data-slot='sidebar'] [class*='_sessionRow']:not([class*='_selected']):hover {
  background-color: var(--auraf-layer-hover) !important;
}
[data-slot='sidebar'] [class*='_sessionRow'][class*='_selected'] {
  background-color: var(--auraf-accent-soft) !important;
  color: var(--dsw-alias-label-primary) !important;
  box-shadow: inset 2px 0 0 var(--auraf-accent) !important;
}
button[class*='_newSession'] {
  background-color: var(--auraf-accent) !important;
  color: var(--auraf-on-accent) !important;
  border: 1px solid transparent !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: var(--auraf-shadow-card) !important;
  font-weight: 600 !important;
  letter-spacing: 0.015em !important;
  transition: background-color var(--auraf-dur-1) ease, box-shadow var(--auraf-dur-1) ease !important;
}
button[class*='_newSession']:hover {
  background-color: var(--auraf-action-hover) !important;
  color: var(--auraf-on-accent) !important;
}
button[class*='_newSession']:active { transform: translateY(1px); box-shadow: none !important; }
button[class*='_newSession']:disabled { opacity: 0.48 !important; cursor: not-allowed; box-shadow: none !important; }

/* Official primary/info buttons, primary links, active feedback chips and checked checkboxes
   use the stock label foreground for light brand fills. Our dark-palette
   cinnabar fill is dark, so they read the explicit on-cinnabar ink instead;
   switches and state dots keep the stock foreground where it belongs. */
button[class*='_primary'], a[class*='_primary'], button[class*='_chipActive'] { color: var(--auraf-on-accent) !important; }
input[type='checkbox']:checked + [class*='_mark'],
input[type='checkbox']:indeterminate + [class*='_mark'] { color: var(--auraf-on-accent) !important; }
input[type='checkbox']:indeterminate ~ [class*='_dash'] { background: var(--auraf-on-accent) !important; }
button[class*='_newSession'] kbd {
  color: inherit !important;
  background: transparent !important;
  border-color: currentColor !important;
  opacity: 0.85;
}

/* The reading field is a clean sheet. No dots, bars or coloured blocks behind prose. */
[class*='_centerCol'], [class*='_mainPanel'] {
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary);
}
[data-slot='main.conversation'], [data-slot='main.conversation'] > div {
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary) !important;
}
[data-slot='main.conversation'] > div { background-image: none !important; }
[data-slot='main.conversation'] [class*='_userStack'] [class*='_bubble'] {
  background-color: var(--dsw-alias-bg-layer-2) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--dsw-alias-border-l3) !important;
  border-radius: 12px !important;
  box-shadow: none !important;
}
[data-slot='conversation.header'] > header {
  background: transparent !important;
  color: var(--dsw-alias-label-primary) !important;
  box-shadow: inset 0 -1px 0 var(--dsw-alias-border-l1);
}
button[class*='_tab']:hover { color: var(--dsw-alias-label-primary) !important; }
[class*='_tabActive'], [class*='_tabActive']:hover {
  color: var(--auraf-accent-text) !important;
  box-shadow: none !important;
}
/* The official tab already draws its indicator with ::after.  An inset shadow
   painted a second, wider rule under it and left the shipped blue peeking out
   at the centre.  Recolour the owner's rule instead of drawing beside it. */
[class*='_tabActive']::after { background: var(--auraf-accent-text) !important; }
[data-conversation-content] a { color: var(--auraf-accent-text) !important; text-underline-offset: 2px; }
button[class*='_fileLink'], button[class*='_fileMention'] { color: var(--auraf-accent-text) !important; }
button[class*='_fileLink']:hover, button[class*='_fileMention']:hover { background-color: var(--auraf-accent-soft) !important; }

[data-slot='main.conversation'] [class*='_previewBadge'] {
  align-self: center;
  background: var(--auraf-accent) !important;
  color: var(--auraf-on-accent) !important;
  border: 0 !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: none !important;
  font-size: 11px !important;
  font-weight: 650 !important;
  letter-spacing: 0.06em !important;
  line-height: 18px !important;
  padding: 2px 7px !important;
  text-shadow: none !important;
  transform: skewX(2deg);
}
[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label] {
  background: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--dsw-alias-border-l1) !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  letter-spacing: 0.015em !important;
}
[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label]:hover {
  background: var(--auraf-accent-soft) !important;
  color: var(--auraf-accent-text) !important;
  border-color: var(--auraf-focus) !important;
}

/* Composer: one crisp sheet on a soft shadow, never a hard black drop block. */
[data-composer-card] {
  background: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--dsw-alias-border-l1) !important;
  border-radius: var(--auraf-r-card) !important;
  box-shadow: var(--auraf-shadow-card) !important;
  caret-color: var(--auraf-accent) !important;
  transition: border-color var(--auraf-dur-1) ease, box-shadow var(--auraf-dur-1) ease !important;
}
[data-composer-card]:focus-within {
  border-color: var(--auraf-focus) !important;
  box-shadow: var(--auraf-shadow-card) !important;
}
[data-composer-input], [data-slot='conversation.composer'] [class*='_input'] {
  color: var(--dsw-alias-label-primary) !important;
  font-weight: 400 !important;
}
[data-composer-placeholder], [data-slot='conversation.composer'] [class*='_placeholder'] {
  color: var(--dsw-alias-label-secondary) !important;
  opacity: 1 !important;
  letter-spacing: 0 !important;
}
[data-slot='conversation.composer'] button[class*='_add'] {
  background: transparent !important;
  color: var(--dsw-alias-label-secondary) !important;
  border: 0 !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: none !important;
}
[data-slot='conversation.composer'] button[class*='_add']:hover {
  background: var(--auraf-layer-hover) !important;
  color: var(--dsw-alias-label-primary) !important;
}
[data-slot='conversation.composer'] button[class*='_primary'] {
  background: var(--auraf-accent) !important;
  color: var(--auraf-on-accent) !important;
  border: 0 !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: none !important;
  opacity: 1 !important;
  transition: background-color var(--auraf-dur-1) ease !important;
}
[data-slot='conversation.composer'] button[class*='_primary']:hover:not(:disabled) {
  background: var(--auraf-action-hover) !important;
}
[data-slot='conversation.composer'] button[class*='_primary']:active:not(:disabled) { transform: translateY(1px); }
[data-slot='conversation.composer'] button[class*='_primary']:disabled {
  background: var(--dsw-alias-button-primary-dimmed) !important;
  color: var(--auraf-ink-soft) !important;
  border: 0 !important;
  box-shadow: none !important;
  opacity: 1 !important;
  cursor: not-allowed;
}

/* Tool records and authored cards use the same paper tokens as the rest of AuraFolio.
   Only a live turn carries the distinct running hue; finished work stays neutral. */
.auraf-toolcard {
  border-radius: var(--auraf-r-card) !important;
  border-color: var(--dsw-alias-border-l1) !important;
  background: var(--dsw-alias-card-fill) !important;
  box-shadow: none !important;
}
.auraf-toolcard[data-latest='true'] {
  box-shadow: none !important;
  border-left: 2px solid var(--auraf-accent) !important;
}
.dcg-proc { color: var(--dsw-alias-label-secondary) !important; }
.dcg-proc[data-turn-status='running'] .dcg-proc-mark { color: var(--auraf-state-run) !important; }
.dcg-body {
  border-radius: var(--auraf-r-control) !important;
  border-left: 1px solid var(--dsw-alias-border-l2) !important;
  background: var(--dsw-alias-bg-layer-2) !important;
  color: var(--dsw-alias-label-primary) !important;
}
.dcg-item:not([data-static]):hover { background: var(--auraf-layer-hover) !important; color: var(--dsw-alias-label-primary) !important; }

/* AuraFolio's 轻动效 preference (core prefs.motion === false) turns off only the
   theme-owned transitions above. The OS reduced-motion block below still applies,
   and nothing here re-enables a transition or overrides an official animation. */
html[data-auraf-theme-motion='off'] button[class*='_newSession'],
html[data-auraf-theme-motion='off'] [data-composer-card],
html[data-auraf-theme-motion='off'] [data-slot='conversation.composer'] button[class*='_primary'] {
  transition: none !important;
}

@media (prefers-reduced-motion: reduce) {
  button[class*='_newSession'], button[class*='_primary'], [data-composer-card],
  .auraf-card, .auraf-switch, .auraf-switch-knob { transition: none !important; }
  button[class*='_newSession']:hover, button[class*='_newSession']:active,
  button[class*='_primary']:hover, button[class*='_primary']:active { transform: none !important; }
}
`

    const CONSTRUCTIVIST_CSS = CONSTRUCTIVIST_FOUNDATION_CSS + `
/* CONSTRUCTIVIST — industrial ink, bone text, a cinnabar main command, brass
   micro-labels, square geometry, condensed display type and one asymmetric red
   field. The long read stays near 39rem, but now in a plain UI sans rather than
   the old porcelain serif. Low glare is a design choice, not a medical claim. */
body:not([data-ds-dark-theme]) {
  --dsw-alias-bg-base: #ece2cd !important;
  --dsw-alias-bg-layer-1: #f4ecdc !important;
  --dsw-alias-bg-layer-2: #e0d4bc !important;
  --dsw-alias-bg-layer-3: #f1e8d5 !important;
  --dsw-alias-bg-overlay: #f7f0e2 !important;
  --dsw-alias-border-l1: rgba(25,21,15,0.18) !important;
  --dsw-alias-border-l2: rgba(25,21,15,0.34) !important;
  --dsw-alias-border-l3: rgba(25,21,15,0.10) !important;
  --dsw-alias-border-l4: rgba(25,21,15,0.50) !important;
  --dsw-alias-border-selected: #9b3021 !important;
  --dsw-alias-brand-primary: #8f2b1e !important;
  --dsw-alias-label-primary: #19150f !important;
  --dsw-alias-label-secondary: #4c4335 !important;
  --dsw-alias-label-tertiary: #5b5141 !important;
  --dsw-alias-label-caption: #4c4335 !important;
  --dsw-alias-label-primary-inverted: #fbf3e1 !important;
  --dsw-alias-state-error-primary: #9b3021 !important;
  --dsw-alias-state-success-primary: #6e5a25 !important;
  --dsw-alias-state-warn-primary: #7a5414 !important;
  --dsw-alias-state-idle-primary: #5b5141 !important;
  --dsw-specific-sidebar-fill: #e0d4b9 !important;
  --dsw-alias-appearance-selected-border: #9b3021 !important;
  --dsw-alias-button-primary-fill: #a33122 !important;
  --dsw-alias-button-primary-hover: #84251a !important;
  --dsw-alias-button-primary-dimmed: #ccbda2 !important;
  --dsw-alias-button-info-fill: #a33122 !important;
  --dsw-alias-button-info-hover: #84251a !important;
  --dsw-alias-button-ghost-active-fill: rgba(163,49,34,0.12) !important;
  --dsw-alias-button-ghost-active-border: #9b3021 !important;
  --dsw-alias-button-floating-fill: #f4ecdc !important;
  --dsw-alias-button-floating-hover: #ebe1cc !important;
  --dsw-alias-button-elevated-fill: #f4ecdc !important;
  --dsw-alias-button-contrast-fill: #19150f !important;
  --dsw-alias-card-fill: #f4ecdc !important;
  --dsw-alias-card-fill-hover: #ebe1cc !important;
  --dsw-alias-card-tile-fill: rgba(25,21,15,0.045) !important;
  --dsw-alias-bg-mask-1: rgba(15,12,8,0.46) !important;
  --dsw-alias-markdown-code-block: #e4d8c0 !important;
  --dsw-alias-markdown-code-block-banner: #d9ccb2 !important;
  --dsw-alias-markdown-inline-code: #e5d9c1 !important;
  --dsw-alias-markdown-tag: #d8c8a8 !important;
  --dsw-alias-markdown-citation: #8f2b1e !important;
  --dsw-alias-bg-document-selection: rgba(163,49,34,0.24) !important;
  --auraf-drawer: #e3d7bf !important;
  --auraf-drawer-edge: rgba(25,21,15,0.22) !important;
  --auraf-drawer-shadow: rgba(0,0,0,0.20) !important;
  --auraf-paper: #f4ecdc !important;
  --auraf-paper-edge: rgba(25,21,15,0.25) !important;
  --auraf-paper-shadow: rgba(25,21,15,0.16) !important;
  --auraf-paper-hi: rgba(255,250,237,0.68) !important;
  --auraf-paper-lo: rgba(25,21,15,0.05) !important;
  --auraf-paper-face: #f4ecdc !important;
  --auraf-paper-face-lo: #e0d4bc !important;
  --auraf-ink: #19150f !important;
  --auraf-ink-soft: #4c4335 !important;
  --auraf-accent: #a33122 !important;
  --auraf-accent-soft: rgba(163,49,34,0.12) !important;
  --auraf-accent-text: #8f2b1e !important;
  --auraf-on-accent: #fbf3e1 !important;
  --auraf-on-error: #fbf3e1 !important;
  --auraf-action-hover: #84251a !important;
  --auraf-focus: #19150f !important;
  --auraf-r-card: 0px !important;
  --auraf-r-control: 0px !important;
  --auraf-r-pill: 0px !important;
  --dsw-radius-xs: 0px !important;
  --dsw-radius-sm: 0px !important;
  --dsw-radius-md: 0px !important;
  --dsw-radius-lg: 0px !important;
  --dsw-radius-xl: 0px !important;
  --dsw-radius-panel: 0px !important;
  --auraf-shadow-card: none !important;
  --auraf-shadow-pop: 0 24px 64px rgba(0,0,0,0.32), 0 2px 0 rgba(0,0,0,0.10) !important;
  --auraf-layer-hover: rgba(25,21,15,0.06) !important;
  --auraf-layer-press: rgba(25,21,15,0.11) !important;
  --auraf-surface-2: #dacbb0 !important;
  --auraf-surface-3: #cbb795 !important;
  --auraf-label-caption: #4c4335 !important;
  --auraf-state-run: #8f2b1e !important;
  --auraf-state-new: #6f5a25 !important;
  --auraf-state-ask: #7a5414 !important;
  --auraf-lamp-ring: rgba(25,21,15,0.22) !important;
  --auraf-lamp-glow: rgba(163,49,34,0.22) !important;
  --auraf-display-font: 'Bahnschrift', 'Arial Narrow', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif !important;
  --auraf-body-font: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif !important;
  --auraf-heading-font: var(--auraf-display-font) !important;
  --ct-red-field: rgba(163,49,34,0.18);
  --ct-grid: rgba(25,21,15,0.10);
  --ct-grid-strong: rgba(25,21,15,0.22);
  --ct-watermark: rgba(25,21,15,0.08);
  --ct-read-wash: rgba(163,49,34,0.08);
  --ct-label-bg: #b69a62;
  --ct-label-ink: #171107;
  --ct-label-edge: rgba(25,21,15,0.35);
  --ct-on-current: #fbf3e1;
  --dsw-alias-settings-card-fill: var(--dsw-alias-bg-layer-1) !important;
  --dsw-alias-settings-card-stroke: var(--dsw-alias-border-l1) !important;
  --dsw-alias-bg-module-platform: #e3d7c0 !important;
  --dsw-specific-sidebar-nav-item-active: #d5c5a6 !important;
  --dsw-alias-interactive-bg-hover: rgba(25,21,15,0.075) !important;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #0b0b09 !important;
  --dsw-alias-bg-layer-1: #141310 !important;
  --dsw-alias-bg-layer-2: #1b1712 !important;
  --dsw-alias-bg-layer-3: #1e1913 !important;
  --dsw-alias-bg-overlay: #16130e !important;
  --dsw-alias-border-l1: rgba(235,225,204,0.18) !important;
  --dsw-alias-border-l2: rgba(235,225,204,0.30) !important;
  --dsw-alias-border-l3: rgba(235,225,204,0.10) !important;
  --dsw-alias-border-l4: rgba(235,225,204,0.46) !important;
  --dsw-alias-border-selected: #e17862 !important;
  --dsw-alias-brand-primary: #e7a38a !important;
  --dsw-alias-label-primary: #ebe1cc !important;
  --dsw-alias-label-secondary: #c9bea5 !important;
  --dsw-alias-label-tertiary: #a59a84 !important;
  --dsw-alias-label-caption: #c9bea5 !important;
  --dsw-alias-label-primary-inverted: #15110c !important;
  --dsw-alias-state-error-primary: #ef8c78 !important;
  --dsw-alias-state-success-primary: #c9ab6c !important;
  --dsw-alias-state-warn-primary: #e6b66f !important;
  --dsw-alias-state-idle-primary: #9b917d !important;
  --dsw-specific-sidebar-fill: #070705 !important;
  --dsw-alias-appearance-selected-border: #e17862 !important;
  --dsw-alias-button-primary-fill: #b13a28 !important;
  --dsw-alias-button-primary-hover: #9f2d20 !important;
  --dsw-alias-button-primary-dimmed: #3a2c26 !important;
  --dsw-alias-button-info-fill: #b13a28 !important;
  --dsw-alias-button-info-hover: #9f2d20 !important;
  --dsw-alias-button-ghost-active-fill: rgba(177,58,40,0.18) !important;
  --dsw-alias-button-ghost-active-border: #e17862 !important;
  --dsw-alias-button-floating-fill: #141310 !important;
  --dsw-alias-button-floating-hover: #1d1812 !important;
  --dsw-alias-button-elevated-fill: #141310 !important;
  --dsw-alias-button-contrast-fill: #ebe1cc !important;
  --dsw-alias-card-fill: #141310 !important;
  --dsw-alias-card-fill-hover: #1d1812 !important;
  --dsw-alias-card-tile-fill: rgba(235,225,204,0.045) !important;
  --dsw-alias-bg-mask-1: rgba(0,0,0,0.76) !important;
  --dsw-alias-markdown-code-block: #090806 !important;
  --dsw-alias-markdown-code-block-banner: #211b14 !important;
  --dsw-alias-markdown-inline-code: #1b1611 !important;
  --dsw-alias-markdown-tag: #2a2117 !important;
  --dsw-alias-markdown-citation: #e79a82 !important;
  --dsw-alias-bg-document-selection: rgba(206,80,58,0.38) !important;
  --auraf-drawer: #100e0b !important;
  --auraf-drawer-edge: rgba(235,225,204,0.18) !important;
  --auraf-drawer-shadow: rgba(0,0,0,0.55) !important;
  --auraf-paper: #141310 !important;
  --auraf-paper-edge: rgba(235,225,204,0.20) !important;
  --auraf-paper-shadow: rgba(0,0,0,0.40) !important;
  --auraf-paper-hi: rgba(235,225,204,0.06) !important;
  --auraf-paper-lo: rgba(0,0,0,0.24) !important;
  --auraf-paper-face: #141310 !important;
  --auraf-paper-face-lo: #1b1712 !important;
  --auraf-ink: #ebe1cc !important;
  --auraf-ink-soft: #c9bea5 !important;
  --auraf-accent: #b13a28 !important;
  --auraf-accent-soft: rgba(177,58,40,0.18) !important;
  --auraf-accent-text: #e79a82 !important;
  --auraf-on-accent: #f6ecd8 !important;
  --auraf-on-error: #2b1210 !important;
  --auraf-action-hover: #9f2d20 !important;
  --auraf-focus: #f0cc75 !important;
  --auraf-r-card: 0px !important;
  --auraf-r-control: 0px !important;
  --auraf-r-pill: 0px !important;
  --dsw-radius-xs: 0px !important;
  --dsw-radius-sm: 0px !important;
  --dsw-radius-md: 0px !important;
  --dsw-radius-lg: 0px !important;
  --dsw-radius-xl: 0px !important;
  --dsw-radius-panel: 0px !important;
  --auraf-shadow-card: none !important;
  --auraf-shadow-pop: 0 24px 64px rgba(0,0,0,0.70), 0 2px 0 rgba(0,0,0,0.50) !important;
  --auraf-layer-hover: rgba(235,225,204,0.065) !important;
  --auraf-layer-press: rgba(235,225,204,0.120) !important;
  --auraf-surface-2: #211c16 !important;
  --auraf-surface-3: #2c2419 !important;
  --auraf-label-caption: #c9bea5 !important;
  --auraf-state-run: #e49a82 !important;
  --auraf-state-new: #d2b178 !important;
  --auraf-state-ask: #e6b66f !important;
  --auraf-lamp-ring: rgba(0,0,0,0.55) !important;
  --auraf-lamp-glow: rgba(177,58,40,0.28) !important;
  --auraf-display-font: 'Bahnschrift', 'Arial Narrow', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif !important;
  --auraf-body-font: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif !important;
  --auraf-heading-font: var(--auraf-display-font) !important;
  --ct-red-field: rgba(177,58,40,0.30);
  --ct-grid: rgba(235,225,204,0.075);
  --ct-grid-strong: rgba(235,225,204,0.20);
  --ct-watermark: rgba(235,225,204,0.055);
  --ct-read-wash: rgba(177,58,40,0.12);
  --ct-label-bg: #b69a62;
  --ct-label-ink: #171107;
  --ct-label-edge: rgba(235,225,204,0.30);
  --ct-on-current: #15110c;
  --dsw-alias-settings-card-fill: var(--dsw-alias-bg-layer-1) !important;
  --dsw-alias-settings-card-stroke: var(--dsw-alias-border-l1) !important;
  --dsw-alias-bg-module-platform: #15120d !important;
  --dsw-specific-sidebar-nav-item-active: #211a12 !important;
  --dsw-alias-interactive-bg-hover: rgba(235,225,204,0.08) !important;
}
body {
  font-family: var(--auraf-body-font) !important;
  caret-color: var(--auraf-accent-text) !important;
}
[data-slot='sidebar.brand.name'] svg g path { fill: var(--ct-on-current) !important; }

/* Deep ink rail with one cinnabar keyline; square rows and a flat red command. */
[class*='_sidebarCol'] {
  background-color: var(--dsw-specific-sidebar-fill) !important;
  background-image: linear-gradient(90deg, var(--auraf-accent) 0 4px, transparent 4px) !important;
  box-shadow: inset -1px 0 0 var(--dsw-alias-border-l1) !important;
}
button[class*='_newSession'] {
  background-color: var(--auraf-accent) !important;
  color: var(--auraf-on-accent) !important;
  border: 1px solid var(--auraf-accent) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  font-weight: 700 !important;
  letter-spacing: 0.05em !important;
  transition: background-color var(--auraf-dur-1) ease !important;
}
button[class*='_newSession']:hover {
  background-color: var(--auraf-action-hover) !important;
  color: var(--auraf-on-accent) !important;
}
button[class*='_newSession']:active { transform: translateY(1px); box-shadow: none !important; }
button[class*='_newSession'] kbd { color: inherit !important; opacity: 0.82; }

/* Every subpage gets the same shallow grid; the welcome hero adds the single
   asymmetric cinnabar field without laying a gradient glow over its text. */
body [data-slot='main'] {
  background-color: var(--dsw-alias-bg-base) !important;
  background-image:
    linear-gradient(90deg, var(--ct-grid) 0 1px, transparent 1px),
    linear-gradient(180deg, var(--ct-grid) 0 1px, transparent 1px) !important;
  background-size: 4rem 4rem !important;
  background-repeat: repeat !important;
}
body [data-slot='main'] [data-testid='task-manager-page'] { background-color: transparent !important; }
[data-slot='main.conversation'] > div {
  background-color: var(--dsw-alias-bg-base) !important;
  background-image:
    linear-gradient(90deg, var(--ct-grid) 0 1px, transparent 1px),
    linear-gradient(180deg, var(--ct-grid) 0 1px, transparent 1px) !important;
  background-size: 4rem 4rem !important;
  background-repeat: repeat !important;
}
[data-slot='main.conversation']:has([class*='_composerHero']):has([class*='_headline']) > div {
  background-color: var(--dsw-alias-bg-base) !important;
  background-image:
    linear-gradient(45deg, transparent 0 65%, var(--ct-red-field) 65% 100%),
    linear-gradient(90deg, var(--ct-grid) 0 1px, transparent 1px),
    linear-gradient(180deg, var(--ct-grid) 0 1px, transparent 1px) !important;
  background-size: 100% 100%, 4rem 4rem, 4rem 4rem !important;
  background-position: center, left top, left top !important;
  background-repeat: no-repeat !important;
}
[data-slot='main.conversation'] [class*='_headline'] { position: relative; }
[data-slot='main.conversation'] [class*='_headline']::before {
  content: '';
  position: absolute;
  top: -16px;
  left: 50%;
  width: 2.5rem;
  height: 3px;
  border-radius: 0;
  background: var(--auraf-accent);
  transform: translateX(-50%);
}
[data-slot='main.conversation'] [class*='_titleGroup'] {
  color: var(--dsw-alias-label-primary) !important;
  font-family: var(--auraf-heading-font) !important;
  font-size: clamp(32px, 3.25vw, 48px) !important;
  font-weight: 800 !important;
  line-height: 0.98 !important;
  letter-spacing: -0.035em !important;
  white-space: nowrap !important;
  text-shadow: none !important;
  transform: none !important;
}
[data-slot='main.conversation'] [class*='_previewBadge'] {
  align-self: center;
  background: var(--ct-label-bg) !important;
  color: var(--ct-label-ink) !important;
  border: 1px solid var(--ct-label-edge) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  font-family: var(--auraf-heading-font) !important;
  font-size: 10px !important;
  font-weight: 700 !important;
  letter-spacing: 0.10em !important;
  line-height: 18px !important;
  padding: 2px 8px !important;
  text-shadow: none !important;
  transform: none !important;
}

/* The long read: 39rem, plain UI sans, comfortable leading, razor-flat rules. */
[data-chat-flow] { max-width: 39rem !important; }
[data-chat-flow] [class*='_markdown'] {
  font-family: var(--auraf-body-font) !important;
  font-size: 16px !important;
  font-weight: 400 !important;
  line-height: 1.76 !important;
  letter-spacing: 0.004em !important;
}
[data-chat-flow] [class*='_markdown'] p {
  margin-top: 0.72em !important;
  margin-bottom: 0.72em !important;
}
[data-chat-flow] [class*='_markdown'] > :first-child { margin-top: 0 !important; }
[data-chat-flow] [class*='_markdown'] > :last-child { margin-bottom: 0 !important; }
[data-chat-flow] [class*='_markdown'] :is(h1,h2,h3,h4,h5,h6) {
  font-family: var(--auraf-heading-font) !important;
  font-weight: 700 !important;
  line-height: 1.18 !important;
  margin-top: 1.45em !important;
  margin-bottom: 0.5em !important;
  letter-spacing: -0.02em !important;
}
[data-chat-flow] [class*='_markdown'] :is(h1,h2) { font-weight: 800 !important; }
[data-chat-flow] [class*='_markdown'] h2 {
  padding-bottom: 0.28em;
  border-bottom: 1px solid var(--ct-grid-strong);
}
[data-chat-flow] [class*='_markdown'] :is(ul,ol) {
  margin-top: 0.8em !important;
  margin-bottom: 0.8em !important;
  padding-left: 1.35em !important;
}
[data-chat-flow] [class*='_markdown'] li { margin-top: 0.34em !important; margin-bottom: 0.34em !important; }
[data-chat-flow] [class*='_markdown'] li::marker { color: var(--auraf-accent-text); }
[data-chat-flow] [class*='_markdown'] blockquote {
  margin-top: 1.2em !important;
  margin-bottom: 1.2em !important;
  padding: 0.62em 0.95em !important;
  border-left: 3px solid var(--auraf-accent) !important;
  background: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-secondary) !important;
  font-family: var(--auraf-body-font) !important;
}
[data-chat-flow] [class*='_markdown'] :is(code,pre,kbd,samp) {
  font-family: 'Cascadia Mono', 'Cascadia Code', Consolas, monospace !important;
}
[data-chat-flow] [class*='_markdown'] :not(pre) > code {
  background: var(--dsw-alias-markdown-inline-code) !important;
  border-radius: 0 !important;
  padding: 0.12em 0.32em !important;
  font-size: 0.88em !important;
}
[data-chat-flow] [class*='_markdown'] pre {
  line-height: 1.65 !important;
  border: 1px solid var(--dsw-alias-border-l1) !important;
  border-radius: 0 !important;
}
[data-chat-flow] [class*='_markdown'] table {
  font-size: 0.94em !important;
  line-height: 1.65 !important;
}
[data-chat-flow] [class*='_markdown'] hr {
  width: 4rem !important;
  height: 2px !important;
  margin: 2.4em auto !important;
  border: 0 !important;
  background: var(--auraf-accent) !important;
  opacity: 0.75;
}
[data-chat-flow] [class*='_markdown'] a { text-underline-offset: 0.22em; text-decoration-thickness: 1px; }

/* The user turn is a filed slip: square, cinnabar keyline and no bubble glow. */
[data-slot='main.conversation'] [class*='_userStack'] [class*='_bubble'] {
  background-color: var(--auraf-surface-2) !important;
  border: 1px solid var(--dsw-alias-border-l1) !important;
  border-left: 4px solid var(--auraf-accent) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}
[data-composer-card] {
  border-color: var(--dsw-alias-border-l1) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}
[data-composer-card]:focus-within {
  border-color: var(--auraf-focus) !important;
  box-shadow: inset 0 0 0 1px var(--auraf-focus) !important;
}
.auraf-toolcard {
  background: var(--dsw-alias-card-fill) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}
.auraf-toolcard[data-latest='true'] { border-left-color: var(--auraf-accent) !important; }
.dcg-body {
  background: var(--dsw-alias-bg-layer-2) !important;
  border-left-color: var(--dsw-alias-border-l1) !important;
  border-radius: 0 !important;
}

/* Main pages and dialogs share one condensed display face and square edits. */
body [data-slot^='main'] :is(h1,h2,h3,h4,h5,h6),
body [role='dialog'] :is(h1,h2,h3,h4,h5,h6) {
  font-family: var(--auraf-heading-font) !important;
  letter-spacing: -0.015em !important;
}
body [data-slot^='main'] :is(h1,h2),
body [role='dialog'] :is(h1,h2) { font-weight: 800 !important; }
body [data-slot^='main'] :is(h3,h4,h5,h6),
body [role='dialog'] :is(h3,h4,h5,h6) { font-weight: 700 !important; }

/* A solid cinnabar block before page and sheet titles is the one recurring
   editorial mark; message Markdown h1 and unrelated plugin details stay clean. */
body [data-slot='main'] h1::before,
body [data-auraf-panel='stack'] h2::before,
body [data-auraf-remote] > h2::before,
body .auraf-handoff h1::before,
body [role='dialog'] h2[class$='_title']::before,
body [role='dialog'] h2[class$='_guideTitle']::before,
body [role='dialog'] h1.auraf-set-title::before,
body [data-slot='main'] :is([data-plugin-item-detail],[data-plugin-row-detail],[data-plugin-detail]) h3[class$='_detailTitle']::before {
  content: '';
  display: inline-block;
  width: 0.46em;
  height: 0.82em;
  margin-right: 0.45em;
  border-radius: 0;
  background: var(--auraf-accent);
  vertical-align: -0.06em;
}
body [data-slot='main'] [data-chat-flow] h1::before { content: none; }

/* Dialogs are flat paper sheets with the same thin grid and a restrained red
   corner field. They never inherit a blur, a pastel halo or a rounded card. */
body [role='dialog'] {
  background-color: var(--dsw-alias-bg-layer-1) !important;
  background-image:
    linear-gradient(225deg, transparent 0 78%, var(--ct-read-wash) 78% 100%),
    linear-gradient(90deg, var(--ct-grid) 0 1px, transparent 1px),
    linear-gradient(180deg, var(--ct-grid) 0 1px, transparent 1px) !important;
  background-size: 100% 100%, 4rem 4rem, 4rem 4rem !important;
  background-repeat: no-repeat, repeat, repeat !important;
}
`

    function ownStyle() {
      const current = document.getElementById(AESTHETIC_STYLE_ID)
      return current && current.dataset.owner === 'aurafolio-theme' ? current : null
    }
    function installAesthetic(ctx) {
      // The retired three-study switch saved its selection on this device.
      // Constructivist is now the only look, so drop that stale preference rather
      // than carrying a meaningless skin id forward. Storage can be unavailable
      // in hardened browsers; that never blocks the stylesheet.
      try { window.localStorage.removeItem(RETIRED_STUDY_KEY) } catch (_noStorage) {}

      const previous = ownStyle()
      if (previous) previous.remove()
      const style = document.createElement('style')
      style.id = AESTHETIC_STYLE_ID
      style.dataset.owner = 'aurafolio-theme'
      style.textContent = CONSTRUCTIVIST_CSS
      document.head.appendChild(style)
      ctx.effect(() => () => {
        const current = ownStyle()
        if (current) current.remove()
      })
    }

    /**
     * AuraFolio's 轻动效 preference is owned by core (`aurafolio.prefs`) and is
     * optional for this package. While `motion === false`, mark <html> so the
     * theme CSS turns off only the transitions it introduces; removing
     * the marker restores them. The subscription lives in an injected scope so
     * unloading or HMR tears it down together with the marker, and a missing
     * core service simply leaves the theme's default motion untouched.
     */
    function installMotionPreference(ctx) {
      try {
        ctx.inject(['aurafolio'], (scope) => {
          scope.effect(() => {
            const prefs = scope.aurafolio && scope.aurafolio.prefs
            const root = typeof document !== 'undefined' ? document.documentElement : null
            const sync = () => {
              if (!root || !root.dataset) return
              let motion = true
              try {
                const state = prefs && typeof prefs.get === 'function' ? prefs.get() : null
                motion = !(state && state.motion === false)
              } catch (_noPrefs) {
                // An unavailable or malformed store keeps the default transitions.
              }
              if (motion) delete root.dataset.aurafThemeMotion
              else root.dataset.aurafThemeMotion = 'off'
            }
            sync()
            let unsubscribe = null
            try {
              if (prefs && typeof prefs.subscribe === 'function') unsubscribe = prefs.subscribe(sync)
            } catch (_noSubscribe) {
              // Without a subscribe API the current choice still applies on mount.
            }
            return () => {
              if (typeof unsubscribe === 'function') unsubscribe()
              if (root && root.dataset) delete root.dataset.aurafThemeMotion
            }
          })
        })
      } catch (_noInject) {
        // The core service is optional: without it the theme keeps normal motion.
      }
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
    function tagConversationFont(ctx, timer) {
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
        interval = timer.interval(scan, 1500)
      }
      const retrigger = () => {
        if (typeof document === 'undefined') return
        stopRetry()
        stopInterval()
        retry = timer.timeout(() => {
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
      // DSH 0.3 exposes `timer`, while 0.4 exposes `std:timer`. Look up the
      // available service optionally so the theme still applies on both
      // runtimes; only the conversation-font tagging needs the timer.
      inject: ['theme'],
      apply(ctx) {
        ctx.effect(() => ctx.theme.overrideTokens('@aurafolio/theme', TOKENS))
        installFonts(ctx)
        installTypeRoles(ctx)
        installAesthetic(ctx)
        installMotionPreference(ctx)
        const timer = typeof ctx.get === 'function'
          ? ctx.get('std:timer') || ctx.get('timer')
          : null
        if (timer && typeof timer.interval === 'function' && typeof timer.timeout === 'function') {
          tagConversationFont(ctx, timer)
        }

        // Official color theme preference: this module writes nothing to it.
        // `theme.setTheme` is the only entry point and it persists through the
        // Host settings scope — the same field the official Appearance row
        // writes. Replaying a localStorage copy on load is what reverted that
        // choice on the next refresh, so no restore loop runs here. Constructivist
        // is the only AuraFolio look; installAesthetic clears the retired study
        // key and never replays it. Core owns the display prefs in `aurafolio.prefs`.
      },
    }
  },
})
