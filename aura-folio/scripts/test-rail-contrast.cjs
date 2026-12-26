// Rail palette and disabled-motion contract for the single Constructivist theme.
// This checks the actual emitted light/dark tokens and source guards, not a
// rendered WebView screenshot.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const theme = fs.readFileSync(path.join(root, 'packages/theme/client.js'), 'utf8')
const rail = fs.readFileSync(path.join(root, 'packages/rail/client.js'), 'utf8')
const settings = fs.readFileSync(path.join(root, 'packages/settings/client.js'), 'utf8')

const start = theme.indexOf('const CONSTRUCTIVIST_CSS = CONSTRUCTIVIST_FOUNDATION_CSS + `')
assert.notEqual(start, -1, 'missing the sole Constructivist stylesheet')
const css = theme.slice(theme.indexOf('`', start) + 1, theme.indexOf('\n`', start))
function variables(selector) {
  const at = css.indexOf(selector)
  assert.notEqual(at, -1, `missing CSS selector ${selector}`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('\n}', open)
  assert.ok(open >= 0 && close > open, `unterminated CSS block ${selector}`)
  return Object.fromEntries([...css.slice(open + 1, close).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].replace(/\s*!important\s*$/, '').trim()]))
}
function parseColor(value) {
  if (value.startsWith('#')) {
    let hex = value.slice(1)
    if (hex.length === 3) hex = [...hex].map((x) => x + x).join('')
    assert.match(hex, /^[0-9a-fA-F]{6}$/, `unexpected hex colour ${value}`)
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 }
  }
  const match = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  assert.ok(match, `unexpected colour ${value}`)
  return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] }
}
function luminance(color) {
  const channels = [color.r, color.g, color.b].map((value) => value / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}
function contrast(foreground, background) {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

let checks = 0
for (const [mode, tokens] of [
  ['light', variables('body:not([data-ds-dark-theme])')],
  ['dark', variables('body[data-ds-dark-theme]')],
]) {
  const color = (name) => {
    assert.ok(tokens[name], `${mode}: missing --${name}`)
    return parseColor(tokens[name])
  }
  const pair = (label, foreground, background, minimum) => {
    const ratio = contrast(color(foreground), color(background))
    assert.ok(ratio >= minimum, `${mode} ${label}: ${tokens[foreground]} on ${tokens[background]} is ${ratio.toFixed(2)}:1, below ${minimum}:1`)
    checks += 1
  }
  for (const surface of ['auraf-paper', 'auraf-paper-face', 'auraf-drawer', 'dsw-specific-sidebar-fill']) {
    pair('rail paper ink / ' + surface, 'auraf-ink', surface, 7)
    pair('rail soft ink / ' + surface, 'auraf-ink-soft', surface, 4.5)
    pair('rail accent text / ' + surface, 'auraf-accent-text', surface, 4.5)
  }
  for (const state of ['auraf-state-run', 'auraf-state-new', 'auraf-state-ask']) {
    pair(state + ' / rail paper', state, 'auraf-paper', 4.5)
  }
  pair('on-accent / accent', 'auraf-on-accent', 'auraf-accent', 4.5)
  pair('on-accent / action hover', 'auraf-on-accent', 'auraf-action-hover', 4.5)
  pair('on-error / error fill', 'auraf-on-error', 'dsw-alias-state-error-primary', 4.5)
}

// Settings and menu controls reserve the accent for active focal points. These
// guards keep disabled controls visibly quieter without making their labels vanish.
assert.match(settings, /\.auraf-set-btn:disabled \{ opacity:\.48; cursor:not-allowed;/)
assert.match(settings, /\.auraf-switch:disabled \{ opacity:\.45; cursor:not-allowed; \}/)
assert.match(settings, /\.auraf-set-kicker \{[^\n]+color:var\(--auraf-accent-text,/)
assert.match(settings, /\.auraf-study-mark \{[^\n]+color:var\(--auraf-on-accent,/)
assert.doesNotMatch(settings, /skewX\(-11deg\)/)
assert.doesNotMatch(settings, /\.auraf-study[^\n]*(?:cursor:pointer|:hover|aria-pressed|:disabled)/, 'the single theme identity card has no interactive states')
assert.doesNotMatch(settings, /auraf-study-red|auraf-study-stone|\bstudio\b|aurafolioTheme/, 'settings still references a removed study switcher')
assert.match(theme, /'  font-weight: 800 !important;'/)
assert.match(theme, /'  font-weight: 700 !important;'/)
assert.doesNotMatch(theme, /'  font-weight: 600 !important;'/)

// Regression guards for the literals that caused the audit findings.
assert.match(rail, /color: sessionIdOf\(session\) === latestId \? PAPER\.accentText/)
assert.doesNotMatch(rail, /color: sessionIdOf\(session\) === latestId \? PAPER\.accentSoft/)
assert.doesNotMatch(rail, /color:\s*#fff3e2/i)
assert.doesNotMatch(rail, /color:\s*#9a7ce0/i)
assert.match(rail, /body\[data-auraf-motion="off"\]/)
assert.match(rail, /!\s*motionEnabled\(\)/)
assert.match(rail, /if \(motion === false\) finishArchive\(\)/)
assert.match(rail, /openSessionFn\(id\)\s*\n\s*return/)
assert.match(rail, /\.auraf-thread:focus-visible \{ opacity:1; outline:2px solid ' \+ PAPER\.accentText/)
assert.doesNotMatch(rail, /\.auraf-thread:focus-visible \{ opacity:1; outline:none/)
assert.doesNotMatch(rail, /\.auraf-thread:focus-visible \.auraf-thread-bar \{ height:40px; background:#f4f9ff/)
console.log(`PASS rail palette: ${checks} final-token contrast checks across light/dark Constructivist; single-card interaction and disabled-motion guards present`)
