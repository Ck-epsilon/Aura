'use strict'

// AuraFolio 轻动效 -> theme transition contract.
//
// Executes the real core preferences service and the real theme client in a
// Node VM with a minimal DOM stub, then checks the generated skin stylesheets
// as text. This is deterministic source/VM verification, NOT a browser render
// or a claim about computed styles in the installed WebView.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const coreCode = fs.readFileSync(path.join(root, 'packages/core/client.js'), 'utf8')
const themeCode = fs.readFileSync(path.join(root, 'packages/theme/client.js'), 'utf8')

function createSandbox() {
  const specs = []
  const headChildren = []
  const elementsById = new Map()
  const listeners = new Map()
  const stored = new Map()

  const addListener = (type, listener) => {
    if (!listeners.has(type)) listeners.set(type, new Set())
    listeners.get(type).add(listener)
  }
  const removeListener = (type, listener) => {
    if (listeners.has(type)) listeners.get(type).delete(listener)
  }
  const localStorage = {
    getItem: (key) => (stored.has(key) ? stored.get(key) : null),
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
    clear: () => stored.clear(),
  }
  const makeStyle = () => {
    const style = {
      id: '',
      dataset: {},
      textContent: '',
      remove() {
        const index = headChildren.indexOf(style)
        if (index >= 0) headChildren.splice(index, 1)
        if (style.id && elementsById.get(style.id) === style) elementsById.delete(style.id)
      },
    }
    return style
  }
  const head = {
    appendChild(node) {
      if (!headChildren.includes(node)) headChildren.push(node)
      if (node.id) elementsById.set(node.id, node)
      return node
    },
  }
  const documentElement = { dataset: {} }
  const document = {
    head,
    documentElement,
    visibilityState: 'visible',
    createElement(tag) {
      assert.equal(tag, 'style')
      return makeStyle()
    },
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, listener) => addListener('document:' + type, listener),
    removeEventListener: (type, listener) => removeListener('document:' + type, listener),
  }
  const window = {
    localStorage,
    __ModuleLoader__: { load: (spec) => specs.push(spec) },
    addEventListener: (type, listener) => addListener('window:' + type, listener),
    removeEventListener: (type, listener) => removeListener('window:' + type, listener),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  }
  const sandbox = {
    window,
    document,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    navigator: { userAgent: 'node-vm-test' },
  }
  vm.createContext(sandbox)
  vm.runInContext(coreCode, sandbox, { filename: 'packages/core/client.js' })
  vm.runInContext(themeCode, sandbox, { filename: 'packages/theme/client.js' })

  const coreSpec = specs.find((spec) => spec.id === '@aurafolio/core')
  const themeSpec = specs.find((spec) => spec.id === '@aurafolio/theme')
  assert.ok(coreSpec, 'core client definition was not registered')
  assert.ok(themeSpec, 'theme client definition was not registered')
  return { document, documentElement, localStorage, listeners, specs, coreSpec, themeSpec }
}

const env = createSandbox()

// --- Real core preferences service -----------------------------------------
const coreServices = {}
env.coreSpec.factory().apply({
  provide(name, value) {
    coreServices[name] = value
  },
  effect() {
    // The mobile composer listeners are unrelated to this test.
  },
})
const prefs = coreServices.aurafolio.prefs
assert.equal(prefs.get().motion, true, 'core motion must default to on')

// Wrap subscribe so the test can prove the theme owns exactly one live
// listener and releases it on unload without changing core's semantics.
const originalSubscribe = prefs.subscribe.bind(prefs)
let activeSubscriptions = 0
let listenerCalls = 0
prefs.subscribe = (listener) => {
  activeSubscriptions += 1
  let active = true
  const off = originalSubscribe((snapshot) => {
    if (!active) return
    listenerCalls += 1
    listener(snapshot)
  })
  return () => {
    if (!active) return
    active = false
    activeSubscriptions -= 1
    off()
  }
}

