'use strict'

// Guards for Folio desktop's own surfaces: the startup shell (launcher.css),
// the short-lived update window (updater.css), the React window chrome and the
// Rust-injected chrome for the official Host page. They are separate from the
// DSH Web theme and must carry the same Constructivist system: ink/bone +
// cinnabar + brass, square plates, 4rem grid, a single diagonal red field and
// a condensed display face. No old paper / green / serif palette may survive.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const launcherCss = fs.readFileSync(path.join(root, 'folio-desktop/src/launcher.css'), 'utf8')
const updaterCss = fs.readFileSync(path.join(root, 'folio-desktop/src/updater.css'), 'utf8')
const chromeCss = fs.readFileSync(path.join(root, 'folio-desktop/src/window-chrome.css'), 'utf8')
const hostChromeCss = fs.readFileSync(path.join(root, 'folio-desktop/src-tauri/src/window_chrome/chrome.css'), 'utf8')
const all = [launcherCss, updaterCss, chromeCss, hostChromeCss]
const lower = all.join('\n')

const themeBlock = launcherCss.slice(launcherCss.indexOf('@layer theme'), launcherCss.indexOf('@layer layout'))
const lightBlock = themeBlock.slice(0, themeBlock.indexOf('@media'))
const darkBlock = themeBlock.slice(themeBlock.indexOf('@media'))
function vars(block) {
  const out = {}
  for (const m of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}
const light = vars(lightBlock)
const dark = vars(darkBlock)

const expected = {
  light: { paper: '#ece2cd', 'paper-raised': '#f4ecdc', ink: '#19150f', 'ink-soft': '#4c4335', 'ink-faint': '#5b5141', red: '#a33122', 'red-deep': '#84251a', ok: '#6e5a25', amber: '#7a5414' },
  dark: { paper: '#0b0b09', 'paper-raised': '#141310', ink: '#ebe1cc', 'ink-soft': '#c9bea5', 'ink-faint': '#a59a84', red: '#e79a82', 'red-deep': '#f0b49d', ok: '#c9ab6c', amber: '#e6b66f' },
}
for (const [mode, values] of Object.entries(expected)) {
  const got = mode === 'light' ? light : dark
  for (const [token, value] of Object.entries(values)) {
    assert.equal(got[token], value, `${mode}: desktop --${token} drifted from the Constructivist palette`)
  }
  assert.match(got.grid, /^rgba\(/, `${mode}: desktop needs the shared grid token`)
  assert.match(got['red-field'], /^rgba\(/, `${mode}: desktop needs the shared diagonal field token`)
}

function parse(hex) {
  let h = hex.slice(1)
  if (h.length === 3) h = [...h].map((x) => x + x).join('')
  assert.match(h, /^[0-9a-f]{6}$/i, `bad colour ${hex}`)
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4))
}
function lum(hex) { const [r, g, b] = parse(hex); return .2126 * r + .7152 * g + .0722 * b }
function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05) }
let checks = 0
for (const [mode, values] of Object.entries(expected)) {
  for (const fg of ['ink', 'ink-soft', 'ink-faint', 'red', 'red-deep', 'ok', 'amber']) {
    const ratio = contrast(values[fg], values.paper)
    assert.ok(ratio >= 4.5, `${mode}: desktop ${fg} on paper is ${ratio.toFixed(2)}:1`)
    checks++
  }
  for (const fg of ['ink', 'ink-soft', 'ink-faint', 'red-deep']) {
    const ratio = contrast(values[fg], values['paper-raised'])
    assert.ok(ratio >= 4.5, `${mode}: desktop ${fg} on raised paper is ${ratio.toFixed(2)}:1`)
    checks++
  }
  for (const fill of ['ink', 'red', 'red-deep', 'ok', 'amber']) {
    const ratio = contrast(values['paper-raised'], values[fill])
    assert.ok(ratio >= 4.5, `${mode}: desktop on-ink text on ${fill} is ${ratio.toFixed(2)}:1`)
    checks++
  }
}

for (const old of ['Noto Serif SC', 'Iowan Old Style', 'Avenir Next', '--sage', '#f3eee4', '#fbf8f1', '#20221f', '#55594f', '#898a7d', '#c4472c', '#9d3420', '#486a59', '#9b6a24', '#181b17', '#24271f', '#eee9dc', '#bdbbae', '#8e9283', '#e27a5f', '#ee937b', '#e1b46b', '#735b54', '#d4beb0', '#ad2b25', 'radial-gradient(ellipse']) {
  assert.equal(lower.includes(old), false, `desktop still carries the retired paper/sage/serif value: ${old}`)
}
for (const css of all) {
  for (const m of css.matchAll(/border-radius:\s*([^;]+);/g)) {
    assert.ok(/^(?:0(?:\s*!important)?|inherit)$/.test(m[1].trim()), `desktop radius is not square: ${m[0]}`)
  }
}
assert.match(launcherCss, /--serif: "Bahnschrift"/)
assert.match(launcherCss, /--sans: "Segoe UI Variable Text", "Segoe UI"/)
assert.match(launcherCss, /font: 800 clamp\(43px, 5\.25vw, 79px\)\/1\.14 var\(--serif\);/)
assert.match(launcherCss, /font: 800 clamp\(22px, 2\.1vw, 29px\)\/1\.28 var\(--serif\);/)
assert.match(updaterCss, /font: 800 clamp\(27px, 4\.45vw, 35px\)\/1\.24 var\(--serif\);/)
for (const css of [launcherCss, updaterCss]) {
  assert.match(css, /linear-gradient\(45deg, transparent 0 65%, var\(--red-field\) 65% 100%\)/)
  assert.match(css, /var\(--grid\) 0 1px, transparent 1px/)
  assert.match(css, /64px 64px/)
}
assert.match(launcherCss, /\.backdrop \{ display: none; \}/)
assert.match(launcherCss, /\.ink-red \{[^}]*font-style: normal;/)
assert.match(updaterCss, /background-color: var\(--paper-raised\);/)
assert.match(chromeCss, /--window-chrome-close-hover: #b13a28;/)
assert.match(hostChromeCss, /--folio-chrome-ink: light-dark\(#4c4335, #c9bea5\);/)
assert.match(hostChromeCss, /--folio-chrome-close-hover: light-dark\(#a33122, #b13a28\);/)
assert.match(hostChromeCss, /--folio-chrome-close-ink: light-dark\(#fbf3e1, #f6ecd8\);/)
assert.match(hostChromeCss, /border-radius: 0 !important;/)
assert.match(launcherCss, /\.step-state \{ font-size: 9px; opacity: 1; letter-spacing: \.08em; \}/)

console.log(`PASS desktop constructivist: ${checks} real-token contrast checks across light/dark; startup + update window share cinnabar/bone/brass, 4rem grid, display face, square geometry; retired paper/sage/serif values absent`)
