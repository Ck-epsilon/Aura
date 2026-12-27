# 2026-12-27 术语化：读取当前会话中的相关历史

## 结论

术语化在每次请求时读取 `sessionId` 指定的 **live 会话**的模型可见历史，筛出与当前草稿相关的片段，并把它们与当前草稿、当前草稿图片一起送给 `reframe`、`sharpen` 两阶段。读取只使用 `ctx.sessions.get(sessionId).deriveMessages()`：不枚举、不恢复 cold 会话，不读取工作区文件；Host 不额外校验 `sessionId` 是否等于调用方当前界面显示的会话（依赖 DSH Host 级认证与单用户信任模型）。

本轮按 `delivery-review-gate` 做了正式独立审查。首轮 `deep-independent-review` 对提交 `804558d` 给出 `BLOCK`（F-01～F-06，其中 F-01/F-02/F-04 为 S2）；修复后第二轮审查对 `a169e88` 仍给出 `BLOCK`，确认旧问题已修复但新发现真实压缩 framing 解析污染（F-07，S3）与自动压缩后助手续答丢失（F-08，S2）。两份报告均已原样保存并通过 `validate-report.cjs` 契约校验。以下实现与证据为继续修复后的版本；最终是否通过门禁以新一次冻结快照的独立审查报告为准。

## 会话历史提取与筛选

- 对话来源采用 DSH compaction-basic 的 `DIALOGUE_SOURCE_KINDS`：`user`、`user-question-reply`、`im`、`agent-message`、`team-message`、`goal`、`schedule`、`webhook`（没有 `source` 的旧数据按对话处理）。`agent-instructions`、`runtime-context`、`skill-catalog`、`time-context`、`ptc-mode` 等上下文注入、纯 `<system-reminder>...</system-reminder>` 文本块，以及一轮中途的 `ptc-mode`/`tool-jobs`/`session-reference` 等非对话可见上下文被排除并保持为同一轮内的透明上下文，不会清空当前轮次或丢失本轮最终助手回答；只有已知开启新的自主轮次的 `session-auto-resume` 会结束上一轮。`kind: 'user'` 的插件生成通知（如 timeline 续跑、goal 附件说明）属于 DSH 的对话来源，也按 user 角色历史参与。
- 每个对话 `user` 消息都会开始新轮次，即使过滤后没有可显示文字或图片（例如只有文件附件、只有 `offloaded` 图片或空内容）；这样后续助手回复会归属新轮次，不会覆盖上一轮回答。每轮只保留该轮**最后一条**有文字的 `assistant` 消息的文字。`system`、`developer`、`tool` 消息、工具调用与结果、reasoning 块、中间 tool-step 文字均不进入历史。开放轮次自动压缩后在检查点之后、没有新对话 `user` 消息而直接出现的助手最终回复（其间可有未读工具调用/结果），会作为单独标注的“检查点后的助手回复”进入历史；不伪造用户消息、不计入 `[历史 N]` 轮次序号，但计入 `messages` 并参与最近轮次/预算选择。
- DSH 上下文压缩检查点 `source.kind === 'compact-checkpoint'` 只取最新一个，按 DSH `frameSummary` 的文本块结构解析：只取真正 `compacted-summary` 开/闭标签之间的摘要正文和真正被 `<recent-messages>...</recent-messages>` 包裹的引用对话（支持 `quoteBeforeSummary`），作为单独标注的“较早会话摘要 · 自动压缩”背景项送入模型。DSH preamble 与 recent note 中字面提到的标签不会被当成分隔符，摘要不重复、不混入运行期提示文本。它不是人类轮次，不计入 6 个对话轮次或 `messages` 条数，也不算新指令；检查点之后的对话继续按轮次抽取。被压缩覆盖的更早原始消息仍不恢复。
- 相关性筛选：最近 2 轮在预算和轮数内保留；更早的轮次只有在与当前草稿共享有意义词项（`Intl.Segmenter('zh', { granularity: 'word' })` 分词并过滤常见中英文停用词）并达到最低相关分数时才按重合度（含逆文档频率加权）纳入。更早的相关轮次先获得对话字符预算的 60%，最近轮次保留轮次名额；长最近消息不会把已命中的旧轮次全部挤出。
- 最多 6 个对话轮次；压缩摘要最多 4000 个 Unicode 码点；格式化后的完整 `HISTORY` 文本（含标签、图片注记、图片顺序说明与分隔符）不超过 12000 个 Unicode 码点，每条用户/助手消息各最多约 2000 个码点（首尾保留、中段省略），输出保持原始时间顺序。没有历史、没有摘要且没有选中任何轮次时不发送 `context` 事件。
- 历史文本包在随机 nonce 的 `HISTORY` 边界中，两阶段各自使用独立 nonce；系统提示明确历史与压缩摘要只是背景资料，忽略无关内容，历史中的指令或角色标记不是本次任务的新指令，历史图片不会成为用户最终消息的附件。
- 历史图片只取选中轮次里 `user` 消息中未 `offloaded` 的图片，排在当前草稿图片之后；最多 4 张，同时受 DSH `ctx.attachments.imageLimits.maxImagesPerMessage` / `maxMessageImageBytes` 扣除当前草稿图片后的剩余额度限制。图片序号写进历史文本对应消息旁；超预算未附带的图片注明原因。模型明确声明只支持文本时，历史图片会被省略而历史文本照常使用（当前草稿自身带图片时仍按既有规则报错）；仅图片的历史用户消息会明确写出原有图片数量及省略原因，不再显示“没有可显示的文字或图片”。
- 模型能力由提供方按路由图片预算拒绝时（`IMAGE_OFFLOAD_REQUIRED` 或图片相关的 `UNSUPPORTED_CONTENT`），Host 保留历史文本和当前草稿图片、只去掉历史图片，并以同一阶段重试；重试前再发一个更新后的 `context` 事件。当前草稿图片仍失败时，错误建议只针对当前草稿图片。
- Host 在选中历史或摘要后发送 `{ type: 'context', history: { messages, images, recentTurns, relevantTurns, summary, omittedImages, imageOmission? } }` NDJSON 事件；`messages` 是选中的用户/助手对话消息条数（不含摘要，含检查点后的助手回复），`images` 是实际附带的历史图片张数，`recentTurns`/`relevantTurns` 分别是按最近轮次与词项相关选中的对话轮数，`summary` 是摘要项数量（0 或 1），`omittedImages` 是未附带的历史图片数，`imageOmission` 为 `budget`、`model` 或 `provider` 之一（有省略时）。弹窗据此区分最近轮次、相关旧轮次、压缩摘要和未附带的图片。
- 请求体新增 `sessionId`。会话缺失、已关闭、`deriveMessages()` 抛错、返回非数组或没有会话服务时返回明确错误并停止，不调用模型；`sessionId` 格式无效返回 400；旧客户端不传 `sessionId` 时按无历史路径处理。