function mountTheme(options = {}) {
  const { withCore = true, omitInject = false, timerServices = ['std:timer'] } = options
  const disposers = []
  const services = {}
  const tokenRegistrations = []
  let aurafolioInjectCalls = 0
  let timerCalls = 0
  const timer = {
    interval() {
      timerCalls += 1
      return () => {}
    },
    timeout() {
      timerCalls += 1
      return () => {}
    },
  }
  const plugin = env.themeSpec.factory()
	assert.equal(
		JSON.stringify(plugin.inject),
		JSON.stringify(['theme']),
		'timer services must be optional so DSH 0.3 and 0.4 both activate the theme',
	)
  const ctx = {
    theme: {
      overrideTokens(owner, tokens) {
        tokenRegistrations.push({ owner, tokens: JSON.parse(JSON.stringify(tokens)) })
        return () => {}
      },
    },
    get(name) {
      return timerServices.includes(name) ? timer : undefined
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    provide(name, value) {
      services[name] = value
    },
  }
  if (!omitInject) {
    ctx.inject = (keys, callback) => {
      if (keys.length !== 1 || keys[0] !== 'aurafolio') return // uiSession/layout absent
      aurafolioInjectCalls += 1
      if (!withCore) return // real Cordis waits for the optional dependency
      callback({
        aurafolio: coreServices.aurafolio,
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        },
      })
    }
  }
  plugin.apply(ctx)
  return {
    services,
    disposers,
    tokenRegistrations,
    get aurafolioInjectCalls() {
      return aurafolioInjectCalls
    },
    get timerCalls() {
      return timerCalls
    },
    dispose() {
      while (disposers.length) disposers.pop()()
    },
  }
}

function assertSkinCss(css, label) {
  // OS reduced-motion remains an independent media rule; no opt-in media rule
  // or animation declaration may defeat it.
  assert.equal(
    (css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) || []).length,
    1,
    `${label}: expected exactly one OS reduced-motion block`,
  )
  assert.doesNotMatch(css, /prefers-reduced-motion:\s*no-preference/, label + ': must not override OS reduction')
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?transition:\s*none !important;[\s\S]*?\}/,
    `${label}: OS reduced-motion transition block missing`,
  )
  assert.match(
    css,
    /\.auraf-card,\s*\.auraf-switch,\s*\.auraf-switch-knob\s*\{\s*transition:\s*none !important;\s*\}/,
    `${label}: existing reduced-motion selector group changed`,
  )
  assert.doesNotMatch(css, /@keyframes/, label + ': theme must not add keyframes')
  assert.doesNotMatch(css, /(?:^|[;{\s])animation\s*:/, label + ': theme must not add animations')

  // Normal-motion declarations for every theme transition remain intact, so
  // removing the attribute restores the shipped transition behavior.
  for (const declaration of [
    'transition: background-color var(--auraf-dur-1) ease, box-shadow var(--auraf-dur-1) ease !important;',
    'transition: border-color var(--auraf-dur-1) ease, box-shadow var(--auraf-dur-1) ease !important;',
    'transition: background-color var(--auraf-dur-1) ease !important;',
  ]) {
    assert.ok(css.includes(declaration), `${label}: missing normal transition ${declaration}`)
  }

  // The opt-out is attribute-scoped and names exactly the three theme-owned
  // transition selectors (no universal selector, animation or transform rule).
  const attr = "html[data-auraf-theme-motion='off']"
  assert.equal(css.split(attr).length - 1, 3, `${label}: opt-out must target exactly three theme selectors`)
  for (const selector of [
    "button[class*='_newSession']",
    '[data-composer-card]',
    "[data-slot='conversation.composer'] button[class*='_primary']",
  ]) {
    assert.ok(css.includes(attr + ' ' + selector), `${label}: missing opt-out for ${selector}`)
  }
  const firstOff = css.indexOf(attr)
  const offBlock = css.slice(firstOff, css.indexOf('}', firstOff) + 1)
  assert.match(offBlock, /transition:\s*none !important;/, `${label}: opt-out must disable transition`)
  assert.doesNotMatch(offBlock, /\banimation\b/, `${label}: opt-out must not touch animations`)
  assert.doesNotMatch(offBlock, /\btransform\b/, `${label}: opt-out must not change static transforms`)
}

