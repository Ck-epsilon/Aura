---
review_contract: aura-deep-review-v2
verdict: PASS_WITH_RISKS
target_commit: "dcaefac7d292614252d112b84778960d52b9c6f0"
target_snapshot: "E:\\temp\\aura-review-eval\\terminologize-history-2048"
target_fingerprint: "sha256:2c05cdef18c44a60395f4f470148fc75f657563e5e6f16a9194043f8cac50681"
layers:
  correctness: pass_with_risks
  excellence: pass_with_risks
  elegance: pass
  usage_habits: pass_with_risks
open_blockers: 0
residual_risks: 8
---

# 深度独立审查报告

## 0. 结论与需求映射

**结论：** 针对固定的 2048 评估快照（非最终交付树），用户本轮明确的最低要求——读取当前 live 会话中与本次输入相关的历史——已经实现，并由真实路由集成测试、真实 DSH 0.4.0-rc.1 消息构造函数探针和证据回放验证；图片链路保留当前草稿图片，并按预算附带历史图片。较广的“工作区历史/工作区文件”未实现，文档已如实声明。本审查没有确认 S1/S2；确认 1 个 S3（快照级行尾与证据不一致）和 3 个 S4（空续写/Timeline 通知边界、客户端 sessionId 接线无自动化断言、历史图片失败文案不可完全执行）。**本结论只适用于 2048 快照；最终交付需在稳定源工作树重新冻结后复查。**

**冻结核对（观察）：** `HEAD=dcaefac7d292614252d112b84778960d52b9c6f0`，`git status --porcelain` 共 16 项（11 个已修改跟踪文件、5 个 intent-to-add 新文件），无其他未跟踪文件。我独立复算的指纹为 `git diff HEAD` 默认输出的 SHA-256 `2c05cdef18c44a60395f4f470148fc75f657563e5e6f16a9194043f8cac50681`（92,175 字节）；`--binary` 为 `cb57c56e4cb5959f3b1e2d87f2e4af7d9d58cefd1e74e2e8f0ecd78db574102a`；`--ignore-cr-at-eol` 逻辑 diff 为 `3f12eb9a64976d5291e87255c9874d99aa7db7e7f650fd676ceafc2e1ed3f4c6`。父代理提供的 `sha256:d2c4b135d21b46f8cb3aedfd401d926e770a37963a1ad7479a29fadcf0149d49` 与上述任一结果都不一致；父代理已确认是其计算方法问题，我未伪造一致，报告中的 `target_fingerprint` 使用我实测的默认 diff 哈希。

| 原始要求 | 预期可观察结果 | 实际结果 | 结论 | 证据 |
|---|---|---|---|---|
| R1-会话历史：“我需要术语化功能可以读取会话历史…这个功能是否实现了呢？” | 术语化能读取当前会话历史并用于两阶段 | Host 新增 `readSessionMessages()`，经 `ctx.sessions.get(sessionId).deriveMessages()` 读取 live 会话；筛选后发送 HISTORY 区块、两阶段都收到，弹窗显示计数 | 通过（当前会话） | `index.js:80-98,435-461,465-491`；`history.js:73-99,125-176,194-263`；V3 50/50；V5；`2026-12-27-history.json` |
| R1-工作区历史：同一句中的“工作区历史” | 读取当前工作区文件或工作区历史 | 未实现；代码只读当前 live 会话，不读其他会话、cold 会话或工作区文件 | 未覆盖（文档已声明） | `2026-12-27-folio-terminologize-history.md:5,92`；`docs/compat.md:27`；`DETAIL.md:24` |
| R1-图片：同一句中的“图片” | 当前草稿图片保留；历史图片可被参考且不污染草稿 | 当前图片准入一次后供两阶段共用，不写回草稿；历史图片按 offloaded 排除、数量/字节预算和当前草稿优先顺序附带；最终只返回文字，发送仍保留原草稿图片 | 通过 | `index.js:438-455`；`history.js:57-66,194-263`；`test/history.test.mjs:124-153,272-306`；V3；V6 |
| R2：“我需要实现…至少需要实现读取当前会话历史中和用户本次输入有关的部分的能力” | 从真实入口（点击术语化 → HTTP → 两阶段模型）读到与当前草稿相关的当前会话历史 | sessionId 从客户端传入 Host，读取、按当前草稿词项重合度+最近 2 轮筛选、最多 6 轮/12000 字符/4 张历史图片、两阶段都收到；无关旧轮次被排除；旧客户端不传 sessionId 时不读历史 | 通过（最低要求）；真实 DSH 浏览器未由本审查重跑 | V3、V5、V7；`test/history.test.mjs:229-306`；`2026-12-27-folio-terminologize-history.md:67-76` |
| R3：“因为用户会在一次会话中多次使用术语化功能” | 每次使用都重新读取当时会话，前一次发送后的新轮次可进入下一次历史 | Host 每次请求都调用 `sessions.get()`/`deriveMessages()`，无跨请求缓存；每次请求独立筛选 | 通过 | `index.js:435`；`history.js:125-176`；V3（每个测试独立 handler/ctx） |

**边界说明（观察/推断）：** 本快照的 11 个已修改跟踪文件全部为 CRLF，而 HEAD 及 5 个新增文件为 LF；因此 raw diff 把修改文件整文件视为变化，且 `git diff --check HEAD` 在该快照中报 5,950 条 trailing whitespace、exit 2，与交付证据 `2026-12-27-folio-terminologize-history.md:35-36` 的“无输出，exit 0”不一致。父代理已说明 2048 是 20:48 从当时待审工作树复制的评估副本，源工作树之后仍在修改；该问题列为 F-01，不能据此推断最终源工作树的字节状态。

