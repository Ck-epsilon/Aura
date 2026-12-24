// Contrast and disabled-motion contract for the rail's semantic colours.
// This checks the palette and CSS source, not a rendered WebView screenshot.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const theme = fs.readFileSync(path.join(root, 'packages/theme/client.js'), 'utf8')
const rail = fs.readFileSync(path.join(root, 'packages/rail/client.js'), 'utf8')

function luminance(hex) {
  const channels = [1, 3, 5]
    .map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}
function contrast(foreground, background) {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
function pair(name) {
  const match = theme.match(new RegExp(`'--${name}':\\s*\\{\\s*light:\\s*'(#[0-9a-fA-F]{6})',\\s*dark:\\s*'(#[0-9a-fA-F]{6})'`))
  assert.ok(match, `missing light/dark token --${name}`)
  return { light: match[1].toLowerCase(), dark: match[2].toLowerCase() }
}
function stoneOverrides(name) {
  // Scope the Stone regression checks to STONE_CSS. NORTHLIGHT_CSS inherits
  // REDFIELD_CSS and adds its own palette, so it must not inflate these counts.
  const stoneStart = theme.indexOf('const STONE_CSS = `')
  assert.notEqual(stoneStart, -1, 'missing STONE_CSS')
  const stoneSource = theme.slice(stoneStart, theme.indexOf('\n`', stoneStart))
  const found = [...stoneSource.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*!important`, 'g'))]
  return found.map((match) => match[1].toLowerCase())
}

const accent = pair('auraf-accent-text')
const onError = pair('auraf-on-error')
const errorFill = pair('dsw-alias-state-error-primary')
const accentFill = pair('auraf-accent')
const onAccent = pair('auraf-on-accent')
const running = pair('auraf-state-run')
const asking = pair('auraf-state-ask')
const stoneAccent = stoneOverrides('auraf-accent-text')
const stoneRunning = stoneOverrides('auraf-state-run')
const stoneAsking = stoneOverrides('auraf-state-ask')
assert.equal(stoneAccent.length, 2, 'Stone must tune accent text for both schemes')
assert.equal(stoneRunning.length, 1, 'Stone light needs its own running ink')
assert.equal(stoneAsking.length, 1, 'Stone light needs its own ask ink')

// The three reading surfaces (base, layer 1, layer 2) from the refined studies.
// Keep these values in step with the material tokens in packages/theme/client.js.
const surfaces = {
  'vermilion-light': ['#f5eee2', '#fffaf1', '#eadfcf'],
  'vermilion-dark': ['#181412', '#211b19', '#2c2420'],
  'stone-light': ['#e8e2d5', '#f3eee3', '#dbd4c5'],
  'stone-dark': ['#141a1a', '#1e2726', '#293331'],
}
const modes = [
  { name: 'vermilion-light', text: accent.light, backgrounds: surfaces['vermilion-light'] },
  { name: 'vermilion-dark', text: accent.dark, backgrounds: surfaces['vermilion-dark'] },
  { name: 'stone-light', text: stoneAccent[0], backgrounds: surfaces['stone-light'] },
  { name: 'stone-dark', text: stoneAccent[1], backgrounds: surfaces['stone-dark'] },
]
const smallStateModes = [
  { name: 'run/vermilion-light', text: running.light, backgrounds: surfaces['vermilion-light'] },
  { name: 'run/vermilion-dark', text: running.dark, backgrounds: surfaces['vermilion-dark'] },
  { name: 'run/stone-light', text: stoneRunning[0], backgrounds: surfaces['stone-light'] },
  { name: 'run/stone-dark', text: running.dark, backgrounds: surfaces['stone-dark'] },
  { name: 'ask/vermilion-light', text: asking.light, backgrounds: surfaces['vermilion-light'] },
  { name: 'ask/vermilion-dark', text: asking.dark, backgrounds: surfaces['vermilion-dark'] },
  { name: 'ask/stone-light', text: stoneAsking[0], backgrounds: surfaces['stone-light'] },
  { name: 'ask/stone-dark', text: asking.dark, backgrounds: surfaces['stone-dark'] },
]
for (const { name, text, backgrounds } of [...modes, ...smallStateModes]) {
  for (const background of backgrounds) {
    const ratio = contrast(text, background)
    assert.ok(ratio >= 4.5, `${name}: ${text} on ${background} is ${ratio.toFixed(2)}:1, below 4.5:1`)
  }
}

for (const { name, text, backgrounds } of [
  { name: 'red and stone/light error action', text: onError.light, backgrounds: [errorFill.light] },
  { name: 'red and stone/dark error action', text: onError.dark, backgrounds: [errorFill.dark] },
  { name: 'vermilion-light primary action', text: onAccent.light, backgrounds: [accentFill.light] },
  { name: 'vermilion-dark primary action', text: onAccent.dark, backgrounds: [accentFill.dark] },
  { name: 'stone-light primary action', text: stoneOverrides('auraf-on-accent')[0], backgrounds: [stoneOverrides('auraf-accent')[0]] },
  { name: 'stone-dark primary action', text: stoneOverrides('auraf-on-accent')[1], backgrounds: [stoneOverrides('auraf-accent')[1]] },
]) {
  assert.ok(text && backgrounds[0], `${name}: missing action tokens`)
  const ratio = contrast(text, backgrounds[0])
  assert.ok(ratio >= 4.5, `${name} button is ${ratio.toFixed(2)}:1`)
}

// Settings and menu controls reserve the accent for active focal points. These
// guards keep disabled controls visibly quieter without making their labels vanish.
const settings = fs.readFileSync(path.join(root, 'packages/settings/client.js'), 'utf8')
assert.match(settings, /\.auraf-set-btn:disabled, \.auraf-study:disabled \{ opacity:\.48; cursor:not-allowed;/)
assert.match(settings, /\.auraf-switch:disabled \{ opacity:\.45; cursor:not-allowed; \}/)
assert.match(settings, /\.auraf-set-kicker \{[^\n]+color:var\(--auraf-accent-text,/)
assert.match(settings, /\.auraf-set-btn\[aria-pressed="true"\] \{[^\n]+color:var\(--auraf-on-accent,/)
assert.match(settings, /\.auraf-study-mark \{[^\n]+color:var\(--auraf-on-accent,/)
assert.doesNotMatch(settings, /skewX\(-11deg\)/)
assert.match(theme, /'  font-weight: 700 !important;'/)
assert.match(theme, /'  font-weight: 600 !important;'/)
assert.doesNotMatch(theme, /'  font-weight: 800 !important;'/)

// Regression guards for the three literals that caused the audit findings.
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
console.log(`PASS rail palette: ${modes.length + smallStateModes.length + 6} contrast checks; focus, disabled and type guards present`)
