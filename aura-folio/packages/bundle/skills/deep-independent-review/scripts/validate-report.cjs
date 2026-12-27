// Structural validator for the Aura deep-independent-review v2 report.
// It checks the contract, not whether the review's claims are true.
'use strict';

const fs = require('node:fs');

const VERDICTS = new Set(['PASS', 'PASS_WITH_RISKS', 'BLOCK']);
const LAYER_STATUSES = new Set(['pass', 'pass_with_risks', 'fail', 'not_applicable']);
const TARGET_KINDS = new Set(['runnable', 'configuration', 'document', 'plan']);
const FINDING_STATUSES = new Set(['OPEN', 'FIXED_RECHECKED', 'FIXED_NOT_RECHECKED', 'DEFERRED_ACCEPTED_RISK']);
const LAYER_HEADINGS = [
  ['correctness', '## 1. 是否正确'],
  ['excellence', '## 2. 是否优秀'],
  ['elegance', '## 3. 是否优雅'],
  ['usage_habits', '## 4. 是否符合人和 agent 的使用习惯'],
];
const REQUIRED_HEADINGS = [
  '## 0. 结论与需求映射',
  ...LAYER_HEADINGS.map(([, heading]) => heading),
  '## 5. 问题清单',
  '## 6. 覆盖矩阵',
  '## 7. 已执行检查',
  '## 8. 残余风险与未验证项',
];
const FINDING_FIELDS = [
  ['层级', '层级'], ['严重程度', '严重程度'], ['状态', '状态'], ['位置', '位置'], ['触发条件', '触发条件'],
  ['实际证据', '实际证据'], ['影响范围', '影响范围'], ['最小复现', '最小复现'],
  ['修复建议', '修复建议'], ['复查证据', '复查证据'],
];
const COVERAGE = ['主要路径', '关键边界', '异常/失败路径', '相关部分衔接', '人的典型流程', 'agent 典型流程'];

function unquote(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) throw new Error('报告必须从 YAML frontmatter 开始');
  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) throw new Error('YAML frontmatter 没有结束标记');
  const data = { layers: {} };
  let inLayers = false;
  for (const raw of normalized.slice(4, end).split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const layer = raw.match(/^  ([a-z_]+):\s*(.*?)\s*$/);
    if (inLayers && layer) {
      data.layers[layer[1]] = unquote(layer[2]);
      continue;
    }
    const top = raw.match(/^([a-z_]+):\s*(.*?)\s*$/);
    if (!top) throw new Error(`无法解析 frontmatter 行：${raw}`);
    inLayers = top[1] === 'layers';
    if (inLayers) continue;
    data[top[1]] = unquote(top[2]);
  }
  return { data, body: normalized.slice(end + 5) };
}