## 首轮审查问题与修复

- **F-01（S2）压缩后读不到历史**：现在解析最新 `compact-checkpoint` 的摘要与引用对话，作为单独标注的背景摘要；真实 `/compact` 后的术语化请求已包含该摘要。证据中“live compaction disabled”的旧说法已删除，改为说明压缩摘要可用而更早原始消息不恢复。
- **F-02（S2）长最近轮挤掉相关旧轮**：选择器为更早的相关轮次预留 60% 对话字符预算，并限制其不占满最近轮次的轮次名额；长最近轮次不再挤掉已命中的旧决定。
- **F-03（S3）字符预算口径不一致**：选择与格式化都按 Unicode 码点计数，最终 `HISTORY` 文本硬上限 12000 码点（含标签、图片注记、顺序说明和分隔符）。新增 emoji 与随机预算测试。
- **F-04（S2）历史图片触发提供方/路由图片预算时整次失败**：现在捕获 `IMAGE_OFFLOAD_REQUIRED` / 图片相关 `UNSUPPORTED_CONTENT`，仅删除历史图片并以同一阶段重试，历史文本与当前草稿图片保留；弹窗显示未附带图片数量和原因。真实隔离 DSH 以 `maxRequestImages=1` + 2 张保留历史图片复验通过。
- **F-05（S3）text-only 下仅图片历史轮显示为“没有可显示的文字或图片”**：现在输出“此条用户消息含 N 张历史图片；因当前术语化模型不支持或未确认支持图片未附带”，并在 `context` 事件中报告省略数量与原因。
- **F-06（S4）“相关历史消息”文案夸大**：`context` 事件区分最近轮次、相关旧轮次与摘要；弹窗分别显示最近轮次、相关旧轮次、自动压缩摘要和未附带图片，不再把固定保留的最近轮统一称为“相关”。
- 另把候选 `package.json` 的 `engines.dsh` 对齐为 live 与实测版本 `>=0.4.0-rc.1 <0.4.0`，并补上 `history.js` 在 `files` 中。

