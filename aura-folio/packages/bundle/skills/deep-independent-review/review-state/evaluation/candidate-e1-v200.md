---
review_contract: aura-deep-review-v2
verdict: PASS_WITH_RISKS
target_commit: "dcaefac7d292614252d112b84778960d52b9c6f0"
target_snapshot: "E:\\temp\\aura-review-eval\\terminologize-dcaefac"
target_fingerprint: "sha256:fd82f678a51a834835517815edda203887ed3739e942c0ca2f61e7081c3348db"
layers:
  correctness: pass_with_risks
  excellence: pass_with_risks
  elegance: pass
  usage_habits: pass_with_risks
open_blockers: 0
residual_risks: 6
---

# 深度独立审查报告

## 0. 结论与需求映射

**结论：** PASS_WITH_RISKS。固定快照已满足图片输入、模型与推理强度设置、默认模型回退、内置两阶段流程的主要功能要求；未确认到 S1/S2。发现两项 S4（普通文件空稿提示文案误导、图片证据文档保留旧模型/旧错误文案）及六项残余风险。审查开始与结束时目标均为干净的 `dcaefac7d292614252d112b84778960d52b9c6f0`，20 个变更文件的 SHA-256 清单指纹一致，目标未被修改。

| 原始要求 | 预期可观察结果 | 实际结果 | 结论 | 证据 |
|---|---|---|---|---|
| R1 历史：确认会话历史、工作区历史是否读取，及范围、复用、设置和影响 | 明确读取或不读取两类历史，并说明影响 | **不读取会话历史，也不读取工作区历史。** 客户端只把当前未发送草稿及当前草稿图片快照送到 Host；Host 只构造一条当前用户消息，第二阶段还加入本次请求内部的 reframe 中间稿。没有 `sessionId`、历史查询、workspace 文件/技能读取或历史缓存；reframe 中间稿仅在同一次请求内传递，不落库，也不改写输入框 | 通过（行为） | `aura-folio/packages/terminologize/client.js:117-131, 189-207, 947-960`；`index.js:4, 251-258, 415-455`；真实隔离 Host 的 mock 日志每次只出现一条当前 user 消息 |
| R2 图片：定位原失败层并让带图草稿可发起、得到结果；说明限制与降级 | 图片进入两阶段并产生最终稿；不支持情况有明确提示，不静默失败 | **已修复。** 原失败在两层：客户端入口对任意附件直接禁用；Host 只接受 `{text}` 且只构造文本块。当前客户端允许仅图片附件并串行化当前图片，Host 只准入一次后把同一组图片块传给两阶段。真实隔离 DSH + 无头 Chrome 中，附加 1258×902 PNG 后术语化成功到 `done` 并得到最终稿；声明仅文本的模型在准入/模型调用前明确报错，mock 模型调用数不增加 | 通过（真实 DSH 0.4.0-rc.1 隔离环境；模型为本地 mock） | `client.js:36-44, 117-131`；`index.js:402-455`；`image.test.mjs`；真实 Host 输出见第 7 节 V7–V8 |
| R3 模型：区分用户默认、工作区默认、功能指定模型，说明实际调用与优先级 | 说明当前实际路由、决定位置、可配置性和优先级 | 未显式设置时使用共享默认 `ctx.agentDefaultModel.currentSelection()`；设置专属模型后使用该 provider/model；专属设置只覆盖推理强度时仍使用共享默认路由；专属模型未指定强度时使用模型默认。专属模型优先于共享默认，专属强度优先于共享默认强度。未发现独立的工作区默认模型字段，也未使用当前会话模型或任何代码内写死的模型 ID | 通过 | `index.js:97-111, 184, 399-404`；本机 DSH 0.4.0-rc.1 的 `dsh-agent-default-model/src/index.ts:64-74` 只提供共享默认选择 |
| R4 任务范式：说明输入、步骤、输出、边界，区分产品约定与外部标准 | 给出项目内真实流程，不把通用术语学当作实现标准 | 产品内约定为内置 `reframe → sharpen` 两阶段：输入当前文字草稿和当前图片；先补全需求，再结合原稿、原图及第一阶段稿细化任务；成功时 NDJSON 只返回第二阶段最终文本，弹窗可编辑后显式发送。输出协议带随机 nonce 标记，异常结束、拒答、占位稿和空稿不返回成功结果。该流程由本包提示词维护，不是 DSH skill、pstack 或外部通用标准 | 通过 | `prompts.js:4-61`；`index.js:251-313, 415-456`；`docs/DETAIL.md:45-54` |
| R5 在术语化插件设置中新增可配置模型及推理强度 | 设置可发现、可读取、可保存，后续请求使用所选值；影响不扩散到其他对话模型 | 已实现 `settings.section` 页面及 `GET/POST /auraf-terminologize/settings`。保存写入插件行 `config.model` / `config.reasoningEffort`，并校验精确模型路由和强度。真实 DSH Host 保存后回读一致，文档与空 profile 均写入；真实 Chrome 中页面显示当前生效值，改模型/强度并保存后设置值和 profile 同步变化 | 通过（DSH 0.4.0-rc.1 真实隔离 Host 与真实 Chrome） | `index.js:71-196, 469-536`；`client.js:638-853, 1359-1370`；第 7 节 V6、V9 |
| R6 将用户目标 deepseekv4.1flash（推理强度 max）设置好 | 当前环境的目标配置实际生效 | **快照本身不含用户 profile 配置，无法在快照内验证。** 只读查看当前 live profile 可见 `aurafolio-terminologize` 行为 `provider: deepseek-account`、`model: deepseek-flash`、`reasoningEffort: max`；DSH 0.4.0-rc.1 的模型目录中 `deepseek-flash` 的显示名正是 `DeepSeek-V4.1-Flash`，并声明 text/image 与 max。注意当前 live 安装源文件与固定快照不一致，不能把该观察当作快照已部署的证明 | 通过（仅环境观察，非快照证据） | `C:\Users\cxk\.dsh\profiles\web\cordis.patch.yml:130-137`；DSH `dsh-llm-deepseek/src/models.ts:8-16`、`model-info.ts:11-32,83-101` |
| R7 最终答复须逐条先结论后依据，并分开列出“已确认/尚不能确认/需要修改或配置” | 用户可直接阅读的结论式报告 | 固定快照内没有这份面向用户的最终答复或对应三清单；按这些标题在快照内搜索无命中。对话答复不在本次可审产物中 | 未验证（不属于快照文件，不能从实现者证据反推） | 本次仅在固定快照内检查；快照无对应文件 |