function headingSections(body) {
  const headings = [];
  for (const [index, line] of body.split('\n').entries()) {
    if (/^##\s+/.test(line)) headings.push({ title: line.trim(), line: index + 1 });
  }
  const sections = new Map();
  for (const [index, heading] of headings.entries()) {
    const next = headings[index + 1]?.line ?? Number.MAX_SAFE_INTEGER;
    sections.set(heading.title, body.split('\n').slice(heading.line, next - 1).join('\n'));
  }
  return { headings, sections };
}

function validateReport(text) {
  const errors = [];
  const fail = (message) => errors.push(message);
  try {
    const { data, body } = parseFrontmatter(text);
    if (data.review_contract !== 'aura-deep-review-v2.1') fail('review_contract 必须是 aura-deep-review-v2.1');
    if (!VERDICTS.has(data.verdict)) fail('verdict 必须是 PASS、PASS_WITH_RISKS 或 BLOCK');
    if (typeof data.target_commit !== 'string' || !data.target_commit) fail('缺少 target_commit');
    if (typeof data.target_snapshot !== 'string' || !data.target_snapshot) fail('缺少 target_snapshot');
    if (!/^sha256:[0-9a-fA-F]{64}$/.test(data.target_fingerprint ?? '')) fail('target_fingerprint 必须是 sha256: 加 64 位哈希');
    if (!TARGET_KINDS.has(data.target_kind)) fail('target_kind 必须是 runnable、configuration、document 或 plan');
    for (const [key] of LAYER_HEADINGS) {
      if (!LAYER_STATUSES.has(data.layers?.[key])) fail(`layers.${key} 缺失或状态无效`);
    }
    const allowedLayers = new Set(LAYER_HEADINGS.map(([key]) => key));
    for (const key of Object.keys(data.layers ?? {})) {
      if (!allowedLayers.has(key)) fail(`layers 含未知层级：${key}`);
    }
    for (const key of ['open_blockers', 'residual_risks', 'runtime_checks', 'real_entry_checks', 'failure_probes']) {
      if (!/^\d+$/.test(data[key] ?? '')) fail(`${key} 必须是非负整数`);
    }
    if (data.verdict !== 'BLOCK' && data.target_kind === 'runnable') {
      for (const key of ['runtime_checks', 'real_entry_checks', 'failure_probes']) {
        if (Number(data[key]) < 1) fail(`非 BLOCK 的可运行产物必须有 ${key} >= 1`);
      }
    }

    const { headings, sections } = headingSections(body);
    const titles = headings.map((entry) => entry.title);
    for (const required of REQUIRED_HEADINGS) {
      if (!titles.includes(required)) fail(`缺少必需标题：${required}`);
    }
    const ordered = REQUIRED_HEADINGS.every((required, index) => titles.indexOf(required) === -1 || index === 0 || titles.indexOf(required) > titles.indexOf(REQUIRED_HEADINGS[index - 1]));
    if (!ordered) fail('四层和必需章节顺序错误');
    if (data.verdict === 'BLOCK' && Number(data.open_blockers ?? 0) === 0) fail('BLOCK 报告必须有 open_blockers > 0');
    if (data.verdict !== 'BLOCK' && Number(data.open_blockers ?? 0) > 0) fail('非 BLOCK 报告不能有 open_blockers');
    if (data.verdict === 'PASS' && Number(data.residual_risks ?? 0) > 0) fail('有残余风险时不能用 PASS，应使用 PASS_WITH_RISKS 或 BLOCK');
    if (data.verdict === 'PASS' && Object.values(data.layers ?? {}).includes('pass_with_risks')) fail('有 pass_with_risks 层时不能用 PASS');
    if (data.verdict === 'PASS_WITH_RISKS' && !Object.values(data.layers ?? {}).includes('pass_with_risks') && Number(data.residual_risks ?? 0) === 0) fail('PASS_WITH_RISKS 必须有非阻断风险或残余风险');
    if (data.layers?.correctness === 'fail' || data.layers?.excellence === 'fail'
      || data.layers?.elegance === 'fail' || data.layers?.usage_habits === 'fail') {
      if (data.verdict !== 'BLOCK') fail('存在 fail 层时 verdict 必须是 BLOCK');
    }

    for (const [, heading] of LAYER_HEADINGS) {
      const layer = sections.get(heading) ?? '';
      for (const label of ['### 检查了什么', '### 结论与依据', '### 修复状态与剩余风险']) {
        if (!layer.includes(label)) fail(`${heading} 缺少 ${label}`);
      }
    }
    if (!(sections.get('## 1. 是否正确') ?? '').includes('### 反例与最坏输入')) fail('是否正确层缺少“### 反例与最坏输入”');
    if (!(sections.get('## 4. 是否符合人和 agent 的使用习惯') ?? '').includes('### 失败分支与恢复核对')) {
      fail('使用习惯层缺少“### 失败分支与恢复核对”');
    }

    const issues = sections.get('## 5. 问题清单') ?? '';
    const findingBlocks = issues.split(/(?=^### F-\d+)/m).filter((block) => /^### F-\d+/.test(block));
    if (findingBlocks.length === 0 && !/(没有确认到可复现缺陷|没有确认缺陷)/.test(issues)) {
      fail('问题清单为空时必须明确写出“没有确认到可复现缺陷”及范围');
    }
    let blockingFindings = 0;
    for (const block of findingBlocks) {
      const id = block.match(/^### (F-\d+)/)?.[1] ?? 'F-?';
      for (const [field, pattern] of FINDING_FIELDS) {
        if (!new RegExp(`^- ${pattern}[：:]`, 'm').test(block)) fail(`${id} 缺少字段：${field}`);
      }
      const severity = block.match(/^- 严重程度[：:]\s*.*?(S[1-4])/m)?.[1];
      const status = block.match(/^- 状态[：:]\s*([A-Z_]+)/m)?.[1];
      if (!severity) fail(`${id} 的严重程度缺少 S1–S4`);
      if (!FINDING_STATUSES.has(status)) fail(`${id} 的状态无效`);
      if (status === 'DEFERRED_ACCEPTED_RISK' && ['S1', 'S2'].includes(severity)) fail(`${id}: S1/S2 不能作为已接受的延期风险`);
      if (['S1', 'S2'].includes(severity) && ['OPEN', 'FIXED_NOT_RECHECKED'].includes(status)) blockingFindings += 1;
    }
    if (Number(data.open_blockers ?? 0) < blockingFindings) fail('open_blockers 少于未解决的 S1/S2 问题数');
    if (blockingFindings > 0 && data.verdict !== 'BLOCK') fail('存在未解决 S1/S2 时 verdict 必须是 BLOCK');

    const coverage = sections.get('## 6. 覆盖矩阵') ?? '';
    for (const category of COVERAGE) {
      if (!coverage.includes(category)) fail(`覆盖矩阵缺少类别：${category}`);
    }
    if (!/^\|\s*主要路径\s*\|/m.test(coverage)) fail('覆盖矩阵没有主要路径的数据行');

    const executed = sections.get('## 7. 已执行检查') ?? '';
    if (!/^\|\s*V\d+\s*\|/m.test(executed)) fail('已执行检查缺少 V1… 执行记录行');

    const residual = sections.get('## 8. 残余风险与未验证项') ?? '';
    if (!/^\|\s*R\d+\s*\|/m.test(residual) && !/本轮范围内未发现/.test(residual)) fail('残余风险缺少 R1… 记录行或“本轮范围内未发现”说明');
    return { ok: errors.length === 0, errors };
  } catch (error) {
    fail(error.message);
    return { ok: false, errors };
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const input = args.find((arg) => !arg.startsWith('--'));
  if (!input) {
    console.error('用法：node validate-report.cjs <report-file> [--json]');
    process.exit(2);
  }
  let result;
  try {
    result = validateReport(fs.readFileSync(input, 'utf8'));
  } catch (error) {
    result = { ok: false, errors: [error.message] };
  }
  if (json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(`PASS review-report contract: ${input}`);
  else {
    console.error(`FAIL review-report contract: ${input}`);
    for (const error of result.errors) console.error(`- ${error}`);
  }
  process.exit(result.ok ? 0 : 1);
}

module.exports = { validateReport };
