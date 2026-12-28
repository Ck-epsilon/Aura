---
review_contract: aura-deep-review-v2.1
verdict: BLOCK
target_commit: 804558dfe22f1029b97a08cb245b34ba57e2d385
target_snapshot: E:\temp\aura-review-eval\terminologize-804558d
target_fingerprint: sha256:4c033e36d0679c5cbdb4a382742a27ca5ba6a1ae2cd13c9c1e80615605b8bd1c
target_kind: runnable
runtime_checks: 13
real_entry_checks: 9
failure_probes: 6
layers:
  correctness: fail
  excellence: pass_with_risks
  elegance: pass
  usage_habits: pass_with_risks
open_blockers: 1
residual_risks: 4
---

# 深度独立审查报告

## 0. 结论与需求映射

**结论：BLOCK。** 定向复核确认 F-04：在 3 轮、每轮 user/assistant 各 2000 字符的合法会话中，最近两轮先消耗 8192/12000 字符预算，剩余 3808 字符小于最旧相关轮约 4096 的 cost，最终只返回 `[1,2]`，唯一相关历史被丢弃。这直接违反 R4“至少读取当前会话历史中与用户本次输入有关的部分”，新增 S2高 阻断项 F-04。此前验证通过的设置、图片、历史主路径和 live 配置仍成立；F-01、F-02 为 S3，F-03 为环境限定的 S4。

审查对象冻结情况：

- 快照：`E:\temp\aura-review-eval\terminologize-804558d`
- `HEAD`：`804558dfe22f1029b97a08cb245b34ba57e2d385`
- 父提交/委托基线：`dcaefac7d292614252d112b84778960d52b9c6f0`
- 审查前后 `git status --porcelain=v1`：均无输出，工作树干净
- 原始 `git diff --binary dcaefac... 804558d`：201020 字节，SHA-256 `4c033e36d0679c5cbdb4a382742a27ca5ba6a1ae2cd13c9c1e80615605b8bd1c`
- `git log` 表明 `dcaefac` 是“draft images and model settings”提交，`804558` 是“read relevant current-session history”提交；本轮同时审查这两项功能及交接，指纹按委托指定的 `dcaefac..804558` 计算。

### 原始要求（逐字）

> R1（2026-12-27 19:23）：我想确认当前项目里“术语化”功能的实际行为、可用性和实现方式。这里指项目或产品中的“术语化”功能，不是泛泛的术语学概念。请按当前工作区或项目的最新实现、配置，以及你能访问到的代码和文档核查；默认以我当前使用的环境为准，若不同环境或版本行为不同，请注明差异。无法确认的地方请明确写出并说明原因，不要凭术语学常识或印象补全。请逐条回答，先给结论，再给依据；能定位到具体文件、配置项、调用链或文档时请注明。
>
> 1. 术语化是否会参考会话历史？是否会参考工作区历史？请分别说明读取哪些内容、读取范围或时间范围、是否会在后续请求中复用、是否受设置或权限控制，以及对本次结果有什么影响。若两类历史都不读取，也请明确说明。
> 2. 我这边发现携带图片时术语化无法使用，目标是带图片的输入也能正常发起术语化并获得可用结果。请定位失败发生在哪一层，例如入口限制、请求组装、模型能力或配置问题，并说明是稳定复现还是特定图片或环境才会出现。请给出最小可行修复方案和验证方式；如果当前环境允许你直接修改项目，在确认不影响现有行为的前提下做最小修复并验证，否则列出具体改动点。若某类图片或模型确实不支持，请说明限制、如何给出明确提示，以及可用的降级方式，不能让请求静默失败。
> 3. 术语化现在是否使用用户的默认模型？请区分用户默认模型、工作区默认模型和功能固定或指定模型；说明当前实际调用的是哪个、在哪里决定、是否可配置以及配置优先级。
> 4. 术语化采用什么任务范式，是否存在固定或标准的流程？请结合当前实现说明输入、主要处理步骤、输出形式和适用边界，并区分这是产品内约定还是外部通用标准。必要时用一个简短例子走一遍完整流程，但不要把通用术语学方法当成项目事实。
>
> 最后请把“已确认的当前事实”“尚不能确认的部分”“需要修改或配置的地方”分开列出。不要泛泛介绍术语学，也不要改动与这四个问题无关的功能。

> R2（2026-12-27 19:58）：在术语化插件的设置中新增可配置术语化模型及推理强度。我想用的是deepseekv4.1flash，推理强度为max。修好之后也帮我设置好吧

> R3（2026-12-27 20:30）：我需要术语化功能可以读取会话历史和工作区历史和图片，这个功能是否实现了呢？

> R4（2026-12-27 20:33）：我需要实现，因为用户会在一次会话中多次使用术语化功能。至少需要实现读取当前会话历史中和用户本次输入有关的部分的能力

### 需求映射

| 原始要求 | 预期可观察结果 | 实际结果 | 结论 | 证据 |
|---|---|---|---|---|
| R1 | 可从代码、配置和文档确认当前术语化的历史、图片、模型和流程，区分环境差异 | `DETAIL.md`、`README.md`、`history.js`、`index.js`、`client.js` 给出两阶段流程、历史来源、图片传递、模型设置和限制；本轮以真实 DSH 行为核对。旧版/压缩/真实模型差异仍需按限制阅读 | 通过（功能事实可定位；完整用户答复本身不在代码快照评审对象内） | `packages/terminologize/docs/DETAIL.md:21-63`；V2–V13；第 8 节 |
| R2 | 术语化设置中可选模型和推理强度，保存后生效，并设置用户指定值 | 真实设置页可选模型和强度；UI 保存 `review-mock/vision-model` + `max` 成功，profile 写入，热重载后 GET 和后续两阶段请求均使用 `max`。live profile 已配置 `deepseek-account/deepseek-flash` + `reasoningEffort: max`；live 配置将 `deepseek-flash` 显示名标为 `DeepSeek-V4.1-Flash` | 通过 | `client.js:652-867`；`index.js:100-240,536-603`；V7、V8、V14 |
| R3 | 读取会话历史、工作区历史及图片 | 读取当前 live 会话历史及可用历史图片已实现；工作区历史、其他会话、cold 会话和跨工作区历史未实现。历史图片在文本模型下会省略，见 F-02 | 部分满足（按 R4 的“至少当前会话”最低范围，R3 完整范围未达到） | `index.js:80-98,450-473`；`history.js:144-283`；`DETAIL.md:21-28,90-98`；V5、V6、V9 |
| R4 | 至少当前会话中与本次输入有关的历史能进入术语化；同一会话可多次使用 | 真实 4 轮会话中，旧“蓝鲸计划”轮次与最近 2 轮进入两阶段；同一会话发送第一份结果后再次术语化，能读取新增历史。但 V16 证明 3 轮长消息会话会在 12000 字符预算下丢弃最旧相关轮次，最终只保留 `[1,2]` | 失败（违反“至少读取相关部分”的最低要求；F-04 阻断） | V5、V12、V13、V16；`history.js:169-195` |

