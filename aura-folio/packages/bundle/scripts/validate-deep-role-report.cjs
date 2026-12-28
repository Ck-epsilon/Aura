// Structural validator for deep-research, deep-planning and deep-execution reports.
// It validates contracts and required fields; it cannot prove the facts in a report.
'use strict';

const fs = require('node:fs');

const CONTRACTS = {
  'aura-deep-research-v1': {
    statuses: ['COMPLETE', 'PARTIAL', 'BLOCKED'],
    texts: ['question', 'as_of'],
    ints: ['sources_checked', 'checks_run', 'unknowns'],
    headings: [
      '## 结论', '## 证据台账', '## 反证、矛盾与检索边界',
      '## 已执行检查', '## 未验证与下一步', '## 范围与版本',
    ],
  },
  'aura-deep-planning-v1': {
    statuses: ['READY', 'NEEDS_DECISION', 'BLOCKED'],
    texts: ['objective'],
    ints: ['plan_version', 'open_decisions', 'verification_steps'],
    headings: [
      '## 决策摘要', '## 已核实事实', '## 实施步骤', '## 边界、失败与回滚',
      '## 验收与验证', '## 假设与待决策', '## 执行交接',
    ],
  },
  'aura-deep-execution-v1': {
    statuses: ['COMPLETED', 'PARTIAL', 'BLOCKED'],
    texts: ['target_kind'],
    ints: ['changed_files', 'verification_checks', 'real_entry_checks', 'open_issues'],
    headings: [
      '## 交付摘要', '## 实际变更', '## 验证证据', '## 边界与失败路径',
      '## 未完成与残余风险', '## 独立复查交接',
    ],
  },
};

function parseFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) throw new Error('报告必须从 YAML frontmatter 开始');
  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) throw new Error('YAML frontmatter 没有结束标记');
  const data = {};
  for (const raw of normalized.slice(4, end).split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const row = raw.match(/^([a-z_]+):\s*(.*?)\s*$/);
    if (!row) throw new Error(`无法解析 frontmatter 行：${raw}`);
    let value = row[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    data[row[1]] = value;
  }
  return { data, body: normalized.slice(end + 5) };
}

function checkSections(body, headings) {
  const titles = body.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('## '));
  const missing = headings.filter((heading) => !titles.includes(heading));
  const positions = headings.map((heading) => titles.indexOf(heading));
  return { missing, ordered: positions.every((pos, index) => pos >= 0 && (index === 0 || pos > positions[index - 1])) };
}

function validateRoleReport(text) {
  const errors = [];
  try {
    const { data, body } = parseFrontmatter(text);
    const spec = CONTRACTS[data.contract];
    if (!spec) {
      errors.push(`contract 必须是 ${Object.keys(CONTRACTS).join('、')} 之一`);
      return { ok: false, errors };
    }
    if (!spec.statuses.includes(data.status)) errors.push(`status 必须是 ${spec.statuses.join(' / ')}`);
    for (const key of spec.texts) if (typeof data[key] !== 'string' || !data[key]) errors.push(`缺少 ${key}`);
    for (const key of spec.ints) if (!/^\d+$/.test(data[key] ?? '')) errors.push(`${key} 必须是非负整数`);
    const { missing, ordered } = checkSections(body, spec.headings);
    for (const heading of missing) errors.push(`缺少必需标题：${heading}`);
    if (!missing.length && !ordered) errors.push('必需章节顺序错误');
    const sections = new Map();
    const lines = body.split('\n');
    const indices = spec.headings.map((heading) => lines.findIndex((line) => line.trim() === heading));
    for (const [i, heading] of spec.headings.entries()) {
      const start = indices[i] + 1;
      const end = i + 1 < indices.length ? indices[i + 1] : lines.length;
      if (start > 0 && end >= start) sections.set(heading, lines.slice(start, end).join('\n').trim());
    }
    for (const [heading, content] of sections) if (!content) errors.push(`${heading} 不能为空`);

    const n = (key) => Number(data[key]);
    if (data.contract === 'aura-deep-research-v1') {
      if (data.status === 'COMPLETE' && n('sources_checked') < 1) errors.push('COMPLETE 检索报告必须至少有一个来源');
      const evidence = sections.get('## 证据台账') ?? '';
      if (!/^\|.+\|/.test(evidence) || !/^\|[- :|]+\|/m.test(evidence)) errors.push('证据台账缺少 Markdown 表格');
    }
    if (data.contract === 'aura-deep-planning-v1') {
      if (data.status === 'READY' && n('open_decisions') !== 0) errors.push('READY 计划的 open_decisions 必须为 0');
      if (data.status === 'NEEDS_DECISION' && n('open_decisions') < 1) errors.push('NEEDS_DECISION 计划必须列出用户待决策项');
      if (n('verification_steps') < 1) errors.push('计划至少需要一个验收步骤');
    }
    if (data.contract === 'aura-deep-execution-v1') {
      if (!['runnable', 'configuration', 'document'].includes(data.target_kind)) errors.push('target_kind 无效');
      if (data.status === 'COMPLETED' && n('open_issues') !== 0) errors.push('COMPLETED 报告 open_issues 必须为 0');
      if (data.status === 'COMPLETED' && data.target_kind === 'runnable') {
        if (n('verification_checks') < 1) errors.push('COMPLETED runnable 必须有 verification_checks >= 1');
        if (n('real_entry_checks') < 1) errors.push('COMPLETED runnable 必须有 real_entry_checks >= 1');
      }
      const verification = sections.get('## 验证证据') ?? '';
      if (n('verification_checks') > 0 && !/^\|\s*V\d+\s*\|/m.test(verification)) errors.push('验证证据缺少 V1… 实际检查记录行');
    }
    return { ok: errors.length === 0, errors };
  } catch (error) {
    return { ok: false, errors: [error.message] };
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const input = args.find((arg) => !arg.startsWith('--'));
  if (!input) {
    console.error('用法：node validate-deep-role-report.cjs <report-file> [--json]');
    process.exit(2);
  }
  let result;
  try { result = validateRoleReport(fs.readFileSync(input, 'utf8')); } catch (error) { result = { ok: false, errors: [error.message] }; }
  if (json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(`PASS deep-role report contract: ${input}`);
  else {
    console.error(`FAIL deep-role report contract: ${input}`);
    for (const error of result.errors) console.error(`- ${error}`);
  }
  process.exit(result.ok ? 0 : 1);
}

module.exports = { validateRoleReport };
