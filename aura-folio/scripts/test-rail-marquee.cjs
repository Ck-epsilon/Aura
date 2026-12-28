'use strict'

/**
 * Hover marquee for clipped session names. The real rail module supplies the
 * event-driven travel helpers and rendered rows; these checks pin overflow
 * measurement, short-name stillness, pointer reset, touch exclusion and the
 * reduced-motion styles.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const root = path.resolve(__dirname, '..')
const desktopRequire = createRequire(path.join(root, 'folio-desktop', 'package.json'))
const React = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')

let definition
const sandbox = {
  window: { __ModuleLoader__: { load(value) { definition = value } } },
  console,
}
vm.createContext(sandbox)
const source = fs.readFileSync(path.join(root, 'packages', 'rail', 'client.js'), 'utf8')
vm.runInContext(source, sandbox, { filename: 'packages/rail/client.js' })
assert.equal(definition.id, '@aurafolio/rail')
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
assert.equal(typeof plugin.apply, 'function')

const marquee = sandbox.window.__aurafMarquee
assert.ok(marquee, 'the marquee helpers and component are exposed from the real rail module')
assert.equal(typeof marquee.travel, 'function')
assert.equal(typeof marquee.rest, 'function')
assert.equal(typeof marquee.text, 'function')

function fakeText(scrollWidth, clientWidth) {
  const properties = new Map()
  return {
    scrollWidth,
    clientWidth,
    dataset: {},
    style: {
      setProperty(name, value) { properties.set(name, value) },
      removeProperty(name) { properties.delete(name) },
      get(name) { return properties.get(name) },
    },
  }
}

const long = fakeText(200, 80)
marquee.travel(long)
assert.equal(long.dataset.aurafMarquee, 'active', 'overflowing names enter marquee mode')
assert.equal(long.style.get('--auraf-marquee-range'), '120px', 'the whole hidden tail is measured')
assert.equal(long.style.get('--auraf-marquee-duration'), '4000ms', 'travel time follows a constant 30px/s pace')
long.scrollWidth = 400
marquee.travel(long)
assert.equal(long.style.get('--auraf-marquee-range'), '120px', 're-entering does not remeasure or restart an active marquee')
marquee.rest(long)
assert.equal(long.dataset.aurafMarquee, undefined, 'leaving clears the active state')
assert.equal(long.style.get('--auraf-marquee-range'), undefined)
assert.equal(long.style.get('--auraf-marquee-duration'), undefined)

const fitting = fakeText(80, 80)
marquee.travel(fitting)
assert.equal(fitting.dataset.aurafMarquee, undefined, 'a name that fits stays still')
assert.equal(fitting.style.get('--auraf-marquee-duration'), undefined)
// 8px is treated as noise; the animation needs a meaningfully hidden tail.
const almost = fakeText(88, 80)
marquee.travel(almost)
assert.equal(almost.dataset.aurafMarquee, undefined)
const justOver = fakeText(89, 80)
marquee.travel(justOver)
assert.equal(justOver.dataset.aurafMarquee, 'active')
assert.equal(justOver.style.get('--auraf-marquee-duration'), '300ms')

const hiddenCard = fakeText(100, 100)
hiddenCard.clientHeight = 36
hiddenCard.firstElementChild = { scrollHeight: 72 }
Object.defineProperty(hiddenCard, 'scrollWidth', {
  get() { return hiddenCard.dataset.aurafMarquee === 'measure' ? 300 : 100 },
})
marquee.cardTravel(hiddenCard)
assert.equal(hiddenCard.dataset.aurafMarquee, 'active', 'a card title cut off by the two-line clamp starts its marquee')
assert.equal(hiddenCard.style.get('--auraf-marquee-range'), '200px', 'the card measures its single-line tail after entering measure mode')
assert.equal(hiddenCard.style.get('--auraf-marquee-duration'), '6667ms')
marquee.rest(hiddenCard)
assert.equal(hiddenCard.dataset.aurafMarquee, undefined)
assert.equal(hiddenCard.style.get('--auraf-marquee-duration'), undefined)

const twoLineFits = fakeText(100, 100)
twoLineFits.clientHeight = 36
twoLineFits.firstElementChild = { scrollHeight: 36 }
Object.defineProperty(twoLineFits, 'scrollWidth', { get() { return 300 } })
marquee.cardTravel(twoLineFits)
assert.equal(twoLineFits.dataset.aurafMarquee, undefined, 'a card title already visible in two lines never switches to one-line travel')
assert.equal(twoLineFits.style.get('--auraf-marquee-duration'), undefined)

const tinyCardTail = fakeText(100, 100)
tinyCardTail.clientHeight = 36
tinyCardTail.firstElementChild = { scrollHeight: 72 }
Object.defineProperty(tinyCardTail, 'scrollWidth', { get() { return tinyCardTail.dataset.aurafMarquee === 'measure' ? 105 : 100 } })
marquee.cardTravel(tinyCardTail)
assert.equal(tinyCardTail.dataset.aurafMarquee, undefined, 'a card tail within the 8px noise threshold falls back to rest')

const titleElement = marquee.text({ title: '完整会话名称', children: '完整会话名称' })
assert.equal(titleElement.type, 'span')
assert.equal(typeof titleElement.props.onPointerEnter, 'function')
assert.equal(typeof titleElement.props.onPointerLeave, 'function')
const hovered = fakeText(180, 100)
hovered.dataset = {}
titleElement.props.onPointerEnter({ pointerType: 'touch', currentTarget: hovered })
assert.equal(hovered.dataset.aurafMarquee, undefined, 'touch input does not start the animation')
titleElement.props.onPointerEnter({ pointerType: 'mouse', currentTarget: hovered })
assert.equal(hovered.dataset.aurafMarquee, 'active')
titleElement.props.onPointerLeave({ currentTarget: hovered })
assert.equal(hovered.dataset.aurafMarquee, undefined, 'pointer leave returns the title to its start')

const cardTitleElement = marquee.card({ title: '完整会话名称', children: '完整会话名称' })
assert.equal(cardTitleElement.type, 'span')
assert.equal(typeof cardTitleElement.props.onPointerEnter, 'function')
assert.equal(typeof cardTitleElement.props.onPointerLeave, 'function')
const cardHovered = fakeText(180, 180)
cardHovered.clientHeight = 36
cardHovered.firstElementChild = { scrollHeight: 72 }
Object.defineProperty(cardHovered, 'scrollWidth', {
  get() { return cardHovered.dataset.aurafMarquee === 'measure' ? 280 : 180 },
})
cardTitleElement.props.onPointerEnter({ pointerType: 'touch', currentTarget: cardHovered })
assert.equal(cardHovered.dataset.aurafMarquee, undefined, 'touch input does not start the card marquee')
cardTitleElement.props.onPointerEnter({ pointerType: 'mouse', currentTarget: cardHovered })
assert.equal(cardHovered.dataset.aurafMarquee, 'active')
cardTitleElement.props.onPointerLeave({ currentTarget: cardHovered })
assert.equal(cardHovered.dataset.aurafMarquee, undefined, 'card pointer leave returns to the two-line resting title')

const renderedTitle = renderToStaticMarkup(React.createElement(marquee.text, {
  title: '完整会话名称',
  style: { flex: '1 1 auto', minWidth: 0 },
}, '完整会话名称'))
assert.match(renderedTitle, /^<span class="auraf-marquee" title="完整会话名称" style="flex:1 1 auto;min-width:0">/)
assert.match(renderedTitle, /<span class="auraf-marquee-travel">完整会话名称<\/span><\/span>$/)
const renderedCardTitle = renderToStaticMarkup(React.createElement(marquee.card, {
  title: '完整会话名称',
  style: { height: '36px' },
}, '完整会话名称'))
assert.match(renderedCardTitle, /^<span class="auraf-card-marquee" title="完整会话名称" style="height:36px">/)
assert.match(renderedCardTitle, /<span class="auraf-marquee-travel">完整会话名称<\/span><\/span>$/)

const SessionList = sandbox.window.__aurafSessionList
assert.equal(typeof SessionList, 'function')
const SessionCard = sandbox.window.__aurafSessionCard
assert.equal(typeof SessionCard, 'function')
const longTitle = '排查电话本地连接失败 ' + '甲'.repeat(80) + ' — final-title-tail'
const sessions = [
  { id: 'long', title: longTitle, updatedAt: 1_700_000_000_000 },
  { id: 'short', title: '短名称', updatedAt: 1_699_999_000_000 },
]
const listHtml = renderToStaticMarkup(React.createElement(SessionList, {
  sessions,
  latestId: 'long',
  formatRelative: () => '刚刚',
  onOpen: () => {},
  onClose: () => {},
}))
assert.equal((listHtml.match(/class="auraf-marquee"/g) || []).length, 2, 'every workspace session name uses the marquee element')
assert.equal((listHtml.match(/class="auraf-marquee-travel"/g) || []).length, 2)
assert.equal(listHtml.includes(longTitle), true, 'the full title remains in the row')
assert.equal(listHtml.includes('短名称'), true)
assert.match(listHtml, /class="auraf-marquee"[^>]*><span class="auraf-marquee-travel">短名称<\/span>/)
const cardHtml = renderToStaticMarkup(React.createElement(SessionCard, {
  session: { id: 'long', title: longTitle, updatedAt: 1_700_000_000_000 },
  formatRelative: () => '刚刚',
  onOpen: () => {},
  style: { width: '176px', height: '104px' },
  latest: true,
  unread: false,
  stackCount: 0,
  animate: false,
  animationName: '',
  variant: 'slab',
  exiting: false,
}))
assert.equal((cardHtml.match(/class="auraf-card-marquee"/g) || []).length, 1, 'the default workspace card title uses the clamped hover marquee')
assert.equal(cardHtml.includes(longTitle), true, 'the card keeps the full title in its DOM')
assert.match(cardHtml, /class="auraf-card-marquee"[^>]*><span class="auraf-marquee-travel">排查电话本地连接失败/)
assert.match(source, /h\(\s*HoverMarqueeText,\s*\{[\s\S]{0,400}?titleOf\(session\)/)
assert.match(source, /h\(\s*HoverMarqueeCardTitle,\s*\{[\s\S]{0,500}?titleOf\(session\)/)
assert.match(source, /titleWrap\.className = 'auraf-marquee'/)
assert.match(source, /titleWrap\.addEventListener\('pointerenter', marqueePointerEnter\)/)
assert.match(source, /titleWrap\.addEventListener\('pointerleave', marqueePointerLeave\)/)

// The stylesheet owns the visual travel; leaving the pointer must remove the
// active flag so the title can rest with its ellipsis again.
for (const rule of [
  '.auraf-marquee { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }',
  '@keyframes auraf-marquee-travel',
  '.auraf-marquee[data-auraf-marquee="active"] { text-overflow:clip;',
  'animation:auraf-marquee-travel var(--auraf-marquee-duration) linear forwards',
  '.auraf-card-marquee { display:block; min-width:0; height:36px; overflow:hidden }',
  '.auraf-card-marquee > .auraf-marquee-travel { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2;',
  '.auraf-card-marquee[data-auraf-marquee="measure"] > .auraf-marquee-travel, .auraf-card-marquee[data-auraf-marquee="active"] > .auraf-marquee-travel { display:inline-block;',
  '@media (prefers-reduced-motion: reduce)',
  'html[data-auraf-theme-motion="off"] .auraf-marquee[data-auraf-marquee="active"]',
  'html[data-auraf-theme-motion="off"] .auraf-card-marquee[data-auraf-marquee="active"]',
  'animation:none; transform:translateX(calc(-1 * var(--auraf-marquee-range)))',
]) {
  assert.equal(source.includes(rule), true, 'the rail stylesheet must keep: ' + rule)
}

console.log('PASS rail marquee: card and list overflow-only travel, short-name stillness, leave reset, touch exclusion and reduced-motion reveal')