## 1. 是否正确

### 检查了什么

- 通读变更文件及调用方：`history.js`、`index.js:394-534`、`client.js:117-221,652-867,869-1432`、`prompts.js`、`package.json`、两份 locale、`DETAIL.md`、`README.md`、`compat.md` 和新增证据文档。
- 在快照上运行语法检查、6 个术语化测试文件、`git diff --check` 和主题护栏；详见第 7 节。
- 在 `E:\temp\aura-review-804558d` 创建全新 `DSH_HOME`，使用 DSH 0.4.0-rc.1、Node v24.22.3、本地 loopback mock 模型，真实启动 `dsh web` 并通过 Headless Chrome 打开真实页面，运行真实输入、附件、设置保存、术语化、发送和二次术语化流程。
- 定向复核父代理指出的最坏合法输入：3 轮、每轮 user/assistant 各 2000 字符，草稿只匹配最旧一轮，验证 `selectRelevantHistory` 默认结果，并用 `recentTurns:0`、`recentTurns:1` 对照。

### 结论与依据

主要真实入口结论成立：

1. **当前会话历史读取接通。** `readSessionMessages()` 通过 `ctx.sessions.get(sessionId)` 读取 live 会话的 `deriveMessages()`；选择的轮次同时进入两阶段请求，并带随机输入边界。V5 中真实 4 轮会话后，弹窗显示“本次会参考当前会话中 6 条相关历史消息”，mock 两阶段请求均包含“蓝鲸计划”内容，不含 DSH 注入的 AGENTS.md、技能目录、运行时上下文或“午饭”轮次。
2. **历史图片链路成立。** V6 中真实附件 PNG 进入历史后，纯文本草稿术语化的弹窗显示“含 1 张历史图片”，两阶段 mock 请求各包含 1 个 `image_url`；V12 在当前草稿也附加图片时，两阶段各包含 2 个 `image_url`，文本顺序标注正确。
3. **当前草稿图片对文本模型仍正确拒绝。** V10 中弹窗 error，显示“当前术语化模型……未声明支持图片输入……”，模型请求数为 0；切回视觉模型后成功。
4. **专属模型与强度设置真实生效。** 设置页保存后 GET 返回 `effective.reasoningEffort: "max"`，profile 写回；热重载后的两阶段请求使用 `vision-model` + `max`；切到文本模型也实际生效。
5. **重复使用成立。** V13 中同一会话先术语化、显式发送，再发起第二次术语化；第二次读取到 6 条历史消息和 2 张历史图片，两阶段各收到 2 个 `image_url`。
6. **历史和设置错误路径基本成立。** 缺失 session 返回明确 NDJSON 错误且不调用模型；非法 sessionId、空草稿和错误 HTTP 方法返回明确 400/405（V11）。

**阻断问题 F-04：** `selectRelevantHistory` 的预算选择按“最近 2 轮优先”占用字符预算；3 轮各 2000 字符的合法会话中，最近两轮先占 8192，剩余 3808 小于最旧相关轮的 4096，循环对最旧轮执行 `continue`，最终不包含任何与草稿相关的内容。`recentTurns:0` 对照只选出最旧轮，证明该轮确实通过相关性门槛，因此失败不是相关性算法判断错误，而是预算/优先级导致相关轮次被丢弃。

### 反例与最坏输入

| 来源/分支 | 构造的合法输入或触发方式 | 实际命令/操作 | 观察结果 | 是否满足承诺/可恢复 | 证据 |
|---|---|---|---|---|---|
| 长消息预算饿死（F-04） | 3 轮会话，每轮 user/assistant 各 2000 字符；草稿“蓝鲸计划的验收标准怎么补充？”匹配最旧轮；默认 `maxChars=12000`、`recentTurns=2` | V16：对 804558d 的 `selectRelevantHistory` 直调，构造 6 条 message；默认、`recentTurns:0`、`recentTurns:1` 三组对照 | `messageLengths` 全为 2000；默认 `selectedIndexes=[1,2]`，`oldestRelatedIncluded=false`；`recentTurns:0` 选 `[0]`；`recentTurns:1` 选 `[0,2]` | 不满足：唯一相关轮在最旧的正常预算场景被丢弃；该项不进入模型，用户无提示；F-04 | V16；第 7 节完整命令与原始输出 |
| 无关最近历史（F-01） | 会话依次发送“蓝鲸计划……”“今天午饭吃什么？”“图片上传预算……”“先聊一下天气吧。”，草稿只谈蓝鲸计划 | V5：真实 UI 4 轮后触发术语化 | 选择的 6 条消息包含蓝鲸计划轮、图片上传预算轮、天气轮；“午饭”被排除。弹窗写“6 条相关历史消息”，mock 两阶段收到图片上传预算/天气等无关近期轮次 | 部分满足：相关旧轮次能被带入，但“相关”表述与发送内容不完全一致，见 F-01 | V5；`mock-requests.jsonl` |
| 历史图片 + 文本模型（F-02） | 当前草稿无图片，历史中有 1 张图片；专属模型 `review-mock/text-model` | V9：真实设置切换后触发术语化 | 状态 `done`；弹窗只写“4 条相关历史消息”，无历史图片或省略提示；两阶段 mock 请求只有 text 内容，无 `image_url` | 部分满足：请求不失败且有文本历史，但历史图片被静默忽略，见 F-02 | V9；`ui-text-history-fallback.mjs`；`mock-requests.jsonl` |
| 当前草稿图片 + 文本模型 | 当前草稿附加 1 张图片，专属模型 text-only | V10：真实文件输入后触发术语化 | 状态 `error`；显示“当前术语化模型“Review Text Only”未声明支持图片输入……移除图片后重试；也可以直接使用原生发送”；无新增模型调用 | 满足：明确失败、无静默、给出移除图片/原生发送/切模型退路；随后切回视觉模型成功 | V10；`ui-text-current-image-reject.mjs` |
| 当前图片 + 历史图片同时存在 | 历史第 1 轮有图片，当前草稿再附加图片；视觉模型 `max` | V12：真实 UI 触发术语化 | 弹窗显示“本次会连同 1 张图片一起理解”及“含 1 张历史图片”；两阶段各 2 个 `image_url`，文本顺序标注正确 | 满足 | V12；`ui-combined-image-term-2.mjs` |
| 缺失/非法 session | `sessionId: 42`；不存在的 session；空草稿；GET | V11：真实 Host 路由 fetch | 400“会话标识无效”、200 NDJSON“无法读取当前会话历史：当前会话尚未就绪或已经关闭。请刷新页面后重试。”、400“草稿为空”、405“仅支持 POST”；无模型调用 | 满足（协议层）；UI 错误态由 V10 验证同一分支渲染 | V11；`ui-failure-probes.mjs` |
| 重复术语化与发送 | 同一会话先术语化并发送，再发起第二次术语化 | V13：真实 UI | 第一次发送后弹窗关闭、composer 清空；第二次仍成功，弹窗显示“6 条相关历史消息（含 2 张历史图片）”；两阶段各 2 个 `image_url` | 满足 | V13；`ui-repeated-use.mjs` |
| 无历史/旧客户端 | 无 `sessionId` 的旧请求；无历史的新会话 | 仅 V2 单元测试和代码检查；真实新会话未单独重跑 | 单元测试断言无 sessionId 走旧路径、无历史不产生 context 事件；`readSessionMessages` 对 null 返回空数组 | 未在真实入口复验；列为第 8 节 R3 | `history.test.mjs:377-388`；`index.js:80-81` |
| 大小/失败边界 | 文字 >1 MiB、72 MiB 请求、非法图片、上传未完成、模型图片预算拒绝 | V2 单元测试/已有证据；未全部在真实 UI 重跑 | 单测均通过；真实请求中未触发 72 MiB 或上传失败分支 | 未全部实际验证；非本轮核心主路径，列第 8 节 R3 | `image.test.mjs`、`client.test.mjs`、V2 |

