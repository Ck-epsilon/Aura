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
    allow: [
      'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'send_message', 'list_agents',
      'bash', 'pwsh', 'job_output', 'job_list', 'job_kill',
    ],
  },
  'deep-planning': {
    name: '深度规划',
    order: 7,
    allow: [
      'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'send_message', 'list_agents',
      'bash', 'pwsh', 'job_output', 'job_list', 'job_kill',
    ],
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
    allow: [
      'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'send_message', 'list_agents',
      'bash', 'pwsh', 'job_output', 'job_list', 'job_kill',
    ],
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
  const skillFs = byName(plugins, '@deepseek-ai/dsh-skill-filesystem');
  assert.equal(skillFs.length, 1);
  assert.equal(skillFs[0].config.customSkillDirs.length, 2, `${id}: official and bundle skill roots`);
  assert.match(skillFs[0].config.customSkillDirs[1], /resolve\('@aurafolio\/bundle'\).*'skills'\)/,
    `${id}: role must discover its bundle-shipped skill`);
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
  } else {
    assert.equal(fsTool.config.write, false);
    assert.equal(fsTool.config.edit, false);
    assert.equal(fsTool.config.applyPatch, false);
  }
  assert.equal(byName(plugins, '@deepseek-ai/dsh-tool-jobs').length, 1);
  const bash = byName(plugins, '@deepseek-ai/dsh-tool-bash');
  const pwsh = byName(plugins, '@deepseek-ai/dsh-tool-pwsh');
  assert.equal(bash.length, 1);
  assert.equal(pwsh.length, 1);
  assert.equal(bash[0].disabled, "process.platform === 'win32'");
  assert.equal(pwsh[0].disabled, "process.platform !== 'win32'");

  if (id === 'deep-independent-review') {
    assert.match(config.description, /交付前必用/, 'review role must be discoverable as the pre-delivery gate');
    assert.match(persona[0].config.prefix, /skill named `deep-independent-review`/, 'reviewer must load its contract');
    assert.match(persona[0].config.prefix, /four ordered layers/, 'persona must require the four ordered layers');
    assert.match(persona[0].config.prefix, /no write\/edit\/apply_patch tools/, 'persona must state the no-write boundary');
  }
  if (id === 'deep-research' || id === 'deep-planning') {
    assert.ok(persona[0].config.prefix.includes(`skill named \`${id}\``), `${id}: must load its role skill`);
    assert.match(persona[0].config.prefix, /You have no write\/edit\/apply_patch tools/, `${id}: must state the no-write boundary`);
    assert.match(persona[0].config.prefix, /Do not delegate/, `${id}: must not delegate`);
  }
  if (id === 'deep-execution') {
    assert.match(persona[0].config.prefix, /skill named `deep-execution`/, 'execution must load its delivery skill');
    assert.match(persona[0].config.prefix, /Do not claim independent review/, 'execution must not self-certify review');
  }

  console.log(`PASS ${id}: default-loaded role, fileWrites=${id === 'deep-execution'}, commands=true, ${want.allow.length} allowed tools`);
}