// --- Real theme client + real core preferences in a minimal DOM -------------
const dom = env.documentElement

// The retired three-study switch may still hold redfield/stone/northlight (or
// garbage) on an existing device. Every value must land on the same theme, be
// cleared once, and install no service or storage listener to keep choosing.
for (const retired of ['redfield', 'stone', 'northlight', 'unknown']) {
  env.localStorage.setItem('auraf.aesthetic.study', retired)
  const migration = mountTheme()
  try {
    assert.equal(env.localStorage.getItem('auraf.aesthetic.study'), null, `retired study choice ${retired} must be cleared`)
    const migrated = env.document.getElementById('auraf-aesthetic')
    assert.ok(migrated, `Constructivist stylesheet missing after retired value ${retired}`)
    assert.equal(migrated.dataset.owner, 'aurafolio-theme')
    assert.equal(migrated.dataset.study, undefined, 'the single theme must not expose a skin selector state')
    assert.match(migrated.textContent, /CONSTRUCTIVIST/)
    assert.equal('aurafolioTheme' in migration.services, false, 'the removed theme-switching service must not be provided')
    assert.equal(env.listeners.get('window:storage')?.size || 0, 0, 'the theme must not listen for cross-tab skin changes')
  } finally {
    migration.dispose()
  }
  assert.equal(env.document.getElementById('auraf-aesthetic'), null, 'each migration mount must dispose its stylesheet')
}
assert.equal(activeSubscriptions, 0, 'migration mounts must not leak core subscriptions')