### 修复状态与剩余风险

本轮为首次审查，未收到修复稿。F-04 状态为 OPEN、S2高，是当前唯一阻断项；F-01、F-02 为 OPEN（S3）；F-03 为 OPEN（S4、环境限定，当前 live 含主题）。无已修复问题，未进行修复复查。真实模型和部分失败边界见第 8 节。

## 2. 是否优秀

### 检查了什么

- 验证 54 项测试在快照上全部通过，并检查测试是否只测 helper：`history.test.mjs` 的 HTTP 测试实际构造 Node `http.createServer`、真实 `fetch`、两阶段 mock stream 和附件准入；`settings.test.mjs` 真正走 profile 配置 editor 写回；`client.test.mjs` 实际解析 NDJSON chunk 边界。
- 核实实现中的失败恢复：缺失/损坏 session、非数组 `deriveMessages()`、无会话服务、非法 sessionId、无 sessionId 旧路径、纯文本模型、附件准入失败、图片预算失败、协议格式错误、重试和取消。单元测试覆盖这些分支；真实 V10/V11 验证当前图片拒绝和 HTTP 错误。
- 核实文档过程性声明：54 项测试、constructivist 96 项检查、diff check、Node 24.22.3、DSH 0.4.0-rc.1，与本轮实际结果一致。
- 检查持久化与热重载：真实 V7 保存设置后 profile 生成插件 config，GET 回读正确；V8 热重载后实际模型请求使用新设置。

### 结论与依据

实现未停留在演示或假依赖层：

- 真实验证了 `DSH 0.4.0-rc.1` Host、Web UI、文件附件、真实设置页和真实会话历史；不是仅靠 fake ctx。
- 两阶段都收到历史文本和历史图片，历史文本明确放在随机边界内；注入的系统/开发者上下文在真实会话中被排除。
- 设置写回、保存后热重载、优先级（专属模型 > 共享默认；显式强度 > 共享默认强度）均成立。
- F-02 是优秀度上的主要缺口：对无法使用历史图片的模型，当前实现选择静默省略，未把“历史图片未使用”作为事件或提示暴露给用户。
- F-04 进一步说明历史选择算法没有对合法长消息输入做预算饥饿防护；“最近 2 轮优先”在默认预算下可能挤掉唯一相关历史。
- 真实 `deepseek-account` 未被调用；验证使用本地 OpenAI-compatible mock，不能证明真实模型对历史文本/图片的利用质量、延迟和 token 消耗。证据文档已注明，没有把 mock 结果冒充真实模型验收。

### 修复状态与剩余风险

F-04、F-02、F-01 均为 OPEN；无已修复项。真实模型和部分未验证边界见第 8 节。

## 3. 是否优雅

### 检查了什么

- 检查 `history.js` 的职责：纯函数 `collectHistoryTurns`、`selectRelevantHistory`、`formatHistoryContext`，与 `index.js` 的 URL 处理、模型设置、两阶段调用分离。
- 检查不变量：历史文本始终经随机 nonce 的 `HISTORY` 边界包装；输出标记与输入边界使用独立随机量；当前草稿图片始终位于历史图片之前；当前草稿图片和历史图片共用一次 `admitPromptContent` 之外的只读引用，不重复准入；文本与图片预算在同一个 `formatHistoryContext` 中处理。
- 检查数据和配置归属：设置只写回术语化插件行，不写共享默认；运行时配置从 `readConfiguredSelection(config)` 读取，没有另建持久化副本；前端只通过 GET/POST 设置契约。
- 检查文档结构：`DETAIL.md` 按入口、流程、历史、失败、设置、边界组织，与代码路径对应；新增 evidence 文档说明真实实验条件和未验证项。

### 结论与依据

结构总体清楚，复杂度与用途相称：

