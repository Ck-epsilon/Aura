/**
 * AuraFolio theme — Client half. Two reading-desk form studies, no iconography.
 *
 * VERMILION DRIVE / 朱砂动势: warm stock, carbon ink and one vermilion printing
 * plate. A faint diagonal veil and oblique welcome headline carry the gesture;
 * reading, tool records and every menu remain upright and quiet.
 * STONE ORDER / 石序: chalk-limestone paper, blue-grey graphite and a restrained
 * oxide seal. Soft top-light, understated sedimentary beds and layered shadows
 * give depth without hard offset blocks or a red rule around every surface.
 *
 * One registered theme package with official token overrides, one selected
 * form-study stylesheet, and the conversation type class. Every DOM resource
 * this module adds is registered through `ctx.effect` — the token override,
 * the `<style>` elements, the `<html data-auraf-theme-motion>` opt-out and the
 * class it puts on the conversation node — so unloading the plugin retracts
 * them. Official font settings are never written; the skin choice is written
 * only to the theme-owned `auraf.aesthetic.study` key.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/theme',
  factory() {
    /**
     * VERMILION DRIVE / 朱砂动势 — default palette for both colour schemes.
     *
     * Light is warm stock, carbon ink and printing vermilion; dark is warm
     * carbon paper with lighter ink and coral vermilion. Red is reserved for
     * actions, focus, selection and links, never washed behind reading text.
     * STONE ORDER overrides these official tokens in its stone stylesheet.
     */
    const TOKENS = {
      '--dsw-alias-bg-base': { light: '#f5eee2', dark: '#181412' },
      '--dsw-alias-bg-layer-1': { light: '#fffaf1', dark: '#211b19' },
      '--dsw-alias-bg-layer-2': { light: '#eadfcf', dark: '#2c2420' },
      '--dsw-alias-bg-layer-3': { light: '#fffaf1', dark: '#2a221f' },
      '--dsw-alias-bg-overlay': { light: '#fffaf1', dark: '#241d1b' },
      '--dsw-alias-border-l1': { light: 'rgba(40,29,24,0.17)', dark: 'rgba(243,235,221,0.16)' },
      '--dsw-alias-border-l2': { light: 'rgba(40,29,24,0.30)', dark: 'rgba(243,235,221,0.27)' },
      '--dsw-alias-border-l3': { light: 'rgba(40,29,24,0.10)', dark: 'rgba(243,235,221,0.10)' },
      '--dsw-alias-border-l4': { light: 'rgba(40,29,24,0.42)', dark: 'rgba(243,235,221,0.38)' },
      '--dsw-alias-border-selected': { light: '#b6392f', dark: '#e16354' },
      '--dsw-alias-brand-primary': { light: '#a62e26', dark: '#ff9383' },
      '--dsw-alias-label-primary': { light: '#281d18', dark: '#f3ebdd' },
      '--dsw-alias-label-secondary': { light: '#5f4c40', dark: '#cfbca8' },
      '--dsw-alias-label-tertiary': { light: '#6c5749', dark: '#b39f8b' },
      '--dsw-alias-label-caption': { light: '#5f4c40', dark: '#cfbca8' },
      '--dsw-alias-label-primary-inverted': { light: '#fff9ee', dark: '#1d1512' },
      '--dsw-alias-state-error-primary': { light: '#9a1b20', dark: '#ff9383' },
      '--dsw-alias-state-success-primary': { light: '#28633e', dark: '#82c99a' },
      '--dsw-alias-state-warn-primary': { light: '#75540f', dark: '#efbf5a' },
      '--dsw-alias-state-idle-primary': { light: '#756a5d', dark: '#b9ad9c' },
      '--dsw-specific-sidebar-fill': { light: '#eee4d4', dark: '#1e1917' },
      '--dsw-alias-appearance-selected-border': { light: '#b6392f', dark: '#e16354' },
      '--dsw-alias-button-primary-fill': { light: '#b6392f', dark: '#e16354' },
      '--dsw-alias-button-primary-hover': { light: '#9e2e26', dark: '#ef7868' },
      '--dsw-alias-button-primary-dimmed': { light: '#e3d4bf', dark: '#3b2c27' },
      '--dsw-alias-button-info-fill': { light: '#b6392f', dark: '#e16354' },
      '--dsw-alias-button-info-hover': { light: '#9e2e26', dark: '#ef7868' },
      '--dsw-alias-button-ghost-active-fill': { light: 'rgba(166,46,38,0.10)', dark: 'rgba(255,147,131,0.13)' },
      '--dsw-alias-button-ghost-active-border': { light: '#a62e26', dark: '#ff9383' },
      '--dsw-alias-button-floating-fill': { light: '#fffaf1', dark: '#28211e' },
      '--dsw-alias-button-floating-hover': { light: '#f1e6d5', dark: '#382e29' },
      '--dsw-alias-button-elevated-fill': { light: '#fffaf1', dark: '#28211e' },
      '--dsw-alias-button-contrast-fill': { light: '#281d18', dark: '#f3ebdd' },
      '--dsw-alias-card-fill': { light: '#fffaf1', dark: '#211b19' },
      '--dsw-alias-card-fill-hover': { light: '#f2e8d8', dark: '#2c2420' },
      '--dsw-alias-card-tile-fill': { light: 'rgba(255,250,241,0.72)', dark: 'rgba(255,238,218,0.055)' },
      '--dsw-alias-bg-mask-1': { light: 'rgba(24,18,15,0.38)', dark: 'rgba(0,0,0,0.64)' },
      '--dsw-alias-markdown-code-block': { light: '#eee4d5', dark: '#15110f' },
      '--dsw-alias-markdown-code-block-banner': { light: '#e5d7c3', dark: '#2c2420' },
      '--dsw-alias-markdown-inline-code': { light: '#ede1d0', dark: '#2c2420' },
      '--dsw-alias-markdown-tag': { light: '#e8d9c4', dark: '#342a25' },
      '--dsw-alias-markdown-citation': { light: '#a62e26', dark: '#ff9e8d' },
      '--dsw-alias-bg-document-selection': { light: 'rgba(183,57,47,0.26)', dark: 'rgba(225,99,84,0.30)' },
      '--auraf-drawer': { light: '#eee4d4', dark: '#221c19' },
      '--auraf-drawer-edge': { light: 'rgba(40,29,24,0.22)', dark: 'rgba(243,235,221,0.16)' },
      '--auraf-drawer-shadow': { light: 'rgba(41,27,18,0.20)', dark: 'rgba(0,0,0,0.50)' },
      '--auraf-paper': { light: '#fffaf1', dark: '#211b19' },
      '--auraf-paper-edge': { light: 'rgba(40,29,24,0.22)', dark: 'rgba(243,235,221,0.18)' },
      '--auraf-paper-shadow': { light: 'rgba(63,42,29,0.16)', dark: 'rgba(0,0,0,0.38)' },
      '--auraf-paper-hi': { light: 'rgba(255,255,255,0.55)', dark: 'rgba(255,238,218,0.055)' },
      '--auraf-paper-lo': { light: 'rgba(41,29,24,0.045)', dark: 'rgba(0,0,0,0.20)' },
      '--auraf-paper-face': { light: '#fffaf1', dark: '#211b19' },
      '--auraf-paper-face-lo': { light: '#eee4d4', dark: '#2c2420' },
      '--auraf-ink': { light: '#281d18', dark: '#f3ebdd' },
      '--auraf-ink-soft': { light: '#5f4c40', dark: '#cfbca8' },
      '--auraf-accent': { light: '#b6392f', dark: '#e16354' },
      '--auraf-accent-soft': { light: 'rgba(183,57,47,0.10)', dark: 'rgba(225,99,84,0.12)' },
      '--auraf-accent-text': { light: '#a62e26', dark: '#ff9383' },
      '--auraf-on-accent': { light: '#fff9ee', dark: '#1d1512' },
      '--auraf-on-error': { light: '#fff9ee', dark: '#1d1512' },
      '--auraf-action-hover': { light: '#9e2e26', dark: '#ef7868' },
      '--auraf-focus': { light: '#a62e26', dark: '#ff9383' },
      '--auraf-r-card': { light: '4px', dark: '4px' },
      '--auraf-r-control': { light: '3px', dark: '3px' },
      '--auraf-r-pill': { light: '999px', dark: '999px' },
      '--auraf-shadow-card': { light: '0 1px 2px rgba(41,29,24,0.08), 0 8px 20px -16px rgba(41,29,24,0.30)', dark: '0 1px 2px rgba(0,0,0,0.40), 0 10px 24px -18px rgba(0,0,0,0.65)' },
      '--auraf-shadow-pop': { light: '0 12px 32px -12px rgba(41,29,24,0.28), 0 2px 6px rgba(41,29,24,0.08)', dark: '0 14px 36px -12px rgba(0,0,0,0.70), 0 2px 6px rgba(0,0,0,0.35)' },
      '--auraf-space-1': { light: '4px', dark: '4px' },
      '--auraf-space-2': { light: '8px', dark: '8px' },
      '--auraf-space-3': { light: '12px', dark: '12px' },
      '--auraf-space-4': { light: '16px', dark: '16px' },
      '--auraf-dur-1': { light: '120ms', dark: '120ms' },
      '--auraf-dur-2': { light: '180ms', dark: '180ms' },
      '--auraf-dur-3': { light: '240ms', dark: '240ms' },
      '--auraf-layer-hover': { light: 'rgba(41,29,24,0.055)', dark: 'rgba(255,238,218,0.07)' },
      '--auraf-layer-press': { light: 'rgba(41,29,24,0.10)', dark: 'rgba(255,238,218,0.12)' },
      '--auraf-surface-2': { light: '#eee4d4', dark: '#2c2420' },
      '--auraf-surface-3': { light: '#e4d6c1', dark: '#342a25' },
      '--auraf-label-caption': { light: '#5f4c40', dark: '#cfbca8' },
      '--auraf-state-run': { light: '#1e5b78', dark: '#8bc1d8' },
      '--auraf-state-new': { light: '#28633e', dark: '#82c99a' },
      '--auraf-state-ask': { light: '#75540f', dark: '#efbf5a' },
      '--auraf-lamp-ring': { light: 'rgba(40,29,24,0.24)', dark: 'rgba(0,0,0,0.50)' },
      '--auraf-lamp-glow': { light: 'rgba(40,99,62,0.24)', dark: 'rgba(130,201,154,0.40)' },
    }

    // Typography. The shipped app derives every text style from two variables:
    //   --dsw-font-family     (UI text; rc.5 re-declares it on <body> from the
    //                          official --dsh-font-family-text setting)
    //   --ds-font-family-code (code; re-declared on <body> the same way)
    // Both form studies set the chrome in DIN-like Bahnschrift, with Microsoft YaHei UI
    // for CJK, and keeps Sarasa Term for the conversation column's code. The
    // fallbacks below cover non-Windows systems without those installed faces.
    const UI_FONT =
      '"Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Sarasa Gothic SC", sans-serif'
    const TERM_FONT =
      '"Sarasa Term SC", "Sarasa Mono SC", "等距更纱黑体 SC", ui-monospace, "Cascadia Mono", Consolas, monospace'
    const FONT_STYLE_ID = 'aurafolio-fonts'
    const TERM_CLASS = 'aurafont-term'

    // Typography never writes the official font settings. The two studies use
    // their own heading face and keep the conversation's code face scoped; the
    // reader's official UI and Markdown font choices remain authoritative.

    /**
     * Editorial roles shared by either study: a clear but lighter hierarchy.
     * First- and second-level headings use weight 700; h3–h6 use 600. Body copy
     * stays at the official reading weight and is never swept into bold. Headings
     * keep the display face; study-specific welcome titles live in the CSS below.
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
        '  font-weight: 700 !important;',
        '  letter-spacing: 0.02em !important;',
        '}',
        'body h3, body h4, body h5, body h6 {',
        '  font-family: "Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Sarasa Gothic SC", sans-serif;',
        '  font-weight: 600 !important;',
        '  letter-spacing: 0.012em !important;',
        '}',
      ].join('\n')
      document.head.appendChild(style)
      ctx.effect(() => () => style.remove())
    }

    const AESTHETIC_STYLE_ID = 'auraf-aesthetic'
    const AESTHETIC_STORAGE_KEY = 'auraf.aesthetic.study'
    const STUDY_REDFIELD = 'redfield'
    const STUDY_STONE = 'stone'

    /**
     * Two material form studies, never two sets of icons. VERMILION DRIVE is
     * a warm stock sheet with a single printing plate and a welcome-poster
     * gesture. STONE ORDER is top-lit limestone paired with a graphite column,
     * recessive sedimentary lines and a restrained oxide seal. Both are
     * text-first; neither puts a colour block or pattern behind active reading.
     *
     * A small developer switch keeps both studies in the same original product
     * skin for review: localStorage['auraf.aesthetic.study'] = 'stone', then
     * reload. Unknown values fall back to redfield. This changes only the
     * selected stylesheet, nothing about sessions, labels, behaviour or data.
     */
    const REDFIELD_CSS = `
/* VERMILION DRIVE — ink on warm stock, with one vermilion printing plate.
   The oblique gesture is reserved for the welcome poster. Reading, tool logs,
   menus and the sidebar stay upright, quiet and legible. */
body {
  --rf-veil: rgba(183, 57, 47, 0.055);
  --rf-seam: rgba(183, 57, 47, 0.22);
  --rf-title-echo: rgba(183, 57, 47, 0.30);
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary);
  caret-color: var(--auraf-accent);
  accent-color: var(--auraf-accent);
}
body[data-ds-dark-theme] {
  --rf-veil: rgba(225, 99, 84, 0.065);
  --rf-seam: rgba(225, 99, 84, 0.28);
  --rf-title-echo: rgba(225, 99, 84, 0.26);
}
::selection { background: var(--dsw-alias-bg-document-selection); color: inherit; }

/* One consistent keyboard ring for native controls and the hosted plugins. */
:where(button, a, input, textarea, select, [role='button'], [role='tab'], [contenteditable='true']):focus-visible {
  outline: 2px solid var(--auraf-focus) !important;
  outline-offset: 2px !important;
}

/* The sidebar is warm stock, bound by a single vermilion registration rule. */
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
  color: var(--dsw-alias-label-primary-inverted) !important;
  border: 1px solid transparent !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: var(--auraf-shadow-card) !important;
  font-weight: 600 !important;
  letter-spacing: 0.015em !important;
  transition: background-color var(--auraf-dur-1) ease, box-shadow var(--auraf-dur-1) ease !important;
}
button[class*='_newSession']:hover {
  background-color: var(--auraf-action-hover) !important;
  color: var(--dsw-alias-label-primary-inverted) !important;
}
button[class*='_newSession']:active { transform: translateY(1px); box-shadow: none !important; }
button[class*='_newSession']:disabled { opacity: 0.48 !important; cursor: not-allowed; box-shadow: none !important; }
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
/* Welcome only: a shallow tinted diagonal and its registration hairline. */
[data-slot='main.conversation']:has([class*='_composerHero']):has([class*='_headline']) > div {
  background-image: linear-gradient(116deg, transparent 0 calc(100% - 184px), var(--rf-seam) calc(100% - 184px) calc(100% - 183px), var(--rf-veil) calc(100% - 183px) 100%) !important;
  background-repeat: no-repeat !important;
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

/* The poster is allowed one skewed headline and a slight overprint echo. */
[data-slot='main.conversation'] [class*='_titleGroup'] {
  color: var(--dsw-alias-label-primary) !important;
  font-family: 'Bahnschrift', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif !important;
  font-size: clamp(32px, 3.7vw, 52px) !important;
  font-weight: 700 !important;
  line-height: 1.16 !important;
  letter-spacing: 0.035em !important;
  white-space: normal !important;
  text-shadow: 2px 2px 0 var(--rf-title-echo) !important;
  transform: skewX(-2deg);
  transform-origin: left center;
}
[data-slot='main.conversation'] [class*='_previewBadge'] {
  align-self: center;
  background: var(--auraf-accent) !important;
  color: var(--dsw-alias-label-primary-inverted) !important;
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
  color: var(--dsw-alias-label-primary-inverted) !important;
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

    const STONE_CSS = `