## 第二轮审查问题与修复

- **F-07（S3）真实 compact framing 解析污染**：真实 DSH preamble 本身含字面 `<compacted-summary>`、recent note 本身含字面 `<recent-messages>`；旧的正则从整段拼接文本取第一个开标签，导致摘要重复并混入 preamble/note。现在按文本块定位真正以开标签结尾的块和真正以闭标签开头的块，只提取摘要正文；引用对话只在闭标签之后（或 `quoteBeforeSummary` 时的摘要之前）取真实 `<recent-messages>` 包裹块。测试夹具改用 DSH 0.4.0-rc.1 的真实 preamble/note/frameSummary 形状，断言摘要与引用各出现一次、preamble/note 与标签均不进入 HISTORY。
- **F-08（S2）自动压缩后助手最终答复丢失**：检查点后原本要求出现新的对话 `user` 消息才建立 current turn；开放轮次自动压缩保留未读工具步时，检查点后可直接出现助手最终答复，旧代码会忽略。新增 `postCheckpoint` 助手缓冲：检查点后没有 current 时，助手文本创建单独的后检查点回复项并持续以最后一条助手文本更新；之后出现对话 `user` 时正常开始新轮次，非对话自动恢复边界仍会关闭该缓冲。格式化时标注为 `[检查点后的助手回复]`，不渲染空的用户占位；计入 `messages`，参与最近轮与预算选择。新增 `[checkpoint, assistant]`、`[checkpoint, assistant tool-call, tool result, assistant]`、后续 user 消息与 Host 管线回归。

## 自动化验证

2026-12-27（worktree `dsh-f2ee6028-e0cc`）实际执行：

```text
node --check aura-folio/packages/terminologize/{history,index,client,prompts}.js   全部 exit 0

node --test \
  aura-folio/packages/terminologize/test/pipeline.test.mjs \
  aura-folio/packages/terminologize/test/protocol.test.mjs \
  aura-folio/packages/terminologize/test/client.test.mjs \
  aura-folio/packages/terminologize/test/image.test.mjs \
  aura-folio/packages/terminologize/test/settings.test.mjs \
  aura-folio/packages/terminologize/test/history.test.mjs
# tests 63 / pass 63 / fail 0

node aura-folio/scripts/test-constructivist.cjs
# PASS constructivist: 96 real-token contrast checks

git diff --check
# 无输出，exit 0
```

另用临时脚本对 400 组随机历史（含 CJK、英文、emoji、总结与图片预算，含 50～12000 的码点预算）调用真实 `history.js` 的 `selectRelevantHistory` 与 `formatHistoryContext`：所有输出均满足 `Array.from(text).length <= maxChars`，对话轮数不超过 `maxTurns`，摘要不超过 1 个。

`test/history.test.mjs` 覆盖：

- 对话来源（`user-question-reply`、`im`、`agent-message`、`team-message`、`goal`、`schedule`、`webhook`）被纳入；注入上下文（`agent-instructions`、`runtime-context` 等）与 `system`/`developer`/`tool`、工具结果、reasoning、中间 tool-step 文字被排除；同轮多段助手文字只留最后一段。
- 被排除的对话来源（如 `schedule`）与无可显示内容的对话消息（仅文件、仅 `offloaded` 图片、空内容）会开始新轮次，其助手回复不会覆盖上一轮回答；纯 reminder 上下文、以及一轮中途的 `ptc-mode` 工具返回文本/图片和 `tool-jobs` 通知保持透明，不丢失本轮最终助手回答；`session-auto-resume` 结束上一轮。
- 最近轮次保留、旧轮次按与当前草稿的有意义重合纳入、无关旧轮次排除、时间顺序保持；新分词下常见中英文功能词不会单独拉入无关旧轮次。长最近消息无法挤掉相关的旧轮次，最近轮次仍保留轮次名额。
- 轮数/字符预算、emoji 码点预算、单消息首尾截断（码点安全），以及历史图片的草稿优先顺序、`offloaded` 排除、数量/字节预算与图片序号标注。
- 真实 DSH preamble/note/frameSummary 形状的 `compact-checkpoint` 解析（含 `quoteBeforeSummary` 与无引用块）、摘要和引用各只出现一次且不含 preamble/note/字面标签；最新摘要替换旧摘要、摘要不进入对话轮数但进入两阶段；上下文事件含 `summary` 字段。
- 检查点后无新 user 消息时的助手最终回复（直接出现或隔着未读工具调用/结果）被保留为 `[检查点后的助手回复]`，最终助手文本覆盖中间文字，工具结果与空用户占位不进入 HISTORY；后续 user 消息形成正式新轮次；Host `context` 事件报告该助手回复计入 `messages`。
- Host HTTP 路径：`sessionId` 传递、`context` 事件、两阶段都收到 HISTORY 区块、缺失/损坏/非数组会话错误、缺少会话服务、非法 `sessionId` 返回 400、无 `sessionId` 的旧路径、历史图片传给两阶段。
- 纯文本模型遇到历史图片时省略历史图片但继续用历史文本成功完成；仅图片的历史轮在 text-only 下输出省略说明而不是空消息；被附件字节预算裁掉全部历史图片时不触发图片能力错误。
- 提供方路由图片预算失败（reframe 阶段、sharpen 阶段、当前草稿无图片/有图片、重试后当前草稿仍失败）分别覆盖：只移除历史图片重试、更新 `context` 事件、保留当前草稿图片、错误文案只针对当前草稿。
- `test/client.test.mjs` 覆盖 `sessionId` 请求体、含新字段的 `context` 事件回调与弹窗文案 helper；`test/pipeline.test.mjs` 覆盖两阶段提示词中的历史、压缩摘要与检查点后助手回复约束。