const first = mountTheme()
try {
  assert.equal(first.aurafolioInjectCalls, 1, 'theme should request the optional core service once')
  assert.equal(activeSubscriptions, 1, 'theme should hold one core preference subscription')
  assert.equal('aurafThemeMotion' in dom.dataset, false, 'default motion leaves the opt-out unset')

  const shown = env.document.getElementById('auraf-aesthetic')
  assert.ok(shown, 'the Constructivist stylesheet was not installed')
  assert.equal(shown.dataset.owner, 'aurafolio-theme')
  assert.equal(shown.dataset.study, undefined, 'Constructivist is not selected from a list of studies')
  assert.equal('aurafolioTheme' in first.services, false, 'no theme switcher service should be published')
  assert.equal(first.tokenRegistrations.length, 1, 'the theme should register its token set once')
  const registration = first.tokenRegistrations[0]
  assert.equal(registration.owner, '@aurafolio/theme')
  assert.deepEqual(
    Object.keys(registration.tokens).sort(),
    [
      '--auraf-dur-1', '--auraf-dur-2', '--auraf-dur-3',
      '--auraf-space-1', '--auraf-space-2', '--auraf-space-3', '--auraf-space-4',
    ],
    'only the seven non-colour tokens may sit under the constructivist palette',
  )
  for (const [name, value] of Object.entries(registration.tokens)) {
    assert.match(value.light, /^\d+(?:px|ms)$/, `${name} light value must be a size or duration`)
    assert.equal(value.dark, value.light, `${name} must not carry a scheme-dependent palette value`)
  }
  assert.doesNotMatch(JSON.stringify(registration.tokens), /#[\da-f]{3,8}|rgba?\(|hsla?\(/i)
  assertSkinCss(shown.textContent, 'constructivist')
  assert.match(shown.textContent, /\[data-chat-flow\]\s*\{\s*max-width:\s*39rem !important;/)
  assert.match(shown.textContent, /--auraf-accent:\s*#a33122 !important;/)
  assert.match(shown.textContent, /--dsw-specific-sidebar-fill:\s*#e0d4b9 !important;/)
  assert.match(shown.textContent, /--auraf-heading-font:\s*var\(--auraf-display-font\) !important;/)
  assert.match(shown.textContent, /--dsw-alias-bg-base:\s*#0b0b09 !important;/, 'industrial ink base must ship in the actual stylesheet')
  assert.match(shown.textContent, /--ct-label-bg:\s*#b69a62;/, 'the brass micro-label must ship in the actual stylesheet')
  assert.doesNotMatch(shown.textContent, /--rf-/, 'overridden cinnabar-era decoration variables must not ship')

  // Live false switches <html> immediately; true restores normal motion.
  prefs.set({ motion: false })
  assert.equal(prefs.get().motion, false)
  assert.equal(dom.dataset.aurafThemeMotion, 'off')
  assert.equal(JSON.parse(env.localStorage.getItem('aurafolio.prefs')).motion, false)
  assert.equal(activeSubscriptions, 1, 'live changes must not add subscriptions')
  assert.equal(listenerCalls, 1)
  assert.equal(env.localStorage.getItem('auraf.aesthetic.study'), null, 'motion changes must not write a skin preference')

  prefs.set({ motion: true })
  assert.equal('aurafThemeMotion' in dom.dataset, false, 'motion=true removes the opt-out')
  assert.equal(listenerCalls, 2)
  assert.equal(env.localStorage.getItem('auraf.aesthetic.study'), null)

  prefs.set({ motion: false })
  assert.equal(dom.dataset.aurafThemeMotion, 'off')
  assert.equal(env.document.getElementById('auraf-aesthetic'), shown, 'motion changes must not replace the stylesheet')
  assert.equal(listenerCalls, 3)
} finally {
  // --- Unload cleanup ------------------------------------------------------
  first.dispose()
}
assert.equal(activeSubscriptions, 0, 'unload must release the one core subscription')
assert.equal('aurafThemeMotion' in dom.dataset, false, 'unload must remove the opt-out attribute')
assert.equal(env.document.getElementById('auraf-aesthetic'), null, 'unload must remove the theme style')
assert.equal(env.localStorage.getItem('auraf.aesthetic.study'), null, 'unload must not recreate a skin preference')

const callsAfterUnload = listenerCalls
prefs.set({ motion: false })
assert.equal(listenerCalls, callsAfterUnload, 'unloaded theme must not keep listening')
assert.equal('aurafThemeMotion' in dom.dataset, false, 'unloaded theme must not reapply the attribute')

// --- HMR-style remount while the preference is off keeps one listener -------
const second = mountTheme()
try {
  assert.equal(activeSubscriptions, 1, 'remount must not duplicate the subscription')
  assert.equal(dom.dataset.aurafThemeMotion, 'off', 'remount reads the current false preference')
  const remounted = env.document.getElementById('auraf-aesthetic')
  assert.ok(remounted, 'remount must install Constructivist again')
  assert.equal(remounted.dataset.study, undefined, 'a remount must not resurrect a persistent skin')
  assertSkinCss(remounted.textContent, 'constructivist')
  prefs.set({ motion: true })
  assert.equal('aurafThemeMotion' in dom.dataset, false)
  assert.equal(activeSubscriptions, 1)
} finally {
  second.dispose()
}
assert.equal(activeSubscriptions, 0)
assert.equal('aurafThemeMotion' in dom.dataset, false)

// --- Missing core service / missing inject API degrades to default motion ---
const orphan = mountTheme({ withCore: false })
assert.equal(orphan.aurafolioInjectCalls, 1)
assert.ok(env.document.getElementById('auraf-aesthetic'), 'Constructivist still installs without core')
assert.equal('aurafolioTheme' in orphan.services, false)
assert.equal(activeSubscriptions, 0)
assert.equal('aurafThemeMotion' in dom.dataset, false, 'missing core leaves theme transitions as-is')
orphan.dispose()

const noInject = mountTheme({ withCore: false, omitInject: true })
assert.ok(env.document.getElementById('auraf-aesthetic'), 'Constructivist still installs without an inject API')
assert.equal('aurafThemeMotion' in dom.dataset, false)
noInject.dispose()
assert.equal(activeSubscriptions, 0)

// --- DSH 0.3 `timer` and 0.4 `std:timer` both drive conversation tagging ---
const legacyTimer = mountTheme({ timerServices: ['timer'] })
assert.ok(env.document.getElementById('auraf-aesthetic'), 'DSH 0.3 timer runtime must activate the theme')
assert.ok(legacyTimer.timerCalls > 0, 'DSH 0.3 timer service must arm conversation tagging')
legacyTimer.dispose()
const modernTimer = mountTheme({ timerServices: ['std:timer'] })
assert.ok(env.document.getElementById('auraf-aesthetic'), 'DSH 0.4 timer runtime must activate the theme')
assert.ok(modernTimer.timerCalls > 0, 'DSH 0.4 timer service must arm conversation tagging')
modernTimer.dispose()
const noTimer = mountTheme({ timerServices: [] })
assert.ok(env.document.getElementById('auraf-aesthetic'), 'theme styles still install without a timer service')
assert.equal(noTimer.timerCalls, 0)
noTimer.dispose()

// Hardened storage must not block applying the only theme or registering the
// motion listener. Only the legacy cleanup is allowed to fail quietly.
const originalRemoveItem = env.localStorage.removeItem
env.localStorage.removeItem = () => { throw new Error('storage denied') }
try {
  const denied = mountTheme({ withCore: false })
  assert.ok(env.document.getElementById('auraf-aesthetic'), 'denied legacy cleanup must not block Constructivist')
  assertSkinCss(env.document.getElementById('auraf-aesthetic').textContent, 'constructivist')
  denied.dispose()
} finally {
  env.localStorage.removeItem = originalRemoveItem
}

// --- Source guards for the same contract ------------------------------------
const theme = fs.readFileSync(path.join(root, 'packages/theme/client.js'), 'utf8')
assert.match(theme, /ctx\.inject\(\['aurafolio'\]/)
assert.match(theme, /ctx\.get\('std:timer'\) \|\| ctx\.get\('timer'\)/)
assert.match(theme, /prefs\.subscribe\(sync\)/)
assert.match(theme, /delete root\.dataset\.aurafThemeMotion/)
assert.match(theme, /const RETIRED_STUDY_KEY = 'auraf\.aesthetic\.study'/)
assert.match(theme, /window\.localStorage\.removeItem\(RETIRED_STUDY_KEY\)/)
assert.doesNotMatch(theme, /localStorage\.setItem/, 'Constructivist must not write a theme preference')
assert.doesNotMatch(theme, /aurafolioTheme|\bselectedStudy\b|\bSTUDIO_CSS\b|\bSTONE_CSS\b|\bREDFIELD_CSS\b|\bSTUDY_REDFIELD\b|\bSTUDY_STONE\b|\bSTUDY_NORTHLIGHT\b|\bsetStudy\b|\bgetStudy\b|\bwriteStudy\b|\bisStudy\b/, 'removed multi-study symbols must stay gone')
assert.doesNotMatch(theme, /window\.addEventListener\(['"]storage['"]/, 'no cross-tab skin switching remains')
// The active-tab compatibility fixes must survive in the sole stylesheet:
// no inset underline, owner ::after recoloured.
assert.equal(
  (theme.match(/\[class\*='_tabActive'\], \[class\*='_tabActive'\]:hover\s*\{\s*color:\s*var\(--auraf-accent-text\) !important;\s*box-shadow:\s*none !important;\s*\}/g) || []).length,
  1,
  'Constructivist must keep box-shadow:none on the active tab',
)
assert.equal(
  (theme.match(/\[class\*='_tabActive'\]::after\s*\{\s*background:\s*var\(--auraf-accent-text\) !important;\s*\}/g) || []).length,
  1,
  'Constructivist must recolour the owner ::after with accent text',
)
assert.doesNotMatch(theme, /\[class\*='_tabActive'\], \[class\*='_tabActive'\]:hover\s*\{[^}]*box-shadow:\s*inset/)

console.log(
  'PASS theme prefs: single Constructivist stylesheet + retired study cleanup, industrial-ink tokens in emitted CSS, ' +
    'real core VM toggles [data-auraf-theme-motion] live, OS reduced-motion CSS intact, ' +
    'non-colour-only token registration, one subscription with unload/HMR cleanup, missing core/storage degrades safely',
)