/* STONE ORDER — chalk, limestone, graphite and a restrained oxide seal.
   Depth comes from a top-lit surface, a recessed layer and soft contact shadow,
   never from a hard offset block or a red rule around every surface. */
body:not([data-ds-dark-theme]) {
  --dsw-alias-bg-base: #e8e2d5 !important;
  --dsw-alias-bg-layer-1: #f3eee3 !important;
  --dsw-alias-bg-layer-2: #dbd4c5 !important;
  --dsw-alias-bg-layer-3: #f7f2e8 !important;
  --dsw-alias-bg-overlay: #faf6ee !important;
  --dsw-alias-border-l1: rgba(36,47,45,0.17) !important;
  --dsw-alias-border-l2: rgba(36,47,45,0.29) !important;
  --dsw-alias-border-l3: rgba(36,47,45,0.10) !important;
  --dsw-alias-border-l4: rgba(36,47,45,0.40) !important;
  --dsw-alias-border-selected: #a4493f !important;
  --dsw-alias-brand-primary: #8e3d36 !important;
  --dsw-alias-label-primary: #222927 !important;
  --dsw-alias-label-secondary: #4d5955 !important;
  --dsw-alias-label-tertiary: #505b56 !important;
  --dsw-alias-label-caption: #4d5955 !important;
  --dsw-alias-label-primary-inverted: #fbf1e4 !important;
  --dsw-alias-state-idle-primary: #5d6963 !important;
  --dsw-specific-sidebar-fill: #273230 !important;
  --dsw-alias-appearance-selected-border: #a4493f !important;
  --dsw-alias-button-primary-fill: #a4493f !important;
  --dsw-alias-button-primary-hover: #873830 !important;
  --dsw-alias-button-primary-dimmed: #d8d1c3 !important;
  --dsw-alias-button-info-fill: #a4493f !important;
  --dsw-alias-button-info-hover: #873830 !important;
  --dsw-alias-button-ghost-active-fill: rgba(142,61,54,0.10) !important;
  --dsw-alias-button-ghost-active-border: #8e3d36 !important;
  --dsw-alias-button-floating-fill: #f8f4eb !important;
  --dsw-alias-button-floating-hover: #ece7dc !important;
  --dsw-alias-button-elevated-fill: #f8f4eb !important;
  --dsw-alias-button-contrast-fill: #222927 !important;
  --dsw-alias-card-fill: #f3eee3 !important;
  --dsw-alias-card-fill-hover: #e8e2d5 !important;
  --dsw-alias-card-tile-fill: rgba(255,252,246,0.55) !important;
  --dsw-alias-bg-mask-1: rgba(21,29,28,0.38) !important;
  --dsw-alias-markdown-code-block: #e4ded1 !important;
  --dsw-alias-markdown-code-block-banner: #dad3c4 !important;
  --dsw-alias-markdown-inline-code: #e5dfd2 !important;
  --dsw-alias-markdown-tag: #d9d2c3 !important;
  --dsw-alias-markdown-citation: #8e3d36 !important;
  --dsw-alias-bg-document-selection: rgba(164,73,63,0.24) !important;
  --auraf-drawer: #dcd4c4 !important;
  --auraf-drawer-edge: rgba(36,47,45,0.22) !important;
  --auraf-drawer-shadow: rgba(28,38,35,0.20) !important;
  --auraf-paper: #f3eee3 !important;
  --auraf-paper-edge: rgba(36,47,45,0.22) !important;
  --auraf-paper-shadow: rgba(33,42,37,0.16) !important;
  --auraf-paper-hi: rgba(255,255,253,0.65) !important;
  --auraf-paper-lo: rgba(36,47,45,0.045) !important;
  --auraf-paper-face: #f3eee3 !important;
  --auraf-paper-face-lo: #e8e2d5 !important;
  --auraf-ink: #222927 !important;
  --auraf-ink-soft: #4d5955 !important;
  --auraf-accent: #a4493f !important;
  --auraf-accent-soft: rgba(164,73,63,0.10) !important;
  --auraf-accent-text: #8e3d36 !important;
  --auraf-on-accent: #fbf1e4 !important;
  --auraf-action-hover: #873830 !important;
  --auraf-focus: #8e3d36 !important;
  --auraf-r-card: 3px !important;
  --auraf-r-control: 2px !important;
  --auraf-r-pill: 2px !important;
  --auraf-shadow-card: inset 0 1px 0 rgba(255,255,255,0.50), 0 1px 2px rgba(31,42,38,0.10), 0 12px 22px -18px rgba(31,42,38,0.38) !important;
  --auraf-shadow-pop: 0 14px 32px -14px rgba(31,42,38,0.34), 0 2px 6px rgba(31,42,38,0.08) !important;
  --auraf-layer-hover: rgba(36,47,45,0.06) !important;
  --auraf-layer-press: rgba(36,47,45,0.11) !important;
  --auraf-surface-2: #e8e2d5 !important;
  --auraf-surface-3: #dad3c4 !important;
  --auraf-label-caption: #4d5955 !important;
  --auraf-lamp-ring: rgba(36,47,45,0.26) !important;
  --auraf-lamp-glow: rgba(40,99,77,0.22) !important;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #141a1a !important;
  --dsw-alias-bg-layer-1: #1e2726 !important;
  --dsw-alias-bg-layer-2: #293331 !important;
  --dsw-alias-bg-layer-3: #25302f !important;
  --dsw-alias-bg-overlay: #222c2a !important;
  --dsw-alias-border-l1: rgba(237,232,219,0.18) !important;
  --dsw-alias-border-l2: rgba(237,232,219,0.28) !important;
  --dsw-alias-border-l3: rgba(237,232,219,0.11) !important;
  --dsw-alias-border-l4: rgba(237,232,219,0.40) !important;
  --dsw-alias-border-selected: #d98778 !important;
  --dsw-alias-brand-primary: #f0a59a !important;
  --dsw-alias-label-primary: #ede8db !important;
  --dsw-alias-label-secondary: #b8c0b4 !important;
  --dsw-alias-label-tertiary: #99a9a2 !important;
  --dsw-alias-label-caption: #b8c0b4 !important;
  --dsw-alias-label-primary-inverted: #1d1615 !important;
  --dsw-specific-sidebar-fill: #202b2a !important;
  --dsw-alias-appearance-selected-border: #d98778 !important;
  --dsw-alias-button-primary-fill: #d98778 !important;
  --dsw-alias-button-primary-hover: #e79a8c !important;
  --dsw-alias-button-primary-dimmed: #2c3836 !important;
  --dsw-alias-button-info-fill: #d98778 !important;
  --dsw-alias-button-info-hover: #e79a8c !important;
  --dsw-alias-button-ghost-active-fill: rgba(217,135,120,0.14) !important;
  --dsw-alias-button-ghost-active-border: #f0a59a !important;
  --dsw-alias-button-floating-fill: #293331 !important;
  --dsw-alias-button-floating-hover: #33403e !important;
  --dsw-alias-button-elevated-fill: #293331 !important;
  --dsw-alias-button-contrast-fill: #ede8db !important;
  --dsw-alias-card-fill: #1e2726 !important;
  --dsw-alias-card-fill-hover: #293331 !important;
  --dsw-alias-card-tile-fill: rgba(219,237,232,0.055) !important;
  --dsw-alias-bg-mask-1: rgba(0,0,0,0.64) !important;
  --dsw-alias-markdown-code-block: #111716 !important;
  --dsw-alias-markdown-code-block-banner: #273231 !important;
  --dsw-alias-markdown-inline-code: #273231 !important;
  --dsw-alias-markdown-tag: #2a3634 !important;
  --dsw-alias-markdown-citation: #f0a59a !important;
  --dsw-alias-bg-document-selection: rgba(217,135,120,0.30) !important;
  --auraf-drawer: #263030 !important;
  --auraf-drawer-edge: rgba(237,232,219,0.18) !important;
  --auraf-drawer-shadow: rgba(0,0,0,0.50) !important;
  --auraf-paper: #1e2726 !important;
  --auraf-paper-edge: rgba(237,232,219,0.18) !important;
  --auraf-paper-shadow: rgba(0,0,0,0.38) !important;
  --auraf-paper-hi: rgba(219,237,232,0.055) !important;
  --auraf-paper-lo: rgba(0,0,0,0.20) !important;
  --auraf-paper-face: #1e2726 !important;
  --auraf-paper-face-lo: #293331 !important;
  --auraf-ink: #ede8db !important;
  --auraf-ink-soft: #b8c0b4 !important;
  --auraf-accent: #d98778 !important;
  --auraf-accent-soft: rgba(217,135,120,0.13) !important;
  --auraf-accent-text: #f0a59a !important;
  --auraf-on-accent: #1d1615 !important;
  --auraf-action-hover: #e79a8c !important;
  --auraf-focus: #f0a59a !important;
  --auraf-shadow-card: inset 0 1px 0 rgba(230,240,236,0.06), 0 1px 2px rgba(0,0,0,0.38), 0 14px 28px -20px rgba(0,0,0,0.68) !important;
  --auraf-shadow-pop: 0 16px 38px -14px rgba(0,0,0,0.72), 0 2px 6px rgba(0,0,0,0.38) !important;
  --auraf-layer-hover: rgba(237,232,219,0.07) !important;
  --auraf-layer-press: rgba(237,232,219,0.12) !important;
  --auraf-surface-2: #293331 !important;
  --auraf-surface-3: #333f3d !important;
  --auraf-label-caption: #b8c0b4 !important;
  --auraf-lamp-ring: rgba(0,0,0,0.50) !important;
  --auraf-lamp-glow: rgba(130,201,177,0.36) !important;
}
body:not([data-ds-dark-theme]) {
  --auraf-state-run: #236175 !important;
  --auraf-state-new: #28634f !important;
  --auraf-state-ask: #715016 !important;
}
body {
  --st-side-light: rgba(236, 242, 236, 0.075);
  --st-side-strata: rgba(237, 232, 219, 0.028);
  --st-lightfall: rgba(255, 253, 245, 0.36);
  --st-strata: rgba(36, 47, 45, 0.038);
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary);
  caret-color: var(--auraf-accent-text);
  accent-color: var(--auraf-accent);
}
body[data-ds-dark-theme] {
  --st-side-light: rgba(205, 235, 228, 0.045);
  --st-side-strata: rgba(219, 237, 232, 0.028);
  --st-lightfall: rgba(178, 208, 200, 0.065);
  --st-strata: rgba(225, 240, 235, 0.032);
}
::selection { background: var(--dsw-alias-bg-document-selection); color: inherit; }