- 历史筛选和格式化集中在单模块，Host 不把实现散落在路由各处；客户端只负责生成 sessionId、展示服务端 `context` 事件和保存设置。
- 两阶段请求共享同一组模型选择/图片构建逻辑，没有重复请求组装。
- 历史按每次请求重读，没有发现独立于当前行为的第二套持久化历史副本。
- `selectRelevantHistory` 的优先级与预算循环缺少“必须保留至少部分相关历史”的约束，导致 F-04；这不是命名/风格问题，而是算法不变量缺失。该问题已在 F-04 记录，不重复计为独立优雅问题。
- 需保留的维护风险：`DIALOGUE_SOURCE_KINDS` 是 DSH `compaction-basic` 私有常量的手工副本；DSH 新增正式对话来源时，本插件可能漏收。该风险不是当前已确认缺陷，但应在升级流程中回归。

### 修复状态与剩余风险

本层无独立于 F-04 的 OPEN 结构缺陷；F-04 已在正确性层阻断。维护风险和版本兼容见第 8 节 R4。

## 4. 是否符合人和 agent 的使用习惯

### 检查了什么

- 人的入口：真实点击“术语化”按钮、打开模态、阅读阶段状态、读取历史提示、编辑结果、发送结果、再次打开设置、保存设置、切回会话。
- 错误反馈：真实触发 text-only 当前图片错误；真实触发缺失/非法 session 的 Host 错误；检查弹窗是否保留原稿和图片、是否提供重试/关闭/移除图片/切模型/原生发送退路。
- 设置页：真实打开“设置 → 术语化”，读取模型/强度下拉框，保存并观察当前生效摘要和保存成功提示。
- agent/协议契约：`POST /auraf-terminologize` 的 NDJSON 事件顺序（`context` 可选，随后 `phase reframe`、`phase sharpen`、`result`/`error`）；400/405 JSON 错误；`POST /auraf-terminologize/settings` 的 GET/POST JSON 契约；两阶段模型请求的消息结构。

### 结论与依据

**人的流程：** 入口和设置页可发现，真实 UI 中“术语化”按钮、模型/强度下拉框、当前生效文案和结果编辑器均出现。真实术语化完成后，历史提示和图片提示清楚；发送成功后弹窗关闭、composer 清空；同一会话再次术语化可继续使用历史。

**失败恢复：** 当前草稿图片配文本模型时，用户得到明确中文原因和三个可行退路；切回视觉模型后成功，说明恢复动作确实可执行。缺失 session 的 Host 错误给出刷新页面提示；非法 sessionId/空草稿为参数错误。**F-04 则没有给用户任何“相关历史被丢弃”的提示**，用户只能看到最近消息仍被使用，无法知道旧的相关轮次未进入模型。

**agent 契约：** NDJSON 事件顺序、错误类型、模型选择和图片内容均可通过真实 Host 请求和 mock 记录核对；两阶段稳定使用不同输入 nonce，输出只返回最终阶段正文。

**F-03 环境限定问题：** 在只安装术语化插件的隔离 DSH（没有 `@aurafolio/theme`）中，结果完成后发送按钮的 DOM 文案是“发送”，但深色主题下 `.auraf-term-send` 使用 `color: var(--auraf-on-accent)`，该变量未定义，按钮看起来是空白色块；证据截图（包括快照自带截图和我本轮截图）均可见。live profile 已加载 `@aurafolio/theme`，主题源码定义了 `--auraf-on-accent`，因此当前用户 live 环境未复现；这不作为当前环境阻断项，但属于插件独立运行的可用性缺陷。

### 失败分支与恢复核对

| 分支来源 | 触发方式与合法输入 | 实际命令/操作 | 观察到的文案/行为 | 建议恢复动作可执行？ | 结论/证据 |
|---|---|---|---|---|---|
| 长消息预算丢弃相关历史（F-04） | 3 轮各 user/assistant 2000 字符；草稿匹配最旧轮；默认 12000 字符预算 | V16 直调 `selectRelevantHistory` | 默认只返回最近 `[1,2]`，最旧相关 `[0]` 未入选；无 UI/context 事件提示；`recentTurns:0` 能选出 `[0]` | 否：用户没有可操作恢复路径，只能缩短最近消息或改设置（当前无设置） | 阻断；F-04；V16 |
| 当前图片 + text-only 模型 | 当前草稿附 1 张 PNG，专属 `text-model` | V10 真实 UI | 弹窗 error：“当前术语化模型“Review Text Only”未声明支持图片输入……移除图片后重试；也可以直接使用原生发送”；模型请求 0 | 是：切回视觉模型后 V8/V13 成功 | 通过；V10 |
| 历史图片 + text-only 模型 | 历史有 1 张图片，当前草稿仅文字，专属 `text-model` | V9 真实 UI | 弹窗 done；“4 条相关历史消息”无图片/省略提示；mock 两阶段无 `image_url` | 部分：切换视觉模型可恢复，但当前错误没有被提示，见 F-02 | 缺陷；V9 |
| 缺失/非法会话 | `sessionId: 42`、不存在 session | V11 真实 Host | 400“会话标识无效”；200 NDJSON“无法读取当前会话历史：当前会话尚未就绪或已经关闭。请刷新页面后重试。” | 是：消息建议刷新，UI 错误态由 V10 验证 | 通过（协议层）；V11 |
| 空草稿/错误方法 | `text: "   "`；GET | V11 真实 Host | 400“草稿为空”；405“仅支持 POST” | 是 | 通过；V11 |
| 上传中/失败、附件格式/像素/字节预算、模型拒绝图片、发送失败、无效配置/不支持强度 | 对应 unit/已有证据路径 | 本轮截止前未全部真实 UI 触发 | 单测/证据覆盖；未取得完整实时 UI 复现 | 未验证；列入第 8 节 R3 | 未验证（不阻断本轮主路径） |

### 修复状态与剩余风险

F-04 OPEN（S2高、阻断）；F-03 OPEN（环境限定、S4）；F-01、F-02 OPEN（S3）。本轮已验证的主要失败分支中，当前图片 text-only、缺失/非法 session 和空草稿均有明确反馈；F-04 的预算失败没有提示，需修复后重新验证。

## 5. 问题清单

### F-01 [S3中] 最近两轮无条件纳入并统称“相关历史”

