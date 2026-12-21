// Read-only verification of the exact minisign format emitted by Tauri.
// No private key material is needed or accepted by this module.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function strictBase64(label, text) {
  if (typeof text !== 'string' || !text || !/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) {
    throw new Error(`Invalid base64 in ${label}`);
  }
  return Buffer.from(text, 'base64');
}

function linesOf(text, label) {
  const lines = text.replaceAll('\r\n', '\n').trimEnd().split('\n');
  if (lines.length !== 4 || lines.some((line) => !line || line.includes('\r'))) {
    throw new Error(`Malformed ${label}: expected four non-empty lines`);
  }
  return lines;
}

/** Parse the base64-wrapped minisign public key embedded in tauri.conf.json. */
export function parseUpdaterPublicKey(base64Text) {
  const text = strictBase64('updater public key wrapper', String(base64Text || '').trim()).toString('utf8');
  const lines = text.replaceAll('\r\n', '\n').trimEnd().split('\n');
  if (lines.length !== 2 || !lines[0].startsWith('untrusted comment:') || !lines[1]) {
    throw new Error('Malformed updater public key');
  }
  const raw = strictBase64('updater public key', lines[1]);
  if (raw.length !== 42 || raw.subarray(0, 2).toString('ascii') !== 'Ed') {
    throw new Error('Updater public key is not an Ed25519 minisign key');
  }
  const keyId = raw.subarray(2, 10);
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, raw.subarray(10)]),
    format: 'der',
    type: 'spki',
  });
  return { key, keyId, header: lines[0] };
}

/** Parse and verify a detached `.sig` against a file and the embedded key. */
export function verifyMinisignFile({ filePath, signatureText, publicKeyBase64 }) {
  const { key, keyId } = parseUpdaterPublicKey(publicKeyBase64);
  const wrapped = strictBase64('detached signature wrapper', String(signatureText || '').trim());
  const lines = linesOf(wrapped.toString('utf8'), 'detached signature');
  if (!lines[0].startsWith('untrusted comment:') || !lines[2].startsWith('trusted comment: ')) {
    throw new Error('Unexpected minisign comment framing');
  }
  const raw = strictBase64('detached signature', lines[1]);
  if (raw.length !== 74 || raw.subarray(0, 2).toString('ascii') !== 'ED') {
    throw new Error('Expected a pre-hashed Ed25519 minisign signature');
  }
  if (!raw.subarray(2, 10).equals(keyId)) throw new Error('Signature key id does not match embedded updater key');
  const rawSignature = raw.subarray(10);
  if (!verify(null, createHash('blake2b512').update(readFileSync(filePath)).digest(), key, rawSignature)) {
    throw new Error('Installer does not match the embedded updater public key');
  }
  const trustedComment = lines[2].slice('trusted comment: '.length);
  const globalSignature = strictBase64('trusted-comment signature', lines[3]);
  if (globalSignature.length !== 64 || !verify(null, Buffer.concat([rawSignature, Buffer.from(trustedComment)]), key, globalSignature)) {
    throw new Error('Trusted comment signature is invalid');
  }
  const fields = Object.fromEntries(trustedComment.split('\t').map((field) => {
    const split = field.indexOf(':');
    if (split < 1) throw new Error('Malformed trusted comment field');
    return [field.slice(0, split), field.slice(split + 1)];
  }));
  if (!fields.timestamp || !fields.file || !fields.version) throw new Error('Trusted comment lacks timestamp, file or version');
  return { keyId: keyId.toString('hex').toUpperCase(), trustedComment, timestamp: fields.timestamp, file: fields.file, version: fields.version };
}

/** Refuse renamed, wrong-version or foreign-key signatures before assembly. */
export function verifyUpdaterArtifacts({ installerPath, signatureText, publicKeyBase64, expectedVersion }) {
  const result = verifyMinisignFile({ filePath: installerPath, signatureText, publicKeyBase64 });
  if (result.version !== expectedVersion) throw new Error(`Signature is bound to version ${result.version}, expected ${expectedVersion}`);
  const basename = installerPath.replaceAll('\\', '/').split('/').pop();
  if (result.file !== basename) throw new Error(`Signature is bound to ${result.file}, expected ${basename}`);
  if (!/^\d+$/.test(result.timestamp) || Number(result.timestamp) <= 0) throw new Error('Signature timestamp is invalid');
  return result;
}

/** Read the public key directly from the shipped configuration; never from env. */
export function embeddedUpdaterPublicKey(root) {
  const config = JSON.parse(readFileSync(`${root}/src-tauri/tauri.conf.json`, 'utf8'));
  if (!config?.plugins?.updater?.pubkey) throw new Error('tauri.conf.json has no updater public key');
  return config.plugins.updater.pubkey;
}
