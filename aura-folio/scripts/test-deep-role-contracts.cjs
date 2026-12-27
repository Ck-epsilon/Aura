// Contract regression for research, planning and execution role reports.
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { validateRoleReport } = require(path.join(__dirname, '..', 'packages', 'bundle', 'scripts', 'validate-deep-role-report.cjs'));

const section = (heading, body = '内容') => `${heading}\n\n${body}\n`;
const research = [
  '---', 'contract: aura-deep-research-v1', 'status: COMPLETE', 'question: "问题"', 'as_of: "2026-12-27"',
  'sources_checked: 2', 'checks_run: 1', 'unknowns: 0', '---', '# 报告',
  section('## 结论'),
  section('## 证据台账', '| 断言 | 判断 | 类型 | 来源 | 观察 |\n|---|---|---|---|---|\n| 断言 | 确认 | 观察 | file:1 | 输出 |'),
  section('## 反证、矛盾与检索边界'), section('## 已执行检查', '| ID | 命令 | 结果 |\n|---|---|---|\n| C1 | node probe.cjs | exit 0 |'),
  section('## 未验证与下一步'), section('## 范围与版本'),
].join('\n');
assert.deepEqual(validateRoleReport(research).errors, []);

const planning = [
  '---', 'contract: aura-deep-planning-v1', 'status: READY', 'objective: "目标"', 'plan_version: 1',
  'open_decisions: 0', 'verification_steps: 2', '---', '# 报告',
  ...['## 决策摘要', '## 已核实事实', '## 实施步骤', '## 边界、失败与回滚', '## 验收与验证', '## 假设与待决策', '## 执行交接'].map((h) => section(h)),
].join('\n');
assert.deepEqual(validateRoleReport(planning).errors, []);

const execution = [
  '---', 'contract: aura-deep-execution-v1', 'status: COMPLETED', 'target_kind: runnable', 'changed_files: 1',
  'verification_checks: 1', 'real_entry_checks: 1', 'open_issues: 0', '---', '# 报告',
  section('## 交付摘要'), section('## 实际变更'), section('## 验证证据', '| ID | 命令 | 结果 |\n|---|---|---|\n| V1 | node app.cjs | exit 0 |'),
  section('## 边界与失败路径'), section('## 未完成与残余风险'), section('## 独立复查交接'),
].join('\n');
assert.deepEqual(validateRoleReport(execution).errors, []);

const expectFail = (text, pattern, label) => {
  const result = validateRoleReport(text);
  assert.equal(result.ok, false, `${label}: must fail`);
  assert.ok(result.errors.some((error) => pattern.test(error)), `${label}: unexpected errors ${JSON.stringify(result.errors)}`);
};
expectFail(research.replace('status: COMPLETE', 'status: DONE'), /status/, 'research status');
expectFail(research.replace('unknowns: 0', 'unknowns: many'), /unknowns/, 'research count must be integer');
expectFail(research.replace('## 反证、矛盾与检索边界', '## 反证'), /缺少必需标题/, 'required research section');
expectFail(planning.replace('open_decisions: 0', 'open_decisions: 1'), /READY 计划/, 'READY with decision');
expectFail(planning.replace('verification_steps: 2', 'verification_steps: 0'), /验收步骤/, 'plan without verification');
expectFail(planning.replace('status: READY', 'status: NEEDS_DECISION').replace('open_decisions: 0', 'open_decisions: 0'), /NEEDS_DECISION/, 'decision status without item');
expectFail(execution.replace('real_entry_checks: 1', 'real_entry_checks: 0'), /real_entry_checks/, 'execution completed without real entry');
expectFail(execution.replace('open_issues: 0', 'open_issues: 1'), /open_issues/, 'execution completed with issue');
expectFail(execution.replace('contract: aura-deep-execution-v1', 'contract: unknown'), /contract/, 'unknown contract');
expectFail(execution.replace('## 独立复查交接', '## 自查通过'), /缺少必需标题/, 'required execution section');

console.log('PASS deep role report contracts: research, planning and execution valid samples accepted; missing sections and invalid completion states rejected');
