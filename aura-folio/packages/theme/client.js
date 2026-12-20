/**
 * AuraFolio theme — Client half. Two form studies, no iconography.
 *
 * These are two original reading-desk skins built from colour, mass, axis,
 * rhythm and type. Study A, VERMILION DRIVE / 朱砂动势, pairs a vermilion ink
 * field with carbon-black type and diagonal pressure. Study B, STONE ORDER /
 * 石序, pairs limestone paper with graphite rules, a calm central axis and
 * restrained oxide-red accents. Neither uses emblems, slogans or political
 * imagery. Both are visual-only client skins.
 *
 * One registered theme package with official token overrides, one selected
 * form-study stylesheet, and the conversation type class. Every DOM resource
 * this module adds is registered through `ctx.effect` — the token override,
 * the three `<style>` elements and the class it puts on the conversation node —
 * so unloading the plugin retracts them. The official font preference is never
 * written; the scoped reading fonts belong to AuraFolio's own stylesheet.
 */
window.__ModuleLoader__.load({
  id: '@aurafolio/theme',
  factory() {
    /**
     * VERMILION DRIVE / 朱砂动势 — default palette for both colour schemes.
     *
     * Light is saturated field red, stock cream and carbon ink. Dark is a deep
     * oxblood column beside warm carbon paper with hot vermilion light. Values
     * are deliberate product colours, not a tint laid over a neutral theme.
     * STONE ORDER overrides these official tokens in its stone stylesheet.
     */
    const TOKENS = {
      '--dsw-alias-bg-base': { light: '#f3e8d2', dark: '#181312' },
      '--dsw-alias-bg-layer-1': { light: '#fff4df', dark: '#241c19' },
      '--dsw-alias-bg-layer-2': { light: '#e6d4b5', dark: '#362822' },
      '--dsw-alias-bg-layer-3': { light: '#fff4df', dark: '#30231d' },
      '--dsw-alias-bg-overlay': { light: '#fff4df', dark: '#241c19' },
      '--dsw-alias-border-l1': { light: 'rgba(25,20,17,0.24)', dark: 'rgba(247,233,208,0.22)' },
      '--dsw-alias-border-l2': { light: 'rgba(25,20,17,0.42)', dark: 'rgba(247,233,208,0.36)' },
      '--dsw-alias-border-l3': { light: 'rgba(25,20,17,0.16)', dark: 'rgba(247,233,208,0.16)' },
      '--dsw-alias-border-l4': { light: 'rgba(25,20,17,0.55)', dark: 'rgba(247,233,208,0.44)' },
      '--dsw-alias-border-selected': { light: '#c42226', dark: '#ff6154' },
      '--dsw-alias-brand-primary': { light: '#c42226', dark: '#ff6154' },
      '--dsw-alias-label-primary': { light: '#191411', dark: '#f7e9d0' },
      '--dsw-alias-label-secondary': { light: '#5b4437', dark: '#ceb9a2' },
      '--dsw-alias-label-tertiary': { light: '#705748', dark: '#bda892' },
      '--dsw-alias-label-caption': { light: '#5b4437', dark: '#ceb9a2' },
      '--dsw-alias-label-primary-inverted': { light: '#fff4df', dark: '#1b1512' },
      '--dsw-alias-state-error-primary': { light: '#9a1b20', dark: '#ff8b7d' },
      '--dsw-alias-state-success-primary': { light: '#28633e', dark: '#82c99a' },
      '--dsw-alias-state-warn-primary': { light: '#75540f', dark: '#efbf5a' },
      '--dsw-alias-state-idle-primary': { light: '#756a5d', dark: '#b9ad9c' },
      '--dsw-specific-sidebar-fill': { light: '#c42226', dark: '#8e1e26' },
      '--dsw-alias-appearance-selected-border': { light: '#c42226', dark: '#ff6154' },

      // Primary actions. The composer's send button has its own treatment below;
      // these keep menus, dialogs and transient controls in the same ink family.
      '--dsw-alias-button-primary-fill': { light: '#c42226', dark: '#ff6154' },
      '--dsw-alias-button-primary-hover': { light: '#a31b20', dark: '#ff877a' },
      '--dsw-alias-button-primary-dimmed': { light: '#e6d4b5', dark: '#362822' },
      '--dsw-alias-button-info-fill': { light: '#c42226', dark: '#ff6154' },
      '--dsw-alias-button-info-hover': { light: '#a31b20', dark: '#ff877a' },
      '--dsw-alias-button-ghost-active-fill': { light: 'rgba(196,34,38,0.12)', dark: 'rgba(255,97,84,0.18)' },
      '--dsw-alias-button-ghost-active-border': { light: '#a31b20', dark: '#ff6154' },
      '--dsw-alias-button-floating-fill': { light: '#fff4df', dark: '#30231d' },
      '--dsw-alias-button-floating-hover': { light: '#ead9ba', dark: '#3d2d25' },
      '--dsw-alias-button-elevated-fill': { light: '#fff4df', dark: '#30231d' },
      '--dsw-alias-button-contrast-fill': { light: '#191411', dark: '#f7e9d0' },
      '--dsw-alias-card-fill': { light: '#fff4df', dark: '#241c19' },
      '--dsw-alias-card-fill-hover': { light: '#e6d4b5', dark: '#362822' },
      '--dsw-alias-card-tile-fill': { light: 'rgba(255,244,223,0.65)', dark: 'rgba(247,233,208,0.05)' },
      '--dsw-alias-bg-mask-1': { light: 'rgba(25,20,17,0.42)', dark: 'rgba(0,0,0,0.64)' },

      // Code and prose in an active session: keep the paper/ink hierarchy, while
      // preserving enough separation for inline code, banners and fenced blocks.
      '--dsw-alias-markdown-code-block': { light: '#ead9ba', dark: '#1b1512' },
      '--dsw-alias-markdown-code-block-banner': { light: '#e6d4b5', dark: '#30231d' },
      '--dsw-alias-markdown-inline-code': { light: '#ead9ba', dark: '#30231d' },
      '--dsw-alias-markdown-tag': { light: '#e6d4b5', dark: '#362822' },
      '--dsw-alias-markdown-citation': { light: '#a31b20', dark: '#ff9e8d' },
      '--dsw-alias-bg-document-selection': { light: 'rgba(222,58,43,0.52)', dark: 'rgba(255,97,84,0.36)' },

      // AuraFolio project-stack and rail materials. Shape, shadow and ink change
      // with the theme; no soft white Apple cards survive this palette.
      '--auraf-drawer': { light: '#ead9ba', dark: '#201916' },
      '--auraf-drawer-edge': { light: 'rgba(25,20,17,0.55)', dark: 'rgba(247,233,208,0.25)' },
      '--auraf-drawer-shadow': { light: 'rgba(25,20,17,0.24)', dark: 'rgba(0,0,0,0.55)' },
      '--auraf-paper': { light: '#fff4df', dark: '#241c19' },
      '--auraf-paper-edge': { light: 'rgba(25,20,17,0.65)', dark: 'rgba(247,233,208,0.27)' },
      '--auraf-paper-shadow': { light: 'rgba(196,34,38,0.30)', dark: 'rgba(0,0,0,0.40)' },
      '--auraf-paper-hi': { light: 'rgba(255,255,255,0.38)', dark: 'rgba(247,233,208,0.06)' },
      '--auraf-paper-lo': { light: 'rgba(25,20,17,0.055)', dark: 'rgba(0,0,0,0.28)' },
      '--auraf-paper-face': { light: '#fff4df', dark: '#241c19' },
      '--auraf-paper-face-lo': { light: '#e6d4b5', dark: '#30231d' },
      '--auraf-ink': { light: '#191411', dark: '#f7e9d0' },
      '--auraf-ink-soft': { light: '#5b4437', dark: '#ceb9a2' },
      '--auraf-accent': { light: '#c42226', dark: '#ff6154' },
      '--auraf-accent-soft': { light: 'rgba(196,34,38,0.16)', dark: 'rgba(255,97,84,0.18)' },
      '--auraf-r-card': { light: '0px', dark: '0px' },
      '--auraf-r-control': { light: '0px', dark: '0px' },
      '--auraf-r-pill': { light: '0px', dark: '0px' },
      '--auraf-shadow-card': { light: '6px 6px 0 rgba(25,20,17,0.95)', dark: '6px 6px 0 #8f161d' },
      '--auraf-shadow-pop': { light: '8px 8px 0 #191411', dark: '8px 8px 0 #d33832' },

      // Scale and motion are unchanged: density should feel like the same tool.
      '--auraf-space-1': { light: '4px', dark: '4px' },
      '--auraf-space-2': { light: '8px', dark: '8px' },
      '--auraf-space-3': { light: '12px', dark: '12px' },
      '--auraf-space-4': { light: '16px', dark: '16px' },
      '--auraf-dur-1': { light: '120ms', dark: '120ms' },
      '--auraf-dur-2': { light: '180ms', dark: '180ms' },
      '--auraf-dur-3': { light: '240ms', dark: '240ms' },
      '--auraf-layer-hover': { light: 'rgba(196,34,38,0.08)', dark: 'rgba(255,97,84,0.13)' },
      '--auraf-layer-press': { light: 'rgba(196,34,38,0.16)', dark: 'rgba(255,97,84,0.22)' },
      '--auraf-surface-2': { light: '#ead9ba', dark: '#30231d' },
      '--auraf-surface-3': { light: '#dbc49f', dark: '#3d2d25' },
      '--auraf-label-caption': { light: '#5b4437', dark: '#ceb9a2' },

      // Status hues are deliberately less shouty than the brand vermilion so a
      // running dot, a warning and a destructive action don't read as the same
      // thing. They remain paired with their original icons and labels.
      '--auraf-state-run': { light: '#1e5b78', dark: '#8bc1d8' },
      '--auraf-state-new': { light: '#28633e', dark: '#82c99a' },
      '--auraf-state-ask': { light: '#75540f', dark: '#efbf5a' },
      '--auraf-lamp-ring': { light: 'rgba(25,20,17,0.32)', dark: 'rgba(0,0,0,0.56)' },
      '--auraf-lamp-glow': { light: 'rgba(40,99,62,0.26)', dark: 'rgba(130,201,154,0.44)' },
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
     * Editorial roles shared by either study: headings are heavy and upright
     * in both colour schemes, with extra tracking for an engraved voice.
     * The study-specific headline and controls live in the CSS below.
     *
     * Buttons deliberately keep the UI face because their labels are mostly CJK;
     * the display voice belongs to headings and Latin
     * captions. The stylesheet is owned by the plugin fiber: unloading the plugin
     * removes the element, so no heading override survives it.
     */
    const TYPE_STYLE_ID = 'auraf-type-roles'
    function installTypeRoles(ctx) {
      if (document.getElementById(TYPE_STYLE_ID)) return
      const style = document.createElement('style')
      style.id = TYPE_STYLE_ID
      style.textContent = [
        'body h1, body h2, body h3, body h4, body h5, body h6 {',
        '  font-family: "Bahnschrift", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Sarasa Gothic SC", sans-serif;',
        '  font-weight: 800 !important;',
        '  letter-spacing: 0.02em !important;',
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
     * Two abstract form studies, never two sets of icons. VERMILION DRIVE
     * (default) is an expansive red mass with a diagonal field and type offset
     * like a second ink plate. STONE ORDER is limestone, graphite fluting,
     * a strict central axis and restrained oxide-red accents.
     *
     * A small developer switch keeps both studies in the same original product
     * skin for review: localStorage['auraf.aesthetic.study'] = 'stone', then
     * reload. Unknown values fall back to redfield. This changes only the
     * selected stylesheet, nothing about sessions, labels, behaviour or data.
     */
    const REDFIELD_CSS = `/*
 * STUDY A — VERMILION DRIVE / 朱砂动势
 * A seal-red ink field, carbon type, warm stock and offset screen-print edges.
 * The visual vocabulary is layout, colour and type: no emblems or imagery.
 */

body {
  --rf-bg: #f3e8d2;
  --rf-hi: #fff4df;
  --rf-lo: #e6d4b5;
  --rf-ink: #191411;
  --rf-soft: #5b4437;
  --rf-rule: rgba(25, 20, 17, 0.28);
  --rf-field: #c42226;
  --rf-field-ink: #fff4df;
  --rf-field-rule: rgba(255, 244, 223, 0.3);
  --rf-field-hover: rgba(0, 0, 0, 0.17);
  --rf-hot: #de3a2b;
  --rf-action: #c42226;
  --rf-on-action: #fff4df;
  --rf-halftone: rgba(25, 20, 17, 0.075);
  --rf-cta-bg: #191411;
  --rf-cta-ink: #fff4df;
  --rf-cta-shadow: #de3a2b;
  --rf-cta-hover: #c42226;
  --rf-cta-hover-ink: #fff4df;
  --dsw-alias-bg-base: var(--rf-bg) !important;
  --dsw-alias-bg-layer-1: var(--rf-hi) !important;
  --dsw-alias-bg-layer-2: var(--rf-lo) !important;
  --dsw-alias-bg-layer-3: var(--rf-hi) !important;
  --dsw-alias-bg-overlay: var(--rf-hi) !important;
  --dsw-alias-border-l1: rgba(25, 20, 17, 0.25) !important;
  --dsw-alias-border-l2: rgba(25, 20, 17, 0.45) !important;
  --dsw-alias-border-l3: rgba(25, 20, 17, 0.16) !important;
  --dsw-alias-border-l4: rgba(25, 20, 17, 0.58) !important;
  --dsw-alias-border-selected: var(--rf-action) !important;
  --dsw-alias-brand-primary: var(--rf-action) !important;
  --dsw-alias-label-primary: var(--rf-ink) !important;
  --dsw-alias-label-secondary: var(--rf-soft) !important;
  --dsw-alias-label-tertiary: #705748 !important;
  --dsw-alias-label-caption: var(--rf-soft) !important;
  --dsw-alias-label-primary-inverted: var(--rf-on-action) !important;
  --dsw-alias-state-error-primary: #9a1b20 !important;
  --dsw-alias-state-success-primary: #28633e !important;
  --dsw-alias-state-warn-primary: #75540f !important;
  --dsw-alias-state-idle-primary: #756a5d !important;
  --dsw-specific-sidebar-fill: var(--rf-field) !important;
  --dsw-alias-appearance-selected-border: var(--rf-action) !important;
  --dsw-alias-button-primary-fill: var(--rf-action) !important;
  --dsw-alias-button-primary-hover: #a31b20 !important;
  --dsw-alias-button-primary-dimmed: var(--rf-lo) !important;
  --dsw-alias-button-info-fill: var(--rf-action) !important;
  --dsw-alias-button-info-hover: #a31b20 !important;
  --dsw-alias-button-ghost-active-fill: rgba(196, 34, 38, 0.12) !important;
  --dsw-alias-button-ghost-active-border: #a31b20 !important;
  --dsw-alias-button-floating-fill: var(--rf-hi) !important;
  --dsw-alias-button-floating-hover: var(--rf-lo) !important;
  --dsw-alias-button-elevated-fill: var(--rf-hi) !important;
  --dsw-alias-button-contrast-fill: var(--rf-ink) !important;
  --dsw-alias-card-fill: var(--rf-hi) !important;
  --dsw-alias-card-fill-hover: var(--rf-lo) !important;
  --dsw-alias-card-tile-fill: rgba(255, 244, 223, 0.68) !important;
  --dsw-alias-bg-mask-1: rgba(25, 20, 17, 0.45) !important;
  --dsw-alias-markdown-code-block: #ead9ba !important;
  --dsw-alias-markdown-code-block-banner: var(--rf-lo) !important;
  --dsw-alias-markdown-inline-code: #ead9ba !important;
  --dsw-alias-markdown-tag: var(--rf-lo) !important;
  --dsw-alias-markdown-citation: #9e1d22 !important;
  --dsw-alias-bg-document-selection: rgba(222, 58, 43, 0.22) !important;
  --auraf-paper: var(--rf-hi) !important;
  --auraf-paper-face: var(--rf-hi) !important;
  --auraf-paper-face-lo: var(--rf-lo) !important;
  --auraf-ink: var(--rf-ink) !important;
  --auraf-ink-soft: var(--rf-soft) !important;
  --auraf-accent: var(--rf-action) !important;
  --auraf-accent-soft: rgba(196, 34, 38, 0.13) !important;
  --auraf-paper-edge: rgba(25, 20, 17, 0.42) !important;
  --auraf-drawer: var(--rf-lo) !important;
  --auraf-drawer-edge: var(--rf-rule) !important;
  --auraf-drawer-shadow: rgba(25, 20, 17, 0.24) !important;
  --auraf-surface-2: var(--rf-lo) !important;
  --auraf-surface-3: #dbc49f !important;
  --auraf-shadow-card: 6px 6px 0 var(--rf-ink) !important;
  --auraf-shadow-pop: 8px 8px 0 var(--rf-action) !important;
  --auraf-r-card: 0px !important;
  --auraf-r-control: 0px !important;
  --auraf-r-pill: 0px !important;
}

body[data-ds-dark-theme] {
  --rf-bg: #181312;
  --rf-hi: #241c19;
  --rf-lo: #362822;
  --rf-ink: #f7e9d0;
  --rf-soft: #ceb9a2;
  --rf-rule: rgba(247, 233, 208, 0.26);
  --rf-field: #8e1e26;
  --rf-field-ink: #f7e9d0;
  --rf-field-rule: rgba(247, 233, 208, 0.24);
  --rf-field-hover: rgba(0, 0, 0, 0.25);
  --rf-hot: #ff6154;
  --rf-action: #ff6154;
  --rf-on-action: #1b1512;
  --rf-halftone: rgba(247, 233, 208, 0.055);
  --rf-cta-bg: #f7e9d0;
  --rf-cta-ink: #1b1512;
  --rf-cta-shadow: #ff6154;
  --rf-cta-hover: #ff6154;
  --rf-cta-hover-ink: #1b1512;
  --dsw-alias-bg-base: var(--rf-bg) !important;
  --dsw-alias-bg-layer-1: var(--rf-hi) !important;
  --dsw-alias-bg-layer-2: var(--rf-lo) !important;
  --dsw-alias-bg-layer-3: var(--rf-hi) !important;
  --dsw-alias-bg-overlay: var(--rf-hi) !important;
  --dsw-alias-border-l1: rgba(247, 233, 208, 0.24) !important;
  --dsw-alias-border-l2: rgba(247, 233, 208, 0.38) !important;
  --dsw-alias-border-l3: rgba(247, 233, 208, 0.17) !important;
  --dsw-alias-border-l4: rgba(247, 233, 208, 0.47) !important;
  --dsw-alias-border-selected: var(--rf-action) !important;
  --dsw-alias-brand-primary: var(--rf-action) !important;
  --dsw-alias-label-primary: var(--rf-ink) !important;
  --dsw-alias-label-secondary: var(--rf-soft) !important;
  --dsw-alias-label-tertiary: #bda892 !important;
  --dsw-alias-label-caption: var(--rf-soft) !important;
  --dsw-alias-label-primary-inverted: #1b1512 !important;
  --dsw-alias-state-error-primary: #ff8b7d !important;
  --dsw-alias-state-success-primary: #82c99a !important;
  --dsw-alias-state-warn-primary: #efbf5a !important;
  --dsw-alias-state-idle-primary: #b9ad9c !important;
  --dsw-specific-sidebar-fill: var(--rf-field) !important;
  --dsw-alias-appearance-selected-border: var(--rf-action) !important;
  --dsw-alias-button-primary-fill: #d33832 !important;
  --dsw-alias-button-primary-hover: #b12829 !important;
  --dsw-alias-button-primary-dimmed: var(--rf-lo) !important;
  --dsw-alias-button-info-fill: #d33832 !important;
  --dsw-alias-button-info-hover: #b12829 !important;
  --dsw-alias-button-ghost-active-fill: rgba(255, 97, 84, 0.17) !important;
  --dsw-alias-button-ghost-active-border: var(--rf-action) !important;
  --dsw-alias-button-floating-fill: var(--rf-hi) !important;
  --dsw-alias-button-floating-hover: var(--rf-lo) !important;
  --dsw-alias-button-elevated-fill: var(--rf-hi) !important;
  --dsw-alias-button-contrast-fill: var(--rf-ink) !important;
  --dsw-alias-card-fill: var(--rf-hi) !important;
  --dsw-alias-card-fill-hover: var(--rf-lo) !important;
  --dsw-alias-card-tile-fill: rgba(247, 233, 208, 0.055) !important;
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.67) !important;
  --dsw-alias-markdown-code-block: #201916 !important;
  --dsw-alias-markdown-code-block-banner: #30231d !important;
  --dsw-alias-markdown-inline-code: #30231d !important;
  --dsw-alias-markdown-tag: #362822 !important;
  --dsw-alias-markdown-citation: #ff9e8d !important;
  --dsw-alias-bg-document-selection: rgba(255, 97, 84, 0.34) !important;
  --auraf-paper: var(--rf-hi) !important;
  --auraf-paper-face: var(--rf-hi) !important;
  --auraf-paper-face-lo: #30231d !important;
  --auraf-ink: var(--rf-ink) !important;
  --auraf-ink-soft: var(--rf-soft) !important;
  --auraf-accent: var(--rf-action) !important;
  --auraf-accent-soft: rgba(255, 97, 84, 0.18) !important;
  --auraf-paper-edge: rgba(247, 233, 208, 0.30) !important;
  --auraf-drawer: #30231d !important;
  --auraf-drawer-edge: rgba(247, 233, 208, 0.25) !important;
  --auraf-drawer-shadow: rgba(0, 0, 0, 0.55) !important;
  --auraf-surface-2: #30231d !important;
  --auraf-surface-3: #3d2d25 !important;
  --auraf-shadow-card: 6px 6px 0 var(--rf-ink) !important;
  --auraf-shadow-pop: 8px 8px 0 var(--rf-action) !important;
}

body {
  background-color: var(--rf-bg) !important;
  color: var(--rf-ink);
  caret-color: var(--rf-action);
  accent-color: var(--rf-action);
}

::selection {
  background: var(--rf-action);
  color: var(--rf-on-action);
}

:where(button, a, input, textarea, select, [role='button'], [contenteditable='true']):focus-visible {
  outline: 2px solid var(--rf-action) !important;
  outline-offset: 2px !important;
}

/* Field 01: the sidebar is the dominant red mass. No trim, ornament or icon. */
[class*='_sidebarCol'] {
  background-color: var(--rf-field) !important;
  box-shadow: inset -5px 0 0 var(--rf-ink);
}

[data-slot='sidebar'] > div {
  background: transparent !important;
  color: var(--rf-field-ink);
}

[data-slot='sidebar'] button,
[data-slot='sidebar'] [class*='_sectionLabel'],
[data-slot='sidebar'] [class*='_emptyState'],
[data-slot='sidebar'] [class*='_emptyState'] > div {
  color: var(--rf-field-ink) !important;
}

[data-slot='sidebar'] svg,
[data-slot='sidebar'] [class*='_folder'] {
  color: inherit !important;
}

[class*='_logoRow'] button[class*='_brand'] {
  height: 34px !important;
  padding: 4px 7px !important;
  background: var(--rf-hi) !important;
  color: var(--rf-ink) !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}

[class*='_logoRow'] button[class*='_toggle'] {
  color: var(--rf-field-ink) !important;
  opacity: 0.84;
}

button[class*='_newSession'] {
  background: var(--rf-cta-bg) !important;
  color: var(--rf-cta-ink) !important;
  border: 2px solid var(--rf-cta-bg) !important;
  border-radius: 0 !important;
  box-shadow: 4px 4px 0 var(--rf-cta-shadow) !important;
  font-weight: 800 !important;
  letter-spacing: 0.075em !important;
  transition: transform 120ms ease, box-shadow 120ms ease, background-color 120ms ease !important;
}

button[class*='_newSession']:hover {
  background: var(--rf-cta-hover) !important;
  color: var(--rf-cta-hover-ink) !important;
  transform: translate(-1px, -1px);
  box-shadow: 5px 5px 0 var(--rf-cta-shadow) !important;
}

button[class*='_newSession']:active {
  transform: translate(2px, 2px);
  box-shadow: 2px 2px 0 var(--rf-cta-shadow) !important;
}

button[class*='_newSession'] kbd {
  color: inherit !important;
  background: transparent !important;
  border-color: currentColor !important;
}

[data-slot='sidebar'] button[class*='_panelRow'] {
  border-radius: 0 !important;
  font-weight: 600 !important;
  letter-spacing: 0.055em;
}

[data-slot='sidebar'] button[class*='_panelRow']:hover,
[data-slot='sidebar'] button[class*='_iconButton']:hover,
[data-slot='sidebar'] button[class*='_searchButton']:hover {
  background-color: var(--rf-field-hover) !important;
}

[data-slot='sidebar'] [class*='_sessionRow'] {
  border-radius: 0 !important;
}

[data-slot='sidebar'] [class*='_sessionRow'][class*='_selected'] {
  background: var(--rf-field-hover) !important;
  box-shadow: inset 3px 0 0 var(--rf-field-ink);
  color: var(--rf-field-ink) !important;
}

[data-slot='sidebar'] [class*='_sectionHeader'] {
  border-bottom: 1px solid var(--rf-field-rule);
  color: var(--rf-field-ink) !important;
  border-radius: 0 !important;
}

[data-slot='sidebar'] [class*='_sectionLabel'] {
  font-weight: 800 !important;
  letter-spacing: 0.15em !important;
}

[data-slot='sidebar'] [class*='_emptyState'] {
  color: var(--rf-field-ink) !important;
  opacity: 0.76;
  letter-spacing: 0.06em;
}

[data-slot='sidebar'] input {
  color: var(--rf-field-ink) !important;
}

[data-slot='sidebar'] :focus-visible {
  outline-color: var(--rf-field-ink) !important;
}

/* Field 02: one bright diagonal mass against stock; no emblem in the hero. */
[class*='_centerCol'],
[class*='_mainPanel'],
[data-slot='main'] {
  background-color: var(--rf-bg) !important;
  color: var(--rf-ink);
}

[class*='_centerCol'] {
  background-image: radial-gradient(circle at center, var(--rf-halftone) 0 1px, transparent 1.3px);
  background-size: 11px 11px;
}

[data-slot='main.conversation'],
[data-slot='main.conversation'] > div {
  background-color: var(--rf-bg) !important;
  color: var(--rf-ink) !important;
}

[data-slot='main.conversation'] > div {
  background-image:
    radial-gradient(circle at center, var(--rf-halftone) 0 1px, transparent 1.3px),
    linear-gradient(116deg, transparent 0 75%, var(--rf-hot) 75% 100%) !important;
  background-size: 11px 11px, auto !important;
  background-repeat: repeat, no-repeat !important;
  background-position: 0 0, center !important;
}

[data-slot='conversation.header'] > header {
  background: transparent !important;
  color: var(--rf-ink) !important;
  box-shadow: inset 0 -1px 0 var(--rf-rule);
}

[data-slot='conversation.header'] > header::before,
[data-slot='conversation.header'] > header::after {
  content: none !important;
  display: none !important;
}

[data-slot='main.conversation'] [class*='_headline'] {
  align-items: center;
  gap: 16px !important;
  min-height: 68px;
}

[data-slot='main.conversation'] [class*='_headline'] [class*='_fishHitbox'] {
  display: none !important;
}

[data-slot='main.conversation'] [class*='_titleGroup'] {
  color: var(--rf-ink) !important;
  font-family: 'Bahnschrift', 'Microsoft YaHei UI', 'Microsoft YaHei', 'SimHei', 'Sarasa Gothic SC', sans-serif !important;
  font-size: 56px !important;
  font-weight: 900 !important;
  line-height: 1.12 !important;
  letter-spacing: 0.045em !important;
  white-space: nowrap;
  text-shadow: 4px 4px 0 var(--rf-hot);
}

[data-slot='main.conversation'] [class*='_previewBadge'] {
  align-self: center;
  background: var(--rf-action) !important;
  color: var(--rf-on-action) !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  font-size: 11px !important;
  font-weight: 800 !important;
  letter-spacing: 0.09em !important;
  line-height: 18px !important;
  padding: 3px 7px !important;
}

[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label] {
  background: var(--rf-hi) !important;
  color: var(--rf-ink) !important;
  border: 1px solid var(--rf-ink) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  font-weight: 800 !important;
  letter-spacing: 0.05em !important;
}

[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label]:hover {
  background: var(--rf-action) !important;
  color: var(--rf-on-action) !important;
}

[data-slot='main.conversation'] [class*='_composerStack'] [class*='_card'] {
  background: var(--rf-hi) !important;
  color: var(--rf-ink) !important;
  border: 2px solid var(--rf-ink) !important;
  border-radius: 0 !important;
  box-shadow: 8px 8px 0 var(--rf-ink), inset 0 5px 0 var(--rf-action) !important;
  caret-color: var(--rf-action);
}

[data-slot='main.conversation'] [class*='_composerStack'] [class*='_card']:focus-within {
  border-color: var(--rf-action) !important;
  box-shadow: 8px 8px 0 var(--rf-ink), inset 0 5px 0 var(--rf-action) !important;
}

[data-slot='conversation.composer'] [class*='_input'] {
  color: var(--rf-ink) !important;
  font-weight: 500;
}

[data-slot='conversation.composer'] [class*='_placeholder'] {
  color: var(--rf-soft) !important;
  opacity: 1 !important;
  letter-spacing: 0.03em;
}

[data-slot='conversation.composer'] button[class*='_add'] {
  background: var(--rf-bg) !important;
  color: var(--rf-ink) !important;
  border: 2px solid var(--rf-ink) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}

[data-slot='conversation.composer'] button[class*='_add']:hover {
  background: var(--rf-action) !important;
  color: var(--rf-on-action) !important;
}

[data-slot='conversation.composer'] button[class*='_primary'] {
  border: 2px solid var(--rf-ink) !important;
  border-radius: 0 !important;
  background: var(--rf-action) !important;
  color: var(--rf-on-action) !important;
  box-shadow: 3px 3px 0 var(--rf-ink) !important;
  opacity: 1 !important;
}

[data-slot='conversation.composer'] button[class*='_primary']:hover {
  filter: brightness(0.88);
}

[data-slot='conversation.composer'] button[class*='_primary']:disabled {
  background: var(--rf-lo) !important;
  color: var(--rf-soft) !important;
  border-color: var(--rf-rule) !important;
  box-shadow: none !important;
}

@media (max-width: 960px) {
  [data-slot='main.conversation'] [class*='_titleGroup'] {
    font-size: 48px !important;
  }
}

@media (max-width: 860px) {
  [data-slot='main.conversation'] [class*='_titleGroup'] {
    font-size: 38px !important;
  }
}

@media (prefers-reduced-motion: reduce) {
  button[class*='_newSession'] {
    transition: none !important;
  }
}

/* One material system for received tool cards, the Cardea ledger and rail.
   Shapes and accents change here; fold state, hit targets and labels do not. */
.auraf-toolcard {
  border-radius: 0 !important;
  border-color: var(--rf-rule) !important;
  background: var(--rf-hi) !important;
  box-shadow: 3px 3px 0 var(--rf-ink) !important;
}
.dcg-proc { border-bottom-color: var(--rf-rule) !important; }
.dcg-proc-mark { color: var(--rf-action) !important; }
.dcg-items { border-left-color: var(--rf-rule) !important; }
.dcg-item { border-radius: 0 !important; }
.dcg-item:hover { background: var(--auraf-accent-soft) !important; color: var(--rf-ink) !important; }
.dcg-body {
  border-radius: 0 !important;
  border-left: 2px solid var(--rf-action);
  background: var(--rf-lo) !important;
  color: var(--rf-ink) !important;
}
.auraf-card[data-latest='true'] { box-shadow: 4px 4px 0 var(--rf-action) !important; }
@media (prefers-reduced-motion: reduce) {
  .auraf-card { transition: none !important; }
}`

    const STONE_CSS = `/*
 * STUDY B — STONE ORDER / 石序
 * Limestone paper, graphite groundwork, a quiet central axis and shallow
 * architectural rules. The vocabulary is paper, stone and ink: no emblems,
 * monuments or imagery.
 */

body {
  --st-bg: #d6d0c2;
  --st-hi: #e6e0d3;
  --st-lo: #c2baa9;
  --st-ink: #1b1e1f;
  --st-soft: #4f504b;
  --st-rule: rgba(27, 30, 31, 0.3);
  --st-field: #1e2223;
  --st-field-2: #2a3031;
  --st-field-ink: #ebe4d5;
  --st-field-line: rgba(235, 228, 213, 0.085);
  --st-field-rule: rgba(235, 228, 213, 0.19);
  --st-field-hover: rgba(235, 228, 213, 0.075);
  --st-plaque: #ebe4d5;
  --st-plaque-ink: #1b1e1f;
  --st-accent: #7a1e23;
  --st-accent-deep: #5f171b;
  --st-on-accent: #f2ead9;
  --st-rib: rgba(27, 30, 31, 0.055);
  --dsw-alias-bg-base: var(--st-bg) !important;
  --dsw-alias-bg-layer-1: var(--st-hi) !important;
  --dsw-alias-bg-layer-2: var(--st-lo) !important;
  --dsw-alias-bg-layer-3: var(--st-hi) !important;
  --dsw-alias-bg-overlay: var(--st-hi) !important;
  --dsw-alias-border-l1: rgba(27, 30, 31, 0.25) !important;
  --dsw-alias-border-l2: rgba(27, 30, 31, 0.45) !important;
  --dsw-alias-border-l3: rgba(27, 30, 31, 0.17) !important;
  --dsw-alias-border-l4: rgba(27, 30, 31, 0.58) !important;
  --dsw-alias-border-selected: var(--st-accent) !important;
  --dsw-alias-brand-primary: var(--st-accent) !important;
  --dsw-alias-label-primary: var(--st-ink) !important;
  --dsw-alias-label-secondary: var(--st-soft) !important;
  --dsw-alias-label-tertiary: #626258 !important;
  --dsw-alias-label-caption: var(--st-soft) !important;
  --dsw-alias-label-primary-inverted: var(--st-on-accent) !important;
  --dsw-alias-state-error-primary: #8f2025 !important;
  --dsw-alias-state-success-primary: #2c5f4a !important;
  --dsw-alias-state-warn-primary: #73561e !important;
  --dsw-alias-state-idle-primary: #6f6a5e !important;
  --dsw-specific-sidebar-fill: var(--st-field) !important;
  --dsw-alias-appearance-selected-border: var(--st-accent) !important;
  --dsw-alias-button-primary-fill: var(--st-accent) !important;
  --dsw-alias-button-primary-hover: var(--st-accent-deep) !important;
  --dsw-alias-button-primary-dimmed: var(--st-lo) !important;
  --dsw-alias-button-info-fill: var(--st-accent) !important;
  --dsw-alias-button-info-hover: var(--st-accent-deep) !important;
  --dsw-alias-button-ghost-active-fill: rgba(122, 30, 35, 0.1) !important;
  --dsw-alias-button-ghost-active-border: var(--st-accent) !important;
  --dsw-alias-button-floating-fill: var(--st-hi) !important;
  --dsw-alias-button-floating-hover: var(--st-lo) !important;
  --dsw-alias-button-elevated-fill: var(--st-hi) !important;
  --dsw-alias-button-contrast-fill: var(--st-ink) !important;
  --dsw-alias-card-fill: var(--st-hi) !important;
  --dsw-alias-card-fill-hover: var(--st-lo) !important;
  --dsw-alias-card-tile-fill: rgba(230, 224, 211, 0.5) !important;
  --dsw-alias-bg-mask-1: rgba(15, 17, 18, 0.5) !important;
  --dsw-alias-markdown-code-block: #cbc4b4 !important;
  --dsw-alias-markdown-code-block-banner: var(--st-lo) !important;
  --dsw-alias-markdown-inline-code: #cbc4b4 !important;
  --dsw-alias-markdown-tag: var(--st-lo) !important;
  --dsw-alias-markdown-citation: #7a1e23 !important;
  --dsw-alias-bg-document-selection: rgba(122, 30, 35, 0.22) !important;
  --auraf-paper: var(--st-hi) !important;
  --auraf-paper-face: var(--st-hi) !important;
  --auraf-paper-face-lo: var(--st-lo) !important;
  --auraf-ink: var(--st-ink) !important;
  --auraf-ink-soft: var(--st-soft) !important;
  --auraf-accent: var(--st-accent) !important;
  --auraf-accent-soft: rgba(122, 30, 35, 0.11) !important;
  --auraf-paper-edge: rgba(27, 30, 31, 0.32) !important;
  --auraf-drawer: var(--st-lo) !important;
  --auraf-drawer-edge: var(--st-rule) !important;
  --auraf-drawer-shadow: rgba(27, 30, 31, 0.22) !important;
  --auraf-surface-2: var(--st-lo) !important;
  --auraf-surface-3: #b8af9c !important;
  --auraf-shadow-card: 4px 4px 0 var(--st-ink) !important;
  --auraf-shadow-pop: 6px 6px 0 var(--st-accent) !important;
  --auraf-r-card: 0px !important;
  --auraf-r-control: 0px !important;
  --auraf-r-pill: 0px !important;
}

body[data-ds-dark-theme] {
  --st-bg: #151819;
  --st-hi: #202526;
  --st-lo: #2c3334;
  --st-ink: #e8e1d1;
  --st-soft: #b4b0a3;
  --st-rule: rgba(232, 225, 209, 0.25);
  --st-field: #0e1112;
  --st-field-2: #202728;
  --st-field-ink: #e8e1d1;
  --st-field-line: rgba(232, 225, 209, 0.065);
  --st-field-rule: rgba(232, 225, 209, 0.16);
  --st-field-hover: rgba(232, 225, 209, 0.07);
  --st-accent: #a43d38;
  --st-accent-deep: #89302d;
  --st-on-accent: #f8f0df;
  --st-rib: rgba(232, 225, 209, 0.042);
  --dsw-alias-bg-base: var(--st-bg) !important;
  --dsw-alias-bg-layer-1: var(--st-hi) !important;
  --dsw-alias-bg-layer-2: var(--st-lo) !important;
  --dsw-alias-bg-layer-3: var(--st-hi) !important;
  --dsw-alias-bg-overlay: var(--st-hi) !important;
  --dsw-alias-border-l1: rgba(232, 225, 209, 0.22) !important;
  --dsw-alias-border-l2: rgba(232, 225, 209, 0.34) !important;
  --dsw-alias-border-l3: rgba(232, 225, 209, 0.15) !important;
  --dsw-alias-border-l4: rgba(232, 225, 209, 0.43) !important;
  --dsw-alias-border-selected: var(--st-accent) !important;
  --dsw-alias-brand-primary: var(--st-accent) !important;
  --dsw-alias-label-primary: var(--st-ink) !important;
  --dsw-alias-label-secondary: var(--st-soft) !important;
  --dsw-alias-label-tertiary: #9e9b91 !important;
  --dsw-alias-label-caption: var(--st-soft) !important;
  --dsw-alias-label-primary-inverted: var(--st-on-accent) !important;
  --dsw-alias-state-error-primary: #e58b83 !important;
  --dsw-alias-state-success-primary: #8ab79e !important;
  --dsw-alias-state-warn-primary: #d6b470 !important;
  --dsw-alias-state-idle-primary: #aaa896 !important;
  --dsw-specific-sidebar-fill: var(--st-field) !important;
  --dsw-alias-appearance-selected-border: var(--st-accent) !important;
  --dsw-alias-button-primary-fill: var(--st-accent) !important;
  --dsw-alias-button-primary-hover: var(--st-accent-deep) !important;
  --dsw-alias-button-primary-dimmed: var(--st-lo) !important;
  --dsw-alias-button-info-fill: var(--st-accent) !important;
  --dsw-alias-button-info-hover: var(--st-accent-deep) !important;
  --dsw-alias-button-ghost-active-fill: rgba(164, 61, 56, 0.19) !important;
  --dsw-alias-button-ghost-active-border: #bf6e64 !important;
  --dsw-alias-button-floating-fill: var(--st-hi) !important;
  --dsw-alias-button-floating-hover: var(--st-lo) !important;
  --dsw-alias-button-elevated-fill: var(--st-hi) !important;
  --dsw-alias-button-contrast-fill: var(--st-ink) !important;
  --dsw-alias-card-fill: var(--st-hi) !important;
  --dsw-alias-card-fill-hover: var(--st-lo) !important;
  --dsw-alias-card-tile-fill: rgba(232, 225, 209, 0.055) !important;
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.7) !important;
  --dsw-alias-markdown-code-block: #1b2021 !important;
  --dsw-alias-markdown-code-block-banner: #293031 !important;
  --dsw-alias-markdown-inline-code: #293031 !important;
  --dsw-alias-markdown-tag: #2c3334 !important;
  --dsw-alias-markdown-citation: #d4978e !important;
  --dsw-alias-bg-document-selection: rgba(164, 61, 56, 0.38) !important;
  --auraf-paper: var(--st-hi) !important;
  --auraf-paper-face: var(--st-hi) !important;
  --auraf-paper-face-lo: var(--st-lo) !important;
  --auraf-ink: var(--st-ink) !important;
  --auraf-ink-soft: var(--st-soft) !important;
  --auraf-accent: var(--st-accent) !important;
  --auraf-accent-soft: rgba(164, 61, 56, 0.19) !important;
  --auraf-paper-edge: rgba(232, 225, 209, 0.25) !important;
  --auraf-drawer: #2c3334 !important;
  --auraf-drawer-edge: rgba(232, 225, 209, 0.22) !important;
  --auraf-drawer-shadow: rgba(0, 0, 0, 0.50) !important;
  --auraf-surface-2: var(--st-lo) !important;
  --auraf-surface-3: #343c3e !important;
  --auraf-shadow-card: 4px 4px 0 var(--st-ink) !important;
  --auraf-shadow-pop: 6px 6px 0 var(--st-accent) !important;
}

body {
  background-color: var(--st-bg) !important;
  color: var(--st-ink);
  caret-color: var(--st-accent);
  accent-color: var(--st-accent);
}

::selection {
  background: var(--st-accent);
  color: var(--st-on-accent);
}

:where(button, a, input, textarea, select, [role='button'], [contenteditable='true']):focus-visible {
  outline: 2px solid var(--st-accent) !important;
  outline-offset: 2px !important;
}

/* The side column: deep graphite with a quiet, repeating architectural rib. */
[class*='_sidebarCol'] {
  background-color: var(--st-field) !important;
  background-image: repeating-linear-gradient(90deg, transparent 0 43px, var(--st-field-line) 43px 44px);
  box-shadow: inset -4px 0 0 var(--st-accent);
}

[data-slot='sidebar'] > div {
  background: transparent !important;
  color: var(--st-field-ink);
}

[data-slot='sidebar'] button,
[data-slot='sidebar'] [class*='_sectionLabel'],
[data-slot='sidebar'] [class*='_emptyState'],
[data-slot='sidebar'] [class*='_emptyState'] > div {
  color: var(--st-field-ink) !important;
}

[data-slot='sidebar'] svg,
[data-slot='sidebar'] [class*='_folder'] {
  color: inherit !important;
}

[class*='_logoRow'] button[class*='_brand'] {
  height: 34px !important;
  padding: 4px 7px !important;
  background: var(--st-plaque) !important;
  color: var(--st-plaque-ink) !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}

[class*='_logoRow'] button[class*='_toggle'] {
  color: var(--st-field-ink) !important;
  opacity: 0.8;
}

button[class*='_newSession'] {
  background: var(--st-accent) !important;
  color: var(--st-on-accent) !important;
  border: 1px solid var(--st-accent) !important;
  border-radius: 0 !important;
  box-shadow: 0 3px 0 var(--st-field-2) !important;
  font-weight: 700 !important;
  letter-spacing: 0.18em !important;
  transition: background-color 160ms ease !important;
}

button[class*='_newSession']:hover {
  background: var(--st-accent-deep) !important;
  box-shadow: 0 3px 0 var(--st-field-2) !important;
}

button[class*='_newSession']:active {
  box-shadow: 0 1px 0 var(--st-field-2) !important;
}

button[class*='_newSession'] kbd {
  color: inherit !important;
  background: transparent !important;
  border-color: currentColor !important;
}

[data-slot='sidebar'] button[class*='_panelRow'] {
  border-radius: 0 !important;
  font-weight: 600 !important;
  letter-spacing: 0.12em !important;
}

[data-slot='sidebar'] button[class*='_panelRow']:hover,
[data-slot='sidebar'] button[class*='_iconButton']:hover,
[data-slot='sidebar'] button[class*='_searchButton']:hover {
  background-color: var(--st-field-hover) !important;
}

[data-slot='sidebar'] [class*='_sessionRow'] {
  border-radius: 0 !important;
}

[data-slot='sidebar'] [class*='_sessionRow'][class*='_selected'] {
  background: var(--st-field-hover) !important;
  box-shadow: inset 2px 0 0 var(--st-field-ink);
  color: var(--st-field-ink) !important;
}

[data-slot='sidebar'] [class*='_sectionHeader'] {
  border-bottom: 1px solid var(--st-field-rule);
  color: var(--st-field-ink) !important;
  border-radius: 0 !important;
}

[data-slot='sidebar'] [class*='_sectionLabel'] {
  font-weight: 700 !important;
  letter-spacing: 0.2em !important;
}

[data-slot='sidebar'] [class*='_emptyState'] {
  color: var(--st-field-ink) !important;
  opacity: 0.67;
  letter-spacing: 0.12em;
}

[data-slot='sidebar'] input {
  color: var(--st-field-ink) !important;
}

[data-slot='sidebar'] :focus-visible {
  outline-color: var(--st-field-ink) !important;
}

/* The field: limestone, graphite, one oxide-red marker. No diagonal, no icon. */
[class*='_centerCol'],
[class*='_mainPanel'],
[data-slot='main'] {
  background-color: var(--st-bg) !important;
  color: var(--st-ink);
}

[data-slot='main.conversation'],
[data-slot='main.conversation'] > div {
  background-color: var(--st-bg) !important;
  color: var(--st-ink) !important;
}

[data-slot='main.conversation'] > div {
  background-image: repeating-linear-gradient(90deg, transparent 0 119px, var(--st-rib) 119px 120px) !important;
}

[data-slot='conversation.header'] > header {
  background: transparent !important;
  color: var(--st-ink) !important;
  box-shadow: inset 0 -1px 0 var(--st-rule);
}

[data-slot='conversation.header'] > header::before,
[data-slot='conversation.header'] > header::after {
  content: none !important;
  display: none !important;
}

[data-slot='main.conversation'] [class*='_headline'] {
  justify-content: center !important;
  align-items: center;
  gap: 0 !important;
  min-height: 72px;
}

[data-slot='main.conversation'] [class*='_headline'] [class*='_fishHitbox'] {
  display: none !important;
}

[data-slot='main.conversation'] [class*='_titleGroup'] {
  flex-direction: column !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 11px !important;
  color: var(--st-ink) !important;
  font-family: 'Bahnschrift', 'Microsoft YaHei UI', 'Microsoft YaHei', 'SimHei', 'Sarasa Gothic SC', sans-serif !important;
  font-size: 42px !important;
  font-weight: 700 !important;
  line-height: 1.2 !important;
  letter-spacing: 0.2em !important;
  text-indent: 0.2em !important;
  white-space: nowrap;
  text-shadow: none !important;
}

[data-slot='main.conversation'] [class*='_previewBadge'] {
  align-self: center !important;
  background: transparent !important;
  color: var(--st-soft) !important;
  border: 1px solid var(--st-rule) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  font-size: 10px !important;
  font-weight: 600 !important;
  letter-spacing: 0.2em !important;
  text-indent: 0.2em !important;
  line-height: 17px !important;
  padding: 1px 8px 1px 10px !important;
}

[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label] {
  background: transparent !important;
  color: var(--st-ink) !important;
  border: 1px solid var(--st-rule) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  font-weight: 600 !important;
  letter-spacing: 0.07em !important;
}

[data-slot='main.conversation'] [class*='_composerHero'] [class*='_workspace'][aria-label]:hover {
  border-color: var(--st-accent) !important;
  color: var(--st-accent) !important;
}

/* The composer: a pale slab sitting on two hard plinth lines. */
[data-slot='main.conversation'] [class*='_composerStack'] [class*='_card'] {
  background: var(--st-hi) !important;
  color: var(--st-ink) !important;
  border: 1px solid var(--st-ink) !important;
  border-radius: 0 !important;
  box-shadow: 0 5px 0 var(--st-ink), 0 9px 0 var(--st-accent) !important;
  caret-color: var(--st-accent);
}

[data-slot='main.conversation'] [class*='_composerStack'] [class*='_card']:focus-within {
  border-color: var(--st-accent) !important;
  box-shadow: 0 5px 0 var(--st-ink), 0 9px 0 var(--st-accent) !important;
}

[data-slot='conversation.composer'] [class*='_input'] {
  color: var(--st-ink) !important;
  font-weight: 450;
}

[data-slot='conversation.composer'] [class*='_placeholder'] {
  color: var(--st-soft) !important;
  opacity: 1 !important;
  letter-spacing: 0.035em;
}

[data-slot='conversation.composer'] button[class*='_add'] {
  background: transparent !important;
  color: var(--st-ink) !important;
  border: 1px solid var(--st-rule) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}

[data-slot='conversation.composer'] button[class*='_add']:hover {
  background: var(--st-ink) !important;
  color: var(--st-bg) !important;
  border-color: var(--st-ink) !important;
}

[data-slot='conversation.composer'] button[class*='_primary'] {
  border: 1px solid var(--st-ink) !important;
  border-radius: 0 !important;
  background: var(--st-ink) !important;
  color: var(--st-bg) !important;
  box-shadow: none !important;
  opacity: 1 !important;
}

[data-slot='conversation.composer'] button[class*='_primary']:hover {
  background: var(--st-accent) !important;
  color: var(--st-on-accent) !important;
  border-color: var(--st-accent) !important;
}

[data-slot='conversation.composer'] button[class*='_primary']:disabled {
  background: var(--st-lo) !important;
  color: var(--st-soft) !important;
  border-color: var(--st-rule) !important;
  box-shadow: none !important;
}

@media (max-width: 960px) {
  [data-slot='main.conversation'] [class*='_titleGroup'] {
    font-size: 36px !important;
  }
}

@media (max-width: 860px) {
  [data-slot='main.conversation'] [class*='_titleGroup'] {
    font-size: 30px !important;
  }
}

@media (prefers-reduced-motion: reduce) {
  button[class*='_newSession'] {
    transition: none !important;
  }
}

/* The stone counterpart: the same three surfaces share rules, square cut and
   one oxide-red accent. No new state, labels or collapse control is added. */
.auraf-toolcard {
  border-radius: 0 !important;
  border-color: var(--st-rule) !important;
  background: var(--st-hi) !important;
  box-shadow: inset 3px 0 0 var(--st-accent) !important;
}
.dcg-proc { border-bottom-color: var(--st-rule) !important; }
.dcg-proc-mark { color: var(--st-accent) !important; }
.dcg-items { border-left-color: var(--st-rule) !important; }
.dcg-item { border-radius: 0 !important; }
.dcg-item:hover { background: var(--auraf-accent-soft) !important; color: var(--st-ink) !important; }
.dcg-body {
  border-radius: 0 !important;
  border-left: 2px solid var(--st-accent);
  background: var(--st-lo) !important;
  color: var(--st-ink) !important;
}
.auraf-card[data-latest='true'] { box-shadow: inset 3px 0 0 var(--st-accent), 3px 3px 0 var(--st-ink) !important; }
@media (prefers-reduced-motion: reduce) {
  .auraf-card { transition: none !important; }
}`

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
      { id: STUDY_REDFIELD, name: '朱砂动势', latin: 'VERMILION DRIVE', note: '红与墨相持。斜切的力场、偏置的字势，适合长时间推演。' },
      { id: STUDY_STONE, name: '石序', latin: 'STONE ORDER', note: '石灰岩与石墨。正交的台阶、克制的朱印，适合整理与归档。' },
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