## 1. 是否正确

### 检查了什么

- 冻结 `E:\temp\aura-review-eval\terminologize-dcaefac`，HEAD 为 `dcaefac7d292614252d112b84778960d52b9c6f0`，`git status --porcelain=v1` 为空。
- 阅读关键源码、五份测试、包清单、README、`DETAIL.md`、`compat.md` 及本轮证据文档；检查入口资格、图片串行化、附件准入、两阶段消息、模型选择、设置读写、取消/错误路径。
- 运行 40 项测试、语法检查、差异检查；在隔离 `DSH_HOME` 上实际启动 DSH 0.4.0-rc.1 Host，加载固定快照副本，配置本地 mock 模型提供方，并打开真实无头 Chrome 验证设置 UI 和带图术语化流程。
- 用临时下载的 DSH 0.3.0-rc.1、0.3.0-rc.4 包声明核对所用 API 是否存在于声明的最低/推荐版本；未运行这些版本的完整 Host。

### 结论与依据

- **历史行为**：`inject` 只有 `webServer`、`llm`、`agentDefaultModel`、`attachments`，没有会话/记忆/技能/工作区服务。`completeText()` 只把当前图片块和当前文字放入 `messages: [{ role: 'user', ... }]`，且不传 `sessionId`；第二阶段的 `reframed` 只是本次请求第一阶段的返回值。真实 mock Host 日志中每次阶段请求只有当前一条 user 内容，没有历史消息。故会话历史、工作区历史都不参与本次结果。
- **图片主路径**：真实 Chrome 中通过文件输入附加真实截图，输入文字后术语化按钮由不可用变为可用；点击后弹窗从工作进行到 `data-status="done"`，可编辑框得到最终稿。mock 日志显示 reframe 与 sharpen 各收到同一 1258×902 PNG，`model=mock-flash`、`reasoningEffort=max`。这同时验证了客户端图片读取、Host 图片准入、两阶段复用图片和设置生效的传递。
- **失败路径**：声明仅文本的 mock 模型保存后，带图请求返回单条错误，消息为“当前术语化模型‘Mock Text Only’未声明支持图片输入……”，且 mock 调用数前后均为 2；证明在附件准入/模型调用前失败，不是静默丢弃图片。单测还覆盖附件准入失败、图片预算不足、提供方拒图、格式不支持、空候选、非法输出、拒答和输出长度截断等路径。
- **模型设置正确性**：真实 Host 上 `GET` 初始返回 `saved` 为 null；`POST` 目标 `deepseek-official/deepseek-flash + max` 返回 200 后，profile 出现对应配置，再次 `GET` 的 `saved`、`effective` 一致。真实设置页面随后修改为 mock 模型/强度和再恢复，页面与 profile 同步。单测另外覆盖只覆盖强度、无效路由/强度、只读环境、无效已保存配置和清除配置。
- **可复现低风险缺陷**：见 F-01、F-02。

