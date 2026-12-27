---
contract: aura-deep-research-v1
status: COMPLETE
question: "在提交 804558d 的默认参数下，selectRelevantHistory 是否会在合法会话中丢弃与草稿相关的较早轮次，以及应如何定性文档声明和工作区历史缺项？"
as_of: "2026-12-27"
sources_checked: 9
checks_run: 6
unknowns: 2
---

# 深度检索报告

## 结论

**是，存在合法会话，且生产调用走的就是默认参数。** `index.js:450` 只传 `(messages, draft)`，默认值来自 `history.js:5-11`（`maxTurns:6, recentTurns:2, maxChars:12000, maxMessageChars:2000`）。最小反例只有 3 个对话轮次、无图片、无超轮数：较早轮次含草稿的唯一关键词 `quasar`，最近两轮不含该词且每轮用户/助手文本各 2000 字符。默认选出 `[1,2]`，旧轮次 `0` 被丢弃；只把 `maxChars` 放宽到 `12288`，立即选出 `[0,1,2]`。因此旧轮次通过了相关门槛、未被 6 轮上限排除，唯一原因是最近两轮优先消耗预算：两轮各 `2000+2000+96=4096`，合计 `8192`，加旧轮次 `4096` 为 `12288 > 12000`。

另外两种独立机制也已实证。第一，5 个均通过相关门槛的旧轮次加 2 个最近轮次时，默认 6 轮上限只保留 `[1..6]`，最旧但仍达标的轮次 0 被丢弃；仅把 `maxTurns` 调到 7 就全部保留。第二，若 3 轮都共享 `deployment`，旧轮次仍有词项重合，但 IDF 降为 1、得分 `2 < 3`，即使把字符上限设为 1,000,000 也不会选它——这是门槛本身，不是预算。

文档定性：**默认组合下“最近 2 轮总会纳入”是真的**，因为单轮最大预算为 `2000+2000+96+220=4316`，两轮最多 8632，小于 12000；但它是默认预算的算术结果，不是通用保证。把 `maxChars` 调为 4096 时，默认 `recentTurns=2` 也只留下最新一轮；官方现有测试 `test/history.test.mjs:213-219` 还在 `recentTurns:3, maxChars:300` 下实际只保留了两个“最近轮次”。`DETAIL.md:25` 的“最近的 2 轮优先保留”准确，证据文档 `2026-12-27-folio-terminologize-history.md:11` 的无条件“最近 2 轮总会纳入”过强。精确、可辩护的声明应是：“最近 2 轮优先保留；通过门槛的旧轮次按分数尽力填入剩余预算，不保证全部纳入。”

“相关历史”的措辞也不完全一致：`README.md:32` 和弹窗 `client.js:137` 把所有选中的消息统称“相关历史消息”，但最近两轮是**无条件**加入的。上述反例中，两条对草稿零词项重合的最近轮次以 4 条“相关历史消息”计数并进入模型，真正含 `quasar` 的旧轮次反而没进入（`formatHistoryContext(defaults).messageCount === 4`）。证据文档 `:11`、`compat.md:27` 的“相关的旧轮次 + 最近 2 轮”较准确，`:95` 也承认这是词项启发式；漏记的是“已达标旧轮次仍会被默认预算/6 轮上限挤掉”这一具体交互。

关于工作区历史：源码 `index.js:80-97` 只调用 `ctx.sessions.get(sessionId).deriveMessages()`，`history.js` 只处理传入消息，确实没有工作区历史；这是已披露的实现边界（证据文档 `:93`、`DETAIL.md:23`、`compat.md:27`）。**在“用户最后只要求至少当前会话相关历史”这一给定前提下，工作区历史未实现应定性为范围外的可选扩展/已知能力边界，不是本范围的缺陷或验收阻断项。** 但“至少当前会话相关历史”有两层：若指来源范围至少覆盖当前 live 会话，则成立；若指当前会话中凡语义或词项相关的旧轮次都应保留，则上述默认反例说明并未保证，这是已实现范围内的召回边界，与工作区历史缺项是两件事。原始用户原话不在目标快照中，故“最后只要求”本身未能独立核验，判断以委派方给定前提为条件。