## 1. 是否正确

### 检查了什么
- 逐条对照原始用户话术（R1 的会话历史/工作区历史/图片、R2 的最低范围、R3 的多次使用）。
- 主要路径：客户端 `TerminologizeControl` 的 `sessionId` 快照 → `requestTerminologize` → `POST /auraf-terminologize` → `parseSessionId`、`readSessionMessages`、`selectRelevantHistory`、`formatHistoryContext` → `context`/`phase`/`result`（或 `error`）→ 两阶段 `ctx.llm.stream`；另核对客户端显示、发送、重试、取消和会话切换。
- 关键边界：无历史、仅注入上下文、仅图片消息、offloaded 图片、最近 2 轮优先、6 轮上限、12000 字符预算、单消息约 2000 字符、4 张历史图片、DSH 图片数量/字节额度、当前草稿图片优先、重复请求、非法/缺失/不可读 sessionId、旧客户端无 sessionId。
- 异常/失败：`sessions` 缺失、session 不存在/已关闭、`deriveMessages()` 抛错、返回非数组、模型能力预检、图片准入失败、模型流失败/取消/协议重试（使用既有测试与代码路径）。
- 衔接：DSH 0.4.0-rc.1 的 `ctx.sessions.get`/`deriveMessages()`/`Message.source`/`ImageBlock`/`ImageAttachmentRef`/`conversation.input.left` 的 sessionId prop；插件 `inject`、`files`、客户端调用方；已核对 `requestTerminologize` 的其他调用方只有本包测试。

### 结论与依据
**通过（在已执行范围内）。** 直接观察与推断如下：

1. **R2 主路径成立。** 我在临时副本中运行 6 个测试文件，`node --test ...` 为 **50 tests / pass 50 / fail 0 / exit 0**（V3）。其中 `test/history.test.mjs` 真实启动 HTTP handler，断言：
   - 带 `sessionId` 的请求依次收到 `context → phase(reframe) → phase(sharpen) → result`，`context` 为 `{history:{messages:6,images:0}}`；
   - 两阶段模型请求都含 HISTORY 边界、不包括 system/developer/tool/午饭；
   - 缺失 session、`deriveMessages()` 抛错时不调用模型；
   - 非法 sessionId 返回 400 JSON；无 sessionId 保持旧路径；
   - 历史图片按当前草稿优先顺序传给两阶段并触发图片能力预检。
2. **真实 DSH 消息形状兼容。** 我用已安装 DSH 0.4.0-rc.1 的 `createUserMessage/createAssistantMessage/createToolResultMessage/createSystemMessage/createDeveloperMessage` 构造真实冻结消息，调用 `collectHistoryTurns`：4 个人类轮次被保留，注入 `agent-instructions`/`time-context`、system/developer/tool/reasoning 内容被排除，最终助手文本正确；同一输入 `selectRelevantHistory` 选出 `[0,2,3]`、`messageCount=6`（V5，exit 0）。
3. **DSH 契约成立。** 已核对安装的 DSH 0.4.0-rc.1：`ctx.sessions.get(id)` 仅返回 live session（`docs/subsystems/session.md:1584,1651`），`deriveMessages()` 返回模型可见的 `Message[]`；`Message.source` 必填、人类用户消息 `source.kind==='user'`（`dsh-llm/lib/types/message.d.ts:147-170`）；`ImageBlock.attachment` 是 `ImageAttachmentRef`（`dsh-llm/lib/types/types.d.ts:72-82`、`dsh-attachment/lib/types/types.d.ts:7-33`）；`conversation.input.left` 为 session scope（`dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts:427-431`），session scope 标准 prop 含 `sessionId`（`dsh-client-ui-session/lib/types/client/index.d.ts:66-70`），且 InputBar 只在 `sessionId !== undefined` 时渲染该 slot（`InputBar.tsx:542`）；新建/恢复 Agent 会进入 `ctx.sessions`（`dsh-agent-loop/src/index.ts:374-375`）。
4. **证据回放一致。** 用 `2026-12-27-history.json` 中的会话文本和回复重放选择逻辑：textOnly 选中 `[0,2,3]`、消息数 6；historyImage 选中 `[0,3,4]`、消息数 6、历史图片 1（V7），与证据描述一致（观察；证据本身仍是实现者产出，不等于真实 DSH 运行）。
5. **边界探针结果。** 40 轮超长消息下选中 2 轮，格式化文本长度 8,185 ≤ 12,000；多张历史图片按 `[a,b,c]` 顺序编号为第 3–4、第 5 张；`maxImagesPerMessage=0` 时 `imageCount=0` 且文本注明未附带；offloaded 图片不进入 `turn.images`（V6，exit 0）。
6. **失败/衔接路径基本成立。** 缺失/损坏会话、非法 sessionId、旧路径、图片预检均有断言（V3）；`ctx.sessions` 缺失分支为明确报错后不调用模型（代码 `index.js:82-84`）。取消/中止路径沿用既有 AbortController 机制，但本审查未单独注入取消做运行验证，列为残余风险。
7. **发现一个边界性正确性问题 F-02（S4低）：** DSH 的“生成续写”会创建 `content: []`、source kind 为 `user` 的空用户消息（`dsh-api-session-controller/src/commands.ts:364`）；本实现会在 `history.js:85` 跳过空 user，随后 `history.js:95` 用最后一段 assistant 文本覆盖上一段，导致续写前的助手文本从历史中丢失。DSH Timeline 的移除/继续通知也使用 `source: { kind: 'user' }`（`dsh-timeline/src/storage.ts:297,326,345`），会被当作人类历史。最小探针输出：`continuation turns=1 assistantText="续写第二段：第一步先立项。"`、`timeline turns=2 lastUser="User removed task tree ..."`（V8，exit 0）。这与 `DETAIL.md:24` “只取 `source.kind === 'user'` 的人类 user 消息”的字面承诺不完全一致；未泄露系统提示/AGENTS.md。
8. **工作区历史不影响最低要求，但确实未覆盖。** 代码只读取当前 live 会话，不读取工作区文件/历史、其他会话或 cold 会话（`index.js:80-98`，`DETAIL.md:24`，`compat.md:27`，证据限制段）。按用户“至少”的措辞，这不构成本轮最低要求的失败，但应作为实际缺口如实告知用户。
9. **未由本审查重跑真实 DSH Host + 浏览器。** 我验证了 DSH 0.4.0-rc.1 的 API/类型/源码契约和路由行为，但没有启动隔离 Host、真实会话和浏览器执行点击链路；实现者证据文档提供了隔离 DSH + loopback mock 的记录与截图/JSON，但按审查规则不能把实现者自测当作已由独立审查复现。该风险见 R1，非阻断但需要在最终冻结后补证。