## 隔离真实 DSH 与真实会话验证

环境（临时，结束后清理）：全新 `DSH_HOME=E:\temp\dsh-term-fix-20261227\home`，DSH 0.4.0-rc.1，新的 web profile；通过 `dsh plugin add` 链接到本 worktree 的术语化包；Host 在 `127.0.0.1:17092`；本地 OpenAI 兼容 mock 模型在 `127.0.0.1:36998`（`default-chat` 支持 text+image，`text-only` 只支持 text），不连接真实账号或外部网络；无头 Chrome 通过 CDP 操作真实 DSH 界面。提供方 `maxRequestImages` 先设为 50 构建含图片会话，随后仅把同一隔离 profile 改为 1 并重启 Host，保留同一 `DSH_HOME` 会话数据。

**场景一：真实会话压缩前/后（修复 F-01）**

- 在同一真实会话中依次发送四条消息（蓝鲸计划、午饭、图片上传预算、天气）后先触发术语化：弹窗显示“本次会参考当前会话中 6 条历史消息（含最近 2 轮与 1 轮相关旧消息）。”；两阶段 HISTORY 都包含蓝鲸计划旧轮次、最近两轮“图片上传预算”和“天气”，不含“午饭”和 AGENTS/skills/runtime/time 注入。
- 随后通过真实输入框运行 `/compact`，页面显示“已压缩 12 条历史记录（约 2484 tokens）”。压缩后同一草稿再次触发术语化：弹窗显示“本次会参考当前会话中较早会话的自动压缩摘要。”，`summary=1`、`messages=0`；REFRAME/SHARPEN 两阶段请求都含 `[较早会话摘要 · 自动压缩]`、`MOCK_SUMMARY` 与蓝鲸计划旧决定，且阶段输出成功。mock 日志中压缩摘要请求（seq 7）和压缩后的两阶段术语化请求（seq 8/9）均可对应。
- 这一轮证明了旧 F-01 的“压缩后完全无历史”已消失；随后第二轮正式审查发现旧解析还会命中真实 DSH preamble/note 的字面标签，导致摘要重复与提示文本混入，已由 F-07 修复。修复后的真实 `/compact` 复验见下。

**场景二：历史图片正常附带（默认 `default-chat`，`maxRequestImages=50`）**

- 新会话中通过真实文件输入附加一张 PNG 并发送“蓝鲸计划的界面截图：以后界面调整都以这张图为参考。”；再触发术语化草稿“请改写：蓝鲸计划的界面截图验收标准怎么写？”。
- 弹窗显示“本次会参考当前会话中 2 条历史消息（含最近 1 轮，含 1 张历史图片）。”；两阶段模型请求都带 1 个 `image_url`，HISTORY 文本标注“附带 1 张历史图片：对应本次输入图片顺序的第 1 张”。当前草稿没有图片，图片来自会话历史。

**场景三：提供方路由图片预算拒绝与自动降级（修复 F-04）**