const reviewSkill = path.join(bundleDir, 'skills', 'deep-independent-review', 'SKILL.md');
const skillText = fs.readFileSync(reviewSkill, 'utf8');
assert.match(skillText, /^---\nname: deep-independent-review\ndescription: .+\n---\n/, 'review skill frontmatter');
for (const phrase of [
  '是否正确', '是否优秀', '是否优雅', '是否符合人和 agent 的使用习惯', '先冻结对象', '能运行就运行',
  '最小复现', '残余风险', '已修复并复查', '审查预算与按风险比例', '≤15 条命令', '常规改动使用 `high`',
]) {
  assert.ok(skillText.includes(phrase), `review skill must state: ${phrase}`);
}
for (const heading of ['## 1. 是否正确', '## 2. 是否优秀', '## 3. 是否优雅', '## 4. 是否符合人和 agent 的使用习惯', '### 反例与最坏输入', '### 失败分支与恢复核对', '## 6. 覆盖矩阵', '## 8. 残余风险与未验证项']) {
  assert.ok(skillText.includes(heading), `review skill must require ${heading}`);
}
for (const reference of ['PLAYBOOK.md', 'REPORT_TEMPLATE.md']) {
  assert.ok(fs.existsSync(path.join(path.dirname(reviewSkill), 'references', reference)), `review reference missing: ${reference}`);
}
assert.ok(fs.existsSync(path.join(path.dirname(reviewSkill), 'scripts', 'validate-report.cjs')), 'report validator missing');
for (const [id, phrases, headings] of [
  ['deep-research', ['做一次反证和缺口检查', '至少尝试两个独立角度', '不得改目标', '时间与停止', '未验证与下一步'], ['## 结论', '## 证据台账', '## 反证、矛盾与检索边界', '## 已执行检查']],
  ['deep-planning', ['先读现实', '不要实现', '边界、失败与回滚', '时间与停止', '假设与待决策'], ['## 决策摘要', '## 已核实事实', '## 实施步骤', '## 验收与验证']],
  ['deep-execution', ['最小而完整的改动', '真实入口', '未完成与残余风险', '时间与停止', '独立复查交接'], ['## 交付摘要', '## 实际变更', '## 验证证据', '## 独立复查交接']],
]) {
  const file = path.join(bundleDir, 'skills', id, 'SKILL.md');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, new RegExp(`^---\\nname: ${id}\\ndescription: .+\\n---\\n`), `${id}: skill frontmatter`);
  for (const phrase of phrases) assert.ok(text.includes(phrase), `${id}: skill must state ${phrase}`);
  for (const heading of headings) assert.ok(text.includes(heading), `${id}: skill must require ${heading}`);
  for (const reference of ['PLAYBOOK.md', 'REPORT_TEMPLATE.md']) {
    assert.ok(fs.existsSync(path.join(path.dirname(file), 'references', reference)), `${id}: missing ${reference}`);
  }
}
assert.ok(fs.existsSync(path.join(bundleDir, 'scripts', 'validate-deep-role-report.cjs')), 'deep role report validator missing');
const gateSkill = path.join(bundleDir, 'skills', 'delivery-review-gate', 'SKILL.md');
const gateText = fs.readFileSync(gateSkill, 'utf8');
assert.match(gateText, /^---\nname: delivery-review-gate\ndescription: .+\n---\n/, 'delivery gate skill frontmatter');
for (const phrase of [
  '不可变快照', '不能用继承上下文的 fork', 'validate-report.cjs', '原始用户需求全文',
  '重新运行旧复现', '高风险仍未复查通过', '常规改动用默认 `high`',
]) {
  assert.ok(gateText.includes(phrase), `delivery gate skill must state: ${phrase}`);
}
for (const packaged of [
  'skills/deep-independent-review/SKILL.md', 'skills/deep-independent-review/references/*.md',
  'skills/deep-independent-review/scripts/*.cjs', 'skills/delivery-review-gate/SKILL.md',
  'skills/deep-research/SKILL.md', 'skills/deep-research/references/*.md',
  'skills/deep-planning/SKILL.md', 'skills/deep-planning/references/*.md',
  'skills/deep-execution/SKILL.md', 'skills/deep-execution/references/*.md',
  'scripts/validate-deep-role-report.cjs',
]) {
  assert.ok(pkg.files.includes(packaged), `bundle package must ship ${packaged}`);
}

console.log('PASS deep roles: four inserted presets, exact role-scoped native allowlists, no inherited orchestration tools');
console.log('PASS deep-independent-review: bundle-shipped four-layer skill, references, report validator, controlled execution without file writes');
console.log('PASS deep-research/deep-planning/deep-execution: bundle-shipped role skills, refs, contracts and controlled command execution');
