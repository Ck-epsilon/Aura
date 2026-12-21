// Build an NSIS installer without giving the updater private key to the
// compiler, bundler or their dependency scripts. Only the final Tauri signer
// process receives the key, in its environment. The signature is checked
// against the updater public key embedded in the application before success.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddedUpdaterPublicKey, verifyUpdaterArtifacts } from './minisign.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(scriptPath), '..');

/** True for Tauri variables that can carry private signing material. */
export function isSigningEnvironmentName(name) {
  const upper = String(name).toUpperCase();
  return upper.startsWith('TAURI_') && (upper.includes('PRIVATE_KEY') || upper.endsWith('KEY_PASSWORD'));
}

/** Environment for the untrusted compile/bundle children: no signing secret. */
export function unsignedBuildEnvironment(source) {
  return Object.fromEntries(Object.entries(source).filter(([name]) => !isSigningEnvironmentName(name)));
}

/** Environment for the signer only: its normal runtime plus the explicit key. */
export function signerEnvironment(source) {
  const key = source.TAURI_SIGNING_PRIVATE_KEY;
  if (typeof key !== 'string' || !key.trim()) {
    throw new Error('TAURI_SIGNING_PRIVATE_KEY is required; an unsigned build cannot be published');
  }
  const env = unsignedBuildEnvironment(source);
  env.TAURI_SIGNING_PRIVATE_KEY = key;
  const password = source.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  if (typeof password === 'string' && password.length > 0) env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = password;
  return env;
}

function runTauri(label, args, env) {
  // Invoke the pinned JS launcher directly instead of through a shell or pnpm,
  // so no extra package-manager hooks run with the signer environment.
  const cli = path.join(projectRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: projectRoot,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status ?? result.signal}`);
}

export function signedBuildPaths(root, version) {
  const bundle = path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
  const installer = path.join(bundle, `Folio_${version}_x64-setup.exe`);
  return { bundle, installer, signature: `${installer}.sig` };
}

async function main() {
  const config = JSON.parse(readFileSync(path.join(projectRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const version = config.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('tauri.conf.json has an invalid version for an updater signature');
  }
  const paths = signedBuildPaths(projectRoot, version);
  const signingEnv = signerEnvironment(process.env);
  // A previous installer/signature must never be mistaken for this run's
  // output. CI starts with a fresh checkout; local rebuilds must choose a
  // fresh output directory instead of silently replacing an existing file.
  for (const existing of [paths.installer, paths.signature]) {
    if (existsSync(existing)) throw new Error(`Refusing to reuse existing build artifact: ${existing}`);
  }

  const unsignedEnv = unsignedBuildEnvironment(process.env);
  const unsignedConfig = path.join('src-tauri', 'tauri.unsigned.conf.json');
  runTauri('Unsigned Tauri compilation', ['build', '--no-bundle', '--config', unsignedConfig, '--', '--locked'], unsignedEnv);
  runTauri('Unsigned NSIS bundling', ['bundle', '--config', unsignedConfig, '--bundles', 'nsis', '--ci'], unsignedEnv);
  if (!existsSync(paths.installer)) throw new Error(`Unsigned bundling did not create ${paths.installer}`);
  if (existsSync(paths.signature)) throw new Error(`Bundling unexpectedly created a signature without the signer: ${paths.signature}`);

  // Everything before this call was built without private key material. The
  // only child to inherit it is the dedicated Tauri signer CLI.
  runTauri('Isolated updater signing', ['signer', 'sign', '--app-version', version, paths.installer], signingEnv);
  if (!existsSync(paths.signature)) throw new Error(`The isolated signer did not create ${paths.signature}`);
  verifyUpdaterArtifacts({
    installerPath: paths.installer,
    signatureText: readFileSync(paths.signature, 'utf8'),
    publicKeyBase64: embeddedUpdaterPublicKey(projectRoot),
    expectedVersion: version,
  });
  process.stdout.write(`Built and verified updater signature for Folio ${version}: ${paths.installer}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptPath)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