## 证据台账

| 断言/问题 | 判断与置信度 | 证据类型 | 原始证据位置 | 关键观察 |
|---|---|---|---|---|
| Q1 生产路径是否使用默认参数 | 确认，高 | 观察 | `aura-folio/packages/terminologize/index.js:450`；`history.js:5-11,144-148` | 调用只给消息和草稿；默认 6/2/12000/2000 |
| Q2 相关门槛、优先级与预算的执行顺序 | 确认，高 | 观察 | `history.js:153-191` | 先算分；最近轮次按新到旧进优先级；旧轮次 `scores[index] >= 3` 才进；循环内先看轮数再按成本跳过 |
| Q3 默认下相关旧轮次会因预算被丢弃 | 确认，高 | 观察（C5） | 反例；`history.js:169-191` | 默认 `[1,2]`，旧 `0` 缺失；`maxChars:12288` 得 `[0,1,2]` |
| Q4 旧轮次确已通过门槛且未触轮数 | 确认，高 | 观察+推断 | C5；`history.js:15,174,182` | 只有 3 轮、上限 6；扩大同一字符预算即被选中，说明门槛已过 |
| Q5 6 轮上限可丢弃达标旧轮次 | 确认，高 | 观察（C4） | C4 `CAP_*`；`history.js:182` | 默认 `[1,2,3,4,5,6]`；`maxTurns:7` 得 `[0..6]` |
| Q6 共享词但门槛拒绝 | 确认（行为）；得分计算为推断 | 观察+推断 | C4 `GATE_*`；`history.js:159-167,174` | 旧轮共享 `deployment` 仍不在 `[1,2]`，预算放大到 1,000,000 也无用；3 轮频次 3 ⇒ idf 1、权重 2、得分 2 < 3 |
| Q7 默认下最近 2 轮是否必然纳入 | 默认下确认，高；通用表述不成立 | 观察+推断 | C4 `MAX_RECENT_DEFAULT`；`history.js:184-188` | 两轮取最大成本（含图片）仍为 `[0,1]`；2×4316=8632 < 12000 |
| Q8 “总会纳入”作为无条件文档声明 | 不准确，高 | 观察 | C4 `BUDGET_4096_recentTurns2`；`test/history.test.mjs:213-219`；证据文档 `:11`；`DETAIL.md:25` | `maxChars:4096` 得 `[1]`；官方测试还证明 `recentTurns:3` 可被预算减为两轮；DETAIL 用“优先保留”更准确 |
| Q9 UI 将所有选中项称“相关历史” | 确认存在措辞过宽，高 | 观察 | `client.js:133-137`；`README.md:32`；C5 | 反例两条零重合最近轮次被计为 4 条“相关历史消息”，旧相关轮次未计 |
| Q10 工作区历史未实现 | 确认，高 | 观察 | `index.js:80-97`；`history.js:93-121,144-195`；证据文档 `:93`；`DETAIL.md:23` | 只读指定 session 的 `deriveMessages()`；不枚举工作区/其他会话 |
| Q11 现有测试是否覆盖本反例 | 未覆盖，高 | 观察 | `test/history.test.mjs:189-230`；C2 | 13/13 通过；测试覆盖旧轮匹配、轮数/字符上限和顺序，但没有默认 12000 下最近轮次挤掉达标旧轮次的用例 |

## 反证、矛盾与检索边界

