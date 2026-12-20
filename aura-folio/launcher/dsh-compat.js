'use strict'
/**
 * DSH compatibility rules shared by the Electron launcher. The supported range
 * is the shipped bundle's `engines.dsh`, the same field npm reads; the
 * recommended baseline is `known-good.json` and is not an exact-version lock.
 */
const fs = require('node:fs')
const path = require('node:path')
const semver = require('semver')

const VERSION_TOKEN = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/g

/** First valid semver token, so `dsh 0.3.0-rc.1`, `v24.22.3` and paths work. */
function parseVersion(text) {
  if (typeof text !== 'string') return null
  for (const match of text.matchAll(VERSION_TOKEN)) {
    const version = semver.parse(match[0])
    if (version) return version
  }
  return null
}

/** npm's includePrerelease:true, matching the DSH compatibility gate. */
function satisfiesDsh(version, range) {
  const actual = typeof version === 'string' ? parseVersion(version) : version
  if (!actual) return false
  try {
    return semver.satisfies(actual, range, { includePrerelease: true })
  } catch (_badRange) {
    return false
  }
}

/** npm's default prerelease rule, used for the Node engines requirement. */
function satisfiesNode(version, range) {
  const actual = typeof version === 'string' ? parseVersion(version) : version
  if (!actual) return false
  try {
    return semver.satisfies(actual, range)
  } catch (_badRange) {
    return false
  }
}

function readSupportRange(packagesDir) {
  const manifest = path.join(packagesDir, 'bundle', 'package.json')
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  const range = pkg && pkg.engines && pkg.engines.dsh
  if (typeof range !== 'string' || !range.trim()) {
    throw new Error('bundle/package.json 中没有 engines.dsh')
  }
  const trimmed = range.trim()
  if (!semver.validRange(trimmed, { includePrerelease: true })) {
    throw new Error('bundle/package.json 的 engines.dsh 不是有效的 semver 范围：' + trimmed)
  }
  return trimmed
}

module.exports = { parseVersion, satisfiesDsh, satisfiesNode, readSupportRange }