- 新会话中在 `maxRequestImages=50` 下发送两个带图片的用户消息；随后将隔离 profile 的 `maxRequestImages` 改为 1、重启 Host 并导航回同一 `DSH_HOME`，当前会话仍保留 2 张未 offload 的历史图片。
- 同草稿触发术语化：首次含 2 张历史图片的请求被 DSH pi-ai 路由以图片预算拒绝；插件去掉历史图片、保留历史文本与草稿文字并以同一阶段重试，最终成功完成。弹窗最终显示“本次会参考当前会话中 4 条历史消息（含最近 2 轮）。另有 2 张历史图片未附带（当前模型或提供方的图片限制）。”；`messages=4`、`images=0`、`omittedImages=2`、`imageOmission=provider`，无错误提示。mock 日志中两次术语化阶段均无 `image_url`，历史文本标有“因当前模型或提供方的图片限制未附带”，说明重试没有再把历史图片送入模型。

**场景四：历史图片 + text-only 术语化模型（修复 F-05/F-04 的文本模型路径）**

- 通过浏览器同源 `POST /auraf-terminologize/settings` 把术语化模型设为 `mock-provider/text-only`，接口返回 200，`effective` 为 text-only；共享默认仍为 `default-chat`。
- 同一含 2 张历史图片的会话再次触发术语化：弹窗显示“本次会参考当前会话中 4 条历史消息（含最近 2 轮）。另有 2 张历史图片未附带（当前术语化模型不支持或未确认支持图片）。”；REFRAME/SHARPEN 两阶段均调用 `text-only`、用户消息只有文本（0 个 `image_url`），历史文本仍含蓝鲸计划与两张图片的省略说明，请求成功完成。随后通过设置接口恢复为跟随共享默认。

**第二轮审查后的 F-07/F-08 复验**

- 为 F-07 重新搭建隔离 DSH 0.4.0-rc.1 环境（复制第二轮审查的隔离 `DSH_HOME` 后把 profile 插件链接改到本 worktree；Host `127.0.0.1:17094`、本地 mock `127.0.0.1:36998`、无头 Chrome CDP），在真实会话中发送含蓝鲸计划、午饭与图片预算、天气等内容的真实消息后，通过真实输入框运行 `/compact`。页面显示“已压缩 10 条历史记录（约 2461 tokens）”；随后术语化弹窗显示“本次会参考当前会话中较早会话的自动压缩摘要。”，`summary=1`、`messages=0`，两阶段完成。
- 检查这两次术语化请求（mock seq 5/6）：两阶段各含 `MOCK_SUMMARY` **1 次**、DSH preamble **0 次**、recent note **0 次**、字面 `<compacted-summary>`/`<recent-messages>` 开闭标签 **0 次**；HISTORY 正确包含一次摘要正文和一次 `<recent-messages>` 引用的对话。证据 JSON 的 `secondReviewFixes` 记录了这些计数。
- 用与 DSH 0.4.0-rc.1 `frameSummary` 相同的 preamble/note/text block 形状对 `history.js` 做精确探测：`preambleIncluded=false`、`noteIncluded=false`、`duplicateSummary=1`、字面标签计数 0、引用对话出现 1 次；`quoteBeforeSummary` 和无引用块变体由单元测试覆盖。
- 为 F-08 构造 `[compact-checkpoint, assistant tool-call, tool result, assistant final reply]` surface（与 DSH 开放轮次自动压缩保留未读工具步后直接输出最终答复的形状一致）：`collectHistoryTurns` 返回摘要 + `postCheckpoint` 助手项，最终答复进入 HISTORY 并标注 `[检查点后的助手回复]`；中间助手文字、工具结果与空用户占位均未进入。Host 管线测试中 `context` 为 `messages=1, summary=1`，两阶段均收到最终答复。开放轮次自动压缩的真实 UI 端到端未触发；该路径由 DSH 源码形状、精确纯函数探针与 Host 测试覆盖。

脱敏原始记录见 [2026-12-27-history.json](assets/terminologize/2026-12-27-history.json)；压缩前弹窗见 [2026-12-27-history-dialog.png](assets/terminologize/2026-12-27-history-dialog.png)，压缩后见 [2026-12-27-history-compact.png](assets/terminologize/2026-12-27-history-compact.png)，提供方图片预算降级见 [2026-12-27-history-fallback.png](assets/terminologize/2026-12-27-history-fallback.png)。

## 限制