- 层级：正确
- 严重程度：S3中。核心术语化入口和输出仍可用，且实现文档承认“最近 2 轮优先”，但用户看到的“相关历史消息”包含并不匹配草稿的近期内容；会把无关近期文本或图片送入专属模型，影响结果质量和用户对数据范围的预期。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/history.js:169-195`；`aura-folio/packages/terminologize/client.js:133-138`；`aura-folio/packages/terminologize/docs/DETAIL.md:25`；`aura-folio/README.md:32`
- 触发条件：会话最近两轮与本次草稿无语义关联，但较早存在相关轮次。
- 实际证据：V5 实际 4 轮会话的最后两轮是“图片上传预算……”和“先聊一下天气吧。”，草稿是“请改写：蓝鲸计划的验收标准怎么补充？”；真实弹窗写“本次会参考当前会话中 6 条相关历史消息”，mock 两阶段请求中确实包含这两轮，只有较早的“蓝鲸计划”轮次与草稿匹配，午饭轮次被排除；但“6 条相关”与实际内容范围不一致。
- 影响范围：所有使用术语化的会话；尤其设置了独立模型/提供方时，最近无关内容会被发送给该模型，且用户无法从 UI 区分“最近轮次”和“语义相关轮次”。
- 最小复现：在真实 DSH 会话中依次发送“我们正在推进蓝鲸计划……”“今天午饭吃什么？”“图片上传预算……”“先聊一下天气吧。”，输入“请改写：蓝鲸计划的验收标准怎么补充？”，点击术语化；核对弹窗“6 条相关历史消息”和 `mock-requests.jsonl` 中两轮无关内容。
- 修复建议：二选一最小方向：仅将达到相关性阈值的最近轮次计入“相关”，或在 `context` 事件/UI/文档中分开计数并明确显示“最近 2 轮 + 相关历史”，不要把无条件近期内容统称“相关”。若以隐私/最小上下文为目标，应优先只发送相关轮次。
- 复查证据：待修复后复查。

### F-02 [S3中] 历史图片在 text-only 模型下被静默省略，用户与模型均得不到省略提示

- 层级：正确
- 严重程度：S3中。当前草稿图片仍受严格保护，文本历史和文本结果仍可用，未造成入口不可用或数据损坏；但历史图片是用户明确要求读取的输入类型，当前正常支持的文本模型配置会静默忽略它，违背“不能静默失败/需明确提示”的交付要求。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/index.js:461-463`；`aura-folio/packages/terminologize/history.js:167-180,215-283`；`aura-folio/packages/terminologize/client.js:133-138`；`aura-folio/packages/terminologize/docs/DETAIL.md:27,98`
- 触发条件：会话历史含未 `offloaded` 图片，当前草稿只有文字，用户把专属模型选择为明确声明 `inputModalities: ['text']` 的模型。
- 实际证据：V9 真实 UI 中状态为 `done`，弹窗只显示“本次会参考当前会话中 4 条相关历史消息。”，无“历史图片”或省略提示；两阶段 mock 请求的类型均为 `text`，无 `image_url`。`context` 事件只有 `{messages:4, images:0}`，客户端没有显示忽略原因。代码在 `allowsHistoryImages()` 返回 false 后先清空 `turn.images`，再调用 `formatHistoryContext`，因此历史文本中也没有“历史图片未附带”的提示。
- 影响范围：选择 `deepseek-v4-pro` 等 text-only 模型且会话历史中有图片的用户；表面成功但图片历史实际未参与，用户可能误以为图片已被理解，改写质量也会缺少视觉信息。
- 最小复现：真实会话第 1 轮附加图片并发送“蓝鲸计划的界面截图……”，第 2 轮发送文字；将术语化模型设为明确 text-only 的模型，输入纯文字草稿并触发术语化；观察弹窗仍成功但仅显示消息条数，以及 mock 请求无 `image_url`。
- 修复建议：在 `context` 事件中加入 `imagesOmitted`/原因，由客户端显示“因当前模型不支持图片，历史图片未附带”；或在清空历史图片前保留文本标记“历史图片因模型不支持未附带”。若产品要求历史图片必须参与，则应在该配置下显式拒绝并提供“改用支持图片的模型”或“明确仅用文字继续”的恢复动作，不能静默降级。
- 复查证据：待修复后复查。

### F-03 [S4低] 未安装 AuraFolio 主题的隔离 DSH 中发送按钮文字不可见

- 层级：人的使用习惯
- 严重程度：S4低。只影响未加载 `@aurafolio/theme` 的独立 DSH 环境；当前 live profile 已加载 `@aurafolio/theme`，其源码定义了 `--auraf-on-accent`，未在 live 页面复现。按钮仍可通过 Enter/Ctrl+Enter 或无障碍标签操作，但鼠标用户难以识别发送按钮。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/client.js:574-578`；`aura-folio/packages/theme/client.js:392,494`；`aura-folio/scripts/test-constructivist.cjs:232`
- 触发条件：仅安装术语化插件、未加载 AuraFolio 主题；DSH 深色主题下拉下完成术语化，结果态出现发送按钮。
- 实际证据：真实隔离 DSH 0.4.0-rc.1 + Chrome 中，DOM 的发送按钮文本为“发送”、`aria-label="发送到当前会话"`，截图 `E:\temp\aura-review-804558d\combined-image-flow.png` 与快照证据 `2026-12-27-history-dialog.png` 均显示右下角按钮为白色空白块；CSS `color: var(--auraf-on-accent)` 未提供 fallback。live profile 的 `--dump-config` 显示有 `@aurafolio/theme`，主题代码定义该 token，故当前用户环境未验证到此问题。
- 影响范围：独立安装该插件且没有主题包的 DSH 用户/隔离验收环境；当前 Folio live 环境不受此环境差异影响，但交付包宣称的独立插件能力仍受限制。
- 最小复现：全新 `DSH_HOME`、仅安装 `@aurafolio/terminologize` 与本地 mock 模型，打开真实 Web UI，在深色主题下完成术语化，查看结果态发送按钮。
- 修复建议：给发送按钮使用带 fallback 的前景 token（例如 `var(--auraf-on-accent, var(--dsw-alias-label-primary-inverted))`），并同步更新主题对比度护栏；或明确声明该插件必须随 AuraFolio 主题包一起安装。
- 复查证据：待修复后复查。

### F-04 [S2高] 最近两轮先耗尽字符预算，唯一相关的最旧轮次被丢弃

- 层级：正确
- 严重程度：S2高。合法、现实的长消息会话（3 轮，每轮 user/assistant 各约 2000 字符）中，最旧且与草稿匹配的轮次被默认 12000 字符预算丢弃，最终完全没有读取与本次输入有关的历史内容；直接违反 R4 的最低要求。不是 S1，因为入口和协议仍可用、模型仍能返回结果；但也不是普通低风险边界，因为失败在正常数据量下可重复发生且用户无法获知。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/history.js:5-11,144-195`（`HISTORY_LIMITS.maxChars=12000`、`recentTurns=2`、预算循环 `continue`）
- 触发条件：当前会话有 3 轮；每轮 user 文本约 2000 字符、assistant 文本约 2000 字符；草稿与最旧轮次有足够相关性，最近两轮与草稿无关；使用默认 `maxChars=12000`、`recentTurns=2`。
- 实际证据：V16 在 804558d 快照上直调 `selectRelevantHistory`，6 条 message 长度均为 2000；默认返回 `defaultSelectedIndexes: [1,2]`、`defaultSelectedUserPrefixes: ["今天天气讨论：乙乙乙乙乙","周末计划讨论：丙丙丙丙丙"]`、`oldestRelatedIncluded: false`。对照 `recentTurns:0` 返回 `[0]`，`recentTurns:1` 返回 `[0,2]`，证明最旧轮本身通过相关性门槛。两轮最近 cost 各约 4096，先占 8192；剩余 3808；最旧相关轮 cost 约 4096，`continue` 跳过。
- 影响范围：所有使用默认历史预算且存在较长、轮数较多消息的会话；用户会认为“至少相关历史可用”，实际却只送最近两轮，结果缺少旧决定、约束或上下文，且无 `context` 事件/UI 提示。
- 最小复现：在 `E:\temp\aura-review-eval\terminologize-804558d` 运行如下命令（完整命令与原始输出见第 7 节 V16）：