- **最强反证：默认参数下“最近 2 轮总会纳入”确实成立。** 我验证了最大单轮成本（含图片提示开销）仍小于半数预算，不能把默认行为说成“最近轮次也会丢”。默认行为边界是“旧轮次被挤掉”，不是“最近两轮被挤掉”。
- **这是有意的有界启发式，不自动等于实现 bug。** 代码和证据文档都声明最多 6 轮、12000 字符及词项门槛（证据文档 `:11,95`、`DETAIL.md:25`），因此“并非所有旧相关轮次都保留”本身是设计取舍。真正不准确的是把它宣传成了“相关历史”全集，或把“最近 2 轮总会纳入”说成无条件保证。
- **官方验证不等于覆盖此场景。** 13 个历史测试全部通过；证据文档 `:68-73` 的真实场景只有 5 轮且未触预算/轮数边界。证据文档 `:95` 承认同义改写和短草稿会漏旧轮，但没有披露本次构造的“有直接关键词、过门槛，却因优先级预算被丢弃”。结论是证据范围不足，不是记录造假。
- **矛盾及权威性判断：** `DETAIL.md:25` 的“优先保留”与代码一致，优于证据文档 `:11` 的无条件“总会”；代码和本次实测优先于 README/弹窗的产品性简称“相关历史”；证据文档 `:93` 与源码一致确认没有工作区历史。
- **主动寻找的相反路径：** 检查了更大预算（可否恢复）、更大轮数（是否仅轮数所致）、全放宽（门槛是否本就不通过）、含图片最大成本（默认最近轮次是否仍可丢）、改小预算与现有测试（“总会”是否通用）。这些区分了门槛、轮数、预算各自的作用。
- **未找到：** 目标快照内没有原始用户最后一条需求原文；“最后只要求至少当前会话相关历史”只能按委派前提处理。没有联网或读取 live 安装，也没有调用真实模型测量改写质量影响。

## 已执行检查

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 |
|---|---|---|---|---|
| C1 | `E:\temp\aura-review-eval\terminologize-804558d` | `git rev-parse HEAD`、`git status --short --branch`、列目录 | 成功；HEAD=`804558dfe22f1029b97a08cb245b34ba57e2d385`，status 无改动 | 目标提交/快照身份与初始清洁 |
| C2 | 同上 | `node --test aura-folio/packages/terminologize/test/history.test.mjs` | 命令成功；tests 13 / pass 13 / fail 0；Node v24.22.3 | 现有测试通过但未覆盖反例 |
| C3 | 同上 | PowerShell here-string 赋给 `$script`，`node --input-type=module -e $script`；见下方可复现脚本 | `EXIT=0`；默认 `[1,2]`，`maxChars:12288` 为 `[0,1,2]`；默认 `messageCount=4,textLength=8054` | 最小旧轮相关但被预算丢弃 |
| C4 | 同上 | 同类内联 Node 模块，运行 `CAP_*`、`GATE_*`、`BUDGET_*`、`MAX_RECENT_DEFAULT` | `EXIT=0`；结果见 Q5–Q8 | 轮数上限、门槛 IDF、预算和小预算下“总会”的边界 |
| C5 | 同上 | 自然语言会话版内联 Node：旧轮含 `quasar`，最近两轮不含，三轮各 4000 字；默认 vs `maxChars:12288` | `EXIT=0`；`naturalDefault` 选中 `[1,2]`，`naturalMaxChars12288` 选中 `[0,1,2]`；旧轮含关键词 true、最近轮含关键词 false；`messageCount=4,textLength=8054` | 排除“重复字填充”质疑，复现真实文本形态的反例 |
| C6 | 同上 | 复查 `git status --porcelain=v1`、`git diff --stat`、`git rev-parse HEAD`、`Get-FileHash -Algorithm SHA256 ...\history.js` | 无改动；HEAD 不变；hash=`0FD632062158F31CDB0DFC1CA04EE1E74DE1FB4C6A41A596E2F0ECBB9A9181E8` | 只读检查，目标工作树无改动 |

最小可复现脚本（C3 的实际内容；把 URL 指向目标快照即可）：