:where(button, a, input, textarea, select, [role='button'], [role='tab'], [contenteditable='true']):focus-visible {
  outline: 2px solid var(--auraf-focus) !important;
  outline-offset: 2px !important;
}

/* Pale limestone in daylight and blue-grey slate in shade share the same calm column. */
[class*='_sidebarCol'] {
  background-color: var(--dsw-specific-sidebar-fill) !important;
  background-image:
    linear-gradient(180deg, var(--st-side-light), transparent 180px),
    repeating-linear-gradient(180deg, transparent 0 58px, var(--st-side-strata) 58px 59px) !important;
  box-shadow: inset -1px 0 0 var(--auraf-drawer-edge) !important;
}
/* Daylight has a graphite column against chalk paper. Local tokens keep hosted
   sidebar controls, including the rail, legible on that darker material. */
body:not([data-ds-dark-theme]) [class*='_sidebarCol'] {
  --dsw-alias-label-primary: #ece7da;
  --dsw-alias-label-secondary: #bcc6bc;
  --dsw-alias-label-tertiary: #9db0a6;
  --dsw-alias-label-caption: #bcc6bc;
  --dsw-alias-bg-layer-1: #34413e;
  --dsw-alias-bg-layer-2: #40504b;
  --dsw-alias-bg-layer-3: #34413e;
  --dsw-alias-bg-overlay: #303d3a;
  --dsw-alias-border-l1: rgba(237, 232, 219, 0.16);
  --dsw-alias-border-l2: rgba(237, 232, 219, 0.24);
  --dsw-alias-border-l3: rgba(237, 232, 219, 0.11);
  --dsw-alias-button-floating-fill: #34413e;
  --dsw-alias-button-floating-hover: #40504b;
  --dsw-alias-button-ghost-active-fill: rgba(217, 135, 120, 0.15);
  --dsw-alias-button-ghost-active-border: #f0a59a;
  --auraf-layer-hover: rgba(237, 232, 219, 0.075);
  --auraf-layer-press: rgba(237, 232, 219, 0.12);
  --auraf-accent-soft: rgba(217, 135, 120, 0.15);
  --auraf-accent-text: #f0b4a8;
  --auraf-drawer-edge: rgba(237, 232, 219, 0.16);
  --auraf-drawer: #273230;
  --auraf-paper: #34413e;
  --auraf-paper-face: #34413e;
  --auraf-paper-face-lo: #40504b;
  --auraf-paper-hi: rgba(237, 232, 219, 0.055);
  --auraf-paper-lo: rgba(0, 0, 0, 0.20);
  --auraf-ink: #ede8db;
  --auraf-ink-soft: #bac4bc;
  --auraf-shadow-card: inset 0 1px 0 rgba(230, 240, 236, 0.06), 0 1px 2px rgba(0, 0, 0, 0.28);
  --auraf-shadow-pop: 0 12px 26px -12px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.30);
  color: var(--dsw-alias-label-primary) !important;
}
body:not([data-ds-dark-theme]) [class*='_sidebarCol'] [class*='_brandName'] svg rect {
  fill: #40504b !important;
}
[data-slot='sidebar'] { color: var(--dsw-alias-label-primary); }
[data-slot='sidebar'] button[class*='_panelRow'] {
  border-radius: var(--auraf-r-control) !important;
  font-weight: 500 !important;
  letter-spacing: 0.015em !important;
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
  background-color: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--auraf-drawer-edge) !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: var(--auraf-shadow-card) !important;
  font-weight: 600 !important;
  letter-spacing: 0.025em !important;
  transition: background-color var(--auraf-dur-1) ease, box-shadow var(--auraf-dur-1) ease !important;
}
button[class*='_newSession']:hover {
  background-color: var(--dsw-alias-bg-layer-2) !important;
  color: var(--dsw-alias-label-primary) !important;
}
button[class*='_newSession']:active { transform: translateY(1px); box-shadow: none !important; }
button[class*='_newSession']:disabled { opacity: 0.48 !important; cursor: not-allowed; box-shadow: none !important; }
button[class*='_newSession'] kbd {
  color: inherit !important;
  background: transparent !important;
  border-color: currentColor !important;
  opacity: 0.72;
}

