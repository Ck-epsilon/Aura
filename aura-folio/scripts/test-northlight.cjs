'use strict'

// North Light guardrails for the single production theme. This reads the CSS
// emitted by the theme client (not a separate palette spreadsheet), then asserts
// its contrast, warm-paper/cool-sky separation, real blue accent, serif reading
// cadence, welcome composition, subpage typography, settings-surface separation
// and the approved deep-night palette. It is deterministic source arithmetic,
// not a medical or long-session study.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'packages/theme/client.js'), 'utf8')

function block(text, from) {
  const start = text.indexOf(from)
  assert.notEqual(start, -1, `missing CSS marker: ${from}`)
  const open = text.indexOf('{', start)
  const close = text.indexOf('\n}', open)
  assert.ok(open >= 0 && close > open, `unterminated CSS block: ${from}`)
  return text.slice(open + 1, close)
}

const start = source.indexOf('const NORTHLIGHT_CSS = NORTHLIGHT_FOUNDATION_CSS + `')
assert.notEqual(start, -1, 'NORTHLIGHT_CSS must remain the one reading-room stylesheet')
const css = source.slice(source.indexOf('`', start) + 1, source.indexOf('\n`', start))
assert.ok(css.includes('body:not([data-ds-dark-theme])'), 'light token block must be scoped without a descendant combinator')
const lightCss = block(css, 'body:not([data-ds-dark-theme])')
const darkCss = block(css, 'body[data-ds-dark-theme]')

function variables(text) {
  const out = {}
  for (const match of text.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    out[match[1]] = match[2].replace(/\s*!important\s*$/, '').trim()
  }
  return out
}

const light = variables(lightCss)
const dark = variables(darkCss)

// Round-four approval locked only these 35 dark declarations. The other dark
// roles (including all text colours, accents, type and radii) must stay put so
// deeper surfaces cannot quietly drift the whole night theme.
const approvedDeepNight = {
  'dsw-alias-bg-base': '#060b13',
  'dsw-alias-bg-layer-1': '#0b1420',
  'dsw-alias-bg-layer-2': '#142133',
  'dsw-alias-bg-layer-3': '#0f1b2b',
  'dsw-alias-bg-overlay': '#0e1926',
  'dsw-specific-sidebar-fill': '#04080e',
  'dsw-alias-button-ghost-active-fill': 'rgba(164,195,238,0.16)',
  'dsw-alias-button-floating-fill': '#0b1420',
  'dsw-alias-button-floating-hover': '#142131',
  'dsw-alias-button-elevated-fill': '#0b1420',
  'dsw-alias-card-fill': '#0b1420',
  'dsw-alias-card-fill-hover': '#142131',
  'dsw-alias-markdown-code-block': '#060b13',
  'dsw-alias-markdown-code-block-banner': '#17283c',
  'dsw-alias-markdown-inline-code': '#111f30',
  'dsw-alias-markdown-tag': '#172a3f',
  'dsw-alias-bg-document-selection': 'rgba(126,171,243,0.34)',
  'auraf-drawer': '#09131f',
  'auraf-paper': '#0b1420',
  'auraf-paper-hi': 'rgba(219,233,255,0.045)',
  'auraf-paper-face': '#0b1420',
  'auraf-paper-face-lo': '#142133',
  'auraf-layer-hover': 'rgba(206,225,250,0.080)',
  'auraf-layer-press': 'rgba(206,225,250,0.125)',
  'auraf-surface-2': '#17283b',
  'auraf-surface-3': '#20344d',
  'nl-sky': 'rgba(70,110,170,0.18)',
  'nl-paper-warm': 'rgba(219,164,91,0.080)',
  'nl-sun': '#d2a25e',
  'nl-sun-halo': 'rgba(221,178,111,0.10)',
  'nl-mullion': 'rgba(164,195,238,0.14)',
  'nl-read-wash': 'rgba(79,119,179,0.065)',
  'dsw-alias-bg-module-platform': '#0b1622',
  'dsw-specific-sidebar-nav-item-active': '#132235',
  'dsw-alias-interactive-bg-hover': 'rgba(183,206,236,0.090)',
}
assert.equal(Object.keys(approvedDeepNight).length, 35)
for (const [name, value] of Object.entries(approvedDeepNight)) {
  assert.equal(dark[name], value, `approved deep-night --${name} changed`)
}
assert.equal(dark['auraf-accent-text'], '#bbd4f8', 'night text accent must stay unchanged')
assert.equal(dark['auraf-heading-font'], 'var(--nl-serif)', 'night heading family must stay unchanged')