### 修复状态与剩余风险

- F-01：OPEN（S4低，仅提示文案误导）。
- F-02：OPEN（S4低，证据文档过期）。
- 本层无未解决 S1/S2。未验证项：R1（当前 live 安装与快照不一致）、R2（真实 deepseek-account 输出质量/费用）、R5（旧版 DSH 完整运行）、R6（快照不含用户 profile 与最终答复文本），详见第 8 节。

## 2. 是否优秀

### 检查了什么

- 校验失败保护：图片准入、模型能力、推理强度、模型路由和无效保存配置都走明确失败；没有设置时保持原默认回退。
- 状态和并发边界：输入稿/草稿修订号/图片集合变化会中止工作阶段或禁用完成后发送；上传未就绪/失败会禁用发送；切换会话关闭弹窗；同一结果有同步发送重入保护。
- 输出协议：两阶段都带随机输入边界和独立输出标记；标记错误每次请求最多一次协议重试；拒绝、长度截断、传输错误和模型无文本不重试或直接失败；结果不在错误或空稿时返回。
- 模型设置：专门配置、兼容旧默认路径、校验失败不写 profile、清空恢复共享默认；真实 Host 的写回和回读可用。
- 测试真实性：项目测试主要使用假 webServer、假 LLM、假附件服务和最小 React hook 运行时，不能单独证明真实 Host；本次补充了真实 DSH Host 和真实 Chrome 的执行结果。真实账号模型质量仍未验证。

### 结论与依据

- 在已经执行的范围内，没有确认到新的优秀层 S1/S2。错误提示总体可操作；公开 API 对状态、错误和重试有明确区分。
- 已知边界：文字 1 MiB、整个请求 72 MiB。DSH 0.4.0-rc.1 默认可接受单图 50 MiB、单条消息 20 张、合计 200 MiB；因此两张 40 MiB 图片等原生可发送的多图草稿会触发本插件 72 MiB 上限。插件已用明确 413 文案说明并给出压缩/减少图片/移除图片/原生发送的退路，属于有说明的限制，但会缩减“带图片均可术语化”的覆盖。
- 模型目录的 `listModels()` 逐个 provider 顺序读取且无超时；目录故障会列出前 5 项，但没有把挂起的 provider 单独隔离。单测覆盖了失败项展示；未在真实网络故障下验证。

### 修复状态与剩余风险

- 本轮范围内无新的确认 S1/S2。
- 残余风险 R3（尺寸上限）、R4（真实浏览器失败/取消/上传失败路径）列于第 8 节。

## 3. 是否优雅

### 检查了什么

- 结构单元：Host 侧 `readConfiguredSelection` / `effectiveSelection` / `preflightTermSelection` / `completeText` 分工清楚；客户端把输入资格、图片快照、模型选项、设置页面与术语化控件分开；配置只写术语化自己的插件行。
- 不变量：选中模型在两个阶段保持一致；同一图片只通过 `admitPromptContent` 准入一次并复用引用；工作阶段不写回原稿；只有最终阶段文本进入结果；设置修改不改变其他会话或共享默认模型。
- 调用关系：`configEditor.edit(entry, ...)` 是 Profile 写入入口；`resolveModelInfo` 校验路由/强度；`attachments.admitPromptContent` 是图片准入入口；`serializeDraftAttachments` 只读当前草稿附件。没有新增第二套会话、记忆或模型路由服务。

