'use strict'
/** Electron-side DSH compatibility and home resolution rules. Run with Node. */
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const { parseVersion, satisfiesDsh, satisfiesNode, readSupportRange } = require(
  path.join(root, 'launcher', 'dsh-compat.js'),
)
const { resolveHome } = require(path.join(root, 'launcher', 'dsh-home.js'))

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
  } catch (error) {
    console.error('FAIL: ' + name)
    console.error(error && error.stack ? error.stack : error)
    process.exitCode = 1
  }
}

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurafolio-dsh-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

check('parseVersion takes the first valid semver token', () => {
  assert.equal(parseVersion('dsh 0.3.0-rc.1\n').version, '0.3.0-rc.1')
  assert.equal(parseVersion('v24.22.3').version, '24.22.3')
  assert.equal(parseVersion('E:\\tools\\dsh@0.3.0\\bin.js').version, '0.3.0')
  assert.equal(parseVersion('no version here'), null)
  assert.equal(parseVersion('01.2.3'), null)
  assert.equal(parseVersion('0.3.0-rc.1+build.5').raw, '0.3.0-rc.1+build.5')
})

check('DSH ranges include prereleases and 0.4.0-rc.* stays below the limit', () => {
  const range = '>=0.3.0-rc.1 <0.4.0'
  for (const version of ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.10', '0.3.0', '0.3.9', '0.4.0-0', '0.4.0-rc.1']) {
    assert.equal(satisfiesDsh(version, range), true, version)
  }
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.0', '0.4.0', '1.0.0']) {
    assert.equal(satisfiesDsh(version, range), false, version)
  }
  assert.equal(satisfiesDsh('garbage', range), false)
  assert.equal(satisfiesDsh('0.3.0', 'not a range'), false)
})

check('Node ranges keep npm default prerelease exclusion', () => {
  const range = '^24.22.3 || >=26.13.1'
  for (const version of ['24.22.3', '24.22.4', '24.99.0', '26.13.1', '27.0.0']) {
    assert.equal(satisfiesNode(version, range), true, version)
  }
  for (const version of ['24.22.2', '24.15.0', '25.0.0', '26.13.0', '26.13.1-rc.1', 'v24.22.3-beta.1']) {
    assert.equal(satisfiesNode(version, range), false, version)
  }
  assert.equal(satisfiesNode('garbage', range), false)
})

check('support range comes from the shipped bundle manifest', () => {
  assert.equal(readSupportRange(path.join(root, 'packages')), '>=0.3.0-rc.1 <0.4.0')
  withTemp((dir) => {
    fs.mkdirSync(path.join(dir, 'bundle'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'bundle', 'package.json'), JSON.stringify({ engines: { dsh: ' >=0.3.0-rc.1 <0.4.0 ' } }))
    assert.equal(readSupportRange(dir), '>=0.3.0-rc.1 <0.4.0')
    fs.writeFileSync(path.join(dir, 'bundle', 'package.json'), JSON.stringify({ engines: {} }))
    assert.throws(() => readSupportRange(dir), /engines\.dsh/)
  })
})

check('home: overrides win and the existing shared home is reused', () => {
  withTemp((dir) => {
    const shared = path.join(dir, '.dsh')
    const appHome = path.join(dir, 'app-home')
    fs.mkdirSync(shared)
    fs.mkdirSync(appHome)
    fs.writeFileSync(path.join(appHome, 'old'), '1')
    assert.equal(resolveHome({ env: { AURAFOLIO_HOME: path.join(dir, 'a') }, sharedHome: shared, appHome, allowAdopt: true }), path.join(dir, 'a'))
    assert.equal(resolveHome({ env: { DSH_HOME: path.join(dir, 'd') }, sharedHome: shared, appHome, allowAdopt: true }), path.join(dir, 'd'))
    assert.equal(resolveHome({ env: { AURAFOLIO_HOME: '', DSH_HOME: '' }, sharedHome: shared, appHome, allowAdopt: false }), shared)
    assert.equal(fs.existsSync(path.join(appHome, 'old')), true)
  })
})

check('home: an old Folo home is adopted only when allowed', () => {
  withTemp((dir) => {
    const shared = path.join(dir, 'shared', '.dsh')
    const appHome = path.join(dir, 'app-home')
    fs.mkdirSync(appHome)
    fs.writeFileSync(path.join(appHome, 'session.json'), 'keep me')
    const logs = []
    assert.equal(resolveHome({ env: {}, sharedHome: shared, appHome, allowAdopt: false, log: (line) => logs.push(line) }), appHome)
    assert.equal(fs.existsSync(path.join(appHome, 'session.json')), true)
    assert.equal(fs.existsSync(shared), false)
    assert.equal(resolveHome({ env: {}, sharedHome: shared, appHome, allowAdopt: true, log: (line) => logs.push(line) }), shared)
    assert.equal(fs.readFileSync(path.join(shared, 'session.json'), 'utf8'), 'keep me')
    assert.equal(fs.existsSync(appHome), false)
    assert.ok(logs.some((line) => line.includes('adopted')))
  })
})

check('home: new users get ~/.dsh, empty Folo homes do not trigger adoption', () => {
  withTemp((dir) => {
    const shared = path.join(dir, '.dsh')
    const appHome = path.join(dir, 'app-home')
    assert.equal(resolveHome({ env: {}, sharedHome: shared, appHome, allowAdopt: true }), shared)
    fs.mkdirSync(appHome)
    assert.equal(resolveHome({ env: {}, sharedHome: shared, appHome, allowAdopt: true }), shared)
    assert.equal(fs.existsSync(appHome), true)
  })
})

check('home: a shared path that is a file, or a failed adoption, keeps the old home', () => {
  withTemp((dir) => {
    const shared = path.join(dir, '.dsh')
    const appHome = path.join(dir, 'app-home')
    fs.mkdirSync(appHome)
    fs.writeFileSync(path.join(appHome, 'session.json'), 'safe')
    fs.writeFileSync(shared, 'not a directory')
    assert.equal(resolveHome({ env: {}, sharedHome: shared, appHome, allowAdopt: true }), appHome)
    assert.equal(fs.readFileSync(path.join(appHome, 'session.json'), 'utf8'), 'safe')

    const blocker = path.join(dir, 'blocker')
    fs.writeFileSync(blocker, 'not a parent directory')
    const logs = []
    const failedShared = path.join(blocker, '.dsh')
    assert.equal(resolveHome({ env: {}, sharedHome: failedShared, appHome, allowAdopt: true, log: (line) => logs.push(line) }), appHome)
    assert.equal(fs.readFileSync(path.join(appHome, 'session.json'), 'utf8'), 'safe')
    assert.ok(logs.some((line) => line.includes('adoption failed')))
  })
})

if (!process.exitCode) console.log('test-dsh-compat: ' + passed + ' passed')