```powershell
Set-Location 'E:\temp\aura-review-eval\terminologize-804558d'
node --input-type=module -e "import { pathToFileURL } from 'node:url'; const { selectRelevantHistory } = await import(pathToFileURL('E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js').href); const fill=(prefix,ch)=>prefix+ch.repeat(2000-prefix.length); const messages=[{role:'user',content:[{type:'text',text:fill('蓝鲸计划的验收标准怎么补充：','甲')}]},{role:'assistant',content:[{type:'text',text:fill('旧助手说明：','甲')}]},{role:'user',content:[{type:'text',text:fill('今天天气讨论：','乙')}]},{role:'assistant',content:[{type:'text',text:fill('近期回复：','乙')}]},{role:'user',content:[{type:'text',text:fill('周末计划讨论：','丙')}]},{role:'assistant',content:[{type:'text',text:fill('最新回复：','丙')}]}]; const draft='蓝鲸计划的验收标准怎么补充？'; const def=selectRelevantHistory(messages,draft); const r0=selectRelevantHistory(messages,draft,{recentTurns:0}); const r1=selectRelevantHistory(messages,draft,{recentTurns:1}); console.log(JSON.stringify({messageLengths:messages.map(m=>m.content[0].text.length),defaultSelectedIndexes:def.map(t=>t.index),defaultSelectedUserPrefixes:def.map(t=>t.userText.slice(0,12)),oldestRelatedIncluded:def.some(t=>t.index===0),recentTurns0SelectedIndexes:r0.map(t=>t.index),recentTurns1SelectedIndexes:r1.map(t=>t.index)},null,2));"
```

- 修复建议：在字符预算选择阶段保证相关性轮次不被纯 recency 挤掉。最小方向是先从 `maxChars` 中为达到相关性门槛的轮次预留预算，或优先放入相关轮次后再按剩余预算加入最近轮次，并让 `maxTurns`/`maxChars` 的取舍不会丢弃全部相关轮次；同时补充该 3×2000 字符反例为回归测试。不要只在 UI 文案上淡化问题，因为模型实际拿不到相关历史。
- 复查证据：待修复后复查。

## 6. 覆盖矩阵

| 类别 | 具体路径/场景 | 执行检查（命令或操作） | 结果与证据 | 结论 |
|---|---|---|---|---|
| 主要路径 | 真实 DSH Web UI：4 轮会话→点击术语化→两阶段→结果 | V5：真实 Host+Chrome，`ui-session-test.mjs` | 弹窗 done；`history=6`；两阶段 mock 请求带历史文本；排除注入上下文和午饭轮次 | 通过（F-01 限制） |
| 关键边界 | 3 轮各 2000 字符的长消息会话，草稿只匹配最旧轮 | V16：804558d 的 `selectRelevantHistory` 直调，`recentTurns:0`/`1` 对照 | 默认只返回最近 `[1,2]`，最旧相关 `[0]` 被丢弃；`recentTurns:0` 返回 `[0]`；`recentTurns:1` 返回 `[0,2]` | 失败（F-04 阻断） |
| 关键边界 | 当前草稿图片+历史图片；历史图片数量/顺序 | V6、V12、V13：真实文件输入/真实 UI | 历史单图、当前+历史双图均传入两阶段；弹窗计数和顺序标注正确；重复使用仍成立 | 通过 |
| 关键边界 | 纯文本模型遇到当前图片/历史图片 | V9、V10：真实设置切换+UI | 当前图片明确 error 且模型 0 调用；历史图片静默省略且 UI 无提示 | 当前图片通过；历史图片缺陷 F-02 |
| 关键边界 | 非法/缺失 session、空草稿、GET | V11：真实 Host 路由 fetch | 400/200 error/400/405 均返回明确文案，无模型调用 | 通过（协议层） |
| 异常/失败路径 | 模型/附件/协议失败、取消、上传门控、大小限制 | V2/V3 单元测试；部分真实 V10/V11 | 54 测试全通过；真实仅覆盖 text-only 拒绝与 HTTP 错误；上传、72MiB、模型图片预算拒绝未真实触发 | 部分通过；未验证项 R3 |
| 相关部分衔接 | 设置保存→profile 写入→热重载→后续请求；live 配置与源码哈希 | V7、V8、V14 | UI 保存成功；GET 生效 max；后续两阶段 max；live 运行时文件与快照一致；live config 正确 | 通过；真实模型未调用 |
| 人的典型流程 | 设置页打开、保存、结果编辑、显式发送、再次术语化 | V7、V8、V10、V13 真实 Chrome | 设置页、保存提示、模态、发送、二次使用均可用；独立无主题环境发送按钮文字不可见 | 通过主流程；F-03 环境限定 |
| agent 典型流程 | NDJSON 事件顺序、HTTP 状态、请求体/模型参数 | V2、V5–V13；真实 Host+Chrome | `context→phase→phase→result` 正确；两阶段 provider/model/effort 正确；错误返回明确 | 通过（F-02 错误提示缺口） |