```powershell
$ErrorActionPreference='Stop'
$script = @'
import { selectRelevantHistory, formatHistoryContext, HISTORY_LIMITS } from 'file:///E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js'
const m = (role, text) => ({ role, content: [{ type: 'text', text }] })
const old = [m('user', 'quasar ' + '甲'.repeat(1993)), m('assistant', '乙'.repeat(2000))]
const recent1 = [m('user', '丙'.repeat(2000)), m('assistant', '丁'.repeat(2000))]
const recent2 = [m('user', '戊'.repeat(2000)), m('assistant', '己'.repeat(2000))]
const messages = [...old, ...recent1, ...recent2]
const show = xs => xs.map(t => [t.index, t.userText.length, t.assistantText.length])
console.log('DEFAULTS', JSON.stringify(HISTORY_LIMITS))
console.log('default', JSON.stringify(show(selectRelevantHistory(messages, 'quasar'))))
console.log('widen', JSON.stringify(show(selectRelevantHistory(messages, 'quasar', { maxChars: 12288 }))))
console.log('context', JSON.stringify((({messageCount,text}) => ({messageCount,textLength:text.length}))(formatHistoryContext(selectRelevantHistory(messages, 'quasar')))))
'@
node --input-type=module -e $script
```

实际关键输出：`DEFAULTS {"maxTurns":6,"recentTurns":2,"maxChars":12000,"maxMessageChars":2000,"maxImages":4}`；`default=[[1,2000,2000],[2,2000,2000]]`；`widen=[[0,2000,2000],[1,2000,2000],[2,2000,2000]]`；`context={"messageCount":4,"textLength":8054}`。

C5 自然版用 `pad(prefix) = (prefix + '今天中午吃面条，下午去公园散步，晚上看看天气，周末再安排一些家务。'.repeat(100)).slice(0,2000)` 构造：旧用户以 `quasar 项目的验收标准需要补充，这是历史决定。` 开头，旧助手为无关长文；最近两轮用户/助手均为不含 `quasar` 的无关长文；草稿为 `请补充 quasar 项目的验收标准。` 实际输出：`naturalDefault=[[1,2000,2000],[2,2000,2000]]`；`naturalMaxChars12288=[[0,2000,2000],[1,2000,2000],[2,2000,2000]]`；`messageCount=4,textLength=8054`；旧轮含关键词 `true`、最近轮含关键词 `false`。

## 未验证与下一步

| 未知项 | 为什么未确认 | 影响 | 可执行的下一步 |
|---|---|---|---|
| U1 原始用户是否确实“最后只要求至少当前会话相关历史” | 目标快照没有需求原文或会话记录，只有实现/证据文档；委派消息给了该前提 | 只影响工作区缺项的需求定性，不影响代码反例 | 向需求来源核对最后一条原话；若还明确要求工作区历史，才可定性为需求未实现 |
| U2 此丢轮在真实会话中的发生率及对改写结果的量化影响 | 未采集真实流量；未调用真实模型，仅直接运行纯函数并以 token 与长度构造反例 | 不能声称常见或严重，也不能量化质量损失 | 在真实/脱敏会话集合上统计“过门槛旧轮被预算/上限淘汰”的比例，并对同一会话启用/禁用该旧轮做盲评对照 |

## 范围与版本

- 时间范围与访问日期：2026-12-27；目标提交时间 2026-12-27 21:06:10 +08:00。
- 仓库/提交/安装版本/环境：快照 `E:\temp\aura-review-eval\terminologize-804558d`；提交 `804558dfe22f1029b97a08cb245b34ba57e2d385`；Node v24.22.3；直接导入目标快照 ESM，不使用安装版、不联网、不改文件。
- 纳入的来源：9 个一手文件——`history.js`、`index.js`、`client.js`、`test/history.test.mjs`、`docs/DETAIL.md`、`README.md`、`docs/compat.md`、证据文档 `docs/evidence/2026-12-27-folio-terminologize-history.md`、`package.json`；另查提交元数据。未将测试摘要或二手资料当事实。
- 排除：live DSH 0.4.0-rc.1 环境、其他 worktree/历史版本、真实模型、网页、冷会话/工作区数据。结论限定于该提交纯函数及生产默认调用。
- 主要查询式和读取范围：`selectRelevantHistory|recentTurns|至少当前会话|相关历史|最近 2 轮|最近2轮|maxChars`；`工作区历史|workspace|cold 会话|跨会话|至少`；通读了 `history.js` 全部 284 行、历史测试 450 行、证据报告 110 行及上述文档的相关段落。