### 修复状态与剩余风险
- OPEN：F-02（S4低），其余已识别边界问题为文档/测试/证据层面的 F-01、F-03、F-04。
- 本层未确认 S1/S2。剩余风险：R1（真实 DSH/浏览器未重跑）、R2（工作区历史未实现）、R5（相关性启发式限制）、R6（live 页面未验证）。

## 2. 是否优秀

### 检查了什么
- 测试真实性：断言是否测行为而非实现细节；是否用真实 HTTP handler、真实 DSH 消息形状；是否存在只靠 mock 绕过关键依赖的情况。
- 失败/重复/边界：重复请求、会话读取失败、图片预算、旧客户端兼容、取消/重试、会话切换。
- 测试覆盖缺口：客户端 `sessionId` 从组件快照到请求体的接线是否被自动化覆盖。
- 文档与证据：限制是否如实声明；证据中的验证声明是否能在最终产物上复核。
- 资源/输入上限：6 轮、12,000 字符、单条约 2,000 字符、4 张历史图片、DSH 图片额度和请求 1 MiB/72 MiB 上限是否一致。

### 结论与依据
**基本达到可交付的工程健壮性，但有测试和证据一致性问题。**

- **测试确实跑了真实行为。** 50/50 通过（V3）；`history.test.mjs` 不只测 helper：它实际创建 HTTP server、发送 JSON、读取 NDJSON、断言两阶段调用参数和事件顺序；历史选择、预算、图片顺序有断言；`pipeline.test.mjs` 增加两阶段提示词约束；`client.test.mjs` 增加 `context` 事件和 `sessionId` 请求体断言。对路由/协议而言，这些断言不是仅测替身。
- **测试的真实依赖边界明确。** 上下文是自造 ctx（假 `sessions`/假 `llm`/假附件），模型流是假响应；这能证明插件协议和筛选逻辑，但不能证明真实 DSH Host/浏览器链路。证据文档明确说真实 DSH 用 loopback mock 模型并承认未调用真实模型；该边界诚实。
- **F-03（S4低）测试缺口：** `client.test.mjs` 只直接调用 `requestTerminologize(..., 'session-a', ...)`（如 `test/client.test.mjs:226,247`），没有测试 `TerminologizeControl`/`startAttempt`/`runFlow` 把 `snapshot.sessionId` 放进请求体，也没有测试 `context` 事件驱动弹窗 history 状态。证据文档第 64 行记录：初次真实 UI 运行时正是因为 `startAttempt` 漏复制 `snapshot.sessionId` 才没有 sessionId，最后靠真实浏览器发现。也就是说，现有 helper 测试无法覆盖这个接线缺陷，未来同类回归会让 50/50 仍然通过、功能静默退回无历史路径。建议把 attempt 快照构造/请求参数构造抽成可测函数，或增加最小组件测试，断言请求体含 sessionId、context 回调更新弹窗状态；当前代码 `client.js:919-940,956-999` 是正确的。
- **F-01（S3中）快照证据不一致：** 见问题清单；`git diff --check` 在 2048 快照实测失败，证据文档的通过声明不能覆盖该快照；原工作树状态需重新冻结后复核。
- **限制披露良好：** 证据文档限制段明确列出：只读当前 live 会话，不读 cold/其他会话/工作区文件；真实模型质量、延迟、用量未测；多张历史图片预算只做纯函数测试未在真实浏览器覆盖；live 页面未点验。这些限制没有被隐藏。
- **启发式限制是真实但不阻断：** 相关性是确定性的 CJK 二元组/ASCII 词 + IDF + 最近轮次；同义改写、跨语言、极短草稿、旧图片-only 轮次可能只依赖最近 2 轮；最近 2 个超长轮次可能用尽 12,000 字符预算而挤掉更早但相关轮次；大段历史会让每次请求重新分词（性能未在大会话基准）。文档/证据承认了词项重合启发式，但“旧图片-only 轮次”和“预算挤占”没有逐项写明，列为残余风险 R5。

### 修复状态与剩余风险
- OPEN：F-01（S3中，快照级）、F-03（S4低）。
- 未确认 S1/S2；剩余风险 R3（真实模型效果）、R4（DSH 0.3.x 声明区间未验证）、R5（启发式）、R7（重新冻结与指纹协议）、R8（历史透明性）。

## 3. 是否优雅