function parseColor(value) {
  const text = value.trim()
  if (text.startsWith('#')) {
    let hex = text.slice(1)
    if (hex.length === 3) hex = [...hex].map((x) => x + x).join('')
    assert.match(hex, /^[0-9a-fA-F]{6}$/, `unexpected hex colour: ${value}`)
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    }
  }
  const match = text.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  assert.ok(match, `unexpected colour: ${value}`)
  return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] }
}

function over(foreground, background) {
  assert.equal(background.a, 1, 'compositing requires an opaque background')
  return {
    r: foreground.r * foreground.a + background.r * (1 - foreground.a),
    g: foreground.g * foreground.a + background.g * (1 - foreground.a),
    b: foreground.b * foreground.a + background.b * (1 - foreground.a),
    a: 1,
  }
}

function luminance(color) {
  const channel = (value) => {
    const x = value / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

function contrast(foreground, background) {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function lch(color) {
  const lin = [color.r, color.g, color.b].map((value) => {
    const x = value / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  const x = 0.4124564 * lin[0] + 0.3575761 * lin[1] + 0.1804375 * lin[2]
  const y = 0.2126729 * lin[0] + 0.7151522 * lin[1] + 0.072175 * lin[2]
  const z = 0.0193339 * lin[0] + 0.119192 * lin[1] + 0.9503041 * lin[2]
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const fx = f(x / 0.95047)
  const fy = f(y)
  const fz = f(z / 1.08883)
  const a = 500 * (fx - fy)
  const b = 200 * (fy - fz)
  return { L: 116 * fy - 16, C: Math.hypot(a, b), h: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360 }
}

const report = { source: 'packages/theme/client.js', modes: {} }
const allTextRatios = []

for (const [mode, tokens] of [['light', light], ['dark', dark]]) {
  const color = (name) => {
    assert.ok(tokens[name], `${mode}: missing --${name}`)
    // A settings token may name another role (for example the paper layer)
    // rather than duplicate its hex value. Resolve one alias for the arithmetic.
    const alias = tokens[name].match(/^var\(--([\w-]+)\)$/)
    if (alias) {
      assert.ok(tokens[alias[1]], `${mode}: missing alias target --${alias[1]}`)
      return parseColor(tokens[alias[1]])
    }
    return parseColor(tokens[name])
  }
  const pair = (label, foreground, background, minimum) => {
    const fg = color(foreground)
    const bg = color(background)
    const ratio = contrast(fg, bg)
    assert.ok(
      ratio >= minimum,
      `${mode} ${label}: ${fg} on ${bg} is ${ratio.toFixed(2)}, below ${minimum}:1`,
    )
    allTextRatios.push(ratio)
    return { label, foreground: tokens[foreground], background: tokens[background], ratio: +ratio.toFixed(2), minimum }
  }

  const primary = ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2', 'dsw-alias-bg-overlay', 'dsw-specific-sidebar-fill']
  const contrastChecks = []
  for (const surface of primary) {
    contrastChecks.push(pair('primary ink / ' + surface, 'dsw-alias-label-primary', surface, 7))
  }
  for (const surface of ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2', 'dsw-specific-sidebar-fill']) {
    contrastChecks.push(pair('secondary ink / ' + surface, 'dsw-alias-label-secondary', surface, 4.5))
    contrastChecks.push(pair('accent text / ' + surface, 'auraf-accent-text', surface, 4.5))
  }
  for (const surface of ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2']) {
    contrastChecks.push(pair('tertiary ink / ' + surface, 'dsw-alias-label-tertiary', surface, 4.5))
  }
  for (const token of ['state-error-primary', 'state-success-primary', 'state-warn-primary', 'state-idle-primary']) {
    contrastChecks.push(pair(token + ' / base', 'dsw-alias-' + token, 'dsw-alias-bg-base', 4.5))
  }
  for (const token of ['state-run', 'state-new', 'state-ask']) {
    contrastChecks.push(pair(token + ' / base', 'auraf-' + token, 'dsw-alias-bg-base', 4.5))
  }
  contrastChecks.push(pair('on-accent / accent', 'auraf-on-accent', 'auraf-accent', 4.5))
  contrastChecks.push(pair('on-accent / action-hover', 'auraf-on-accent', 'auraf-action-hover', 4.5))
  contrastChecks.push(pair('primary ink / code', 'dsw-alias-label-primary', 'dsw-alias-markdown-code-block', 7))
  contrastChecks.push(pair('primary ink / inline code', 'dsw-alias-label-primary', 'dsw-alias-markdown-inline-code', 7))
  // The settings sheet used neutral system tokens for its cards, active row
  // and fields. Those are also text surfaces, so count them explicitly.
  for (const surface of ['dsw-alias-settings-card-fill', 'dsw-alias-bg-module-platform', 'dsw-specific-sidebar-nav-item-active']) {
    contrastChecks.push(pair('primary ink / ' + surface, 'dsw-alias-label-primary', surface, 7))
    contrastChecks.push(pair('secondary ink / ' + surface, 'dsw-alias-label-secondary', surface, 4.5))
    contrastChecks.push(pair('tertiary ink / ' + surface, 'dsw-alias-label-tertiary', surface, 4.5))
    contrastChecks.push(pair('accent text / ' + surface, 'auraf-accent-text', surface, 4.5))
  }

  // Check actual composited accent-soft surfaces (hero badge and new-session hover).
  const base = color('dsw-alias-bg-base')
  const accentSoft = over(color('auraf-accent-soft'), base)
  const accentOnSoft = contrast(color('auraf-accent-text'), accentSoft)
  assert.ok(accentOnSoft >= 4.5, `${mode}: accent text on composited accent-soft is ${accentOnSoft.toFixed(2)}:1`)
  allTextRatios.push(accentOnSoft)
  contrastChecks.push({
    label: 'accent text / composited accent-soft',
    foreground: tokens['auraf-accent-text'],
    background: 'alpha-composited over base',
    ratio: +accentOnSoft.toFixed(2),
    minimum: 4.5,
  })

  const surfaces = {}
  for (const name of ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2', 'dsw-specific-sidebar-fill', 'dsw-alias-bg-overlay']) {
    const c = color(name)
    const l = lch(c)
    surfaces[name] = { hex: tokens[name], L: +l.L.toFixed(1), C: +l.C.toFixed(1), h: +l.h.toFixed(0) }
    // Light surfaces stay paper-quiet (C <= 8). The blue-hour dark stack may
    // carry more blue chroma, but is capped before it becomes a blue slab.
    const surfaceChromaLimit = mode === 'dark' ? 20 : 8
    assert.ok(l.C <= surfaceChromaLimit, `${mode} ${name}: chroma ${l.C.toFixed(1)} exceeds the ${surfaceChromaLimit} envelope`)
  }
  const baseL = surfaces['dsw-alias-bg-base'].L
  const sidebarGap = Math.abs(baseL - surfaces['dsw-specific-sidebar-fill'].L)
  const cardGap = Math.abs(baseL - surfaces['dsw-alias-bg-layer-1'].L)
  assert.ok(sidebarGap <= 5, `${mode}: sidebar L* gap ${sidebarGap.toFixed(1)} makes it a competing slab`)
  assert.ok(cardGap <= 8, `${mode}: card L* gap ${cardGap.toFixed(1)} makes the reading layers fight`)
  // Round four's approved night base sits near L* 2.9: deeper than before but
  // still a tinted blue-black, not pure black. Light stays on warm paper.
  assert.ok(surfaces['dsw-alias-bg-base'].L >= 2 && surfaces['dsw-alias-bg-base'].L < 98, `${mode}: base must not be pure black/white`)

  // The first study failed by turning the whole room green-grey. The second
  // study is a warm/cool composition: warm paper and cold sky, with cobalt or
  // periwinkle doing the small actions. These hue assertions are design intent
  // tests, not a claim that a hue is medically comfortable.
  const accent = lch(color('auraf-accent'))
  assert.ok(accent.h >= 245 && accent.h <= 295, `${mode}: accent hue ${accent.h.toFixed(0)} is not the blue wedge`)
  assert.ok(accent.C >= 22 && accent.C <= 50, `${mode}: accent chroma ${accent.C.toFixed(1)} must be visibly blue, not a grey wash`)
  const baseChroma = lch(color('dsw-alias-bg-base'))
  const railChroma = lch(color('dsw-specific-sidebar-fill'))
  if (mode === 'light') {
    assert.ok(baseChroma.h >= 70 && baseChroma.h <= 110 && baseChroma.C >= 2.5, 'light base must be a warm porcelain sheet, not neutral grey')
    assert.ok(railChroma.h >= 235 && railChroma.h <= 290 && railChroma.C >= 3, 'light rail must carry a visible cool sky tint')
  } else {
    assert.ok(baseChroma.h >= 245 && baseChroma.h <= 295, 'dark base must live in blue-hour navy, not a green-black')
    assert.ok(railChroma.h >= 235 && railChroma.h <= 295, 'dark rail must belong to the same cool blue room')
  }

  report.modes[mode] = {
    surfaces,
    sidebarGapL: +sidebarGap.toFixed(1),
    cardGapL: +cardGap.toFixed(1),
    accent: {
      hex: tokens['auraf-accent'],
      L: +accent.L.toFixed(1),
      C: +accent.C.toFixed(1),
      h: +accent.h.toFixed(0),
    },
    sun: (() => {
      const c = lch(color('nl-sun'))
      return { hex: tokens['nl-sun'], L: +c.L.toFixed(1), C: +c.C.toFixed(1), h: +c.h.toFixed(0) }
    })(),
    minimumTextRatio: +Math.min(...contrastChecks.map((check) => check.ratio)).toFixed(2),
    checks: contrastChecks,
  }
  assert.equal(tokens['dsw-alias-settings-card-fill'], 'var(--dsw-alias-bg-layer-1)', `${mode}: settings cards must be warm paper, not the dialog shell fill`)
  assert.notEqual(tokens['dsw-alias-settings-card-fill'], tokens['dsw-alias-bg-layer-2'], `${mode}: settings cards and sheet need separate surface roles`)
  assert.equal(tokens['auraf-heading-font'], 'var(--nl-serif)', `${mode}: AuraFolio headings must consume the same serif family`)
}

// The reading cadence and the newly authored visual gestures are separate,
// inspectable rules in the same emitted CSS.
for (const rule of [
  /\[data-chat-flow\]\s*\{\s*max-width:\s*39rem !important;\s*\}/,
  /\[data-chat-flow\] \[class\*='_markdown'\]\s*\{[\s\S]*?font-family:\s*var\(--nl-serif\) !important;[\s\S]*?font-size:\s*16px !important;[\s\S]*?font-weight:\s*450 !important;[\s\S]*?line-height:\s*1\.92 !important;[\s\S]*?letter-spacing:\s*0\.012em !important;/,
  /\[data-chat-flow\] \[class\*='_markdown'\] p\s*\{\s*margin-top:\s*0\.8em !important;\s*margin-bottom:\s*0\.8em !important;\s*\}/,
  /\[data-slot='main.conversation'\] \[class\*='_titleGroup'\]\s*\{[\s\S]*?font-family:\s*var\(--nl-serif\) !important;[\s\S]*?font-size:\s*clamp\(38px, 4\.45vw, 64px\) !important;[\s\S]*?font-weight:\s*600 !important;[\s\S]*?line-height:\s*1\.08 !important;[\s\S]*?text-shadow:\s*none !important;[\s\S]*?transform:\s*none !important;/,
  /radial-gradient\(circle at calc\(100% - 12\.5rem\) 11\.5rem, var\(--nl-sun\) 0 16px/,
  /background-size:\s*100% 100%, 100% 100%, 100% 100%, 32rem 17rem, 32rem 17rem !important;/,
  /\[class\*='_sidebarCol'\]\s*\{\s*background-color:\s*var\(--dsw-specific-sidebar-fill\) !important;[\s\S]*?box-shadow:\s*inset -1px 0 0/,
]) {
  assert.match(css, rule, `reading layout rule missing: ${rule}`)
}
for (const oldGreen of ['#e9ebe3', '#31666b', '#82b6b0', '#161d1b']) {
  assert.ok(!css.includes(oldGreen), `the rejected first-pass green ${oldGreen} must not remain in NORTHLIGHT_CSS`)
}
assert.match(css, /--nl-serif:\s*'Noto Serif SC', 'Source Han Serif SC'/, 'long-read serif lineage must be explicit')
assert.match(css, /body \[data-slot\^='main'\] :is\(h1,h2,h3,h4,h5,h6\),\s*body \[role='dialog'\] :is\(h1,h2,h3,h4,h5,h6\)\s*\{[\s\S]*?font-family:\s*var\(--nl-serif\) !important;[\s\S]*?letter-spacing:\s*0\.02em !important;/, 'North Light needs scoped serif headings in main pages and dialogs')
assert.match(css, /body \[data-slot\^='main'\] :is\(h1,h2\),\s*body \[role='dialog'\] :is\(h1,h2\) \{ font-weight: 650 !important; \}/, 'main titles must use the quieter serif weight')
assert.match(css, /body \[data-slot\^='main'\] :is\(h3,h4,h5,h6\),\s*body \[role='dialog'\] :is\(h3,h4,h5,h6\) \{ font-weight: 600 !important; \}/, 'sub-headings must stay a step below main titles')
assert.match(css, /body \[data-slot='main'\] h1::before,\s*body \[data-auraf-panel='stack'\] h2::before,/, 'custom main pages need the shared editorial title latch')
assert.match(css, /body \[data-slot='main'\] :is\(\[data-plugin-item-detail\],\[data-plugin-row-detail\],\[data-plugin-detail\]\) h3\[class\$='_detailTitle'\]::before \{/, 'plugin manager detail page titles need the shared editorial title latch')
assert.ok(!css.includes("body [data-slot='main'] h3[class$='_detailTitle']::before"), 'the plugin detail latch must not spill to unrelated detailTitle h3 elements')
assert.match(css, /body \[data-slot='main'\] \[data-chat-flow\] h1::before \{ content: none; \}/, 'message Markdown h1 must not inherit the page-title latch')
assert.match(css, /\[data-chat-flow\] \[class\*='_markdown'\] :is\(h1,h2,h3,h4,h5,h6\) \{[\s\S]*?font-weight:\s*600 !important;[\s\S]*?line-height:\s*1\.4 !important;/, 'long-read content headings must keep the h3-h6 600 step')
assert.match(css, /\[data-chat-flow\] \[class\*='_markdown'\] :is\(h1,h2\) \{ font-weight: 650 !important; \}/, 'long-read content h1/h2 must keep the main-title 650 weight')
assert.match(css, /body \[role='dialog'\] h2\[class\$='_title'\]::before,/, 'official settings page titles need the shared editorial title latch')
assert.match(css, /body \[role='dialog'\] h2\[class\$='_guideTitle'\]::before,/, 'Agent preset guide dialogs need the same editorial title latch')
assert.match(css, /body \[data-slot='main'\] \{\s*background-image:\s*radial-gradient\(ellipse 44rem 21rem at 100% -2rem, var\(--nl-sky\)/, 'main pages need a restrained north-sky wash')
assert.match(css, /body \[role='dialog'\] \{\s*background-image:\s*radial-gradient\(ellipse 32rem 22rem at 100% 0, var\(--nl-read-wash\)/, 'dialog shells need their own quieter wash')
report.reading = {
  measureRem: 39,
  bodyPx: 16,
  lineHeight: 1.92,
  paragraphBlockEm: 0.8,
  bodyFamily: 'Noto Serif SC',
  evidence: 'CSS assertions; the browser run records computed values.',
}

// The settings swatch should look like a small version of the theme, not just
// carry its name. It must be the authored indigo window, sun and serif glyph.
const settingsSource = fs.readFileSync(path.join(root, 'packages/settings/client.js'), 'utf8')
assert.match(settingsSource, /\.auraf-study-north \.auraf-study-swatch \{ background:radial-gradient/, 'settings swatch must paint its own window composition')
for (const mark of ['#101c2e', '#274f78', '#e6b56c', 'font-family:"Noto Serif SC"', '.auraf-study-north .auraf-study-mark { background:#f1d49a; color:#352a17; }']) {
  assert.ok(settingsSource.includes(mark), `settings North Light card missing authored mark: ${mark}`)
}
assert.equal(settingsSource.includes('auraf-study-red'), false, 'the retired Vermilion settings card must be gone')
assert.equal(settingsSource.includes('auraf-study-stone'), false, 'the retired Stone settings card must be gone')
assert.doesNotMatch(settingsSource, /\bstudio\b|aurafolioTheme|getStudy\(|setStudy\(/, 'settings must not depend on a theme-switching service')
assert.equal((settingsSource.match(/data-single-theme': 'northlight'/g) || []).length, 1, 'there must be exactly one North Light identity card')
for (const copy of [
  '北窗是唯一主题。只随官方「浅色 / 深色」切换，不再挑选皮肤。',
  "'aria-label': '唯一主题：北窗'",
  "className: 'auraf-study auraf-study-north auraf-single-theme'",
  "h('b', null, '窗'), h('b', null, 'NORTH LIGHT')",
  "h('span', { className: 'auraf-study-latin' }, 'NORTH LIGHT')",
  "h('span', { className: 'auraf-study-note' }, '暖纸、分层与冷蓝天光，合成一套阅读室。')",
  "h('span', { className: 'auraf-study-mark' }, '唯一主题')",
]) {
  assert.ok(settingsSource.includes(copy), `settings single-theme copy missing: ${copy}`)
}
const appearanceStart = settingsSource.indexOf("h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-appearance-title' }")
const appearanceEnd = settingsSource.indexOf("h('section', { className: 'auraf-set-sec', 'aria-labelledby': 'auraf-reading-title' }", appearanceStart)
assert.ok(appearanceStart > 0 && appearanceEnd > appearanceStart, 'could not isolate the appearance section')
const appearanceSource = settingsSource.slice(appearanceStart, appearanceEnd)
assert.equal((appearanceSource.match(/h\('div', \{ className: 'auraf-set-studies'/g) || []).length, 1, 'appearance must contain one theme group')
assert.equal((appearanceSource.match(/h\('div', \{ className: 'auraf-study /g) || []).length, 1, 'appearance must contain one non-interactive identity card')
assert.doesNotMatch(appearanceSource, /\bh\('(?:button|a)'\s*,|\bonClick\b|\bonKeyDown\b|\btabIndex\b|\baria-pressed\b|role:\s*'button'|role:\s*'link'|href:/, 'the identity card must not be a control or carry interaction handlers')
report.settingsCard = {
  source: 'packages/settings/client.js',
  evidence: 'one non-interactive div identity card; one group; copy/aria checked; indigo gradient, sun halo, pane lines, serif glyph, warm-gold badge',
  interactiveControls: 0,
}
report.minimumTextRatioAcrossModes = +Math.min(...allTextRatios).toFixed(2)

if (process.env.NORTHLIGHT_REPORT) fs.writeFileSync(process.env.NORTHLIGHT_REPORT, JSON.stringify(report, null, 2))
console.log(
  `PASS northlight: ${allTextRatios.length} real-token contrast checks; ` +
    `light/dark lowest checked text pair ${report.modes.light.minimumTextRatio}:1 / ${report.modes.dark.minimumTextRatio}:1; ` +
    'warm-paper/cool-sky hue intent, blue accent, window motif, 39rem/16px/1.92 reading rules and scoped subpage serif/surface rules intact',
)
