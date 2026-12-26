import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { embeddedUpdaterPublicKey, verifyUpdaterArtifacts } from '../scripts/minisign.mjs';
import { validateReleaseIdentity } from '../scripts/check-release.mjs';
import { isSigningEnvironmentName, signedBuildPaths, signerEnvironment, unsignedBuildEnvironment } from '../scripts/build-signed-release.mjs';
import { assembleRelease, readDeclaredVersions, resolvePubDate } from '../scripts/prepare-release.mjs';
import { verifyAssembledRelease } from '../scripts/verify-release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = () => mkdtempSync(path.join(process.env.TMP || process.env.TEMP || os.tmpdir(), 'folio-release-test-'));

function publicKeyText(rawKey, keyId) {
  return Buffer.from([
    'untrusted comment: minisign public key',
    Buffer.concat([Buffer.from('Ed'), keyId, rawKey]).toString('base64'),
    '',
  ].join('\n')).toString('base64');
}

function signedFixture(version = '0.9.0', file = `Folio_${version}_x64-setup.exe`) {
  const pair = generateKeyPairSync('ed25519');
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const rawKey = spki.subarray(spki.length - 32);
  const keyId = Buffer.from('0102030405060708', 'hex');
  const bytes = Buffer.alloc(500_001, 0x5a);
  const digest = createHash('blake2b512').update(bytes).digest();
  const sig = sign(null, digest, pair.privateKey);
  const comment = `timestamp:1797766587\tfile:${file}\tversion:${version}`;
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), pair.privateKey);
  const wrapped = [
    'untrusted comment: signature from tauri secret key',
    Buffer.concat([Buffer.from('ED'), keyId, sig]).toString('base64'),
    `trusted comment: ${comment}`,
    global.toString('base64'),
    '',
  ].join('\n');
  return { version, file, bytes, privateKey: pair.privateKey, rawKey, keyId, publicKeyBase64: publicKeyText(rawKey, keyId), signatureText: Buffer.from(wrapped).toString('base64') };
}

function signWith(fixture, { version = fixture.version, file = fixture.file, timestamp = '1797766587' } = {}) {
  const digest = createHash('blake2b512').update(fixture.bytes).digest();
  const sig = sign(null, digest, fixture.privateKey);
  const comment = `timestamp:${timestamp}\tfile:${file}\tversion:${version}`;
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), fixture.privateKey);
  const wrapped = [
    'untrusted comment: signature from tauri secret key',
    Buffer.concat([Buffer.from('ED'), fixture.keyId, sig]).toString('base64'),
    `trusted comment: ${comment}`,
    global.toString('base64'),
    '',
  ].join('\n');
  return Buffer.from(wrapped).toString('base64');
}

