#!/usr/bin/env node
// Independently re-check an assembled directory, including downloaded feed copies.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddedUpdaterPublicKey, verifyUpdaterArtifacts } from './minisign.mjs';

export function verifyAssembledRelease({ directory, version, publicKeyBase64 }) {
  const dir = path.resolve(directory);
  const read = (name) => readFileSync(path.join(dir, name));
  const receipt = JSON.parse(read('release-receipt.json'));
  if (receipt.schema !== 1 || receipt.version !== version) throw new Error('Release receipt schema or version mismatch');
  if (!receipt.installer || path.basename(receipt.installer) !== receipt.installer) throw new Error('Unsafe installer name in receipt');
  const installerBytes = read(receipt.installer);
  const signatureText = read(`${receipt.installer}.sig`).toString('utf8').trim();
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  if (digest(installerBytes) !== receipt.sha256 || installerBytes.length !== receipt.bytes) throw new Error('Installer bytes do not match receipt');
  if (digest(Buffer.from(signatureText)) !== receipt.signatureSha256) throw new Error('Signature bytes do not match receipt');
  const verified = verifyUpdaterArtifacts({ installerPath: path.join(dir, receipt.installer), signatureText, publicKeyBase64, expectedVersion: version });
  if (verified.keyId !== receipt.updaterKeyId || verified.version !== receipt.signedVersion || Number(verified.timestamp) !== receipt.signedTimestamp) {
    throw new Error('Verified signature metadata does not match receipt');
  }
  const manifestBytes = read('latest.json');
  const manifest = JSON.parse(manifestBytes);
  if (manifest.version !== version || manifest.pub_date !== receipt.pubDate) throw new Error('Manifest version or date mismatch');
  if (!manifest.notes || typeof manifest.notes !== 'string') throw new Error('Manifest notes are missing');
  for (const platform of ['windows-x86_64-nsis', 'windows-x86_64']) {
    const entry = manifest.platforms?.[platform];
    if (!entry || entry.signature !== signatureText) throw new Error(`Manifest signature mismatch for ${platform}`);
    if (entry.url !== `https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/${encodeURIComponent(receipt.installer)}`) throw new Error(`Manifest URL mismatch for ${platform}`);
  }
  const checksumLines = read('SHA256SUMS.txt').toString('utf8').trim().split(/\r?\n/);
  const expected = new Set([receipt.installer, `${receipt.installer}.sig`, 'latest.json', 'release-receipt.json']);
  const checked = new Set();
  for (const line of checksumLines) {
    const match = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
    if (!match || path.basename(match[2]) !== match[2] || checked.has(match[2])) throw new Error('Malformed or duplicate checksum line');
    if (digest(read(match[2])) !== match[1]) throw new Error(`Checksum mismatch: ${match[2]}`);
    checked.add(match[2]);
  }
  if (checked.size !== expected.size || [...expected].some((name) => !checked.has(name))) throw new Error('Checksum manifest is incomplete');
  return { version, installer: receipt.installer, sha256: receipt.sha256, bytes: receipt.bytes, updaterKeyId: receipt.updaterKeyId };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = {};
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i += 2) {
      if (!argv[i]?.startsWith('--') || !argv[i + 1] || Object.hasOwn(args, argv[i].slice(2))) throw new Error('Expected --directory and --version');
      args[argv[i].slice(2)] = argv[i + 1];
    }
    if (Object.keys(args).some((name) => !['directory', 'version'].includes(name))) throw new Error('Unknown option');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = verifyAssembledRelease({ directory: args.directory, version: args.version, publicKeyBase64: embeddedUpdaterPublicKey(root) });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(`Release verification failed: ${error.message}`);
    process.exitCode = 1;
  }
}