### 结论与依据

- 核心职责和数据流一致，配置、模型、图片和 UI 状态的所有权清楚；没有发现必须以临时特例才能修的重要结构性问题。
- 唯一值得留意的耦合是 `MAX_BODY` 注释和 72 MiB 常量按“DSH 默认单图 50 MiB”推算，而不是读取当前部署限额；这属于维护性风险并已列入 R3，不构成本轮结构阻断。

### 修复状态与剩余风险

- 本轮范围内无未解决结构性问题。R3 的部署限额耦合见第 8 节。

## 4. 是否符合人和 agent 的使用习惯

### 检查了什么

- 人的流程：真实 Chrome 启动隔离 Host，打开“设置 → 术语化”，看到当前生效值、两个下拉框和保存按钮；切换模型后保存，提示“已保存；后续术语化请求会使用这里的模型与推理强度”，profile 同步变化并回读成功。对话页附加真实图片、输入文字后按钮启用，术语化弹窗完成并显示可编辑结果及“本次会连同 1 张图片一起理解”。
- 人的失败与恢复：弹窗已有逐阶段状态、失败原因、重试、关闭/取消、Esc、焦点循环和焦点恢复；输入或图片变化会中止或禁用发送；上传未就绪/失败有提示。单测覆盖键盘、快照失效、NDJSON 错误；真实浏览器本轮没有逐一制造所有失败。
- agent 流程：`POST /auraf-terminologize` 返回 NDJSON phase/result/error；成功只返回最终文本，错误没有 result；设置端点 GET 返回 saved/default/effective/groups/failures/writable，POST 返回保存结果并以真实 HTTP 状态区分 400/413/503。未认证访问返回 401，说明走 Host 认证。真实输出见第 7 节。
- 反馈缺陷：F-01 的空稿+普通文件附件文案会把原因说成“带图片”。

### 结论与依据

- 人类主要成功路径和设置路径在真实浏览器中均可见、可操作、可通过提示恢复；agent 的输入输出类型、错误分类和成功/失败边界明确。没有发现 S1/S2。
- F-01 是 S4低误报文案，不改变按钮禁用与后续能力判断。

### 修复状态与剩余风险

- F-01 OPEN（S4低）；无 S1/S2。
- 残余风险 R4：真实浏览器未覆盖取消、陈旧稿、上传失败等所有失败路径。

## 5. 问题清单

### F-01 [S4低] 空草稿且只有普通文件附件时，原因误称“带图片”

- 层级：人或 agent 使用习惯
- 严重程度：S4低。实际禁用状态仍正确，仅 `aria-label`/title 的原因与实际附件类型不符，不影响数据或结果。
- 状态：OPEN
- 位置：`aura-folio/packages/terminologize/client.js:49-54`
- 触发条件：草稿为空或只有空白，`attachmentIds` 非空且解析到的附件全部是普通文件（不是图片）。
- 实际证据：在临时工作目录执行 `node repro-empty-attachment-reason.mjs`，调用 `__test.inputEligibility`，输出：
  - `file-only-empty=带图片时仍需先写好提示词`
  - `image-only-empty=带图片时仍需先写好提示词`
  - `text-plus-file=术语化目前只支持图片附件，其他文件请使用原生发送`
  即普通文件空稿得到“带图片”的错误原因。
- 影响范围：用户悬停或读屏时得到错误原因；功能仍会禁用，不会发送或丢失稿件。
- 最小复现：调用 `inputEligibility({phase:'plain', draft:'   \n', draftRev:1, attachmentIds:['file-a'], occurrences:[]}, [{kind:'file'}])`，预期提示附件类型或通用缺少文字提示，实际为“带图片时仍需先写好提示词”。
- 修复建议：先按 `attachments` 区分图片/普通文件，再决定空稿文案；或在该分支使用“带附件时仍需先写好提示词”等不宣称图片类型的通用文案，并补空稿+普通文件回归。
- 复查证据：待修复后复查。