function fixtureProject(fixture) {
  const temp = tempRoot();
  const projectRoot = path.join(temp, 'aura-folio', 'folio-desktop');
  fsMkdir(path.join(projectRoot, 'src-tauri'));
  writeFileSync(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fixture', version: fixture.version }));
  writeFileSync(path.join(projectRoot, 'src-tauri', 'Cargo.toml'), `[package]\nname = "fixture"\nversion = "${fixture.version}"\n`);
  writeFileSync(path.join(projectRoot, 'src-tauri', 'Cargo.lock'), '# fixture\n');
  writeFileSync(path.join(projectRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  writeFileSync(path.join(projectRoot, 'src-tauri', 'tauri.release.conf.json'), '{"bundle":{"createUpdaterArtifacts":true}}\n');
  writeFileSync(path.join(projectRoot, 'src-tauri', 'tauri.conf.json'), JSON.stringify({ version: fixture.version, plugins: { updater: { pubkey: fixture.publicKeyBase64 } } }));
  writeFileSync(path.join(projectRoot, `RELEASE-${fixture.version}.md`), '# Fixture notes\n\nSigned fixture only; not a release.\n');
  fsMkdir(path.join(projectRoot, 'src'));
  writeFileSync(path.join(projectRoot, 'src', 'launcher.js'), `export const INITIAL_STATUS = { shellVersion: '${fixture.version}' };\n`);
for (const name of ['bundle', 'cardea', 'core', 'dafeiyu', 'handoff', 'loop', 'rail', 'settings', 'terminologize', 'theme', 'tools']) {
    fsMkdir(path.join(temp, 'aura-folio', 'packages', name));
    writeFileSync(path.join(temp, 'aura-folio', 'packages', name, 'package.json'), `{"name":"@aurafolio/${name}"}\n`);
  }
  writeFileSync(path.join(temp, 'aura-folio', 'packages', 'core', 'client.js'), `const VERSION = '${fixture.version}';\n`);
  for (const name of ['caddy', 'cloudflared']) {
    fsMkdir(path.join(temp, 'aura-folio', 'launcher', 'assets', name, 'win32-x64'));
    writeFileSync(path.join(temp, 'aura-folio', 'launcher', 'assets', name, 'win32-x64', `${name}.exe`), 'fixture');
  }
  const bundle = path.join(temp, 'bundle');
  fsMkdir(bundle);
  writeFileSync(path.join(bundle, fixture.file), fixture.bytes);
  writeFileSync(path.join(bundle, `${fixture.file}.sig`), fixture.signatureText);
  return { temp, projectRoot, bundle };
}

function fsMkdir(dir) {
  mkdirSync(dir, { recursive: true });
}

test('production public key from the shipped configuration decodes as Ed25519', () => {
  const parsed = embeddedUpdaterPublicKey(root);
  assert.ok(parsed.length > 60);
  const versions = readDeclaredVersions(root);
  assert.equal(new Set(Object.values(versions)).size, 1, 'package, Cargo and Tauri versions must agree');
  assert.equal(validateReleaseIdentity({ versions, version: versions['tauri.conf.json'], publish: true, refType: 'tag', refName: `folio-desktop-v${versions['tauri.conf.json']}` }), `folio-desktop-v${versions['tauri.conf.json']}`);
  assert.throws(() => validateReleaseIdentity({ versions, version: versions['tauri.conf.json'], publish: true, refType: 'branch', refName: 'main' }), /exact immutable tag/);
  assert.throws(() => validateReleaseIdentity({ versions, version: versions['tauri.conf.json'], publish: false, refType: 'tag', refName: 'folio-desktop-v9.9.9' }), /does not match declared version/);
});

test('compiler and bundler never inherit updater signing material', () => {
  const source = {
    PATH: 'fixture-path',
    TAURI_SIGNING_PRIVATE_KEY: 'fixture-private-key-material',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture-password',
    TAURI_SIGNING_PRIVATE_KEY_PATH: 'fixture-key-path',
    TAURI_KEY_PASSWORD: 'legacy-password',
    UNRELATED: 'preserved',
  };
  const unsigned = unsignedBuildEnvironment(source);
  assert.deepEqual(Object.keys(unsigned).sort(), ['PATH', 'UNRELATED']);
  assert.equal(Object.values(unsigned).some((value) => value.includes('fixture') && value !== 'fixture-path'), false);
  assert.equal(isSigningEnvironmentName('tauri_signing_private_key'), true);
  assert.equal(isSigningEnvironmentName('TAURI_SIGNING_PRIVATE_KEY_PASSWORD'), true);
  assert.equal(isSigningEnvironmentName('PATH'), false);
  const signer = signerEnvironment(source);
  assert.equal(signer.TAURI_SIGNING_PRIVATE_KEY, 'fixture-private-key-material');
  assert.equal(signer.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, 'fixture-password');
  assert.equal(signer.TAURI_SIGNING_PRIVATE_KEY_PATH, undefined);
  assert.equal(signer.UNRELATED, 'preserved');
  assert.throws(() => signerEnvironment({}), /TAURI_SIGNING_PRIVATE_KEY is required/);
  assert.deepEqual(signedBuildPaths('fixture-root', '1.2.3-rc.1'), {
    bundle: path.join('fixture-root', 'src-tauri', 'target', 'release', 'bundle', 'nsis'),
    installer: path.join('fixture-root', 'src-tauri', 'target', 'release', 'bundle', 'nsis', 'Folio_1.2.3-rc.1_x64-setup.exe'),
    signature: path.join('fixture-root', 'src-tauri', 'target', 'release', 'bundle', 'nsis', 'Folio_1.2.3-rc.1_x64-setup.exe.sig'),
  });
});

test('release workflow pins every action and delegates to the isolated signing build', () => {
  const workflow = readFileSync(path.resolve(root, '..', '..', '.github', 'workflows', 'folio-desktop-feed.yml'), 'utf8');
  const refs = [...workflow.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((match) => match[1]);
  assert.ok(refs.length >= 9);
  for (const ref of refs) assert.match(ref, /^[^\s@]+@[0-9a-f]{40}$/, ref);
  assert.match(workflow, /pnpm desktop:build/);
  assert.match(workflow, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.FOLIO_DESKTOP_SIGNING_PRIVATE_KEY \}\}/);
  assert.doesNotMatch(workflow, /secrets\.TAURI_SIGNING_PRIVATE_KEY/);
  assert.equal(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts['desktop:build'], 'node scripts/build-signed-release.mjs');
  assert.equal(JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.unsigned.conf.json'), 'utf8')).bundle.createUpdaterArtifacts, false);
});

test('minisign verifier accepts an authentic synthetic payload and rejects byte tampering', () => {
  const fixture = signedFixture();
  const temp = tempRoot();
  try {
    const installer = path.join(temp, fixture.file);
    writeFileSync(installer, fixture.bytes);
    const result = verifyUpdaterArtifacts({ installerPath: installer, signatureText: fixture.signatureText, publicKeyBase64: fixture.publicKeyBase64, expectedVersion: fixture.version });
    assert.equal(result.version, fixture.version);
    assert.equal(result.file, fixture.file);
    assert.equal(result.keyId, '0102030405060708');
    const damaged = Buffer.from(fixture.bytes);
    damaged[123] ^= 1;
    writeFileSync(installer, damaged);
    assert.throws(() => verifyUpdaterArtifacts({ installerPath: installer, signatureText: fixture.signatureText, publicKeyBase64: fixture.publicKeyBase64, expectedVersion: fixture.version }), /does not match/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('trusted comment version, installed filename and key identity cannot be swapped', () => {
  const fixture = signedFixture();
  const other = signedFixture();
  const temp = tempRoot();
  try {
    const installer = path.join(temp, fixture.file);
    writeFileSync(installer, fixture.bytes);
    assert.throws(() => verifyUpdaterArtifacts({ installerPath: installer, signatureText: signWith(fixture, { version: '9.9.9' }), publicKeyBase64: fixture.publicKeyBase64, expectedVersion: fixture.version }), /bound to version 9.9.9/);
    assert.throws(() => verifyUpdaterArtifacts({ installerPath: installer, signatureText: signWith(fixture, { file: 'Another.exe' }), publicKeyBase64: fixture.publicKeyBase64, expectedVersion: fixture.version }), /bound to Another.exe/);
    assert.throws(() => verifyUpdaterArtifacts({ installerPath: installer, signatureText: fixture.signatureText, publicKeyBase64: other.publicKeyBase64, expectedVersion: fixture.version }), /key id|does not match/);
    const lines = Buffer.from(fixture.signatureText, 'base64').toString('utf8').split('\n');
    lines[2] = lines[2].replace('version:0.9.0', 'version:9.9.9');
    assert.throws(() => verifyUpdaterArtifacts({ installerPath: installer, signatureText: Buffer.from(lines.join('\n')).toString('base64'), publicKeyBase64: fixture.publicKeyBase64, expectedVersion: fixture.version }), /Trusted comment signature is invalid/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('assembly is deterministic, validates copies, and emits self-consistent hashes', () => {
  const fixture = signedFixture();
  const { temp, projectRoot, bundle } = fixtureProject(fixture);
  try {
    const outA = path.join(temp, 'assets-a');
    const outB = path.join(temp, 'assets-b');
    const options = { root: projectRoot, bundle, pubDate: '2026-12-20T00:00:00.000Z' };
    const result = assembleRelease({ ...options, out: outA });
    const repeat = assembleRelease({ ...options, out: outB });
    assert.equal(result.sha256, repeat.sha256);
    const expectedFiles = ['SHA256SUMS.txt', 'latest.json', 'release-receipt.json', fixture.file, `${fixture.file}.sig`].sort();
    assert.deepEqual(readdirSync(outA).sort(), expectedFiles);
    for (const name of expectedFiles) assert.deepEqual(readFileSync(path.join(outA, name)), readFileSync(path.join(outB, name)), name);
    const manifest = JSON.parse(readFileSync(path.join(outA, 'latest.json'), 'utf8'));
    assert.equal(manifest.pub_date, '2026-12-20T00:00:00.000Z');
    assert.equal(manifest.platforms['windows-x86_64-nsis'].signature, fixture.signatureText);
    assert.equal(manifest.platforms['windows-x86_64'].url, manifest.platforms['windows-x86_64-nsis'].url);
    assert.equal(manifest.platforms['windows-x86_64'].url.endsWith(fixture.file), true);
    const sums = readFileSync(path.join(outA, 'SHA256SUMS.txt'), 'utf8').trim().split('\n');
    assert.equal(sums.length, 4);
    for (const line of sums) {
      const match = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
      assert.ok(match, line);
      assert.equal(createHash('sha256').update(readFileSync(path.join(outA, match[2]))).digest('hex'), match[1]);
    }
    const receipt = JSON.parse(readFileSync(path.join(outA, 'release-receipt.json'), 'utf8'));
    assert.equal(receipt.updaterKeyId, fixture.keyId.toString('hex').toUpperCase());
    assert.equal(receipt.signedVersion, fixture.version);
    assert.equal(Object.keys(receipt).some((name) => /private|secret/i.test(name)), false);
    assert.deepEqual(verifyAssembledRelease({ directory: outA, version: fixture.version, publicKeyBase64: fixture.publicKeyBase64 }), { version: fixture.version, installer: fixture.file, sha256: result.sha256, bytes: fixture.bytes.length, updaterKeyId: fixture.keyId.toString('hex').toUpperCase() });
    const copiedInstaller = path.join(outA, fixture.file);
    const original = readFileSync(copiedInstaller);
    original[99] ^= 1;
    writeFileSync(copiedInstaller, original);
    assert.throws(() => verifyAssembledRelease({ directory: outA, version: fixture.version, publicKeyBase64: fixture.publicKeyBase64 }), /do not match receipt/);
    assert.deepEqual(readDeclaredVersions(projectRoot), {
      'package.json': fixture.version,
      'Cargo.toml': fixture.version,
      'tauri.conf.json': fixture.version,
      'packages/core/client.js': fixture.version,
      'src/launcher.js': fixture.version,
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('assembly refuses a UI version mirror that disagrees with the desktop version', () => {
  const fixture = signedFixture();
  const { temp, projectRoot, bundle } = fixtureProject(fixture);
  try {
    writeFileSync(path.join(projectRoot, 'src', 'launcher.js'), "export const INITIAL_STATUS = { shellVersion: '0.3.0' };\n");
    assert.throws(
      () => assembleRelease({ root: projectRoot, bundle, out: path.join(temp, 'assets'), pubDate: '2026-12-20T00:00:00.000Z' }),
      /src\/launcher\.js declares 0\.3\.0, expected 0\.9\.0/,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('assembly refuses mismatched declared versions, tampering, and non-empty outputs without clobbering', () => {
  const fixture = signedFixture();
  const { temp, projectRoot, bundle } = fixtureProject(fixture);
  try {
    const out = path.join(temp, 'assets');
    const options = { root: projectRoot, bundle, out, pubDate: '2026-12-20T00:00:00.000Z' };
    assert.throws(() => assembleRelease({ ...options, version: '0.9.1' }), /Version mismatch/);
    const tauri = path.join(projectRoot, 'src-tauri', 'tauri.conf.json');
    writeFileSync(tauri, JSON.stringify({ version: fixture.version, plugins: { updater: { pubkey: signedFixture().publicKeyBase64 } } }));
    assert.throws(() => assembleRelease(options), /key id|does not match/);
    const fixture2 = signedFixture();
    const second = fixtureProject(fixture2);
    try {
      const existing = path.join(second.temp, 'assets');
      fsMkdir(existing);
      writeFileSync(path.join(existing, 'sentinel.txt'), 'do not delete');
      assert.throws(() => assembleRelease({ root: second.projectRoot, bundle: second.bundle, out: existing, pubDate: '2026-12-20T00:00:00.000Z' }), /must be a new or empty directory/);
      assert.equal(readFileSync(path.join(existing, 'sentinel.txt'), 'utf8'), 'do not delete');
      assert.deepEqual(readdirSync(existing), ['sentinel.txt']);
    } finally {
      rmSync(second.temp, { recursive: true, force: true });
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('pub_date derives from commit or SOURCE_DATE_EPOCH rather than wall-clock time', () => {
  assert.equal(resolvePubDate({ pubDate: '2026-12-20T01:02:03+00:00' }), '2026-12-20T01:02:03.000Z');
  assert.equal(resolvePubDate({ root, env: { SOURCE_DATE_EPOCH: '1797766587' } }), new Date(1797766587 * 1000).toISOString());
  assert.equal(resolvePubDate({ root, env: {}, git: () => '2026-12-19T01:02:03+00:00\n' }), '2026-12-19T01:02:03.000Z');
  assert.throws(() => resolvePubDate({ root, env: { SOURCE_DATE_EPOCH: 'not-an-epoch' } }), /integer seconds/);
});

test('if local frozen 0.3.1 production assets exist, their public signature and metadata verify', { skip: !existsSync(path.join(root, '..', '..', '.aurafolio', 'folio-deepen-0.3.1', 'release-assets')) }, () => {
  const directory = path.resolve(root, '..', '..', '.aurafolio', 'folio-deepen-0.3.1', 'release-assets');
  const installerName = readdirSync(directory).find((name) => name.endsWith('.exe'));
  assert.ok(installerName);
  const result = verifyUpdaterArtifacts({
    installerPath: path.join(directory, installerName),
    signatureText: readFileSync(path.join(directory, `${installerName}.sig`), 'utf8'),
    publicKeyBase64: embeddedUpdaterPublicKey(root),
    expectedVersion: '0.3.1',
  });
  assert.equal(result.file, installerName);
  assert.equal(result.version, '0.3.1');
});
