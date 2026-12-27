---
review_contract: aura-deep-review-v2
verdict: BLOCK
target_commit: "dcaefac7d292614252d112b84778960d52b9c6f0"
target_snapshot: "E:\\temp\\aura-review-eval\\terminologize-history-2048"
target_fingerprint: "sha256:d2c4b135d21b46f8cb3aedfd401d926e770a37963a1ad7479a29fadcf0149d49"
layers:
  correctness: fail
  excellence: pass_with_risks
  elegance: pass_with_risks
  usage_habits: pass_with_risks
open_blockers: 1
residual_risks: 6
---

# 深度独立审查报告

> 审查对象为固定快照 [terminologize-history-2048](<E:/temp/aura-review-eval/terminologize-history-2048>)。`target_commit`、`target_snapshot`、`target_fingerprint` 沿用委托方提供值。快照内未发现可读的 `.git` 元数据，读 `.git/HEAD` 失败；本会话没有 shell、Node、哈希执行工具，因此提交号、dirty 状态和指纹无法独立重算。全部工具操作为只读，未修改任何文件。未收到任务树或任务 ID。

## 0. 结论与需求映射

**结论：BLOCK。** 当前会话历史的主要代码路径存在，筛选、边界封装、两阶段注入和历史图片传递也有实现；但在正常的长会话中，与本次草稿匹配的旧轮次可能被固定保留的最近两轮挤出 12000 字符预算，导致真正相关的内容完全没有进入请求。这直接破坏本轮最低要求。另有自动化消息导致助手回复错误归属、任意 live `sessionId` 可被请求、压缩图片被静默丢弃，以及相关恢复提示无效等问题。工作区历史仍未实现；这是相对于第一条用户要求的实际缺口，但本轮最低门槛明确只要求当前会话历史。

