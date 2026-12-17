#!/usr/bin/env node
'use strict'

// Build the static update manifest served from the `aurafolio-tauri-feed`
// GitHub release. Both entries point at the same minisign-signed NSIS installer
// so the updater finds it whether it looks up windows-x86_64-nsis or falls back
// to windows-x86_64. Tauri 2's NSIS updater installs this Setup EXE directly;
// the same file is also the manual installer.

const fs = require('node:fs')
const path = require('node:path')

const PLATFORMS = ['windows-x86_64-nsis', 'windows-x86_64']
const VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const REQUIRED_ARGS = ['--version', '--url', '--signature-file', '--output']
const OPTIONAL_ARGS = ['--notes']

function fail (message) {
  throw new Error(message)
}

function normalizeVersion (version) {
  const value = String(version || '').trim()
  if (!VERSION_RE.test(value)) {
    fail(`invalid version (expected x.y.z and optional pre-release/build): ${JSON.stringify(version)}`)
  }
  return value
}

function normalizeUrl (url) {
  const value = String(url || '').trim()
  if (!value.startsWith('https://')) fail('update installer URL must start with https://')
  if (/\s/.test(value)) fail('update installer URL must not contain whitespace')
  try {
    new URL(value)
  } catch {
    fail(`invalid update installer URL: ${JSON.stringify(url)}`)
  }
  return value
}

function normalizeSignature (signature) {
  const value = String(signature || '').trim()
  if (!value) fail('signature must not be empty')
  return value
}

function buildManifest ({ version, url, signature, notes = '', pubDate = new Date() }) {
  const manifestVersion = normalizeVersion(version)
  const manifestUrl = normalizeUrl(url)
  const manifestSignature = normalizeSignature(signature)
  const date = pubDate instanceof Date ? pubDate : new Date(pubDate)
  if (Number.isNaN(date.getTime())) fail('invalid publication date')
  const platforms = {}
  for (const platform of PLATFORMS) {
    platforms[platform] = {
      signature: manifestSignature,
      url: manifestUrl,
    }
  }
  return {
    version: manifestVersion,
    notes: String(notes || ''),
    pub_date: date.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    platforms,
  }
}

function parseArgs (argv) {
  const known = new Set([...REQUIRED_ARGS, ...OPTIONAL_ARGS])
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (!known.has(flag)) fail(`unknown argument: ${flag}`)
    if (index + 1 >= argv.length) fail(`${flag} needs a value`)
    if (values.has(flag)) fail(`${flag} was provided more than once`)
    values.set(flag, argv[index + 1])
    index += 1
  }
  for (const flag of REQUIRED_ARGS) {
    if (!values.has(flag)) fail(`missing ${flag}`)
  }
  return {
    version: values.get('--version'),
    url: values.get('--url'),
    signatureFile: values.get('--signature-file'),
    output: values.get('--output'),
    notes: values.get('--notes') || '',
  }
}

function main (argv) {
  const args = parseArgs(argv)
  const signature = fs.readFileSync(args.signatureFile, 'utf8')
  const manifest = buildManifest({
    version: args.version,
    url: args.url,
    signature,
    notes: args.notes,
  })
  const outputPath = path.resolve(args.output)
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(
    `wrote ${args.output} for AuraFolio Tauri ${manifest.version} (` +
      `${Object.keys(manifest.platforms).join(', ')}); the signed installer must be uploaded before this manifest`
  )
  return manifest
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = { buildManifest, main, parseArgs }