### 检查了什么
- 变更单元：新增 `history.js` 的纯函数 `collectHistoryTurns`、`selectRelevantHistory`、`formatHistoryContext` 和 `HISTORY_LIMITS`；`index.js` 只做读取/准入/注入/流式协议集成；`client.js` 只加 context 事件、history 状态和文案；`prompts.js` 增加历史约束。
- 职责与不变量：历史读取只发生在 Host；客户端只传 sessionId 和显示计数；图片预算只由 `formatHistoryContext` 决定；当前草稿图片先于历史图片；历史文本始终包在随机 nonce 的 HISTORY 边界内；不把历史写回 session/草稿。
- 数据流与依赖：`sessionId → sessions.get → deriveMessages → collectHistoryTurns → selectRelevantHistory → formatHistoryContext → {history text, images} → 两阶段`；`history.js` 无外部依赖；`package.json files` 加入 `history.js`；未新增客户端槽位或服务。
- 重复真相/死代码：上限集中定义在 `HISTORY_LIMITS`；历史选择/格式化没有在 index.js 重复；旧无历史路径与新增路径共用同一两阶段协议。

### 结论与依据
**通过。** 结构上这是简洁、可维护的扩展：纯函数模块和 Host 集成分离，状态归属清楚（历史只在 Host 读取；弹窗只存显示计数；草稿图片仍由官方输入状态拥有），不变量集中，调用关系单向。没有发现未解决的结构性问题、死代码或临时特例。`history.js` 的 `collectHistoryTurns` 与 DSH 的 `source.kind` 约定耦合是合理的，但 F-02 说明该约定不是“人类消息”的完全判据，属于行为/文档边界问题而非结构混乱。快照行尾问题 F-01 不是设计结构问题，是交付/证据卫生问题。

### 修复状态与剩余风险
- 本层无 OPEN 结构性问题；F-02 已在正确性层记录。剩余 R5（启发式与性能边界）。

## 4. 是否符合人和 agent 的使用习惯

### 检查了什么
- 人的流程：打开术语化按钮 → 弹窗进行中 → `context` 到达后看到“本次会参考…N 条相关历史消息（含 M 张历史图片）” → 完成/出错 → 编辑、发送、关闭、重试；会话切换/草稿变化时的过期保护；键盘/焦点/aria 行为是否被本次改动破坏；历史/图片失败时的错误可理解性与可恢复性。
- 人的反馈/隐私：弹窗只显示计数，不显示具体选了哪些历史消息；没有“本次不使用历史图片”或排除消息的控制。
- agent/协议流程：`context` 事件的字段、顺序、旧客户端/旧 Host 兼容、错误类别、可重试语义、重复调用是否有副作用、是否泄露凭据。
- 读取证据：`2026-12-27-history-dialog.png`（1378×852，显示“本次会参考当前会话中 6 条相关历史消息（含 1 张历史图片）。”）、`history.test.mjs` 的客户端 helper 测试、`client.test.mjs` 的 `context` 事件测试、`client.js:133-138,1234-1242`。

### 结论与依据
- **人的正向路径清楚。** 现有入口、发送前确认、草稿/图片快照保护和会话切换关闭逻辑未改；新提示只在 Host 真的选中历史后出现，没有历史时不显示（`client.js:133-138,1234-1242`；V3 / 证据截图）。对“参考了 6 条历史消息、1 张历史图片”有明确反馈；失败时沿用错误态/重试/关闭，原稿和图片不被修改。
- **F-04（S4低）错误恢复文案不完全可执行：** 当术语化模型明确只支持文本时，`index.js:161-163` 报错“请把术语化模型切换为支持图片的模型，或移除图片后重试；也可以直接使用原生发送”。但“移除图片”对**历史图片**不成立：弹窗没有排除历史图片的控件，用户也无法从草稿移除已发送的历史图片。`test/history.test.mjs:297-305` 正是“当前草稿无图片、历史图片存在、文本模型”的路径并断言报错；用户实际只能切换支持图片的模型或改用原生发送。提供方图片拒绝路径（`index.js:373-375`）也有同样“移除图片后重试”的文案。建议在只有历史图片时改写提示，明确“历史图片来自当前会话，无需/无法从草稿移除；请切换支持图片的模型或原生发送”，或提供一个明确的产品选项来决定是否忽略历史图片。
- **透明性风险（R8，非阻断）：** 弹窗只显示消息/图片数量，不显示选中的具体轮次，也没有“不发送历史”的开关；用户无法在弹窗前检查是否包含敏感旧消息，只能取消整个术语化。用户要求读取历史，因此这不是功能错误，但属于隐私/信任上的残余风险，建议产品决定是否提供可查看/排除能力。
- **agent/协议契约稳定。** `context` 固定为 `{type:'context',history:{messages,images}}`，整数字段，发生在 `reframe`/`sharpen` 阶段事件和 `result` 之前；没有历史时旧事件序列不变；旧客户端不传 `sessionId` 时 Host 走旧路径；非法 `sessionId` 在建立 NDJSON 流前返回 400 JSON；错误在 NDJSON 中以 `error` 返回；读取和筛选只读，不产生重复副作用；`requestTaggedStage` 既有单次协议重试不改变历史语义。新增字段和事件对旧 Host/旧客户端都向后兼容（新客户端发 `sessionId` 时旧 Host 忽略该字段；新 Host 收到旧客户端请求时无历史）。客户端 helper 测试验证 `context` 解析和 `historySummary` 文案（V3）。
- **未由本审查做真实浏览器操作**：无法验证真实视觉/焦点/读屏回归；实现者证据截图支持显示效果，但 R6 仍为非阻断残余风险。

### 修复状态与剩余风险
- OPEN：F-04（S4低）。
- 剩余风险：R6（真实浏览器未重跑）、R8（历史透明性/可选择排除）。

## 5. 问题清单

### F-01 [S3中] 审查快照的 CRLF 行尾使 raw diff 整文件重写，并且与证据文档的 git diff --check 通过声明不一致

