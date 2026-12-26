// Verify that the three AuraFolio preset overrides stay faithful to the
// installed DSH release and differ only in the documented instruction candidates
// and spawn-only subagent preset selection.
// Run with DSH_INSTALL_DIR pointing at the @deepseek-ai/dsh installation.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const testedDshVersion = '0.3.0-rc.4';
const root = path.resolve(__dirname, '..');
const bundleDir = path.join(root, 'packages', 'bundle');
const install = process.env.DSH_INSTALL_DIR;
assert.ok(install, 'Set DSH_INSTALL_DIR to the @deepseek-ai/dsh installation');
const installed = JSON.parse(fs.readFileSync(path.join(install, 'package.json'), 'utf8'));
assert.equal(installed.version, testedDshVersion, 'Review and refresh the vendored preset overrides before testing another DSH version');
const officialDir = path.resolve(install, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets');
const expectedPatches = [
  './cordis.patch.yml',
  './presets/standard.patch.yml',
  './presets/ptc.patch.yml',
  './presets/cordis.patch.yml',
  './presets/deep-roles.patch.yml',
];
const pkg = JSON.parse(fs.readFileSync(path.join(bundleDir, 'package.json'), 'utf8'));
assert.deepEqual(pkg.dsh.bundle.patch, expectedPatches);
assert.ok(pkg.files.includes('presets/*.patch.yml'), 'preset overrides must be present in the published bundle');

const candidates = ['HANDOFF.md', 'AGENTS.md', 'CLAUDE.md'];
const roleSelection = [
  '              allowedAgentPresets:',
  '                - deep-research',
  '                - deep-planning',
  '                - deep-execution',
  '                - deep-independent-review',
];
const lines = (file) => {
  const all = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
  while (all.length && (all[0] === '' || all[0].startsWith('#'))) all.shift();
  while (all.length && all.at(-1) === '') all.pop();
  return all;
};

for (const preset of ['standard', 'ptc', 'cordis']) {
  const ourFile = path.join(bundleDir, 'presets', `${preset}.patch.yml`);
  const officialFile = path.join(officialDir, `${preset}.patch.yml`);
  const ours = lines(ourFile);
  const official = lines(officialFile);
  assert.equal(official[0], '- insert:', `${preset}: unexpected official wrapper`);
  const base = official.slice(1).map((line, index) => {
    if (line === '') return line;
    assert.ok(line.startsWith('    '), `${preset}: official line ${index + 2} is not indented under insert`);
    return line.slice(4);
  });
  assert.equal(ours[0], `- id: preset-${preset}`, `${preset}: must be a top-level override, not an insert`);
  const marker = '          instructionFileCandidates:';
  const positions = ours.flatMap((line, index) => (line === marker ? [index] : []));
  assert.equal(positions.length, 1, `${preset}: expected exactly one candidate block`);
  const at = positions[0];
  assert.deepEqual(ours.slice(at + 1, at + 4), candidates.map((name) => `            - ${name}`), `${preset}: candidate list changed`);
  const normalized = ours.toSpliced(at, 4);
  const selectionAt = normalized.indexOf('              modelDiscovery: true');
  assert.notEqual(selectionAt, -1, `${preset}: spawn subagent config is missing`);
  assert.deepEqual(normalized.slice(selectionAt + 1, selectionAt + 1 + roleSelection.length), roleSelection,
    `${preset}: spawn subagent must expose the four roles without changing the omitted-preset default`);
  const baseline = normalized.toSpliced(selectionAt + 1, roleSelection.length);
  if (JSON.stringify(baseline) !== JSON.stringify(base)) {
    const j = baseline.findIndex((line, index) => line !== base[index]);
    assert.fail(`${preset}: differs from official DSH ${testedDshVersion} beyond instruction candidates and spawn role selection at normalized line ${j + 1}:\n  ours:     ${JSON.stringify(baseline[j])}\n  official: ${JSON.stringify(base[j])}`);
  }
  console.log(`PASS ${preset}: one active override, official ${testedDshVersion} rows preserved, only candidates and spawn role selection added`);
}

console.log(`PASS bundle: ${expectedPatches.length} ordered patches and packaged preset files`);
