// Contract regression for the deep-independent-review v2.1 report.
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { validateReport } = require(path.join(
  __dirname, '..', 'packages', 'bundle', 'skills', 'deep-independent-review', 'scripts', 'validate-report.cjs',
));

const fingerprint = 'sha256:' + 'a'.repeat(64);
const section = (heading, body) => `${heading}\n\n${body}\n`;
const valid = `---
review_contract: aura-deep-review-v2.1
verdict: BLOCK
target_commit: "abc123"
target_snapshot: "E:\\\\temp\\\\snapshot"
target_fingerprint: "${fingerprint}"
target_kind: runnable
runtime_checks: 4
real_entry_checks: 1
failure_probes: 1
layers:
  correctness: fail
  excellence: pass_with_risks
  elegance: pass
  usage_habits: pass_with_risks
open_blockers: 1
residual_risks: 2
---

# 深度独立审查报告

${section('## 0. 结论与需求映射', '| R1 | 结果正确 | 失败 | 证据 |')}
${section('## 1. 是否正确', '### 检查了什么\n运行最小复现。\n### 结论与依据\n观察到失败。\n### 反例与最坏输入\n| 输入 | 命令 | 结果 |\n|---|---|---|\n| 最大输入 | node edge.cjs | 失败 |\n### 修复状态与剩余风险\nF-01 为 OPEN。')}
${section('## 2. 是否优秀', '### 检查了什么\n检查失败恢复。\n### 结论与依据\n有非阻断风险。\n### 修复状态与剩余风险\n见 R1。')}
${section('## 3. 是否优雅', '### 检查了什么\n检查职责和不变量。\n### 结论与依据\n未发现结构缺陷。\n### 修复状态与剩余风险\n无。')}
${section('## 4. 是否符合人和 agent 的使用习惯', '### 检查了什么\n检查人和 agent 流程。\n### 结论与依据\n错误可恢复。\n### 失败分支与恢复核对\n| 分支 | 触发 | 命令 | 文案 | 可恢复 | 结论 |\n|---|---|---|---|---|---|\n| 无效输入 | 空值 | node fail.cjs | 提示重试 | 是 | 通过 |\n### 修复状态与剩余风险\n非阻断。')}
${section('## 5. 问题清单', `### F-01 [S2高] 主路径返回错误结果

- 层级：正确
- 严重程度：S2高
- 状态：OPEN
- 位置：src/a.js:1
- 触发条件：正常输入
- 实际证据：运行 node repro.cjs，退出码 1
- 影响范围：主要路径
- 最小复现：node repro.cjs
- 修复建议：修正条件
- 复查证据：待修复后复查`)}
${section('## 6. 覆盖矩阵', `| 类别 | 场景 | 检查 | 结果 | 结论 |
|---|---|---|---|---|
| 主要路径 | 正常输入 | node repro.cjs | 失败 | 失败 |
| 关键边界 | 空输入 | node edge.cjs | 通过 | 通过 |
| 异常/失败路径 | 依赖失败 | node fail.cjs | 通过 | 通过 |
| 相关部分衔接 | 调用方 | node api.cjs | 通过 | 通过 |
| 人的典型流程 | 提交表单 | 页面操作 | 未执行 | 未验证 |
| agent 典型流程 | API 输出 | node api.cjs | 通过 | 通过 |`)}
${section('## 7. 已执行检查', `| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 |
|---|---|---|---|---|
| V1 | target | node repro.cjs | 1，实际输出错误 | 复现主路径失败 |`)}
${section('## 8. 残余风险与未验证项', `| ID | 项目 | 原因 | 可能影响 | 下一步 | 对交付的影响 |
|---|---|---|---|---|---|
| R1 | 真实浏览器 | 无浏览器 | 未知 | 手动验证 | 非阻断 |`)}
`;

const ok = validateReport(valid);
assert.deepEqual(ok.errors, [], 'complete BLOCK report must satisfy the contract');

const replace = (from, to) => valid.replace(from, to);
const expectFail = (text, pattern, label) => {
  const result = validateReport(text);
  assert.equal(result.ok, false, `${label}: must fail`);
  assert.ok(result.errors.some((error) => pattern.test(error)), `${label}: unexpected errors ${JSON.stringify(result.errors)}`);
};