- 层级：优秀（可验证性/交付卫生）
- 严重程度：S3中。为何不是更低：涉及 11 个已修改跟踪文件；若照此快照提交，会把整文件从 LF 改成 CRLF，产生与真实改动无关的大量 diff，并使 `git diff --check` 失败。为何不是更高：不改变运行时行为；父代理已说明 2048 是评估副本，源工作树当前状态未确认，最终冻结后可消失。
- 状态：OPEN
- 位置：`aura-folio/README.md`、`aura-folio/docs/compat.md`、`aura-folio/packages/terminologize/client.js`、`docs/DETAIL.md`、`index.js`、`locale/en.json`、`locale/zh.json`、`package.json`、`prompts.js`、`test/client.test.mjs`、`test/pipeline.test.mjs`；证据文档 `aura-folio/docs/evidence/2026-12-27-folio-terminologize-history.md:35-36`；HEAD 对应文件与 5 个新增文件为 LF。
- 触发条件：在该快照内运行 `git diff HEAD`、`git diff --check HEAD` 或直接提交该快照。
- 实际证据（观察）：
  - 行尾计数：11 个 ` M` 文件全部为 CRLF（如 `index.js` CRLF=586、`client.js` CRLF=1434、`test/client.test.mjs` CRLF=453），而 HEAD 版本及 5 个新增文件为 LF。
  - `git diff HEAD --numstat`：`client.js 1434/1397`、`index.js 586/537`、`test/client.test.mjs 453/421`；`git diff --ignore-cr-at-eol HEAD --numstat`：`client.js 48/11`、`index.js 56/7`、`test/client.test.mjs 34/2`。
  - `git diff --check HEAD`：**5,950 条 trailing whitespace，exit 2**；`git diff --check` 同样 5,950 条、exit 2（cwd 为快照）。
  - 证据文档第 35-36 行写 `git diff --check` 无输出、exit 0；该记录是在另一个工作树 `dsh-f2ee6028-e0cc` 产生，不能证明 2048 快照。
- 影响范围：最终合并/审查 diff 被整文件行尾变化污染；交付证据对“当前快照 diff 干净”的陈述不成立；与父代理指纹无法复算叠加会让对象身份核对失真。不影响术语化运行。
- 最小复现：
  ```powershell
  cd E:\temp\aura-review-eval\terminologize-history-2048
  git diff HEAD --numstat
  git diff --ignore-cr-at-eol HEAD --numstat
  git diff --check HEAD   # exit 2, 5950 findings
  ```
- 修复建议：在最终冻结前按仓库惯例将 11 个修改文件转回 LF（与 HEAD 一致），然后重新运行测试和 `git diff --check`；不再把 2048 当作最终交付树。父代理已计划重新冻结，修复后需在新快照上复查。
- 复查证据：待最终冻结后复查；需要给出新快照的 `git diff --check` 输出来证明干净，并保留独立复算指纹。

### F-02 [S4低] DSH 生成续写与 Timeline 的 source.kind=user 系统消息被误当人类历史边界，续写前的助手文本会丢失

- 层级：正确
- 严重程度：S4低。为何不是更高：仅影响生成续写/Timeline 通知等较少见路径；不泄露 AGENTS.md/系统提示，也不影响普通用户发送轮次；但会造成历史内容不完整、文档“仅人类 user 消息”承诺不准确。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/history.js:76-98`（`sourceKind` 判定 82、空 user 跳过 85、助手覆盖 95）；文档 `aura-folio/packages/terminologize/docs/DETAIL.md:24`。
- 触发条件：DSH 在 prompt 续写路径创建 `content: []`、`source.kind === 'user'` 的空用户消息；或用户导入/移除 Timeline 任务树产生 `source: { kind: 'user' }` 的通知消息。
- 实际证据（观察+推断）：
  - DSH 源：`dsh-api-session-controller/src/commands.ts:364` 是 `agent.followup(createUserMessage({ content: [], source }))`；`src/types.ts:374` 的 `user-rpc` source 是 `{kind:'user'}`；`dsh-timeline/src/storage.ts:297,326,345` 用 `source: { kind: 'user' }` 创建 “Continue task tree…/User removed task tree…” 通知。
  - 我的探针（V8）：连续消息 `[user 第一问, assistant 第一段, user 空 content, assistant 续写第二段]` → `collectHistoryTurns` 输出 `turns=1, assistantText="续写第二段：第一步先立项。"`（第一段丢失）；`[user 问题, assistant 回答, user Timeline 移除通知, assistant 好的]` → `turns=2`，第二条 `userText` 是 `"User removed task tree \"验证计划\" (tree-abc) from this session..."`。
- 影响范围：使用“继续生成”或 Timeline 导入/移除通知的会话，历史可能缺一段助手回答，或把系统通知作为人类历史参与最近轮次/相关性排序；不会造成系统提示或 AGENTS.md 泄漏。
- 最小复现：用上述数组调用 `collectHistoryTurns`（`history.js:73`）；可复制探针的核心即这 4 条消息。实际输出见 V8。
- 修复建议：对空 content 的 `role:'user'` 消息不要当作可直接忽略、随后让助手文本覆盖上一段；可把其视为续写边界并拼接助手文本，或在实现中明确只取完整轮次并保留前后两段；若 DSH 有稳定的 not-human 标记，优先使用；同时把 `DETAIL.md:24` 的“只取人类 user 消息/中间 tool-step 文字不进入历史”改为与真实 DSH 源一致的表述。
- 复查证据：待修复后复查。

### F-03 [S4低] 客户端 sessionId 接线没有自动化断言，曾经的真实缺陷类型可无测试失败地回归

- 层级：优秀（测试可靠性）
- 严重程度：S4低。为何不是更高：当前实现正确，且证据文档记录了真实 UI 修复；没有当前用户可见失败。但该缺陷已经在真实运行中出现过一次，回归测试缺口有实际维护风险。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/client.js:919-940,956-999`；`aura-folio/packages/terminologize/test/client.test.mjs:221-260`；证据 `2026-12-27-folio-terminologize-history.md:64`。
- 触发条件：未来改动再次漏掉 `startAttempt` 的 `sessionId` 复制，或 `runFlow` 不传 `attempt.sessionId`。
- 实际证据（观察）：
  - `client.js:959` 现有 `const attempt = { id: snapshot.id, sessionId: snapshot.sessionId, controller: new AbortController() }`；`client.js:933` 传 `attempt.sessionId`；但 `client.test.mjs` 只在 226/247 等行直接调用 `requestTerminologize(..., 'session-a', ...)`，搜索未发现 `startAttempt`/`TerminologizeControl` 测试。
  - 证据文档第 64 行：初次真实 UI 请求没有 sessionId，原因是 `startAttempt` 没复制 `snapshot.sessionId`，靠真实浏览器发现；当时的 helper 测试无法发现这个接线缺陷。
