'use strict'

// Constructivist guardrails for AuraFolio's single production theme. This reads
// the CSS that the theme client actually emits, then checks its real contrast
// pairs, square-geometry tokens, condensed display face, red command accent,
// asymmetric welcome rule and settings identity card. It is deterministic source
// arithmetic, not a medical, ergonomic or full-site WCAG certification.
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

const start = source.indexOf('const CONSTRUCTIVIST_CSS = CONSTRUCTIVIST_FOUNDATION_CSS + `')
assert.notEqual(start, -1, 'CONSTRUCTIVIST_CSS must remain the one production stylesheet')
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

for (const banned of ['--nl-', 'North Light', 'NORTH LIGHT', '北窗', '#2a5b91', '#a4c3ee', '#f3f0e8', '#fcfaf4', '#e6ecf3', '#e6b56c', '#d2a25e', '#e3eaf2', '#060b13', '#0b1420', 'Noto Serif SC']) {
  assert.equal(css.includes(banned), false, `the retired look must not remain in the stylesheet: ${banned}`)
}
assert.doesNotMatch(source, /@keyframes/, 'theme must not add keyframes')
assert.doesNotMatch(source, /(?:^|[;{\s])animation\s*:/, 'theme must not add animations')
assert.match(source, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, 'OS reduced-motion block must remain')

// Approved token poles: dark industrial ink and warm-bone light share the same
// cinnabar, bone and brass roles; only their surface polarity changes.
const expected = {
  light: {
    'dsw-alias-bg-base': '#ece2cd', 'dsw-alias-bg-layer-1': '#f4ecdc', 'dsw-alias-bg-layer-2': '#e0d4bc', 'dsw-alias-bg-overlay': '#f7f0e2',
    'dsw-specific-sidebar-fill': '#e0d4b9', 'dsw-alias-label-primary': '#19150f', 'auraf-accent': '#a33122',
    'auraf-accent-text': '#8f2b1e', 'auraf-ink': '#19150f', 'auraf-ink-soft': '#4c4335',
  },
  dark: {
    'dsw-alias-bg-base': '#0b0b09', 'dsw-alias-bg-layer-1': '#141310', 'dsw-alias-bg-layer-2': '#1b1712', 'dsw-alias-bg-overlay': '#16130e',
    'dsw-specific-sidebar-fill': '#070705', 'dsw-alias-label-primary': '#ebe1cc', 'auraf-accent': '#b13a28',
    'auraf-accent-text': '#e79a82', 'auraf-ink': '#ebe1cc', 'auraf-ink-soft': '#c9bea5',
  },
}
for (const [mode, tokens] of [['light', light], ['dark', dark]]) {
  for (const [name, value] of Object.entries(expected[mode])) {
    assert.equal(tokens[name], value, `${mode}: --${name} drifted from the approved constructivist token`)
  }
  for (const name of ['auraf-r-card', 'auraf-r-control', 'auraf-r-pill', 'dsw-radius-xs', 'dsw-radius-sm', 'dsw-radius-md', 'dsw-radius-lg', 'dsw-radius-xl', 'dsw-radius-panel']) {
    assert.equal(tokens[name], '0px', `${mode}: --${name} must be square`)
  }
  assert.equal(tokens['auraf-shadow-card'], 'none', `${mode}: cards need a flat edge, not a shadow`)
  assert.match(tokens['auraf-display-font'], /Bahnschrift/, `${mode}: the display face must lead with condensed Bahnschrift`)
  assert.match(tokens['auraf-body-font'], /Segoe UI/, `${mode}: the reading body must use the UI sans stack`)
  assert.equal(tokens['auraf-heading-font'], 'var(--auraf-display-font)', `${mode}: headings must consume the display face`)
}

function parseColor(value) {
  const text = value.trim()
  if (text.startsWith('#')) {
    let hex = text.slice(1)
    if (hex.length === 3) hex = [...hex].map((x) => x + x).join('')
    assert.match(hex, /^[0-9a-fA-F]{6}$/, `unexpected hex colour: ${value}`)
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 }
  }
  const match = text.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  assert.ok(match, `unexpected colour: ${value}`)
  return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] }
}
function over(foreground, background) {
  assert.equal(background.a, 1, 'compositing requires an opaque background')
  return { r: foreground.r * foreground.a + background.r * (1 - foreground.a), g: foreground.g * foreground.a + background.g * (1 - foreground.a), b: foreground.b * foreground.a + background.b * (1 - foreground.a), a: 1 }
}
function luminance(color) {
  const channel = (value) => { const x = value / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}
function contrast(foreground, background) {
  const a = luminance(foreground), b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const report = { source: 'packages/theme/client.js', modes: {} }
const allTextRatios = []
for (const [mode, tokens] of [['light', light], ['dark', dark]]) {
  const color = (name) => {
    assert.ok(tokens[name], `${mode}: missing --${name}`)
    const alias = tokens[name].match(/^var\(--([\w-]+)\)$/)
    if (alias) { assert.ok(tokens[alias[1]], `${mode}: missing alias target --${alias[1]}`); return parseColor(tokens[alias[1]]) }
    return parseColor(tokens[name])
  }
  const pair = (label, foreground, background, minimum) => {
    const ratio = contrast(color(foreground), color(background))
    assert.ok(ratio >= minimum, `${mode} ${label}: ${color(foreground)} on ${color(background)} is ${ratio.toFixed(2)}, below ${minimum}:1`)
    allTextRatios.push(ratio)
    return { label, foreground: tokens[foreground], background: tokens[background], ratio: +ratio.toFixed(2), minimum }
  }
  const checks = []
  for (const surface of ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2', 'dsw-alias-bg-layer-3', 'dsw-alias-bg-overlay', 'dsw-specific-sidebar-fill']) {
    checks.push(pair('primary ink / ' + surface, 'dsw-alias-label-primary', surface, 7))
  }
  for (const surface of ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2', 'dsw-specific-sidebar-fill']) {
    checks.push(pair('secondary ink / ' + surface, 'dsw-alias-label-secondary', surface, 4.5))
    checks.push(pair('accent text / ' + surface, 'auraf-accent-text', surface, 4.5))
  }
  for (const surface of ['dsw-alias-bg-base', 'dsw-alias-bg-layer-1', 'dsw-alias-bg-layer-2']) {
    checks.push(pair('tertiary ink / ' + surface, 'dsw-alias-label-tertiary', surface, 4.5))
  }
  for (const token of ['state-error-primary', 'state-success-primary', 'state-warn-primary', 'state-idle-primary']) {
    checks.push(pair(token + ' / base', 'dsw-alias-' + token, 'dsw-alias-bg-base', 4.5))
  }
  for (const token of ['state-run', 'state-new', 'state-ask']) {
    checks.push(pair(token + ' / base', 'auraf-' + token, 'dsw-alias-bg-base', 4.5))
  }
  checks.push(pair('on-accent / accent', 'auraf-on-accent', 'auraf-accent', 4.5))
  checks.push(pair('on-accent / action-hover', 'auraf-on-accent', 'auraf-action-hover', 4.5))
  checks.push(pair('on-error / error', 'auraf-on-error', 'dsw-alias-state-error-primary', 4.5))
  // Official DSH consumers of label-primary-inverted / label-primary-foreground
  // (attachment remove buttons, file-card actions, version badges, success
  // marks). These are the real pairs; do not regress them to light-on-light.
  for (const surface of ['dsw-alias-label-primary', 'dsw-alias-button-contrast-fill', 'dsw-alias-state-success-primary', 'dsw-alias-state-error-primary']) {
    checks.push(pair('inverted label / ' + surface, 'dsw-alias-label-primary-inverted', surface, 4.5))
  }
  checks.push(pair('primary ink / code', 'dsw-alias-label-primary', 'dsw-alias-markdown-code-block', 7))
  checks.push(pair('primary ink / inline code', 'dsw-alias-label-primary', 'dsw-alias-markdown-inline-code', 7))
  checks.push(pair('primary ink / code banner', 'dsw-alias-label-primary', 'dsw-alias-markdown-code-block-banner', 4.5))
  checks.push(pair('primary ink / tag', 'dsw-alias-label-primary', 'dsw-alias-markdown-tag', 4.5))
  for (const surface of ['dsw-alias-settings-card-fill', 'dsw-alias-bg-module-platform', 'dsw-specific-sidebar-nav-item-active']) {
    checks.push(pair('primary ink / ' + surface, 'dsw-alias-label-primary', surface, 7))
    checks.push(pair('secondary ink / ' + surface, 'dsw-alias-label-secondary', surface, 4.5))
    checks.push(pair('tertiary ink / ' + surface, 'dsw-alias-label-tertiary', surface, 4.5))
    checks.push(pair('accent text / ' + surface, 'auraf-accent-text', surface, 4.5))
  }
  const base = color('dsw-alias-bg-base')
  const accentSoft = over(color('auraf-accent-soft'), base)
  const accentOnSoft = contrast(color('auraf-accent-text'), accentSoft)
  assert.ok(accentOnSoft >= 4.5, `${mode}: accent text on composited accent-soft is ${accentOnSoft.toFixed(2)}:1`)
  allTextRatios.push(accentOnSoft)
  checks.push({ label: 'accent text / composited accent-soft', foreground: tokens['auraf-accent-text'], background: 'alpha-composited over base', ratio: +accentOnSoft.toFixed(2), minimum: 4.5 })

  const accent = color('auraf-accent')
  assert.ok(accent.r > accent.g * 1.45 && accent.r > accent.b * 1.45, `${mode}: accent must read as cinnabar red`)
  const primary = color('dsw-alias-bg-base')
  assert.ok(Math.max(primary.r, primary.g, primary.b) - Math.min(primary.r, primary.g, primary.b) <= 40, `${mode}: base must stay a low-chroma industrial field, not a hue wash`)
  assert.equal(tokens['dsw-alias-settings-card-fill'], 'var(--dsw-alias-bg-layer-1)', `${mode}: settings cards must share the level-1 surface`)
  assert.notEqual(tokens['dsw-alias-settings-card-fill'], tokens['dsw-alias-bg-layer-2'], `${mode}: settings cards and dialog shell need separate roles`)

  report.modes[mode] = {
    minimumTextRatio: +Math.min(...checks.map((check) => check.ratio)).toFixed(2),
    checks,
  }
}

// The concrete authored rules for the two requested annotations and for every
// main-page / dialog surface. These are source guards; the real browser pass
// records the computed values in the isolated DSH host.
for (const rule of [
  /\[data-slot='main\.conversation'\] \[class\*='_titleGroup'\]\s*\{[\s\S]*?font-size:\s*clamp\(32px, 3\.25vw, 48px\) !important;[\s\S]*?font-weight:\s*800 !important;[\s\S]*?line-height:\s*0\.98 !important;[\s\S]*?letter-spacing:\s*-0\.035em !important;[\s\S]*?white-space:\s*nowrap !important;/,
  /\[data-slot='main\.conversation'\]:has\(\[class\*='_composerHero'\]\):has\(\[class\*='_headline'\]\) > div\s*\{[\s\S]*?linear-gradient\(45deg, transparent 0 65%, var\(--ct-red-field\) 65% 100%\)/,
  /\[data-chat-flow\]\s*\{\s*max-width:\s*39rem !important;\s*\}/,
  /\[data-chat-flow\] \[class\*='_markdown'\]\s*\{[\s\S]*?font-family:\s*var\(--auraf-body-font\) !important;[\s\S]*?font-size:\s*16px !important;[\s\S]*?line-height:\s*1\.76 !important;/,
  /\[data-chat-flow\] \[class\*='_markdown'\] :is\(h1,h2,h3,h4,h5,h6\)\s*\{[\s\S]*?font-family:\s*var\(--auraf-heading-font\) !important;/,
  /body \[data-slot='main'\]\s*\{[\s\S]*?linear-gradient\(90deg, var\(--ct-grid\) 0 1px, transparent 1px\)[\s\S]*?linear-gradient\(180deg, var\(--ct-grid\) 0 1px, transparent 1px\)/,
  /body \[role='dialog'\]\s*\{[\s\S]*?linear-gradient\(225deg, transparent 0 78%, var\(--ct-read-wash\) 78% 100%\)/,
  /body \[data-slot='main'\] h1::before,[\s\S]*?background:\s*var\(--auraf-accent\);/,
  /\[data-slot='conversation\.composer'\] button\[class\*='_primary'\]\s*\{[\s\S]*?background:\s*var\(--auraf-accent\) !important;/,
  /button\[class\*='_primary'\], a\[class\*='_primary'\], button\[class\*='_chipActive'\] \{ color: var\(--auraf-on-accent\) !important; \}/,
  /input\[type='checkbox'\]:checked \+ \[class\*='_mark'\],[\s\S]*?color: var\(--auraf-on-accent\) !important;/,
  /\[data-slot='sidebar\.brand\.name'\] svg g path \{ fill: var\(--ct-on-current\) !important; \}/,
]) {
  assert.match(source, rule, `constructivist composition rule missing: ${rule}`)
}
assert.match(css, /--ct-on-current: #fbf3e1;/, 'light wordmark glyph contrast token missing')
assert.match(css, /--ct-on-current: #15110c;/, 'dark wordmark glyph contrast token missing')
assert.doesNotMatch(css, /color:\s*var\(--dsw-alias-label-primary-inverted\)/, 'theme-owned accent controls must use on-accent, not the official inverted label')
assert.doesNotMatch(css, /font-size:\s*clamp\(38px, 4\.45vw, 64px\)/, 'the old two-line-scale welcome type must be gone')
assert.doesNotMatch(css, /white-space:\s*normal !important;[\s\S]{0,260}_titleGroup/, 'the welcome title must stay single-line')

const settingsSource = fs.readFileSync(path.join(root, 'packages/settings/client.js'), 'utf8')
assert.doesNotMatch(settingsSource, /North Light|NORTH LIGHT|北窗|northlight|auraf-study-north/, 'settings still carries the retired theme')
for (const mark of ['.auraf-study-constructivist .auraf-study-swatch', 'linear-gradient(45deg, #0b0b09 0 50%, #a33122 50% 100%)', 'var(--auraf-display-font,"Bahnschrift","Microsoft YaHei UI",sans-serif)', '.auraf-study-constructivist .auraf-study-mark { background:#b69a62; color:#171107; }']) {
  assert.ok(settingsSource.includes(mark), `settings Constructivist card missing authored mark: ${mark}`)
}
assert.doesNotMatch(settingsSource, /\.auraf-study[^\n]*(?:cursor:pointer|:hover|aria-pressed|:disabled)/, 'the single theme identity card has no interactive states')
assert.doesNotMatch(settingsSource, /\bstudio\b|aurafolioTheme|getStudy\(|setStudy\(/, 'settings must not depend on a theme-switching service')
assert.equal((settingsSource.match(/data-single-theme': 'constructivist'/g) || []).length, 1, 'there must be exactly one Constructivist identity card')
for (const copy of [
  '构成主义是唯一主题。只随官方「浅色 / 深色」切换，不再挑选皮肤。',
  "'aria-label': '唯一主题：构成主义'",
  "className: 'auraf-study auraf-study-constructivist auraf-single-theme'",
  "h('b', null, '构'), h('b', null, 'CONSTRUCTIVIST')",
  "h('span', { className: 'auraf-study-latin' }, 'CONSTRUCTIVIST')",
  "h('span', { className: 'auraf-study-note' }, '工业黑、骨白与朱砂红，合成一座可操作的纪念碑。')",
  "h('span', { className: 'auraf-study-mark' }, '唯一主题')",
  "h('span', { 'data-diagnostic': 'study' }, '构成主义 / CONSTRUCTIVIST')",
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

const handoffSource = fs.readFileSync(path.join(root, 'packages/handoff/client.js'), 'utf8')
assert.match(handoffSource, /\.auraf-handoff-kicker \{[^\n]*color:var\(--auraf-accent-text,/, 'handoff kicker must be accent-text, not small accent ink')
assert.match(handoffSource, /\.auraf-handoff-btn\.primary \{[^\n]*color:var\(--auraf-on-accent,/, 'handoff primary buttons must use the on-accent ink')
assert.match(handoffSource, /\.auraf-handoff-btn\.primary:hover:not\(:disabled\) \{[^\n]*color:var\(--auraf-on-accent,/, 'handoff primary hover must keep the on-accent ink')
assert.match(handoffSource, /\.auraf-heap-alert button\.primary \{[^\n]*color:var\(--auraf-on-accent,/, 'the main-merged heap-warning primary button must use on-accent ink')
const railSource = fs.readFileSync(path.join(root, 'packages/rail/client.js'), 'utf8')
assert.match(railSource, /flip % total === 0 \? 'var\(--dsw-alias-label-secondary\)' : PAPER\.accentText,/, 'project-stack “latest” control must use the accent-text role')
const terminologizeSource = fs.readFileSync(path.join(root, 'packages/terminologize/client.js'), 'utf8')
assert.match(terminologizeSource, /\.auraf-term-send \{[\s\S]*?background: var\(--dsw-alias-button-primary-fill\);[\s\S]*?color: var\(--auraf-on-accent\);/, 'the terminologize send button must use on-accent ink, not the now-dark inverted label')
for (const oldFallback of ['#2a5b91', '#1d446d', '#152337', '#3f5065', '#516175', '#f6f3ec', '#fcfaf4', '#fcfbf7', '#1f6470', '#973d49', '#805511', '#d5e1ee', '#21466f', 'rgba(23, 43, 68', 'rgba(42, 91, 145', 'rgba(16, 30, 52', 'rgba(16, 32, 56', 'rgba(23, 42, 66']) {
  assert.equal(terminologizeSource.includes(oldFallback), false, `terminologize still carries a retired blue fallback: ${oldFallback}`)
}
assert.match(settingsSource, /\.auraf-study-constructivist \.auraf-study-swatch b:last-child \{ color:#f0d9a3;/, 'the small swatch caption must use the light brass tone')
const swatchRatio = contrast(parseColor('#f0d9a3'), parseColor('#a33122'))
assert.ok(swatchRatio >= 4.5, `the swatch caption on cinnabar is ${swatchRatio.toFixed(2)}:1`)

report.settingsCard = { source: 'packages/settings/client.js', evidence: 'one non-interactive div identity card; one group; constructivist copy; red diagonal / ink swatch; square brass mark', interactiveControls: 0 }
report.minimumTextRatioAcrossModes = +Math.min(...allTextRatios).toFixed(2)
if (process.env.CONSTRUCTIVIST_REPORT) fs.writeFileSync(process.env.CONSTRUCTIVIST_REPORT, JSON.stringify(report, null, 2))
console.log(
  `PASS constructivist: ${allTextRatios.length} real-token contrast checks; ` +
    `light/dark lowest checked text pair ${report.modes.light.minimumTextRatio}:1 / ${report.modes.dark.minimumTextRatio}:1; ` +
    'cinnabar accent, square geometry, condensed display face, single-line welcome title and constructivist settings identity intact',
)
