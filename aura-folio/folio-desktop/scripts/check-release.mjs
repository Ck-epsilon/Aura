#!/usr/bin/env node
// Cheap deterministic gates that run before expensive native compilation.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDeclaredVersions } from './prepare-release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function validateReleaseIdentity({ versions, version, publish, refType, refName }) {
  for (const [file, declared] of Object.entries(versions)) {
    if (declared !== version) throw new Error(`Version mismatch: ${file} declares ${declared}, expected ${version}`);
  }
  const tag = `folio-desktop-v${version}`;
  if (refType === 'tag' && refName !== tag) throw new Error(`Tag ${refName} does not match declared version ${version}`);
  if (publish === true && (refType !== 'tag' || refName !== tag)) {
    throw new Error(`Publication requires the exact immutable tag ${tag}; got ${refType}:${refName}`);
  }
  return tag;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const versions = readDeclaredVersions(root);
    const version = versions['tauri.conf.json'];
    validateReleaseIdentity({
      versions,
      version,
      publish: process.env.FOLIO_PUBLISH === 'true',
      refType: process.env.GITHUB_REF_TYPE || '',
      refName: process.env.GITHUB_REF_NAME || '',
    });
    console.log(`Release identity checked: ${version}`);
  } catch (error) {
    console.error(`Release identity check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