/* The field: a softly top-lit mineral sheet with barely-there sedimentary beds.
   The strata are 3% opacity, far below text contrast; no busy rib grid. */
[class*='_centerCol'], [class*='_mainPanel'] {
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary);
}
[data-slot='main.conversation'], [data-slot='main.conversation'] > div {
  background-color: var(--dsw-alias-bg-base) !important;
  color: var(--dsw-alias-label-primary) !important;
}
[data-slot='main.conversation'] > div {
  background-image:
    radial-gradient(90% 38% at 10% 0%, var(--st-lightfall) 0%, transparent 68%),
    repeating-linear-gradient(180deg, transparent 0 71px, var(--st-strata) 71px 72px) !important;
  background-repeat: no-repeat, repeat !important;
}
[data-slot='main.conversation'] [class*='_userStack'] [class*='_bubble'] {
  background-color: var(--dsw-alias-bg-layer-2) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--auraf-drawer-edge) !important;
  border-radius: var(--auraf-r-card) !important;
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
/* Use the tab owner's own ::after rule; never add a second underline. */
[class*='_tabActive']::after { background: var(--auraf-accent-text) !important; }
[data-conversation-content] a { color: var(--auraf-accent-text) !important; text-underline-offset: 2px; }
button[class*='_fileLink'], button[class*='_fileMention'] { color: var(--auraf-accent-text) !important; }
button[class*='_fileLink']:hover, button[class*='_fileMention']:hover { background-color: var(--auraf-accent-soft) !important; }