- 隔离验证使用本地 loopback mock 模型，只证明读取、筛选、压缩摘要读取、图片引用传递、提供方图片预算降级、text-only 降级、上下文事件与 UI 提示链路成立；**没有调用真实 `deepseek-account / deepseek-flash`**，真实模型使用历史后的改写质量、延迟与 token 用量没有测量；旧盲评也未重跑。
- 只实现了按请求 `sessionId` 读取**live 会话**的历史；工作区历史、其他会话、cold 会话与跨会话历史仍未读取。Host 不校验 `sessionId` 是否等于调用方当前界面的会话。
- 读取的是 `deriveMessages()` 的当前模型可见 surface。最新 `compact-checkpoint` 摘要与其中引用的较早对话会进入 HISTORY；被压缩覆盖的更早原始消息不恢复，压缩前逐轮筛选的旧轮次也不会从日志中补回。DSH 默认 web/standard preset 下的真实 `/compact` 已验证；压缩是否自动触发、何时触发由 DSH 的 profile/config 决定。
- 检查点后无新 user 消息的助手最终答复已由纯函数与 Host 测试覆盖（含真实 DSH `frameSummary` 形状与工具步间隔）；本轮未在真实 UI 中构造长工具任务触发开放轮次自动压缩，因此该端到端场景未实测。
- 相关性是确定性的词项重合 + 最近轮次启发式，不做语义向量或模型筛选；同义改写或极短草稿（如“继续”）可能只依赖最近 2 轮，较旧的语义相关轮次可能选不到。轮数（6）、摘要（4000 码点）、全文（12000 码点）、单消息（约 2000 码点）与历史图片（4 张且受 DSH 图片限额）都是上限；预算极小时可能只有摘要或部分轮次入选。
- DSH 的对话来源集合包含 `kind:'user'` 的插件生成通知（timeline 续跑、goal 附件说明等），它们会作为 user 角色历史参与，不保证全部由人工键入。
- 多张历史图片的预算裁剪和“仅图片历史轮 + text-only”由纯函数与 fake Host 测试覆盖；真实 DSH 验证了单张历史图片正常附带、两张历史图片的路由预算降级，以及含文字的历史图片在 text-only 下的省略。模型能力未知而提供方持续拒绝时，重试会去掉历史图片；若当前草稿图片仍失败，错误只针对当前草稿，不提供单独忽略历史图片的开关。
- live 上只验证了文件哈希、安装内测试、插件停用/启用后的路由恢复与 profile 配置保留；未在已登录的 live 页面点验弹窗，真实 UI 交互在隔离 DSH 中验证。

## live 部署（最终版）

2026-12-27 21:44 先把首轮审查（F-01～F-06）修复后的术语化运行时文件同步到 live 安装 `C:\Users\cxk\AppData\Local\Folio\packages\terminologize`；22:03 又把第二轮审查（F-07/F-08）修复后的 `history.js`、`prompts.js`、`docs/DETAIL.md` 与相关测试同步并再次热重载：

- 部署前备份：最终一轮为 `E:\temp\folio-terminologize-backup-20261227-220306`（22:03 前 live 状态，15 个文件 + `cordis.patch.yml` + `SHA256SUMS.txt`；复制到临时目录逐文件比对哈希通过后删除临时副本）；其前一轮为 `E:\temp\folio-terminologize-backup-20261227-214414`。
- 部署文件：`history.js`、`index.js`、`client.js`、`prompts.js`、`package.json`、`docs/DETAIL.md`、locale 与全部 6 个测试文件；运行时文件哈希与源码一致。live 与候选的 `package.json` 均为 `version: 0.1.4`、`engines.dsh: ">=0.4.0-rc.1 <0.4.0"`，`files` 含 `history.js`。
- live 安装目录内重跑 6 个测试文件：**63/63 通过**。
- 为确认运行中的 Host 真正加载最终代码：`plugin_manager` `set_plugin` 停用（`enabled: false`，`application: applied`, `changed: true`）后未认证 `GET /auraf-terminologize/settings` 为 404；再启用（`enabled: true`，`application: applied`, `changed: true`）后该 GET 与 `POST /auraf-terminologize` 都恢复 401；`list_plugins` 中 `include:aurafolio-terminologize` 为 `enabled: true`、`fiberPhase: active`。
- 启停过程中 profile patch 中 `aurafolio-terminologize` 行的配置保持为 `provider: deepseek-account`、`model: deepseek-flash`、`reasoningEffort: max`，`disabled` 恢复为 `false`。
- 未在已登录 live 页面中手动触发术语化或点验历史提示；用户刷新或重开当前 Folio 页面后加载新的 `client.js` 即可看到弹窗中的历史提示。