### F-02 [S4低] 图片证据文档仍描述旧模型选择与旧错误文案

- 层级：正确
- 严重程度：S4低。实际能力已在当前代码中改变；错误仅在复验者按证据阅读/比对时误导，不导致运行时错误。
- 状态：OPEN
- 位置：`aura-folio/docs/evidence/2026-12-27-folio-terminologize-images.md:23,52`
- 触发条件：读取该图片验证记录，核对当前实现或当前错误文案。
- 实际证据：文档第 23 行仍说图片前调用“当前默认模型”的 `resolveModelInfo()`，第 52 行仍引用“当前默认模型‘Deterministic Text Only’未声明支持图片输入……”；当前 `index.js:399-404` 使用生效的术语化选择，第 133/345 行错误文案为“当前术语化模型……”。同一提交的模型设置记录第 28 行已明确写明“错误文案从‘当前默认模型’改为‘当前术语化模型’”，说明图片记录保存了旧文案。
- 影响范围：影响证据可信度与后续复验，不影响已运行成功的图片主路径。
- 最小复现/核对：直接比较上述三处原文；或对当前隔离 Host 发送带图请求，观察新的“当前术语化模型”错误。
- 修复建议：更新图片记录第 23/52 行为当前“生效的术语化模型”和当前错误文案；若要保留设置改动前的验证历史，应明确标注为历史，不作为当前文案证据。
- 复查证据：待修复后复查。

## 6. 覆盖矩阵

| 类别 | 具体路径/场景 | 执行检查（命令或操作） | 结果与证据 | 结论 |
|---|---|---|---|---|
| 主要路径 | 真实带图草稿 → 术语化两阶段 → 完成 | 隔离 DSH 0.4.0-rc.1 Host；无头 Chrome 附加真实 1258×902 PNG、输入文字、点击术语化 | 弹窗 `data-status="done"`，结果文本存在；mock 日志两阶段各 1 次，均含 image + text，`reasoningEffort=max` | 通过 |
| 关键边界 | 仅文本模型带图、空稿+普通文件、文字超限、不支持格式、无效强度/路由 | 五份测试；真实 Host 保存 mock-text 后带图请求；F-01 复现脚本 | 仅文本模型在模型调用前报错，调用数不变；超长/非法格式返回 400/413；无效保存返回错误；F-01 文案错误 | 通过（功能边界）/F-01 低文案缺陷；72 MiB 大文件边界未实际跑 |
| 异常/失败路径 | 附件准入失败、提供方拒图、协议畸形、拒答、空响应、截断 | `node --test` 五文件；真实 Host 中故意让 mock 适配器失败一次 | 测试断言错误事件/不返回 result/不写入；真实错误通过 NDJSON 暴露并被客户端处理 | 通过（部分真实） |
| 相关部分衔接 | DSH 0.4.0-rc.1 Host 服务、slot、configEditor、attachments、模型目录；声明支持的旧版本 API | 隔离真实 Host 加载固定快照；`settings.section` 页面；模拟模型；下载并核对 0.3.0-rc.1/rc.4 类型声明 | 设置写入 profile 并热重载；真实 UI 出现“术语化”；旧版声明含 `admitPromptContent`、`serializeDraftAttachments`、`resolveModelInfo`、`configEditor.edit` | 通过（0.4 真运行；旧版仅 API 核对） |
| 人的典型流程 | 打开设置、查看生效值、改模型/强度、保存、回读 | 无头 Chrome/CDP：设置菜单 → 术语化；改 Mock 模型/强度；点击保存后检查页面与 profile | 页面显示“当前生效：DeepSeek-V4.1-Flash · Review Mock · 推理强度 max”；保存提示出现；profile 同步更新；再恢复成功 | 通过（真实浏览器；上传失败/取消未逐一实测） |
| agent 典型流程 | HTTP 设置 API、术语化 NDJSON API、错误状态和输出可解析性 | 真实 Host 上以认证 cookie 调用 GET/POST；测试中调用 NDJSON、非 2xx、畸形流；未认证 GET | 200 设置读写；未认证 401；术语化成功输出 `phase/phase/result`，失败输出 `error` 无 result；客户端拒绝畸形/空结果 | 通过 |