/* The welcome is a carved inscription: one oxide seal, generous tracking, no echo. */
[data-slot='main.conversation'] [class*='_titleGroup'] {
  color: var(--dsw-alias-label-primary) !important;
  font-family: 'Bahnschrift', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif !important;
  font-size: clamp(30px, 3.1vw, 44px) !important;
  font-weight: 600 !important;
  line-height: 1.2 !important;
  letter-spacing: 0.11em !important;
  padding-left: 18px !important;
  border-left: 3px solid var(--auraf-accent) !important;
  text-shadow: none !important;
  white-space: normal !important;
}
[data-slot='main.conversation'] [class*='_previewBadge'] {
  align-self: center;
  background: var(--auraf-accent-soft) !important;
  color: var(--auraf-accent-text) !important;
  border: 1px solid var(--auraf-accent-text) !important;
  border-radius: var(--auraf-r-pill) !important;
  box-shadow: none !important;
  font-size: 11px !important;
  font-weight: 600 !important;
  letter-spacing: 0.08em !important;
  line-height: 16px !important;
  padding: 2px 6px !important;
  text-shadow: none !important;
}
[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label] {
  background: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--auraf-drawer-edge) !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: var(--auraf-shadow-card) !important;
  font-weight: 500 !important;
  letter-spacing: 0.015em !important;
}
[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label]:hover {
  background: var(--dsw-alias-bg-layer-2) !important;
  color: var(--auraf-accent-text) !important;
  border-color: var(--auraf-focus) !important;
}