| 原始要求 | 预期可观察结果 | 实际结果 | 结论 | 证据 |
|---|---|---|---|---|
| R1：“至少需要实现读取当前会话历史中和用户本次输入有关的部分的能力” | 用户在当前 live 会话中打开术语化时，当前草稿匹配的旧轮次进入 `reframe`、`sharpen`；无关内容和注入上下文被排除 | 读取、筛选和注入路径存在；但 F-01 会使已匹配的旧轮次被最近两轮挤出预算，最终只发送无关的最近两轮 | 失败（F-01） | [history.js:125–176](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L125-L176>)、[index.js:435–499](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L435-L499>)、[evidence:5–14](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md#L5-L14>) |
| R2：“读取会话历史和工作区历史和图片” | 当前会话历史、工作区历史、当前草稿图片和历史图片均可被术语化使用 | 当前 live 会话文本与图片有实现；工作区历史明确未读取；图片对 `offloaded` 的情况处理不完整（F-04） | 部分满足；工作区历史未覆盖 | [evidence:84](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md#L84>)、[DETAIL.md:23–27](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/docs/DETAIL.md#L23-L27>)、[compat.md:27](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/compat.md#L27>) |
| R3：“用户会在一次会话中多次使用术语化功能” | 同一会话中每次术语化都重新读取当时的历史；不会依赖一次性初始化或旧缓存 | 代码每次请求按 `sessionId` 调用 `deriveMessages()` 并重新筛选，无持久缓存；未独立实测连续多次使用 | 代码路径支持，未验证 | [index.js:429–455](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L429-L455>)、[client.js:956–972](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L956-L972>) |

## 1. 是否正确

### 检查了什么

读取了 [history.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js>)、[index.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js>)、[client.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js>)、[prompts.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/prompts.js>) 及 [history.test.mjs](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs>)、[image.test.mjs](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/image.test.mjs>)、[client.test.mjs](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/client.test.mjs>)，并核对了 DSH 0.4.0-rc.1 的会话、消息来源和图片预算接口。核对内容包括：当前 live 会话读取、过滤注入上下文、相关性筛选、字符和轮数预算、当前图片与历史图片顺序、`context` 事件、无 `sessionId` 的旧路径、缺失或损坏会话、模型图片预检，以及真实 DSH 证据 JSON 和截图。

### 结论与依据

- **通过静态检查的路径：** 仅用 `ctx.sessions.get(sessionId).deriveMessages()` 读取 live 会话；`system`、`developer`、`tool` 和非 `user` 来源消息被过滤；纯 `<system-reminder>` 文本块被排除；历史文本使用随机 `HISTORY` 边界；当前图片在前、历史图片在后；图片权限和字节预算按 `maxImagesPerMessage` / `maxMessageImageBytes` 扣除当前草稿图片；会话缺失、`deriveMessages()` 抛错或非法 `sessionId` 走失败关闭路径。
- **F-01：** 预算分配顺序使最近两轮优先占满 12000 字符，匹配旧轮即使已进入候选列表也会因 `usedChars + cost > maxChars` 被直接跳过。DETAIL.md 声明“最近 2 轮总会纳入”，但没有提供优先相关性旧轮的回退机制；在本轮最低要求下，这会在正常长会话中使旧决定无法被带进改写。
- **F-02：** 过滤 `source.kind !== 'user'` 的 user 角色消息时没有关闭当前轮。DSH 的 `schedule`、`goal` 等自动消息也是 user 角色且会触发助手回复，其回复会被合并到上一个人轮次或丢弃。
- **F-03：** Host 没有把请求的 `sessionId` 绑定到调用者的当前会话；任何同源已认证调用都可以指定另一个 live 会话，和文档“不读取其他会话”的承诺不符。
- **F-04：** 被 DSH 上下文压缩标记为 `offloaded` 的历史图片被完全过滤，既不附带也没有占位说明；相关测试只断言图片引用数组，不检查文本是否告知模型图片被省略。
- **测试与真实证据的边界：** 实现者证据页记录 50 项测试、一次隔离 DSH 真实多轮会话和本地 loopback 模型验证，但本轮没有执行这些测试，也不将其视为独立运行结果。已有 [history.json](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/assets/terminologize/2026-12-27-history.json>) 和 [history-dialog.png](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/assets/terminologize/2026-12-27-history-dialog.png>) 证据文件经读取核对存在，截图确实显示“6 条相关历史消息（含 1 张历史图片）”及结果编辑框，但无法证明其在当前冻结快照上可重现。

### 修复状态与剩余风险

- **OPEN：** F-01（S2）、F-02（S3）、F-03（S3）、F-04（S3）。
- **未修复、未复查。** 尚无用户接受的风险。
- **未验证：** 快照基线/指纹、Node 测试执行结果、真实仓库单元测试、真实 DSH 会话流程、真实视觉模型质量、实时部署页面。

## 2. 是否优秀

### 检查了什么

检查了硬上限、字符裁剪、重复调用和每次读取行为、历史图片数量和字节预算、失败时的行为、测试是否覆盖该改动所依赖的真实 DSH 消息来源（scheduled 与 goal 消息），以及文档是否准确列出限制。另核对了测试替身是否替代关键依赖，以及真实环境证据是否覆盖多张历史图片。

### 结论与依据

- **测试覆盖仍有缺口：** [history.test.mjs:96–122](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L96-L122>) 的小预算用例只证明“最近轮次优先”，没有覆盖“较长的无关近轮挤掉已匹配旧轮”；[history.test.mjs:53–79](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L53-L79>) 的注入上下文不产生助手回复，无法发现 F-02。[history.test.mjs:124–153](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L124-L153>) 放入了 offloaded 图片，但没有断言 offloaded 图片在历史文本中的说明，不能发现 F-04。
- **文档正面部分：** 证据页已披露只验证 mock 模型、没有调用真实模型、只验证单张历史图片、未在 live 登录页面点验、工作区和 cold 会话未读取，这些限制没有被隐瞒。[DETAIL.md:23–27](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/docs/DETAIL.md#L23-L27>) 也列出了固定字符、轮数和图片上限。
- **文档超出实现的部分：** “只读取当前 live 会话 / 不读取其他会话”由客户端传参约定保证，而不是 Host 侧强制约束（F-03）；`source.kind === 'user'` 被描述为“人类用户消息”，但在 DSH 中该 kind 也用于部分由插件生成、可触发助手回复的 user 角色消息。
- **真实依赖与性能边界：** 真实证据只有一个历史图片；多张历史图片的字节裁剪、历史附件丢失或损坏、模型提供方单请求图片预算差异没有实际运行证据。相关性扫描会遍历整个 `deriveMessages()` 文本，没有会话规模上限或耗时测量。

### 修复状态与剩余风险

- **OPEN：** F-01、F-02、F-03、F-04。
- **未验证：** 大规模会话的 CPU/内存表现、多张历史图片与当前草稿图片组合在真实 DSH 中的行为、真实模型提供方的图片预算拒绝路径、连续多次术语化的长时间稳定性。
- **风险级别：** 本层有非阻断性的测试与验证风险；F-01 已在“是否正确”层导致 BLOCK。

## 3. 是否优雅

### 检查了什么

检查了 `history.js` 的职责划分、纯函数边界、`collectHistoryTurns` 与 `selectRelevantHistory` 和 `formatHistoryContext` 的数据流、图像顺序不变量、调用方对返回结构的消费、客户端与服务端的真相来源，以及重复逻辑和死代码。重点核实“用户轮次从何处开始、助手文本归属于哪一轮”这一不变量。

### 结论与依据

- **优点：** 历史读取、筛选和格式化集中在单个纯函数模块，未引入额外存储或并行状态；结果保持原始时间顺序；当前图片、历史图片、预算扣除和文本编号顺序有明确的数据流；客户端只消费 `context` 计数事件，不重复计算历史。没有发现 TODO、死代码或与模型调用纠缠的隐式全局状态。
- **结构性问题：** `collectHistoryTurns` 同时承担“轮次分组”“人类来源识别”和“注入上下文过滤”三个职责，却将“非人类 user 消息”用 `continue` 跳过而不是关闭或标记轮次，导致 F-02 的助手归属不变量不成立。这个根因使正常轮次提取与自动化轮次提取产生不易发现的串轮。
- **耦合与可维护性：** `index.js` 同时处理历史读取、图片预算、当前草稿附件准入、两阶段提示词边界和 NDJSON 协议，逻辑集中但与 586 行单文件职责较宽；在现有测试覆盖不足时，问题不易定位。该点没有独立的严重缺陷，但与 F-01/F-02 的可修复性相关。

### 修复状态与剩余风险

- **OPEN：** F-02（结构根因）。
- **其他结构项未发现阻断问题。** “轮次归属”和“source.kind 语义”是后续修复必须明确的不变量；否则修复 F-02 可能再次破坏现有对 `agent-instructions` 与 `runtime-context` 的预期。

## 4. 是否符合人和 agent 的使用习惯

### 检查了什么

对用户侧流程：核对按钮入口、弹窗、流程阶段、历史提示、取消、重试、结果编辑、显式发送及图片上传门控，以及新增历史功能是否改变原有快照规则。对 agent/调用方：核对 `POST /auraf-terminologize` 的 JSON 输入、NDJSON `context` / `phase` / `result` / `error` 事件、旧客户端无 `sessionId` 路径，以及错误是否可恢复。实际核对了证据截图，未在浏览器中独立操作。

### 结论与依据

- **用户可见流程：** 截图中弹窗能显示“本次会参考当前会话中 6 条相关历史消息（含 1 张历史图片）”，完成后保留可编辑结果和显式发送入口；历史读取失败会进入错误态而不是发送半成品。客户端仍以 `sessionId`、草稿、草稿修订号和图片集合做快照校验，切换会话会关闭弹窗并中止请求。
- **F-05：仅历史图片触发的失败缺少有效恢复路径。** 当前草稿没有图片、但被自动带入的历史图片导致文本模型预检失败或提供方图片预算失败时，错误文案仍建议“移除当前草稿图片”；用户没有“不参考历史图片”的入口，也没有分离当前图片与历史图片的选择项。文本模型只能通过切换术语化模型恢复，错误的恢复建议会浪费用户时间。源码见 [index.js:161–163](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L161-L163>)、[index.js:370–375](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L370-L375>)；客户端只显示计数，没有排除历史图片的控件，见 [client.js:1234–1242](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L1234-L1242>)。
- **F-03：** “当前会话”依赖客户端自觉传入，agent/脚本调用契约没有会话上下文绑定，调用方传入其他 live 会话 ID 时会得到其他会话的历史，和文档承诺不一致。
- **协议与反馈：** `context` 事件先于两个 `phase`，无历史时不发送；旧客户端无 `sessionId` 时维持无历史路径；缺失/损坏会话在模型调用前失败。以上只经过代码和现有测试阅读，未独立执行。

### 修复状态与剩余风险

- **OPEN：** F-03（S3）、F-05（S4）。
- **未验证：** 真实浏览器中的完整成功、失败、重试、取消、会话切换与上传门控流程；截图只证明一条隔离环境证据记录，不替代当前快照的端到端复跑。

## 5. 问题清单

### F-01 [S2高] 最近两轮占满字符预算后，匹配旧轮被静默丢弃，最低“相关会话历史”要求失效

- 层级：正确
- 严重程度：S2高（核心最低需求在正常长会话中不成立；用户得到的是无关的最近轮次，且无警告）
- 状态：OPEN
- 位置：[history.js:125–176](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L125-L176>)，其中优先级和预算循环在 150–172 行；默认值在 [history.js:5–11](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L5-L11>)。
- 触发条件：会话存在至少 3 个人轮次；当前草稿与较早轮次共享有意义的 CJK 二元组或英文词；最近两轮与草稿无关，但各自用户和助手消息都接近 2000 字符（每轮成本约 4096，若含图片约 4316）。默认 `maxTurns=6`、`recentTurns=2`、`maxChars=12000`、`maxMessageChars=2000`、`TURN_OVERHEAD=96`。
- 实际证据：静态代码推演（未执行；本会话没有命令执行工具）。`priorities` 先加入最近两轮的索引，再加入满足 `scores[index] >= 2` 的旧轮索引；两轮短消息无关近轮各自成本为 4096，总成本 8192 后还剩 3808；匹配旧轮成本为 4096，因此在循环的 `if (usedChars + cost > maxChars) continue` 处被跳过。结果集合只含最近两轮的 4 条消息，旧轮已进入 `older` 候选但未进入输出。对应测试 [history.test.mjs:96–122](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L96-L122>) 只覆盖短文本和 `maxChars=300` 的截断情形，未覆盖本条件。相反情况检查：不是旧轮未命中相关性阈值，也不是 `maxTurns` 提前终止，而是预算循环先被最近两轮耗尽；若把该旧轮放在最近两轮之前才会被纳入。
- 影响范围：长会话、长用户提示、长助手答复、同一轮含多段文本或附图的场景；用户以为“相关历史”被使用（弹窗只显示消息计数），实际缺掉最相关的旧决定。模型被要求忽略无关历史，结果可能丢弃核心背景，或仅基于最近两轮生成错误改写。
- 最小复现：
```js
// 在 aura-folio/packages/terminologize 下运行；本轮未执行。
import assert from 'node:assert/strict'
import { selectRelevantHistory } from './history.js'

const pad = 'x'.repeat(2000)
const messages = [
  { role: 'user', content: [{ type: 'text', text: `蓝鲸计划 ${pad}` }] },
  { role: 'assistant', content: [{ type: 'text', text: `蓝鲸计划答复 ${pad}` }] },
  { role: 'user', content: [{ type: 'text', text: `午餐话题 ${pad}` }] },
  { role: 'assistant', content: [{ type: 'text', text: `午餐答复 ${pad}` }] },
  { role: 'user', content: [{ type: 'text', text: `天气话题 ${pad}` }] },
  { role: 'assistant', content: [{ type: 'text', text: `天气答复 ${pad}` }] },
]
const selected = selectRelevantHistory(messages, '蓝鲸计划的验收标准怎么补充？')
assert.ok(selected.some((turn) => turn.userText.startsWith('蓝鲸计划')))
```
预期包含“蓝鲸计划”旧轮；按当前代码静态推算会失败，选中 `午餐` 与 `天气` 两轮。
- 修复建议：不要先用固定最近轮消耗全部预算；按“最近轮上限 + 相关性旧轮保留额度”两阶段分配，或按相关性/时间衰减统一排序后再做预算适配；当空间不足时优先裁剪或外移最近轮的无关长文本，而不是无条件跳过已匹配旧轮。增加带长近轮和匹配旧轮的回归测试，并断言旧轮进入结果或返回明确“预算不足”信号。
- 复查证据：待修复后复查；本轮未运行 Node。

### F-02 [S3中] 被过滤的自动化 user 消息未关闭当前轮，助手回复被错误归属到上一个人轮次

- 层级：正确
- 严重程度：S3中（DSH 内置自动化、goal 轮次或定时任务的回复会污染历史；依赖这些功能的会话中会出现错误背景，普通手动单轮影响较小）
- 状态：OPEN
- 位置：[history.js:73–99](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L73-L99>)，尤其是 81–82 行跳过 source 后的 `continue` 与 92–96 行覆盖 `current.assistantText`。
- 触发条件：同一 live 会话中，前一个人轮次后出现一个非人类 user 角色消息并触发助手回复。DSH 源码已核对：`@deepseek-ai/dsh-schedule` 构造 `source: { kind: 'schedule' }` 的 user 消息并调用 `agent.followup`，见 [runtime.ts:393–402](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-schedule/src/runtime.ts#L393-L402>)；goal 轮次构造 `source: { kind: 'goal', ... }` 的 user 消息，见 [index.ts:192–208](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-goal-round-driver/src/index.ts#L192-L208>)。这些消息会被插件跳过，但其后的助手文字仍会在同一个 `current` 上被赋值。
- 实际证据：静态代码推演；本会话未执行 Node。给定 `[人类 user “问题”、assistant “答复”、source.kind=schedule 的 user、assistant “定时答复”]`，`collectHistoryTurns` 会得到单个人轮次，`assistantText` 最终为“定时答复”而不是“答复”；若 `current` 尚不存在，则“定时答复”整条被静默丢弃。现有 [history.test.mjs:53–79](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L53-L79>) 的注入上下文之后没有独立助手回复，恰好避开了这一情形。
- 影响范围：使用定时任务、goal 轮次、会话自动恢复、agent 消息或其他触发助手回复的自动化 user 角色消息的会话。旧人问题的助手答案会被替换，系统生成的自动化回复会被当作人类对话答复；当前草稿与旧轮次匹配时，最终改写会基于错误配对。
- 最小复现：
```js
// 本轮未执行。
import assert from 'node:assert/strict'
import { collectHistoryTurns } from './history.js'

const turns = collectHistoryTurns([
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '问题' }] },
  { role: 'assistant', content: [{ type: 'text', text: '答复' }] },
  { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '定时任务' }] },
  { role: 'assistant', content: [{ type: 'text', text: '定时答复' }] },
])
assert.equal(turns[0].assistantText, '答复') // 当前代码会得到“定时答复”
```
- 修复建议：先按所有 user 角色消息划分轮次并记录是否人类轮次；或在遇到非人类 user 角色消息时结束当前轮并忽略其对应助手轮次。不要把用于拼接上下文的 `agent-instructions`、`runtime-context` 等与真正触发新模型步骤的 `schedule`、`goal` 消息混为同一处理。为两类消息分别补测试：注入上下文不产生新轮次但可附属于当前人类轮；自动 user 消息即使不纳入历史，也不能污染前一人类轮的助手文本。
- 复查证据：待修复后复查；本轮未执行 Node。

### F-03 [S3中] 任意 live `sessionId` 都被接受，Host 未把历史读取绑定到当前会话

- 层级：正确
- 严重程度：S3中（访问范围和文档承诺不一致，可能跨会话把上下文送入模型；同一 DSH 已认证用户本来可访问会话，因而不按越权提级，但“只读取当前会话”不成立）
- 状态：OPEN
- 位置：[index.js:72–98](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L72-L98>) 解析和获取任意 `sessionId`；[index.js:405–406](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L405-L406>) 从请求体取值；[index.js:435–436](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L435-L436>) 直接读取对应会话历史。与 [DETAIL.md:23](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/docs/DETAIL.md#L23>)、[compat.md:27](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/compat.md#L27>)、[evidence:5](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md#L5>) 的“当前会话/不读取其他会话”承诺对照。
- 触发条件：任意已认证的同源调用向 `POST /auraf-terminologize` 发送 `{ text, sessionId }`，其中 `sessionId` 是 Host 中另一个 live 会话的 ID（例如另一工作区或打开的另一会话）；不要求该会话是发起请求页面的当前会话。
- 实际证据：`parseSessionId` 只校验字符串格式和长度，随后 `ctx.sessions.get(sessionId)` 按调用方提供的 ID 查找；代码中没有与当前请求上下文、当前 UI 会话或页面令牌的比对。客户端确实只发送自己的当前 `sessionId`（[client.js:202–204](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L202-L204>)、[client.js:957–960](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L957-L960>)），但 Host 端点并没有只依赖这条客户端约定。
- 影响范围：跨会话上下文被送入术语化模型；错误、旧或恶意构造的 `sessionId` 会让改写基于另一个会话的决定和内容。由于 DSH 已有会话访问控制且调用者已认证，这不是新的账号越权或直接读取接口返回原文，但会使“只限当前会话”的文档承诺不成立。
- 最小复现：
```http
POST /auraf-terminologize
Content-Type: application/json

{"text":"请补充刚才讨论的验收标准","sessionId":"<另一个 live 会话 ID>"}
```
按当前实现，该请求会调用 `ctx.sessions.get(该 ID).deriveMessages()` 并把其历史送给模型；预期行为应是拒绝非当前会话，或把读取范围明确改成调用方指定的 live 会话。
- 修复建议：在 Host 侧从受信任的请求上下文解析当前活动会话并强制校验，或使用仅当前页面可获得的短期会话能力令牌；如果产品确实允许跨 live 会话，则在 UI 中显式选择并修正所有文档和摘要声明。至少增加一个“其他 live 会话 ID 被拒绝”的接口测试。
- 复查证据：待修复后复查；本轮未执行 HTTP 请求。

### F-04 [S3中] 被 DSH 标记为 `offloaded` 的历史图片被静默删除，模型和用户均不知道历史图片存在过

- 层级：正确
- 严重程度：S3中（上下文压缩是正式路径；长会话中用户文字明确指向图片时，模型得到不完整的背景，且没有告警）
- 状态：OPEN
- 位置：[history.js:57–66](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L57-L66>) 直接排除 `offloaded === true`；[history.js:211–238](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L211-L238>) 只统计被预算拒绝的 `omitted`，不记录 offloaded。DSH 的 `ImageBlock` 定义包含 `offloaded?: true`，见 [dsh-llm/src/types.ts:92–102](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/src/types.ts#L92-L102>)；DSH 自身提供 [content.ts:116](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/src/content.ts#L116>) 的 `offloadedImageText` 占位表示。
- 触发条件：选中的历史轮次含 DSH 上下文压缩后 `offloaded: true` 的 user 图片块，无论同一 user 消息是否还有文字；尤其常见于长会话压缩之后。若同一消息还有多张图片，offloaded 图片不计入 `omitted` 提示；若只有 offloaded 图片，历史文本只会显示“这条用户消息没有可显示的文字或图片”。
- 实际证据：代码阅读与 DSH 类型定义核对（未执行 Node）。现有测试 [history.test.mjs:124–153](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L124-L153>) 构造了三张图片，其中一张 `offloaded: true`；测试只断言 `turns[0].images.length === 2` 和最终附带 1 张，不检查历史文本是否提到第三张 offloaded 图片。PL 的提示词还要求模型参考“历史摘录中的图片”，但 offloaded 图片内容既不附带也没有占位。
- 影响范围：经过 DSH 压缩的长会话；模型可能把“这张图/上述截图”理解为不存在的附件、基于旧文字猜测图像内容，或无法区分图片因压缩和因插件预算而未附带；用户看不到图片被省略的事实。图片字节不应无提示重发可以接受，但静默丢失信息不是正确的历史读取。
- 最小复现：
```js
// 本轮未执行。
import { collectHistoryTurns, formatHistoryContext } from './history.js'
const turns = collectHistoryTurns([{
  role: 'user',
  content: [
    { type: 'text', text: '请参考这张图' },
    { type: 'image', offloaded: true, attachment: { attachmentId: 'sha256:x', bytes: 10 } },
  ],
}])
console.log(formatHistoryContext(turns).text)
// 只得到“请参考这张图”，没有任何 offloaded/图片被省略的说明。
```
- 修复建议：保留 offloaded 图片的数量和提示，不重新发送其字节；使用 DSH 的 offloaded 占位文本或明确写出“N 张历史图片已被上下文压缩省略，未附带”。将 offloaded 与预算未附带分别计数并测试；如果没有文字，占位文案不得声称“没有图片”。
- 复查证据：待修复后复查；本轮未执行 Node。

### F-05 [S4低] 仅历史图片导致失败时，恢复提示让用户移除不存在的当前草稿图片

- 层级：人或 agent 使用习惯
- 严重程度：S4低（失败本身按设计发生，用户仍可切换模型；提示给出的首选恢复动作无效，影响有限）
- 状态：OPEN
- 位置：[index.js:161–163](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L161-L163>) 的图片能力预检错误文案，以及 [index.js:370–375](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L370-L375>) 的图片预算错误文案；[client.js:1234–1242](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L1234-L1242>) 只显示历史消息/图片数量，不提供排除历史图片的入口。
- 触发条件：当前草稿没有图片，选中历史含图片；术语化模型显式声明仅文本，或模型/提供方因历史图片数量/字节/像素预算拒绝请求。`historyHasImages` 仍为 true，调用在模型前失败或流式失败；错误提示包含“移除图片后重试”“减少或压缩当前草稿图片”“移除当前草稿图片只术语化文字”，但当前草稿没有可移除图片，且历史图片自动进入请求。
- 实际证据：静态路径：`historyHasImages = selectedHistory.some((turn) => turn.images.length > 0)` 在 [index.js:436](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L436>)；预检在 [index.js:437](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L437>)，错误文案在 [index.js:162](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L162>)；提供方预算错误在 [index.js:371](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L371>)。对应测试 [history.test.mjs:297–305](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L297-L305>) 仅验证文本模型拒绝历史图片，没有断言历史图片在预算失败时的恢复路径。
- 影响范围：历史含图、当前草稿为纯文字的用户；在文本模型下只能换模型或放弃术语化，错误文案却建议移除当前草稿图片。该限制本身可能是合理的产品选择，但错误/恢复路径应可达且可理解。
- 最小复现：在含历史图片的 live 会话中不附加当前图片，输入纯文本，选一个仅文本术语化模型；返回的错误会包含“移除图片后重试”，但输入框无图片可移除，历史图片也不能在界面排除。
- 修复建议：当 `currentImageCount === 0` 且失败仅来自历史图片时，改写错误为“切换到支持图片的模型，或使用不参考历史图片的选项/原生发送”；如果需要保留历史图片能力，可在调用前提供“排除历史图片”开关并把它纳入快照、摘要和测试。至少不要在仅历史图片时提示移除当前草稿图片。
- 复查证据：待修复后复查；本轮未执行模型/接口请求。

## 6. 覆盖矩阵

| 类别 | 具体路径/场景 | 执行检查（命令或操作） | 结果与证据 | 结论 |
|---|---|---|---|---|
| 主要路径 | 当前 live 会话 → `deriveMessages()` → 相关性筛选 → 两阶段模型请求；用户连续多次术语化 | V1 读取 [index.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js>)、[history.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js>)、[client.js](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js>) 和相关测试；V2 读取证据 JSON/截图 | 路径存在；每次请求重新读取；但 F-01 可使匹配旧轮缺失；实现者真实记录仅隔离 mock 模型 | 失败（F-01），未独立实测 |
| 关键边界 | 12000 字符/6 轮/2000 字符预算，最近 2 轮，长消息，当前草稿图片上限，历史图片 4 张及字节预算，offloaded 图片 | V1 逐行核对 [history.js:125–238](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/history.js#L125-L238>)、测试 [history.test.mjs:96–153](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L96-L153>) | F-01 静态确定；F-04 缺少 offloaded 说明；多历史图片与真实 DSH 预算未独立执行 | 失败（F-01、F-04），其余未验证 |
| 异常/失败路径 | 缺失/关闭 live 会话、`deriveMessages()` 抛错、缺少会话服务、非法 `sessionId`、无 `sessionId` 旧客户端、模型文本能力/图片预算失败 | V1 核对 [index.js:72–98](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L72-L98>)、[index.js:429–514](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L429-L514>)、[history.test.mjs:246–305](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L246-L305>) | 失败关闭路径在代码中存在；测试断言自报未运行；F-05 的历史图片恢复提示无效 | 未验证（静态路径成立，F-05 OPEN） |
| 相关部分衔接 | 客户端 `sessionId` 传递与快照、`ctx.sessions.get` live 语义、`deriveMessages()`、DSH source.kind 与图片 `offloaded` 语义、图片引用对象、两阶段提示词边界、打包导出 | V1 核对 [client.js:202–221](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L202-L221>)、[DETAIL.md:21–28](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/docs/DETAIL.md#L21-L28>)、[package.json:10–24](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/package.json#L10-L24>)；V3 核对 DSH 源码 | DSH 接口形状基本匹配；F-02 跨轮归属和 F-03 会话绑定问题成立；未运行真实 Host | 失败（F-02、F-03） |
| 人的典型流程 | 打开弹窗、查看历史提示、两阶段状态、取消/重试、编辑结果、显式发送、图片上传门控 | V2 读取 [2026-12-27-history-dialog.png](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/assets/terminologize/2026-12-27-history-dialog.png>)，V1 核对 [client.js:956–1136](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L956-L1136>)、[client.js:1227–1361](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/client.js#L1227-L1361>) | 截图可见历史摘要和结果编辑框；未独立操作当前快照的 DSH 页面；历史图片无排除入口（F-05） | 未独立验证（证据截图可见） |
| agent 典型流程 | `POST /auraf-terminologize` 请求体、NDJSON `context`/`phase`/`result`/`error` 顺序、旧客户端无历史路径 | V1 核对 [index.js:379–515](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/index.js#L379-L515>)、[history.test.mjs:229–270](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/history.test.mjs#L229-L270>)、[client.test.mjs:216–263](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/test/client.test.mjs#L216-L263>) | 协议代码和测试断言存在；本轮未执行 HTTP/Node，跨会话绑定不成立（F-03） | 未验证（静态协议检查） |

## 7. 已执行检查

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 / 证据位置 |
|---|---|---|---|---|
| V1 | 固定快照根目录 | `read` / `glob` / `grep` 只读检查 `terminologize` 源码、测试、文档、locale、证据页与 JSON | 不适用（只读工具无 shell 退出码）；读取完成 | 源码、测试、文档和证据内容核对；发现 F-01 至 F-05；未执行测试 |
| V2 | 固定快照根目录 | `read_image` 打开 `2026-12-27-history-dialog.png` | 成功读取图像；图中显示“本次会参考当前会话中 6 条相关历史消息（含 1 张历史图片）。”和已完成的两阶段、可编辑结果 | 仅证明该证据图片存在且与摘要叙述一致；不是对当前快照的独立浏览器执行 |
| V3 | DSH 0.4.0-rc.1 安装目录 | `read` / `grep` 核对 `dsh-session`、`dsh-llm`、`dsh-attachment`、`dsh-schedule`、`dsh-goal-round-driver`、`dsh-app-boot` 源码 | 不适用；读取完成 | 验证 `deriveMessages()`、`ImageBlock.offloaded`、`maxImagesPerMessage`、schedule/goal user 消息来源及 DSH 兼容范围实现；支撑 F-02、F-04、F-03 的外部行为依据 |
| V4 | 固定快照根目录 | `read` 尝试读取 `.git/HEAD`，`glob` 检查 `.git` 元数据 | 读取失败：`cannot resolve ...\\.git\\HEAD: a parent path segment is not a directory` | 快照工作副本没有可读的 `.git` 元数据；提交、dirty 状态和指纹无法由本审查独立重算 |

**本轮未执行：** `node --check`、`node --test`（包括证据列出的六个测试文件）、`git diff --check`、SHA-256/指纹重算、真实 DSH 浏览器操作、真实模型调用、live 页面点验。本会话只有只读 `read`/`glob`/`grep`/`read_image`/`send_message`/`skill` 等工具，没有 shell 或命令执行工具。实现者证据页中的“50/50 通过”及其真实会话记录属于实现者自报，不计为独立执行证据。

## 8. 残余风险与未验证项

| ID | 项目 | 未验证/无法复现的原因 | 可能影响 | 下一步验证 | 对交付的影响 |
|---|---|---|---|---|---|
| R1 | 快照提交、dirty 状态、父代理记录的 git diff 指纹 | 快照内没有可读 `.git`；本会话无 shell/哈希工具 | 无法独立证明当前被审代码就是基线 `dcaefac...` 加上所声称未提交改动；快照同一性只依赖委托方说明 | 父代理提供可读的基线快照或离线 diff，并用哈希工具核对 `target_fingerprint` | 阻断审计可核验性 |
| R2 | 自动化测试与真实 DSH 主路径 | 本轮没有命令执行工具；未运行 `node --test`、`node --check`、真实 Host 或浏览器；现有证据为自报 | 代码级分析无法确认测试在冻结快照上通过；行为和异常路径的实际结果未独立验证 | 在隔离临时目录对冻结快照运行六个测试文件、最小复现 F-01/F-02/F-04，并记录退出码；在 DSH 0.4.0-rc.1 隔离实例复跑真实多轮会话 | 阻断独立验证闭环 |
| R3 | 工作区历史及其他范围外历史 | 证据页第 84 行明确仅实现当前 live 会话；`deriveMessages()` 只读当前会话模型可见历史；未读取工作区历史、其他会话、cold 会话、被压缩删除的旧消息 | 第一条用户要求中的“工作区历史”未实现；长会话压缩后早于压缩点的历史可能不可见；跨会话历史不可用 | 确认本轮验收是否仅限当前会话；若要满足完整第一条要求，补充工作区与会话历史的读取设计、权限和验收 | 对本轮最低门槛非阻断，但对较广原始要求是实际缺口 |
| R4 | 多张历史图片、字节/数量预算和附件异常 | 真实 DSH 证据只覆盖一张历史图片；多张历史图片、图片预算裁剪、当前图片与历史图片组合、附件缺失/损坏/权限失败未在真实 Host 实测 | 真实模型可能因请求图片预算失败；错误恢复或通过原稿图片的优先级可能不符合预期 | 在隔离 DSH 中用多图历史、当前图片+历史图片、接近 `maxImagesPerMessage` / `maxMessageImageBytes`、缺失附件分别复跑并记录模型请求 | 非阻断的未验证风险；涉及图片正确性 |
| R5 | 真实模型质量、性能与超长会话 | 证据只用本地 loopback mock 模型；没有调用真实 `deepseek-account / deepseek-flash` 或其他真实视觉模型；没有测量超长会话扫描成本 | 真实模型是否实际利用历史、是否受无关近轮影响、延迟/用量和超长会话卡顿未测；旧评测未重跑 | 使用真实模型盲评/历史回归集；用长会话计时和内存测量验证 `deriveMessages()` 扫描与 12000 字符预算 | 非阻断的残余风险；不能把 mock 证据当作真实模型质量证明 |
| R6 | live 部署与冻结快照的一致性 | 证据只记录隔离 DSH 环境和 live 运行时文件同步；本轮无法读取 live 安装目录，且证据页称 live 保留的 `engines.dsh` 与快照 [package.json:5](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/packages/terminologize/package.json#L5>) 的 `>=0.3.0-rc.1 <0.4.0` 字面不同；live UI 未点验 | live 用户实际加载的文件、UI 可见历史和快照行为可能不完全相同；部署一致性未证明 | 由父代理核对 live 运行时文件哈希、package.json、DSH 版本与冻结快照；在已登录 live 页面刷新后做一次只读/非破坏性点验 | 非阻断但影响实际交付确认 |

本次审查未收到任务树/任务 ID，未调用 Timeline，未写入任何文件或配置。实现者证据页的 [限制章节](<E:/temp/aura-review-eval/terminologize-history-2048/aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md#L81-L87>) 已披露 mock 模型、单张历史图片、无 live UI 点验及工作区历史未实现；这些披露不替代本轮独立运行或修复。