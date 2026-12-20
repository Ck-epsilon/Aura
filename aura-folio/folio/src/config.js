import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const VERIFIED_DSH_VERSION = '0.3.0-rc.4';
export const SCHEMA_VERSION = 1;
export const V0_PERMISSION_MODE = 'danger-full-access';

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function requireDirectory(value, label, code = 'INVALID_CONFIG') {
  if (typeof value !== 'string' || !value) fail(code, `${label} is required`);
  const resolved = path.resolve(value);
  let info;
  try {
    info = statSync(resolved);
  } catch {
    fail(code, `${label} does not exist: ${resolved}`);
  }
  if (!info.isDirectory()) fail(code, `${label} must be a directory: ${resolved}`);
  return resolved;
}

export function validateDshInstall(value) {
  const dir = requireDirectory(value, 'DSH install directory', 'DSH_INSTALL_UNAVAILABLE');
  const manifestFile = path.join(dir, 'package.json');
  const binFile = path.join(dir, 'lib', 'bin.js');
  if (!existsSync(manifestFile) || !existsSync(binFile)) {
    fail('DSH_INSTALL_UNAVAILABLE', `not an installed @deepseek-ai/dsh package: ${dir}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  } catch {
    fail('DSH_INSTALL_UNAVAILABLE', `cannot read DSH manifest: ${manifestFile}`);
  }
  if (manifest.name !== '@deepseek-ai/dsh') fail('DSH_INSTALL_UNAVAILABLE', `unexpected package: ${manifest.name}`);
  if (manifest.version !== VERIFIED_DSH_VERSION) {
    fail(
      'DSH_VERSION_UNVERIFIED',
      `Folio SDK V0 is verified against DSH ${VERIFIED_DSH_VERSION}, found ${manifest.version}; review the official SDK contract before using it`,
    );
  }
  return { dir, version: manifest.version, binFile };
}

export function resolveHome(home) {
  if (!home) fail('INVALID_ARGUMENT', '--home is required');
  return path.resolve(home);
}

export function configFile(home) {
  return path.join(resolveHome(home), 'config.json');
}

export function runtimeHome(home) {
  return path.join(resolveHome(home), 'runtime', 'dsh-home');
}

export function databaseFile(home) {
  return path.join(resolveHome(home), 'folio.sqlite3');
}

export function initFolio({ home, workspace, dshInstall, profile = 'sdk', patches = [], provider, model, maxTokens = null, reasoningEffort = null }) {
  if (profile !== 'sdk') fail('DSH_PROFILE_UNSUPPORTED', 'Folio V0 uses the official sdk profile; other profiles are not verified');
  if (!provider || !model) fail('INVALID_ARGUMENT', '--provider and --model are both required');
  const target = configFile(home);
  if (existsSync(target)) fail('CONFIG_EXISTS', `Folio is already initialized here: ${target}; use a new home or inspect it instead of overwriting`);
  const install = validateDshInstall(dshInstall);
  const absoluteWorkspace = requireDirectory(workspace, 'workspace', 'WORKSPACE_UNAVAILABLE');
  const absolutePatches = patches.map((file) => {
    const resolved = path.resolve(file);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) fail('PATCH_UNAVAILABLE', `SDK patch file does not exist: ${resolved}`);
    return resolved;
  });
  if (maxTokens !== null && (!Number.isSafeInteger(maxTokens) || maxTokens <= 0)) fail('INVALID_ARGUMENT', 'maxTokens must be a positive integer');
  if (reasoningEffort !== null && (typeof reasoningEffort !== 'string' || !reasoningEffort)) fail('INVALID_ARGUMENT', 'reasoningEffort must be a non-empty string');
  const config = {
    schemaVersion: SCHEMA_VERSION,
    workspace: absoluteWorkspace,
    dshInstall: install.dir,
    dshVersion: install.version,
    profile,
    patches: absolutePatches,
    provider,
    model,
    maxTokens,
    reasoningEffort,
    permissionMode: V0_PERMISSION_MODE,
  };
  mkdirSync(resolveHome(home), { recursive: true });
  writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  mkdirSync(runtimeHome(home), { recursive: true });
  return { home: resolveHome(home), config };
}

export function loadConfig(home) {
  const target = configFile(home);
  if (!existsSync(target)) fail('NOT_INITIALIZED', `no Folio config at ${target}; run folio init first`);
  let config;
  try {
    config = JSON.parse(readFileSync(target, 'utf8'));
  } catch {
    fail('INVALID_CONFIG', `cannot parse ${target}`);
  }
  if (config.schemaVersion !== SCHEMA_VERSION) fail('INVALID_CONFIG', `unsupported Folio config schema: ${config.schemaVersion}`);
  if (config.profile !== 'sdk') fail('DSH_PROFILE_UNSUPPORTED', 'Folio V0 uses the official sdk profile only');
  if (config.permissionMode !== V0_PERMISSION_MODE) fail('INVALID_CONFIG', 'Folio V0 configuration must carry the official full-environment preset, danger-full-access');
  if (!config.provider || !config.model) fail('INVALID_CONFIG', 'provider and model are required');
  if (!Array.isArray(config.patches)) fail('INVALID_CONFIG', 'patches must be an array');
  for (const file of config.patches) {
    if (typeof file !== 'string' || !existsSync(file)) fail('PATCH_UNAVAILABLE', `configured SDK patch is missing: ${String(file)}`);
  }
  const install = validateDshInstall(config.dshInstall);
  const workspace = requireDirectory(config.workspace, 'configured workspace', 'WORKSPACE_UNAVAILABLE');
  return { ...config, dshInstall: install.dir, workspace };
}