/* Composer: a pale stone slab with a top highlight and one recessed shadow. */
[data-composer-card] {
  background: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-primary) !important;
  border: 1px solid var(--auraf-drawer-edge) !important;
  border-radius: var(--auraf-r-card) !important;
  box-shadow: var(--auraf-shadow-card) !important;
  caret-color: var(--auraf-accent-text) !important;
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
  border: 1px solid transparent !important;
  border-radius: var(--auraf-r-control) !important;
  box-shadow: none !important;
}
[data-slot='conversation.composer'] button[class*='_add']:hover {
  background: var(--auraf-layer-hover) !important;
  color: var(--dsw-alias-label-primary) !important;
  border-color: var(--auraf-drawer-edge) !important;
}
[data-slot='conversation.composer'] button[class*='_primary'] {
  background: var(--auraf-accent) !important;
  color: var(--dsw-alias-label-primary-inverted) !important;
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

/* Tool records sit in the same layered stone: recessed output, neutral lift, no repeated seal. */
.auraf-toolcard {
  border-radius: var(--auraf-r-card) !important;
  border-color: var(--auraf-drawer-edge) !important;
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
  border-left: 1px solid var(--auraf-drawer-edge) !important;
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

    function selectedStudy() {
      try {
        return window.localStorage.getItem(AESTHETIC_STORAGE_KEY) === STUDY_STONE
          ? STUDY_STONE
          : STUDY_REDFIELD
      } catch (_noStorage) {
        return STUDY_REDFIELD
      }
    }

    const STUDIES = [
      { id: STUDY_REDFIELD, name: '朱砂动势', latin: 'VERMILION DRIVE', note: '暖纸与墨色，朱砂只落在关键动作。一记轻微的斜势，让长时间推演仍有呼吸。' },
      { id: STUDY_STONE, name: '石序', latin: 'STONE ORDER', note: '浅石灰纸与冷石墨。低对比的岩层、柔和的浮雕层次，一枚克制的朱砂印记。' },
    ]
    const isStudy = (value) => value === STUDY_REDFIELD || value === STUDY_STONE
    function writeStudy(study) {
      try { window.localStorage.setItem(AESTHETIC_STORAGE_KEY, study) } catch (_noStorage) {}
    }
    function ownStyle() {
      const current = document.getElementById(AESTHETIC_STYLE_ID)
      return current && current.dataset.owner === 'aurafolio-theme' ? current : null
    }
    function installAesthetic(ctx) {
      const listeners = new Set()
      let study = selectedStudy()
      const applyStudy = (next) => {
        if (!isStudy(next)) return false
        const existing = ownStyle()
        if (existing) {
          if (existing.dataset.study === next) { study = next; return true }
          existing.remove()
        }
        const style = document.createElement('style')
        style.id = AESTHETIC_STYLE_ID
        style.dataset.owner = 'aurafolio-theme'
        style.dataset.study = next
        style.textContent = next === STUDY_STONE ? STONE_CSS : REDFIELD_CSS
        document.head.appendChild(style)
        study = next
        return true
      }
      const publish = (next) => {
        if (!isStudy(next)) throw new Error('未知的主题：' + String(next))
        writeStudy(next)
        applyStudy(next)
        for (const listener of [...listeners]) {
          try { listener(study) } catch (_listener) {}
        }
        return study
      }
      ctx.provide('aurafolioTheme', {
        studies: STUDIES.map((item) => ({ ...item })),
        getStudy: () => study,
        setStudy: publish,
        subscribe(listener) {
          if (typeof listener !== 'function') return () => {}
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      })
      applyStudy(study)
      ctx.effect(() => {
        const onStorage = (event) => {
          if (event.key !== AESTHETIC_STORAGE_KEY) return
          const next = isStudy(event.newValue) ? event.newValue : STUDY_REDFIELD
          if (next !== study) { applyStudy(next); for (const listener of [...listeners]) { try { listener(study) } catch (_listener) {} } }
        }
        window.addEventListener('storage', onStorage)
        return () => {
          window.removeEventListener('storage', onStorage)
          listeners.clear()
          const current = ownStyle()
          if (current) current.remove()
        }
      })
    }

    /**
     * AuraFolio's 轻动效 preference is owned by core (`aurafolio.prefs`) and is
     * optional for this package. While `motion === false`, mark <html> so both
     * skin stylesheets turn off only the transitions they introduce; removing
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
        installAesthetic(ctx)
        installMotionPreference(ctx)
        tagConversationFont(ctx)

        // Official color theme preference: this module writes nothing to it.
        // `theme.setTheme` is the only entry point and it persists through the
        // Host settings scope — the same field the official Appearance row
        // writes. Replaying a localStorage copy on load is what reverted that
        // choice on the next refresh, so no restore loop runs here. The
        // AuraFolio skin choice is separate and writes `auraf.aesthetic.study`
        // in installAesthetic; core owns the display prefs in `aurafolio.prefs`.
      },
    }
  },
})
