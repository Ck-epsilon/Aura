#!/usr/bin/env node
// Assemble the exact assets consumed by the embedded Tauri updater.
// No network or credentials are needed here. Publishing is a separate step.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (!key.startsWith('--') || !process.argv[i + 1]) throw new Error(`Invalid argument: ${key}`);
  args[key.slice(2)] = process.argv[++i];
}
const version = args.version || JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Invalid version: ${version}`);
const notes = readFileSync(path.resolve(args['notes-file'] || path.join(root, `RELEASE-${version}.md`)), 'utf8').trim();
if (!notes) throw new Error('Release notes must not be empty');
const bundle = path.resolve(args.bundle || path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis'));
const installerName = readdirSync(bundle).find((name) => name.endsWith(`_${version}_x64-setup.exe`));
if (!installerName) throw new Error(`No NSIS installer for ${version} in ${bundle}`);
const installer = path.join(bundle, installerName);
const signaturePath = `${installer}.sig`;
if (!existsSync(signaturePath)) throw new Error(`Missing updater signature: ${signaturePath}`);
const signature = readFileSync(signaturePath, 'utf8').trim();
if (!Buffer.from(signature, 'base64').toString('utf8').startsWith('untrusted comment:')) throw new Error('Unexpected signature format');
const publishUrl = `https://github.com/Ck-epsilon/Aura/releases/download/folio-desktop-feed/${encodeURIComponent(installerName)}`;
const out = path.resolve(args.out || path.join(root, 'release-assets'));
mkdirSync(out, { recursive: true });
copyFileSync(installer, path.join(out, installerName));
copyFileSync(signaturePath, path.join(out, `${installerName}.sig`));
const manifest = {
  version,
  notes,
  pub_date: args['pub-date'] || new Date().toISOString(),
  platforms: {
    'windows-x86_64-nsis': { signature, url: publishUrl },
    'windows-x86_64': { signature, url: publishUrl },
  },
};
writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
const sums = [installerName, `${installerName}.sig`].map((name) => {
  const digest = createHash('sha256').update(readFileSync(path.join(out, name))).digest('hex');
  return `${digest}  ${name}`;
});
writeFileSync(path.join(out, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
for (const name of [...Object.keys(manifest.platforms), 'installer bytes', 'signature bytes']) {
  if (name.includes(' ')) continue;
  const entry = manifest.platforms[name];
  if (!entry?.url || !entry?.signature) throw new Error(`Incomplete manifest target: ${name}`);
}
if (statSync(installer).size < 500_000) throw new Error('Installer is unexpectedly small');
console.log(JSON.stringify({ version, installer: installerName, bytes: statSync(installer).size, out, pub_date: manifest.pub_date }, null, 2));
