// Check the default-loaded role presets and their exact native tool allowlists.
// Runtime loading is checked separately against the installed DSH rc.4 host.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const bundleDir = path.join(root, 'packages', 'bundle');
const install = process.env.DSH_INSTALL_DIR;
assert.ok(install, 'Set DSH_INSTALL_DIR to the @deepseek-ai/dsh installation');
const yaml = require(path.join(install, 'node_modules', 'js-yaml'));
const schema = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (value) => value,
  }),
]);

const expected = {
  'deep-research': {
    name: '深度检索',
    order: 6,
    allow: ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'send_message', 'list_agents'],
  },
  'deep-planning': {
    name: '深度规划',
    order: 7,
    allow: ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'send_message', 'list_agents'],
  },
  'deep-execution': {
    name: '深度执行',
    order: 8,
    allow: [
      'read', 'read_image', 'write', 'edit', 'apply_patch', 'glob', 'grep',
      'bash', 'pwsh', 'job_output', 'job_list', 'job_kill', 'web_search', 'web_fetch', 'skill',
      'send_message', 'list_agents',
    ],
  },
  'deep-independent-review': {
    name: '深度独立审查',
    order: 9,
    allow: ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'send_message', 'list_agents'],
  },
};

const pkg = JSON.parse(fs.readFileSync(path.join(bundleDir, 'package.json'), 'utf8'));
assert.equal(pkg.dsh.bundle.patch.at(-1), './presets/deep-roles.patch.yml',
  'the role presets must load by default in the bundle patch');
assert.ok(pkg.files.includes('presets/*.patch.yml'), 'role presets must be packaged');

const patch = yaml.load(fs.readFileSync(path.join(bundleDir, 'presets', 'deep-roles.patch.yml'), 'utf8'), { schema });
assert.equal(patch.length, 1, 'role declarations should be one insert layer');
assert.deepEqual(Object.keys(patch[0]), ['insert'], 'new role presets must be inserted, not override official ids');
const rows = patch[0].insert;
const ids = rows.map((row) => row.config?.id);
assert.deepEqual(ids, Object.keys(expected), 'four default-loadable role ids and their order');
assert.deepEqual(rows.map((row) => row.id), ids.map((id) => `preset-${id}`));

const flatten = (plugins) => plugins.flatMap((plugin) => [
  plugin,
  ...Array.isArray(plugin.config) ? flatten(plugin.config) : [],
]);
const byName = (plugins, name) => flatten(plugins).filter((plugin) => plugin.name === name);
for (const id of ids) {
  const row = rows.find((candidate) => candidate.config?.id === id);
  const config = row.config;
  const want = expected[id];
  assert.equal(row.name, '@deepseek-ai/dsh-agent-preset');
  assert.equal(config.name, want.name);
  assert.equal(typeof config.description, 'string');
  assert.ok(config.description.length > 10, `${id}: description explains the role`);
  assert.equal(config.order, want.order);

  const plugins = config.plugins;
  const pluginIds = plugins.map((plugin) => plugin.id);
  assert.equal(new Set(pluginIds).size, pluginIds.length, `${id}: plugin ids must be unique`);

  const persona = byName(plugins, '@deepseek-ai/dsh-persona');
  assert.equal(persona.length, 1, `${id}: one role persona`);
  assert.ok(persona[0].config.prefix.includes('{{model}}'), `${id}: persona keeps the model prefix`);
  assert.notEqual(persona[0].config.complete, true, `${id}: must retain tool guidance and runtime context`);

  const instructions = byName(plugins, '@deepseek-ai/dsh-agent-instructions');
  assert.equal(instructions.length, 1, `${id}: project rules remain available`);
  assert.deepEqual(instructions[0].config.instructionFileCandidates, ['HANDOFF.md', 'AGENTS.md', 'CLAUDE.md']);
  assert.equal(instructions[0].config.maxBytes, 65536);
  assert.equal(byName(plugins, '@deepseek-ai/dsh-time-context').length, 1);
  assert.equal(byName(plugins, '@deepseek-ai/dsh-skill-filesystem').length, 1);
  assert.equal(byName(plugins, '@deepseek-ai/dsh-tool-skill').length, 1);
  assert.equal(byName(plugins, '@deepseek-ai/dsh-compaction-basic').length, 1);
  assert.equal(byName(plugins, '@deepseek-ai/dsh-tool-web').length, 1);
  assert.deepEqual(plugins.find((plugin) => plugin.name === '@deepseek-ai/dsh-tool-web').config,
    { fetch: true, searchTimeoutMs: 60000 });

  const registries = byName(plugins, '@deepseek-ai/dsh-tool-registry-native');
  assert.equal(registries.length, 1, `${id}: one role-scoped native registry`);
  assert.deepEqual([...registries[0].config.allow].sort(), [...want.allow].sort(), `${id}: exact allowlist`);
  assert.ok(plugins.indexOf(registries[0]) < plugins.findIndex((plugin) => plugin.name.startsWith('@deepseek-ai/dsh-tool-fs')),
    `${id}: select the registry before registering role tools`);
  assert.ok(!flatten(plugins).some((plugin) => /dsh-tool-(subagent|workflow|schedule|ask-user|goal|present|cordis)$/.test(plugin.name)),
    `${id}: roles do not inherit orchestration or UI-only tools`);
  const control = byName(plugins, '@deepseek-ai/dsh-tool-subagent-control');
  assert.equal(control.length, 1, `${id}: DSH injects messaging guidance into every child`);
  assert.deepEqual(control[0].config, { interrupt: false });
  assert.ok(plugins.indexOf(registries[0]) < plugins.indexOf(control[0]),
    `${id}: control tools must be filtered through the role registry`);

  const fsTool = plugins.find((plugin) => plugin.name === '@deepseek-ai/dsh-tool-fs');
  const searchTool = plugins.find((plugin) => plugin.name === '@deepseek-ai/dsh-tool-fs-search');
  assert.equal(fsTool.config.read, true);
  assert.equal(fsTool.config.readImage, true);
  assert.equal(searchTool.config.sampleOverCapGlobResults, false);

  if (id === 'deep-execution') {
    assert.equal(fsTool.config.write, true);
    assert.equal(fsTool.config.edit, true);
    assert.equal(fsTool.config.applyPatch, true);
    assert.equal(byName(plugins, '@deepseek-ai/dsh-tool-jobs').length, 1);
    const bash = byName(plugins, '@deepseek-ai/dsh-tool-bash');
    const pwsh = byName(plugins, '@deepseek-ai/dsh-tool-pwsh');
    assert.equal(bash.length, 1);
    assert.equal(pwsh.length, 1);
    assert.equal(bash[0].disabled, "process.platform === 'win32'");
    assert.equal(pwsh[0].disabled, "process.platform !== 'win32'");
  } else {
    assert.equal(fsTool.config.write, false);
    assert.equal(fsTool.config.edit, false);
    assert.equal(fsTool.config.applyPatch, false);
    assert.ok(!flatten(plugins).some((plugin) => /@deepseek-ai\/dsh-tool-(bash|pwsh|jobs)$/.test(plugin.name)),
      `${id}: read-only roles have no command execution`);
  }

  console.log(`PASS ${id}: default-loaded role, read-only=${id !== 'deep-execution'}, ${want.allow.length} allowed tools`);
}

console.log('PASS deep roles: four inserted presets, exact role-scoped native allowlists, no inherited orchestration tools');