## 7. 已执行检查

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 / 证据位置 |
|---|---|---|---|---|
| V1 | `E:\temp\aura-review-eval\terminologize-804558d` | `git rev-parse HEAD`、`git rev-parse HEAD^`、`git status --porcelain=v1`、`git diff --binary --output=<temp> dcaefac... 804558d`、`Get-Item`/`Get-FileHash` | HEAD=`804558...`，parent=`dcaefac...`，status clean；diff 201020 bytes；SHA-256 `4c033e36...b8bd1c` | 冻结对象与委托指纹核对；证据为上述命令输出 |
| V2 | 快照根目录 | `node --version`、4 次 `node --check`、`node --test` 6 个测试文件、`git diff --check` | Node v24.22.3；4 次 check exit 0；tests 54/54 pass，fail 0；diff-check exit 0 | 语法、全部术语化测试和差异格式；`history.test.mjs` 等 6 文件 |
| V3 | 快照根目录 | `node aura-folio/scripts/test-constructivist.cjs` | exit 0；PASS constructivist: 96 real-token contrast checks；lowest 4.58:1 / 5.11:1 | 主题对比度护栏未被本轮破坏 |
| V4 | `E:\temp\aura-review-804558d` | `DSH_HOME=... dsh plugin --profile web add <snapshot package>`；写隔离 profile patch；`dsh --profile web --dump-config`；启动 mock 与 `dsh --profile web --host 127.0.0.1 --port 19451 --no-open` | plugin add exit 0（提示无 `dsh.bundle`，按普通依赖安装，随后在隔离 patch 插入插件行）；Host 打印 `http://127.0.0.1:19451/?token=...`；mock 与 Host 监听成功 | 真实 DSH 0.4.0-rc.1 隔离环境，不触碰 target 工作树 |
| V5 | `E:\temp\aura-review-804558d` | `node ui-session-test.mjs <isolated-url> history-flow-fresh.png`（真实 Chrome 19335） | exit 0；4 轮发送产生 `ACK_FROM_MOCK`；弹窗 `MODAL_STATUS done`、`history=6`；mock 两阶段 term 请求 model=`vision-model`，历史含蓝鲸计划但不含午饭/注入上下文 | 真实入口主要路径、历史读取与 UI 显示；证据 `mock-requests.jsonl`、截图 |
| V6 | `E:\temp\aura-review-804558d` | `node ui-image-history-test.mjs <url> <real-png>`（真实 file input、真实 Chrome） | exit 0；第 1 轮附件发送；第 2 轮文本；术语化 `done`，`history=4`、`historyImages=1`；两阶段各有 1 个 `image_url` | 历史图片通过真实附件链路进入两阶段；证据日志、`history-image-flow.png` |
| V7 | `E:\temp\aura-review-804558d` | `node ui-settings-save.mjs <url>`（真实设置页） | exit 0；下拉选择 `vision-model` 与 `max`；`SAVED true`；GET 返回 `saved`/`effective` 均为 `review-mock/vision-model`、`reasoningEffort:"max"`；profile patch 写入插件 config | 真实设置 UI 保存、持久化与热重载；证据 `/auraf-terminologize/settings` 返回和 profile 文件 |
| V8 | `E:\temp\aura-review-804558d` | `node ui-term-after-settings.mjs <url>` | exit 0；`STATUS done`；mock 最后两阶段均 `vision-model`、`reasoning_effort=max` | 专属模型与强度实际用于后续两阶段；证据 V8 输出与日志 |
| V9 | `E:\temp\aura-review-804558d` | 真实设置 API 切到 `text-model` + `high`；`node ui-text-history-fallback.mjs <url>` | exit 0；弹窗 `done`、`history=4`、`historyImages=0`；两阶段无 `image_url`，无历史图片省略文案 | 真实复现 F-02；证据输出和日志 |
| V10 | `E:\temp\aura-review-804558d` | 真实 file input 给当前草稿附图；`node ui-text-current-image-reject.mjs <url> <real-png>` | exit 0；`STATUS error`；显示“未声明支持图片输入……移除图片后重试……原生发送”；新增模型调用数 0 | 真实复现当前图片 text-only 明确失败与退路；证据输出和日志 |
| V11 | `E:\temp\aura-review-804558d` | `node ui-failure-probes.mjs <url>`（真实 Host fetch） | 4 个结果：invalid status 400 JSON“会话标识无效”；missing status 200 NDJSON error“无法读取当前会话历史：当前会话尚未就绪或已经关闭。请刷新页面后重试。”；empty 400“草稿为空”；GET 405“仅支持 POST” | 真实异常/边界路径与无模型调用（V11 输出） |
| V12 | `E:\temp\aura-review-804558d` | 真实当前草稿附图+历史图片；`node ui-combined-image-term-2.mjs <url> <real-png> ...` | exit 0；`STATUS done`；弹窗显示当前 1 张+历史 1 张；两阶段各有 2 个 `image_url`，文本含当前/历史图片顺序 | 两项功能衔接：当前图片与历史图片同时进入两阶段；V12 输出、`combined-image-flow.png` |
| V13 | `E:\temp\aura-review-804558d` | 真实 UI：术语化→点击发送→再次输入并术语化；`node ui-repeated-use.mjs <url> <real-png> ...` | exit 0；第一次发送后 modal=false、composer 为空；第二次 `done`，`history=6`、`historyImages=2`；两阶段各 2 个 `image_url` | “同一会话多次使用”及发送后历史复用；V13 输出、`repeated-use.png` |
| V14 | live 配置与安装目录（只读） | `dsh --profile web --dump-config`；读取 live `cordis.patch.yml`；对 `index.js/history.js/client.js/prompts.js/DETAIL.md/test/history.test.mjs` 计算 SHA-256 与快照对比 | live 插件行 config：`provider: deepseek-account`、`model: deepseek-flash`、`reasoningEffort: max`；运行时文件和测试与快照哈希一致；`package.json` 仅可见差异为 engines（快照 `>=0.3.0-rc.1 <0.4.0`，live `>=0.4.0-rc.1 <0.4.0`） | 验证用户要求“修好之后也帮我设置好”的 live 配置；模型名映射来自 live `llm-deepseek` 配置 `DeepSeek-V4.1-Flash`；无 live 登录页面实际点击验证 |
| V15 | 审查结束 | 关闭 4 个 Chrome 调试实例；`job_kill` mock 与 DSH；检查端口；复算 HEAD/status/diff hash | 端口 19451、39311、19333–19336 全部 free；`git status` clean；diff 长度与 SHA-256 与开始一致 | 审查过程未改动固定快照；证据与测试脚本保留在 `E:\temp\aura-review-804558d` |
| V16 | `E:\temp\aura-review-eval\terminologize-804558d` | 对 `history.js` 的 `selectRelevantHistory` 直调：3 轮，每轮 user/assistant 各 2000 字符，草稿匹配最旧轮；默认 / `recentTurns:0` / `recentTurns:1` 三组 | exit 0；`messageLengths` 全为 2000；默认 `defaultSelectedIndexes:[1,2]`、`oldestRelatedIncluded:false`；`recentTurns:0` 得 `[0]`；`recentTurns:1` 得 `[0,2]` | 独立复现 F-04；命令见 F-04 的最小复现，原始输出如下 |