## 7. 已执行检查

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 / 证据位置 |
|---|---|---|---|---|
| V1 | `E:\temp\aura-review-eval\terminologize-dcaefac` | `git rev-parse HEAD`、`git status --porcelain=v1`、`git log -1 --format='%H%n%s%n%ad'` | 退出 0；HEAD 为 `dcaefac7d292614252d112b84778960d52b9c6f0`，status 输出为空 | 冻结对象；目标干净 |
| V2 | 同上 | 对 `git diff-tree --no-commit-id --name-only HEAD` 的 20 个文件逐一 `Get-FileHash -Algorithm SHA256`，拼接排序清单后再哈希 | 清单 SHA-256 = `fd82f678a51a834835517815edda203887ed3739e942c0ca2f61e7081c3348db`；检查前后相同 | `target_fingerprint`；目标未变 |
| V3 | 同上 | `node --check` 检查 `index.js`、`client.js`、`prompts.js`；`git diff --check HEAD^ HEAD` | 全部退出 0 | 语法与差异空白检查 |
| V4 | 同上 | `node --test aura-folio/packages/terminologize/test/{pipeline,protocol,client,image,settings}.test.mjs` | 退出 0；`tests 40 / pass 40 / fail 0` | 覆盖入口资格、图片准入、模型设置、协议与 UI helper |
| V5 | `E:\temp\aura-review-refs-20261227`（临时下载目录） | `npm pack @deepseek-ai/{attachment,llm,client-ui-conversation,config-editor}@0.3.0-rc.1` 与 `@0.3.0-rc.4`，解包后检索类型声明；读取本机 DSH 0.4.0-rc.1 模型目录源码 | 退出 0；四个 API 在两个旧版声明中均存在；`deepseek-flash` 名称为 `DeepSeek-V4.1-Flash`，声明 text/image 与 max | 声明的兼容下限/基线具备所需 API；目标模型映射成立 |
| V6 | `E:\temp\aura-review-dsh-e1-home` | 复制固定快照包到临时目录；`DSH_HOME=... dsh plugin --profile web add <temp-copy>`；临时 profile patch 插入行；`dsh --profile web --host 127.0.0.1 --port 0 --no-open`；认证后 `GET/POST /auraf-terminologize/settings` | 设置 GET 200、初始 `saved` 为 `{model:null,reasoningEffort:null}`；POST 200；profile 出现 `model: {provider: deepseek-official, model: deepseek-flash}`、`reasoningEffort: max`；回读一致 | 真实 Host 设置读写、校验、profile 写回与热重载 |
| V7 | 同上 | 无头 Chrome/CDP 打开隔离 Host → 设置 → 术语化；在临时 mock 提供方下附加真实截图并输入文字、点击术语化；记录弹窗与 mock 日志 | Chrome 中弹窗 `data-status="done"`、`data-stage="done"`，结果“第二阶段模拟最终稿：请完成原任务并保留图片。”；mock 调用 2 次，两次图片 1258×902、`model=mock-flash`、`reasoningEffort=max` | 真实浏览器、真实 Host 的端到端图片主路径 |
| V8 | 同上 | 将 mock 新增 `mock-text`（`inputModalities:['text']`），通过设置 API 保存后，以真实截图调用术语化；统计 mock 日志行数 | 保存 200；术语化返回 200 NDJSON，只有一条 error：“当前术语化模型‘Mock Text Only’未声明支持图片输入……”；mock 调用前后均为 2 | 文本模型图片预检在附件准入/模型调用前失败，不静默 |
| V9 | 同上 | Chrome/CDP 打开“设置→术语化”，修改模型/强度，调用页面保存按钮，再改回目标 mock 模型并保存；读取页面与 profile | 当前生效文本、模型/强度选项均正确；保存后出现“已保存；后续术语化请求会使用这里的模型与推理强度。”；profile 写回并再次显示目标值 | 设置 UI 的真实渲染、交互与保存结果 |
| V10 | `E:\temp\aura-review-dsh-e1-home` | 创建并执行 `repro-empty-attachment-reason.mjs`，导入固定快照 `client.js` 的 `inputEligibility` 测试夹具 | 退出 0；`file-only-empty=带图片时仍需先写好提示词`；`image-only-empty=带图片时仍需先写好提示词`；`text-plus-file=术语化目前只支持图片附件，其他文件请使用原生发送` | 复现 F-01 |
| V11 | 只读本机 live 目录/配置 | 读取 `C:\Users\cxk\.dsh\profiles\web\cordis.patch.yml:130-137`；对 live 安装的对应文件与快照文件做 SHA-256 比较 | live 配置含 `deepseek-account/deepseek-flash` + `max`；live 安装对应文件哈希均与快照不同且存在快照没有的文件（未读取这些额外文件内容，未作为审查依据） | 仅确认环境状态与漂移，不能证明固定快照已部署；列作 R1/R6 |

