#!/usr/bin/env node
// Assemble the exact updater assets from already signed input. This program
// never accepts a private key and never publishes. It verifies the installer
// against the public key embedded in the app before writing a manifest.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddedUpdaterPublicKey, verifyUpdaterArtifacts } from './minisign.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');

export function readDeclaredVersions(projectRoot) {
  const config = JSON.parse(readFileSync(path.join(projectRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const cargo = readFileSync(path.join(projectRoot, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoVersion = cargo.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/mu)?.[1];
  // These two UI-facing facts are not packaging manifests.  They are still
  // release identity: users see them on the startup card and in Settings, and
  // both had silently drifted from the app version before 0.3.2.
  const coreSource = readFileSync(path.join(projectRoot, '..', 'packages', 'core', 'client.js'), 'utf8');
  const launcherSource = readFileSync(path.join(projectRoot, 'src', 'launcher.js'), 'utf8');
  const coreVersion = coreSource.match(/\bconst VERSION = '([^']+)'/u)?.[1];
  const shellVersion = launcherSource.match(/\bshellVersion: '([^']+)'/u)?.[1];
  return {
    'package.json': pkg.version,
    'Cargo.toml': cargoVersion,
    'tauri.conf.json': config.version,
    'packages/core/client.js': coreVersion,
    'src/launcher.js': shellVersion,
  };
}

export function resolvePubDate({ pubDate, root: projectRoot, env = process.env, git = execFileSync }) {
  let value = pubDate;
  if (!value && env.SOURCE_DATE_EPOCH) {
    if (!/^\d+$/.test(env.SOURCE_DATE_EPOCH)) throw new Error('SOURCE_DATE_EPOCH must be integer seconds');
    value = new Date(Number(env.SOURCE_DATE_EPOCH) * 1000).toISOString();
  }
  if (!value) {
    const commitTime = git('git', ['show', '-s', '--format=%cI', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();
    value = new Date(commitTime).toISOString();
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf())) throw new Error('pub_date must be an ISO-8601 date or derived from a commit');
  return parsed.toISOString();
}

function allDeclaredFiles(projectRoot) {
  // These are the application files which determine a publishable source
  // identity. Missing locked dependencies or bundled binaries fail early.
  const files = [
    ['folio-desktop/package.json'.replace('folio-desktop/', ''), false],
    ['src-tauri/Cargo.toml', false],
    ['src-tauri/Cargo.lock', false],
    ['src-tauri/tauri.conf.json', false],
    ['src-tauri/tauri.release.conf.json', false],
    ['pnpm-lock.yaml', false],
    ['../../launcher/assets/caddy/win32-x64/caddy.exe', true],
    ['../../launcher/assets/cloudflared/win32-x64/cloudflared.exe', true],
  ];
  const configRoot = path.join(projectRoot, 'src-tauri');
  for (const [relative, isBinaryResource] of files) {
    const file = relative.startsWith('../../') ? path.join(configRoot, relative) : path.join(projectRoot, relative);
    if (!existsSync(file)) {
      throw new Error(isBinaryResource
        ? `Missing pinned bundle dependency ${relative}; stage its checked version before building`
        : `Missing required release input ${relative}`);
    }
  }
  for (const plugin of ['bundle', 'cardea', 'core', 'dafeiyu', 'handoff', 'loop', 'rail', 'settings', 'terminologize', 'theme', 'tools']) {
    if (!existsSync(path.join(projectRoot, '..', 'packages', plugin, 'package.json'))) {
      throw new Error(`Missing bundled plugin ${plugin}`);
    }
  }
}

/**
 * Verify source inputs and assemble into a fresh directory. Nothing in `out`
 * is modified if validation fails before staging, and a failed staging run is
 * removed rather than exposed as release-ready.
 */
export function assembleRelease(options) {
  const projectRoot = path.resolve(options.root || root);
  const version = options.version || readDeclaredVersions(projectRoot)['tauri.conf.json'];
  if (!VERSION.test(version || '')) throw new Error(`Invalid version: ${version}`);
  const versions = readDeclaredVersions(projectRoot);
  for (const [file, declared] of Object.entries(versions)) {
    if (declared !== version) throw new Error(`Version mismatch: ${file} declares ${declared}, expected ${version}`);
  }
  allDeclaredFiles(projectRoot);
  const notesPath = path.resolve(options.notesFile || path.join(projectRoot, `RELEASE-${version}.md`));
  const notes = readFileSync(notesPath, 'utf8').trim();
  if (!notes) throw new Error('Release notes must not be empty');
  const bundle = path.resolve(options.bundle || path.join(projectRoot, 'src-tauri', 'target', 'release', 'bundle', 'nsis'));
  const installers = readdirSync(bundle).filter((name) => name.endsWith(`_${version}_x64-setup.exe`));
  if (installers.length !== 1) throw new Error(`Expected exactly one NSIS installer for ${version}, found ${installers.length}`);
  const installerName = installers[0];
  const installer = path.join(bundle, installerName);
  const signaturePath = `${installer}.sig`;
  if (!existsSync(signaturePath)) throw new Error(`Missing updater signature: ${signaturePath}`);
  const signature = readFileSync(signaturePath, 'utf8').trim();
  const publicKeyBase64 = embeddedUpdaterPublicKey(projectRoot);
  const verified = verifyUpdaterArtifacts({ installerPath: installer, signatureText: signature, publicKeyBase64, expectedVersion: version });
  if (statSync(installer).size < 500_000) throw new Error('Installer is unexpectedly small');
  const pubDate = resolvePubDate({ pubDate: options.pubDate, root: projectRoot });
  const out = path.resolve(options.out || path.join(projectRoot, 'release-assets'));
  if (existsSync(out)) {
    if (!statSync(out).isDirectory() || readdirSync(out).length !== 0) {
      throw new Error('Output directory must be a new or empty directory; refusing to overwrite existing assets');
    }
    rmSync(out, { recursive: true });
  }
  mkdirSync(path.dirname(out), { recursive: true });
  const staging = `${out}.staging-${process.pid}-${Date.now()}`;
  mkdirSync(staging, { recursive: false });
  try {
    copyFileSync(installer, path.join(staging, installerName));
    copyFileSync(signaturePath, path.join(staging, `${installerName}.sig`));
    const installerBytes = readFileSync(path.join(staging, installerName));
    const signatureText = readFileSync(path.join(staging, `${installerName}.sig`), 'utf8').trim();
    // Re-hash the copied bytes, not just the build tree.
    verifyUpdaterArtifacts({ installerPath: path.join(staging, installerName), signatureText, publicKeyBase64, expectedVersion: version });
    const installerSha256 = sha256(installerBytes);
    const publishUrl = `https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/${encodeURIComponent(installerName)}`;
    const manifest = {
      version,
      notes,
      pub_date: pubDate,
      platforms: {
        'windows-x86_64-nsis': { signature: signatureText, url: publishUrl },
        'windows-x86_64': { signature: signatureText, url: publishUrl },
      },
    };
    const manifestBytes = json(manifest);
    writeFileSync(path.join(staging, 'latest.json'), manifestBytes);
    const receipt = {
      schema: 1,
      version,
      installer: installerName,
      bytes: installerBytes.length,
      sha256: installerSha256,
      signatureSha256: sha256(Buffer.from(signatureText, 'utf8')),
      updaterKeyId: verified.keyId,
      signedVersion: verified.version,
      signedTimestamp: Number(verified.timestamp),
      pubDate,
      sourceCommit: options.sourceCommit || null,
    };
    const receiptBytes = json(receipt);
    writeFileSync(path.join(staging, 'release-receipt.json'), receiptBytes);
    const sums = [
      [installerName, installerBytes],
      [`${installerName}.sig`, Buffer.from(signatureText, 'utf8')],
      ['latest.json', manifestBytes],
      ['release-receipt.json', receiptBytes],
    ].map(([name, bytes]) => `${sha256(bytes)}  ${name}`);
    writeFileSync(path.join(staging, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
    renameSync(staging, out);
    return { version, installer: installerName, bytes: installerBytes.length, out, pubDate, sha256: installerSha256 };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export function parseArguments(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--') || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Invalid argument: ${key}`);
    const name = key.slice(2);
    if (Object.hasOwn(args, name)) throw new Error(`Duplicate argument: ${key}`);
    args[name] = argv[++i];
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArguments(process.argv.slice(2));
    for (const key of Object.keys(args)) {
      if (!['version', 'notes-file', 'bundle', 'out', 'pub-date', 'source-commit'].includes(key)) {
        throw new Error(`Unknown option: --${key}`);
      }
    }
    const result = assembleRelease({
      version: args.version,
      notesFile: args['notes-file'],
      bundle: args.bundle,
      out: args.out,
      pubDate: args['pub-date'],
      sourceCommit: args['source-commit'],
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(`Release assembly refused: ${error.message}`);
    process.exitCode = 1;
  }
}