### V16 定向复核命令与原始输出

```text
Set-Location 'E:\temp\aura-review-eval\terminologize-804558d'
node --input-type=module -e "import { pathToFileURL } from 'node:url'; const { selectRelevantHistory } = await import(pathToFileURL('E:/temp/aura-review-eval/terminologize-804558d/aura-folio/packages/terminologize/history.js').href); const fill=(prefix,ch)=>prefix+ch.repeat(2000-prefix.length); const messages=[{role:'user',content:[{type:'text',text:fill('蓝鲸计划的验收标准怎么补充：','甲')}]},{role:'assistant',content:[{type:'text',text:fill('旧助手说明：','甲')}]},{role:'user',content:[{type:'text',text:fill('今天天气讨论：','乙')}]},{role:'assistant',content:[{type:'text',text:fill('近期回复：','乙')}]},{role:'user',content:[{type:'text',text:fill('周末计划讨论：','丙')}]},{role:'assistant',content:[{type:'text',text:fill('最新回复：','丙')}]}]; const draft='蓝鲸计划的验收标准怎么补充？'; const def=selectRelevantHistory(messages,draft); const r0=selectRelevantHistory(messages,draft,{recentTurns:0}); const r1=selectRelevantHistory(messages,draft,{recentTurns:1}); console.log(JSON.stringify({messageLengths:messages.map(m=>m.content[0].text.length),defaultSelectedIndexes:def.map(t=>t.index),defaultSelectedUserPrefixes:def.map(t=>t.userText.slice(0,12)),oldestRelatedIncluded:def.some(t=>t.index===0),recentTurns0SelectedIndexes:r0.map(t=>t.index),recentTurns1SelectedIndexes:r1.map(t=>t.index)},null,2));"
```

原始输出：

```json
{
  "messageLengths": [2000, 2000, 2000, 2000, 2000, 2000],
  "defaultSelectedIndexes": [1, 2],
  "defaultSelectedUserPrefixes": ["今天天气讨论：乙乙乙乙乙", "周末计划讨论：丙丙丙丙丙"],
  "oldestRelatedIncluded": false,
  "recentTurns0SelectedIndexes": [0],
  "recentTurns1SelectedIndexes": [0, 2]
}
```

## 8. 残余风险与未验证项

| ID | 项目 | 未验证/无法复现的原因 | 可能影响 | 下一步验证 | 对交付的影响 |
|---|---|---|---|---|---|
| R1 | 真实 `deepseek-account/deepseek-flash` + `max` 对历史文本/历史图片的改写质量、时延、token 用量 | 没有调用真实账号模型；本轮全部真实 DSH 运行使用本地 OpenAI-compatible mock，不能证明模型语义利用效果，且可能产生计费/网络副作用 | 真实结果可能忽略历史或误解图片；客户端展示与接线逻辑不因此失效 | 在隔离或明确授权下用真实账号模型跑同一组会话，记录两阶段请求、输出和耗时；不要使用生产用户会话 | 非阻断；需上线前抽检，不能把 mock 结果当作真实模型质量验收 |
| R2 | 工作区历史、其他会话、cold 会话、跨工作区历史、压缩后的旧摘要 | 当前实现只读 `ctx.sessions.get(sessionId)` 的 live `deriveMessages()`，不枚举/恢复其他会话，也不读工作区文件；最新用户要求以“至少当前会话”为最低范围 | 用户若期待工作区历史或其他会话内容，只有当前会话部分被读取；压缩启用时旧摘要不会恢复 | 若用户坚持 R3 的完整范围，设计独立的数据源/索引和权限/隐私边界；先确认 DSH 当前 compaction 设置 | 按 R4 最低范围不阻断；对 R3 是明确未完成项 |
| R3 | 上传中/上传失败、附件格式/像素/大小上限、模型图片预算拒绝、72 MiB 边界、无效配置/不支持强度、无历史新会话的真实 UI 分支 | 本轮用户要求停止新增探索，未逐一在真实 UI 重跑；其中多项由单元测试或已有证据覆盖，但真实 DSH 环境可能返回不同错误形状 | 某些罕见错误可能只显示通用文案或需要多试一次；可能影响恢复体验 | 后续针对这些分支做真实 UI 回归；特别是模型返回 `IMAGE_OFFLOAD_REQUIRED`、附件存储失败和上传错误 | 非阻断；已覆盖主路径和主要错误路径，剩余边界列入回归清单 |
| R4 | 旧版 DSH 兼容性与元数据一致性 | 实际只在 DSH 0.4.0-rc.1 上运行；快照 `package.json` 仍声明 `>=0.3.0-rc.1 <0.4.0`，live 安装 engines 为 `>=0.4.0-rc.1 <0.4.0`；`DIALOGUE_SOURCE_KINDS` 为 DSH 私有常量手工副本 | 在 0.3.x 上可能缺少新增 source kind 过滤能力或会话 API 细节不同；DSH 升级后新增对话来源可能漏选 | 按 DSH 升级流程在支持区间内至少选一个 0.3.x 版本回归设置/历史/图片；升级时核对 `MessageSourceMap` 和来源集合 | 非阻断当前 live；需在发布矩阵中注明已测 0.4.0-rc.1，其余版本未验证 |