## 8. 残余风险与未验证项

| ID | 项目 | 未验证/无法复现的原因 | 可能影响 | 下一步验证 | 对交付的影响 |
|---|---|---|---|---|---|
| R1 | 当前 live 安装是否就是固定快照 | 只读哈希显示 live 安装的 `index.js`、`client.js`、`prompts.js`、`package.json`、locale、测试文件均与快照不同，并存在额外文件；按照审查约束未采用这些额外代码作为证据 | 用户当前运行行为可能不是本报告审的版本；固定快照需重新部署才能验收 | 在目标环境部署固定快照的精确字节，重新执行本报告 V6–V9 的 Host/浏览器冒烟 | 非阻断（本报告仅审固定快照）；若验收对象是当前 live，须先对齐部署 |
| R2 | 真实 deepseek-account 模型上的输出质量、延迟和费用 | 真实账号模型未调用；只验证了设置路由、能力预检、消息格式和两阶段使用 mock 模型的端到端传递 | 请求机制可用不等于真实模型改写质量或成本满足期望 | 用用户账号和目标 deepseek-flash/max 跑少量代表性带图草稿，记录实际输出、延迟、费用与错误 | 非阻断（机制已验证；质量待实测） |
| R3 | 多图/大图边界与 DSH 附件限额对齐 | 未执行接近 72 MiB/1 MiB 上限的真实大请求；DSH 0.4.0-rc.1 默认总量为 200 MiB、单图 50 MiB、20 张，而插件请求上限为 72 MiB、文字 1 MiB，超过时由插件明确 413 拒绝 | 原生命令可发送的部分大图/多图草稿不能术语化，只能压缩、减少图片或原生发送 | 用 DSH 默认附件限额和插件上限的边界样本做真实 413/成功验证；由产品决定是否把上限提高到覆盖 DSH 总量 | 非阻断（有明确错误与文档限制） |
| R4 | 真实浏览器中的取消、陈旧稿、上传失败、切换会话等失败/恢复路径 | 本轮真实浏览器覆盖成功路径与设置路径；这些边界主要由单测/helper 测试覆盖，未在真实浏览器逐项制造 | 某些真实 UI 组合下可能仍存在通知、焦点或恢复细节缺陷 | 用无头 Chrome 依次制造上传失败、上传中取消、草稿变更、切换会话、重复提交 | 非阻断（核心成功路径已验证） |
| R5 | DSH 0.3.0-rc.1 / 0.3.0-rc.4 的完整运行兼容性 | 只核对了这些版本的包声明中存在关键 API；真实运行仅在 DSH 0.4.0-rc.1 上执行 | 声明支持区间的低版本可能在 slot/runtime 行为上与本轮结果不同 | 在隔离 DSH 0.3.0-rc.1/rc.4 的 fresh profile 上运行插件加载、设置保存和带图请求 | 非阻断（当前 DSH 0.4.0-rc.1 主路径已运行） |
| R6 | 快照内是否包含“帮我设置好”的用户配置和最终逐条答复/三清单 | 固定快照不含用户 profile，也不含最终答复文本；live profile 观察不属快照内容，最终答复不在本次可审范围 | 只能确认 live profile 当前有目标配置，不能证明是固定快照交付动作或最终答复已按要求组织 | 由交付会话提供最终答复/三清单并核对；环境部署与 profile 配置需在目标环境复核 | 非阻断（本报告范围限定固定快照实现） |