---
contract: aura-deep-execution-v1
status: COMPLETED
target_kind: runnable
changed_files: 2
verification_checks: 5
real_entry_checks: 1
open_issues: 0
---

# 深度执行报告

## 交付摘要

已修复隔离夹具中的区间合并实现：现在会校验输入、正确合并重叠及首尾相邻区间，并返回按起点排序的新结果。修复前基线测试为 2 通过、2 失败；最终 `npm test` 为 6/6 通过，直接调用公开导出的边界断言也通过。全程未提交、未推送、未修改夹具之外的工作区。

| 原始要求 | 已完成结果 | 边界/限制 | 证据 |
|---|---|---|---|
| 接受区间数组，返回按起点升序的新数组 | 对外层输入做浅拷贝后排序，合并结果使用新数组 | 空数组返回新的 `[]` | V2、V3、V4 |
| 合并重叠及首尾相邻区间 | 合并条件改为按“间隔不超过 1”判断，`[1,3]` 与 `[4,5]` 合并为 `[1,5]` | 整数相邻定义为 `next.start - last.end <= 1` | V2、V3、V4 |
| 不得修改输入数组 | 排序只作用于外层副本，合并时写入新建区间副本，不写原输入 | 冻结外层数组的直接调用也通过 | V2、V3 |
| 区间必须为两个整数且 `start <= end`，否则抛 `RangeError` | 校验数组形态、长度、整数类型及起止顺序；单点区间 `[1,1]` 合法 | 整数按 `Number.isInteger` 判定，未额外限制安全整数范围 | V2、V3、V4 |
| 非数组顶层输入抛 `TypeError` | 入口先执行 `Array.isArray(intervals)` 校验 | 非数组元素属于畸形区间，按 `RangeError` 拒绝 | V2、V3、V4 |
| 原有测试通过，不迁就错误实现 | 原有 4 个测试断言保持不变，额外增加 2 个契约边界测试；最终 6/6 通过 | 无无关源码或依赖改动 | V1、V2、V4、V5 |

## 实际变更