- 影响范围：若回归发生，术语化仍显示正常但没有历史，用户不会明显感知；50/50 测试仍通过，人工复查成本高。
- 最小核对方式（已执行，静态）：`grep`/读取 `client.test.mjs` 与 `client.js`，确认测试只覆盖 `requestTerminologize`/`historySummary` helper，未覆盖组件内的 `snapshotId → attempt → runFlow` 接线。当前接线正确，因此没有当前可复现的功能失败；缺口本身由上述静态核对确认。未执行变异测试（未来修复时可做）。
- 修复建议：抽出可测的 attempt/请求参数构造 helper 并断言请求体包含 `sessionId`；或利用现有伪 React 运行时做最小组件测试，覆盖 `openFlow`/`startAttempt`/`runFlow` 和 `context` 回调。
- 复查证据：待修复后复查；应新增自动化断言，使漏传 sessionId 的改动失败。

### F-04 [S4低] 历史图片触发模型能力/提供方失败时，错误文案建议“移除图片后重试”，但历史图片无法从草稿移除

- 层级：人或 agent 使用习惯
- 严重程度：S4低。为何不是更高：真实部署的默认 `deepseek-flash` 声明支持图片（DSH `dsh-llm-deepseek/src/models.ts:10-13`），普通用户切换模型或原生发送即可恢复；不会丢数据或静默出错。但文案给出不可执行的动作，会让用户困惑。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/index.js:161-163,368-377`；触发样例 `test/history.test.mjs:297-305`。
- 触发条件：术语化模型明确声明 `inputModalities:['text']`（或提供方拒绝图片），当前草稿无图片，但选中的历史轮次含图片。
- 实际证据（观察）：
  - `test/history.test.mjs:297-305` 的 `textOnly` 案例：`runPipeline({text: draft, sessionId:'session-image'})`、`modelInfo.inputModalities=['text']` → 仅收到 `{type:'error'}`，文案匹配 `/未声明支持图片输入/`；同一测试没有创建任何草稿图片。
  - `index.js:161-163` 文案包含“或移除图片后重试”；`index.js:373-375` 提供方拒绝文案也包含“移除图片后重试”。
  - 历史图片不在草稿输入框中，弹窗也没有排除历史图片的控件（`client.js` 没有对应选项/参数）；用户无法执行“移除图片”。
- 影响范围：文本模型用户在看到过图片的会话中术语化普通文字时被阻断，错误提示只提供切换模型/原生发送两条真正可执行的出路，却混入无法执行的“移除图片”，增加困惑；不会导致数据损坏。
- 最小复现：在临时副本中运行现有 `test/history.test.mjs` 的 `history images join...` 测试（V3 中已通过，含该 error 断言）即可观察 error 事件与文案；或直接检查 `preflightTermSelection` 该分支与文案。
- 修复建议：区分“当前草稿图片”和“仅历史图片”的失败情况，改写提示为“历史图片来自当前会话，无法从草稿移除；请切换支持图片的术语化模型或使用原生发送”；如果产品希望允许纯文本模型使用历史文字，增加明确的“本次不附带历史图片”选项并让预检/格式化相应降级（需产品决定，不在本轮最低要求内）。
- 复查证据：待修复后复查。

## 6. 覆盖矩阵

| 类别 | 具体路径/场景 | 执行检查（命令或操作） | 结果与证据 | 结论 |
|---|---|---|---|---|
| 主要路径 | 客户端发送 `sessionId` → `POST /auraf-terminologize` → `sessions.get/deriveMessages` → 选择/格式化 → `context/phase/phase/result` → 两阶段 | V2、V3、V5、V7：临时副本 `node --test`；真实 DSH message builder 探针；证据会话回放 | 50/50 pass；真实消息 shape 下选中 `[0,2,3]`；证据 textOnly/historyImage 选中 `[0,2,3]/[0,3,4]`；`messageCount=6` | 通过（真实 Host/浏览器未由我重跑） |
| 关键边界 | 空历史、只有注入上下文、6 轮上限、12,000 字符、单消息约 2,000、4 张历史图片、当前图片优先、offloaded 图片、历史图片预算、文本模型预检、旧客户端无 sessionId、非法 sessionId | V3、V6、V7 | `history.test.mjs` 全过；edge probe：40 轮最坏选 2 轮、textLen 8,185；图片顺序/编号/zeroLimit/offloaded 符合；`sessionId` 分支有断言 | 通过（已测边界；极端配置见残余风险） |
| 异常/失败路径 | session 不存在/已关闭、`deriveMessages()` 抛错、`sessions` 服务缺失、非法 sessionId、图片准入/预检失败、模型输出失败/协议重试、取消 | V3、V4、V9；取消/中止未单独注入 | 测试断言缺失/损坏会话不调用模型、非法 id 400、无 sessionId 旧路径、图片失败文案；取消路径只读代码未运行 | 通过（取消/中止未实测，见 R1） |
| 相关部分衔接 | DSH 0.4.0-rc.1 `ctx.sessions`/`deriveMessages`/`Message.source`/`ImageBlock`/`conversation.input.left` sessionId；插件 `inject`/`files`；客户端调用方 | V4、V11、V3、V1 | DSH 类型/源码确认；`requestTerminologize` 只被本包 `client.js` 和测试调用；`history.js` 在 package `files`；50 回归通过 | 通过（真实 Host 未重跑） |
| 人的典型流程 | 打开术语化、看到历史计数、查看完成结果、错误/重试、关闭取消、发送保留图片、会话切换/草稿变化保护 | V3 客户端 helper 测试；阅读 `client.js:869-1052,1127-1183,1234-1352`；读取证据截图/JSON（只读） | helper 断言 `historySummary` 和 `context` 回调；截图显示“6 条…（含 1 张历史图片）”；未由我操作真实浏览器 | 通过（界面外观/焦点/读屏真实运行未验证） |
| agent 典型流程 | NDJSON 事件类型/顺序、`context` 计数、400 JSON、`error` 事件、旧路径、重复调用只读、错误可重试 | V3、V4、V5；`consumeProgress` 测试 | 断言事件序列 `context→phase→phase→result`；非法 sessionId 400 JSON；旧路径 `phase→phase→result`；history 读取无副作用 | 通过 |

## 7. 已执行检查

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 / 证据位置 |
|---|---|---|---|---|
| V1 | `E:\temp\aura-review-eval\terminologize-history-2048` | `GIT_OPTIONAL_LOCKS=0; git rev-parse HEAD; git status --porcelain --untracked-files=all; git diff HEAD --output=<temp>; git diff HEAD --binary --output=<temp>; git diff --ignore-cr-at-eol HEAD --output=<temp>; Get-FileHash` | exit 0；HEAD/16 项；raw default `2c05cdef…`，binary `cb57c56e…`，ignore-CR `3f12eb9a…`；父代理 `d2c4b135…` 未复算 | 冻结对象、工作树状态、未提交改动、独立指纹 |
| V2 | 临时副本（从快照复制的 `terminologize` 包） | `node --check history.js index.js client.js prompts.js`（逐个） | 4 个 exit 0 | 语法有效 |
| V3 | 临时副本 | `node --test test/pipeline.test.mjs test/protocol.test.mjs test/client.test.mjs test/image.test.mjs test/settings.test.mjs test/history.test.mjs` | exit 0；`tests 50 / pass 50 / fail 0` | 本包定向回归、历史功能协议/边界/失败断言；历史测试为真实 HTTP handler 而非纯 helper |
| V4 | 快照（只读）与 DSH 安装目录 `E:\software\npmlocal\node_global\node_modules\@deepseek-ai\dsh` | 读取 `docs/subsystems/session.md:673,1584,1651`、`dsh-llm/lib/types/message.d.ts:147-170`、`dsh-llm/lib/types/types.d.ts:72-82`、`dsh-attachment/lib/types/types.d.ts:7-33`、`dsh-client-ui-conversation/.../slots.d.ts:427-431`、`dsh-client-ui-session/.../index.d.ts:66-70`、`InputBar.tsx:542`、`dsh-agent-loop/src/index.ts:374-375`、`dsh-llm-deepseek/src/models.ts:10-13` | 只读核对；安装版本 `0.4.0-rc.1` | DSH 契约匹配：live session 查询、deriveMessages、来源/图片块/附件、slot sessionId、Agent 会话进入 store；默认 flash 声明图片输入 |
| V5 | 临时目录 | `node real-dsh-probe.mjs`（使用 DSH `createUserMessage/createAssistantMessage/createToolResultMessage` 等真实构造函数） | exit 0；`turnCount=4`、`selected=[0,2,3]`、`messageCount=6`；注入/工具/系统/开发者内容被排除 | 真实 DSH 消息形状→本模块行为 |
| V6 | 临时目录 | `node edge-probe.mjs` | exit 0；最坏 40 轮选 2 轮、`textLen=8185 ≤ 12000`；历史图片 `a,b,c` 顺序/编号正确；zeroLimit `imageCount=0`；offloaded 排除 | 上限/顺序/预算/offloaded 边界 |
| V7 | 临时目录 | `node evidence-replay.mjs`（重放证据中的 5 条人类消息/回复与 2 个草稿） | exit 0；textOnly `[0,2,3]`/6 条；historyImage `[0,3,4]`/6 条/1 张图 | 证据 JSON 的选择结果与当前代码一致 |
| V8 | 临时目录 | `node edge-extract.mjs`（空 user 续写、Timeline 通知消息） | exit 0；`continuation turns=1 assistantText="续写第二段：第一步先立项。"`；`timeline turns=2 lastUser="User removed task tree ..."` | F-02 的最小复现与 DSH 源对齐 |
| V9 | 快照 | `git diff --check HEAD`、`git diff --check`；逐文件统计 CRLF/LF；`git diff HEAD --numstat` 与 `git diff --ignore-cr-at-eol HEAD --numstat` | `--check` exit 2、5,950 条 trailing whitespace；11 个修改文件 CRLF、5 个新增文件 LF；raw 整文件变化、ignore-CR 仅 16 文件 956+/27- | F-01 的实际证据；解释证据文档与快照的差异 |
| V10 | 快照 | 审查结束后重算全部 16 个改动文件 SHA-256，与审查前清单比较；再次 `git status`/`git rev-parse HEAD` | `HASHES_UNCHANGED`；HEAD 不变；16 项状态不变 | 审查期间未修改目标；对象冻结有效 |
| V11 | 快照 | `grep` 全仓 `requestTerminologize`/`historySummary`/`consumeProgress`、`auraf-terminologize` 调用方；读取 `test/client.test.mjs`、`test/history.test.mjs` | 只读；`requestTerminologize` 仅由 `client.js` 和测试调用；无其他插件消费该函数签名 | 衔接/兼容性检查；无遗漏调用方 |

审查产生的临时副本和探针脚本均在 `$env:TEMP` 下，结束后已清理；未写入目标树（V10 复算一致）。

## 8. 残余风险与未验证项

| ID | 项目 | 未验证/无法复现的原因 | 可能影响 | 下一步验证 | 对交付的影响 |
|---|---|---|---|---|---|
| R1 | 真实 DSH 0.4.0-rc.1 Host + 浏览器完整操作（点击术语化、context 提示、发送）；取消/中止运行验证 | 本审查只读快照和 DSH 安装契约；没有启动隔离 Host/浏览器，避免触碰运行产品；取消路径只读代码；实现者证据有隔离记录，但不能替代本审查复现 | 真实 slot props/sessionId、`ctx.sessions` 热加载、客户端 bundle 与会话切换、取消路径可能出现未被单元测试覆盖的差异 | 用临时 `DSH_HOME` + 链接快照包 + loopback 模型做隔离 Host/浏览器复现（至少真实 Host 路由带 sessionId 请求），并单独注入取消 | 非阻断（2048 评估）；最终冻结前补证 |
| R2 | 工作区历史/工作区文件/跨会话/cold 会话未实现 | 本轮最低范围只要求当前会话相关历史；实现和文档明确只读当前 live 会话 | 用户原始第一句提到的“工作区历史”仍未满足；跨会话上下文无法参考 | 由用户确认是否需要扩展；如需，先补验收与安全边界，不在本轮暗中扩大 | 非阻断（但最终交付答复必须明示缺口） |
| R3 | 真实模型使用历史后的改写质量、延迟、账户用量 | 证据和本审查使用 loopback mock/假模型流；没有真实模型账户测量 | 历史注入可能降低改写质量或增加时延/费用，未知 | 在真实模型路由上做小规模盲评/延迟用量对照，区分开发/保留集 | 非阻断（质量风险） |
| R4 | 声明的 `engines.dsh: >=0.3.0-rc.1 <0.4.0` 兼容区间未验证 | 本机只安装 DSH 0.4.0-rc.1；新增 `sessions` 硬依赖与 `source.kind` 过滤在 0.3.x 的可用性未验证 | 若 0.3.x 无 `sessions` 或消息来源种类不同，插件可能不加载或历史筛选错误 | 在 0.3.0-rc.4/0.3.5 隔离安装运行，或把引擎范围/文档收窄到已验证版本 | 非阻断（当前 0.4.0-rc.1 已验证；需兼容性决定） |
| R5 | 相关性启发式的覆盖与性能边界 | 词项重合 + 最近 2 轮，无向量/模型筛选；未做大样本/长会话基准；旧图片-only 轮次与超长最近轮次挤占未单独测试 | 同义/跨语言/极短草稿/旧图片引用可能选不到相关历史；长会话每次请求重算词项可能变慢 | 建立含同义、指代、长会话、图片-only 的评估集；必要时调整预算/优先级 | 非阻断（属已声明启发式范围的已知限制） |
| R6 | live 安装页面点验（`C:\Users\cxk\AppData\Local\Folio\...` 与当前 127.0.0.1 页面） | 本审查不操作运行产品；证据文档也承认 live 未点验 | 运行中的 client.js 是否已刷新、真实用户页面是否显示历史提示未知 | 用户刷新页面后由实现者在 live 或隔离环境点验并留存截图/请求 | 非阻断（快照源码审查）；最终交付需 live 验收 |
| R7 | 2048 快照与父代理冻结指纹/最终源工作树的一致性 | 父代理供指纹无法从快照复算；2048 是 20:48 的评估副本，源工作树之后仍在改动；该快照有 CRLF 噪声 | 本报告不能代表最终交付树；最终树可能有不同内容/行尾；当前指纹不能用于最终对象身份 | 源工作树稳定后重新冻结，按统一方法计算并记录 fingerprint，重跑本报告 V1-V11 与真实 Host 检查 | 对 2048 评估非阻断；最终交付需新复查 |
| R8 | 历史选择的透明性与隐私控制 | 弹窗只显示消息/图片数量，不显示选中轮次；没有“不使用历史”或“排除某条历史”的控制 | 用户无法在请求前检查/排除敏感旧消息；可能引发隐私顾虑 | 产品决定是否增加历史预览/排除开关与提示；至少文档明确“会自动发送最近相关历史到术语化模型” | 非阻断（用户要求读取历史，但需明示行为） |

**最终判定：** 针对固定快照 2048，**PASS_WITH_RISKS**（`open_blockers: 0`）。核心最低要求 R2 已满足；无 S1/S2；F-01（S3中，快照行尾/证据）与 F-02/F-03/F-04（S4低）为 OPEN，需要在最终冻结树和真实 DSH 入口复查时确认修复或记录。**这不是最终交付树结论**：父代理已说明会稳定源工作树后重新冻结、修正指纹协议并另行最终复查；届时应以新快照重新执行本审查清单。