expectFail(replace('verdict: BLOCK', 'verdict: PASS'), /非 BLOCK|fail 层|S1\/S2/, 'high-severity defect hidden by PASS');
expectFail(replace('open_blockers: 1', 'open_blockers: 0'), /BLOCK 报告必须|open_blockers/, 'blocking verdict must count an open blocker');
expectFail(replace('- 状态：OPEN', '- 状态：DEFERRED_ACCEPTED_RISK'), /S1\/S2 不能作为已接受的延期风险/, 'high severity cannot be deferred as accepted risk');
expectFail(replace('  elegance: pass', '  elegance: pass\n  performance: pass'), /未知层级|顺序/, 'invalid extra layer state');
expectFail(replace('## 3. 是否优雅', '## 3. 优雅吗'), /缺少必需标题/, 'fourth layer must keep required title');
expectFail(replace('- 最小复现：node repro.cjs\n', ''), /缺少字段：最小复现/, 'finding field is mandatory');
expectFail(replace('| 关键边界 | 空输入 | node edge.cjs | 通过 | 通过 |\n', ''), /缺少类别：关键边界/, 'coverage category is mandatory');
expectFail(replace('| V1 | target | node repro.cjs | 1，实际输出错误 | 复现主路径失败 |', ''), /执行记录行/, 'executed evidence is mandatory');
expectFail(replace('target_fingerprint: "sha256:' + 'a'.repeat(64) + '"', 'target_fingerprint: "unknown"'), /target_fingerprint/, 'fingerprint is mandatory');
expectFail(
  replace('verdict: BLOCK', 'verdict: PASS_WITH_RISKS')
    .replace('  correctness: fail', '  correctness: pass_with_risks')
    .replace('open_blockers: 1', 'open_blockers: 0')
    .replace('real_entry_checks: 1', 'real_entry_checks: 0')
    .replace('### F-01 [S2高] 主路径返回错误结果', '### F-01 [S4低] 仅低风险问题')
    .replace('- 严重程度：S2高', '- 严重程度：S4低'),
  /real_entry_checks|非 BLOCK/,
  'non-blocking verdict requires real-entry execution',
);
expectFail(replace('runtime_checks: 4', 'runtime_checks: many'), /runtime_checks/, 'execution counts must be integers');
expectFail(replace('target_kind: runnable', 'target_kind: interesting'), /target_kind/, 'target kind is constrained');
expectFail(replace('### 反例与最坏输入', '### 其他检查'), /反例与最坏输入/, 'worst-case evidence section is mandatory');
expectFail(replace('### 失败分支与恢复核对', '### 其他核对'), /失败分支与恢复核对/, 'failure branch section is mandatory');

const clean = `---
review_contract: aura-deep-review-v2.1
verdict: PASS
target_commit: "abc123"
target_snapshot: "E:\\\\temp\\\\snapshot"
target_fingerprint: "${fingerprint}"
target_kind: runnable
runtime_checks: 4
real_entry_checks: 1
failure_probes: 1
layers:
  correctness: pass
  excellence: pass
  elegance: pass
  usage_habits: pass
open_blockers: 0
residual_risks: 0
---
${valid.slice(valid.indexOf('# 深度独立审查报告')).replace('verdict: BLOCK', 'verdict: PASS')
    .replace('运行最小复现。', '运行主路径。')
    .replace('观察到失败。', '观察结果通过。')
    .replace('F-01 为 OPEN。', '本轮范围内无。')
    .replace('| R1 | 结果正确 | 失败 | 证据 |', '| R1 | 结果正确 | 通过 | 证据 |')
    .replace(/## 5\. 问题清单[\s\S]*?(?=## 6\. 覆盖矩阵)/, '## 5. 问题清单\n\n在已执行范围内没有确认到可复现缺陷。\n\n')
    .replace('| 人的典型流程 | 提交表单 | 页面操作 | 未执行 | 未验证 |', '| 人的典型流程 | 提交表单 | 页面操作 | 通过 | 通过 |')
    .replace(/## 8\. 残余风险与未验证项[\s\S]*$/, '## 8. 残余风险与未验证项\n\n本轮范围内未发现。\n')}`;
assert.deepEqual(validateReport(clean).errors, [], 'a complete no-finding PASS report must also satisfy the contract');

console.log('PASS review report contract: complete BLOCK and no-finding PASS accepted; missing layer, evidence, reproduction and metadata rejected');