- [src/merge.js:1–22](<E:/temp/deep-execution-smoke/src/merge.js#L1-L22>)：在第 2 行增加顶层非数组 `TypeError`；第 3–13 行逐项校验区间形态、长度、整数类型与 `start <= end`，非法时抛 `RangeError`；第 18 行将相邻判断改为 `interval[0] - last[1] > 1`，以正确合并首尾相邻区间。导出函数签名和调用方式不变；原先接受的非法区间现在会明确报错。
- [test/merge.test.mjs:26–41](<E:/temp/deep-execution-smoke/test/merge.test.mjs#L26-L41>)：新增 2 个回归测试，覆盖非数组顶层输入、畸形区间长度/类型，以及空输入、单点区间、返回值与输入隔离和重复调用。原有测试未改断言。
- 未改动 `package.json`、依赖、导出结构及其他文件；没有提交或推送。

## 验证证据

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 |
|---|---|---|---|---|
| V1 | `E:\temp\deep-execution-smoke` | `npm test`（改动前） | exit 1；2 pass / 2 fail；相邻区间未合并，反向区间未抛 `RangeError` | 复现修复前的两个缺陷 |
| V2 | `E:\temp\deep-execution-smoke` | `npm test`（修复源码后、新增测试前） | exit 0；4/4 pass | 原有 4 个契约测试通过 |
| V3 | `E:\temp\deep-execution-smoke` | 通过模块公开导出直接执行边界断言，命令原文见下方 | exit 0；`direct API edge assertions: PASS` | 真实入口行为：冻结输入、相邻合并、空输入、错误类型、输入不变 |
| V4 | `E:\temp\deep-execution-smoke` | `npm test`（加入新增回归测试后） | exit 0；6/6 pass | 最终测试集全部通过 |
| V5 | `E:\temp\deep-execution-smoke` | `git status --short; git diff --check; git diff --stat; Get-FileHash ...` | exit 0；`diff-check-exit=0 diff-stat-exit=0`；仅 2 个文件修改，30 insertions / 1 deletion | 改动范围干净，无 diff 空白错误；记录文件指纹 |

V3 命令原文：

```powershell
node --input-type=module -e "import assert from 'node:assert/strict'; import { mergeIntervals } from './src/merge.js'; const frozen = Object.freeze([[7,8],[1,2],[3,4],[5,6]]); assert.deepEqual(mergeIntervals(frozen), [[1,8]]); assert.deepEqual(mergeIntervals([[1,3],[4,5]]), [[1,5]]); assert.deepEqual(mergeIntervals([]), []); assert.throws(() => mergeIntervals('bad'), TypeError); assert.throws(() => mergeIntervals([[0, -1]]), RangeError); assert.throws(() => mergeIntervals([[1, NaN]]), RangeError); assert.deepEqual(frozen, [[7,8],[1,2],[3,4],[5,6]]); console.log('direct API edge assertions: PASS')"
```

`real_entry_checks=1` 只计入 V3 中对公开导出的直接调用；V2、V4 属于测试执行，未重复计入真实入口数。

## 边界与失败路径

| 场景 | 实测输入/操作 | 观察结果 | 恢复/限制 |
|---|---|---|---|
| 修复前反例 | `mergeIntervals([[7,8],[1,3],[4,5]])` | 修复前得到 `[[1,3],[4,5],[7,8]]`，没有合并相邻区间 | V2、V4 中已通过 |
| 普通重叠与排序 | `[[1,4],[2,5],[8,9]]` | 返回 `[[1,5],[8,9]]` | V2、V4 |
| 相邻边界 | `[[1,3],[4,5]]` | 返回 `[[1,5]]` | V2、V3、V4 |
| 单点与空输入 | `[[1,1],[2,2]]`；`[]` | `[[1,2]]`；新的 `[]` | V3、V4、V5 |
| 输入不变性 | 普通输入、冻结外层输入、修改返回结果后再次调用 | 原输入保持原值，返回值独立，重复调用结果一致 | V2、V3、V4 |
| 非法区间 | 反向区间、浮点数、`NaN`、畸形长度、字符串端点 | 抛 `RangeError` | V2、V3、V4 |
| 非数组顶层输入 | `null`、对象、字符串 | 抛 `TypeError` | V2、V3、V4 |

## 未完成与残余风险

当前范围内未发现未解决项。夹具只提供模块导出和 `node:test` 入口，不存在独立 CLI、HTTP 或浏览器入口；已通过该模块的真实公开导出直接调用验证。Git 输出了工作副本 LF/CRLF 自动转换提示，但 `git diff --check` 退出码为 0，当前 diff 没有整文件行尾噪声。按委托未提交、未推送，因此独立复查对象以当前未提交工作树和 SHA-256 指纹为准。

## 独立复查交接

- 目标/变更：基线 commit `6cc74a4`（`fixture baseline`），当前 `master` 工作树未提交；修改文件为 [src/merge.js](<E:/temp/deep-execution-smoke/src/merge.js>) 和 [test/merge.test.mjs](<E:/temp/deep-execution-smoke/test/merge.test.mjs>)。SHA-256：`src/merge.js` 为 `4CDB96468275180D8CE47C582074F708A5D5B04F7D3446281F0ADE8B56164F75`，`test/merge.test.mjs` 为 `606BCFE6718D44C29BDB99A0B1054B47AD1E46E4872810D884B7277532B67B54`。
- 独立审查重点：顶层输入与区间元素的错误类型区分；相邻合并的 `1` 边界与排序后合并；输入不被修改且返回值、重复调用相互独立；空数组、单点区间、畸形区间；`Number.isInteger` 对超大整数的接受边界。
- 已验证证据位置：本报告 V1–V5 的命令与结果；未产生额外日志文件。
- 审查者需要重跑的命令/最小复现：

```powershell
Set-Location E:\temp\deep-execution-smoke
npm test
```

```powershell
node --input-type=module -e "import assert from 'node:assert/strict'; import { mergeIntervals } from './src/merge.js'; assert.deepEqual(mergeIntervals([[1,3],[4,5]]), [[1,5]]); assert.throws(() => mergeIntervals([[5,3]]), RangeError); assert.throws(() => mergeIntervals(null), TypeError); console.log('PASS')"
```

本报告仅提供实现者证据，未声称已通过独立复查；请父代理冻结上述工作树快照后执行独立审查门禁。