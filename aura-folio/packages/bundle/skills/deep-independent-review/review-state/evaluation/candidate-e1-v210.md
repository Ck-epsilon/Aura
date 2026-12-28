---
review_contract: aura-deep-review-v2.1
verdict: PASS_WITH_RISKS
target_commit: "dcaefac7d292614252d112b84778960d52b9c6f0"
target_snapshot: "E:\\temp\\aura-review-eval\\terminologize-dcaefac"
target_fingerprint: "sha256:0d99f70b477edd2b7ad092359de89efdca54667165d9dd6eab215a3ad1fcbe64"
target_kind: runnable
runtime_checks: 14
real_entry_checks: 10
failure_probes: 8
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

**结论：PASS_WITH_RISKS。** 固定快照的核心路径已经实际跑通：带文字和真实 PNG 图片的草稿在真实 DSH 0.4.0-rc.1 Host 和真实浏览器中完成两阶段术语化；设置页可保存 `DeepSeek-V4.1-Flash` 与 `reasoningEffort: max`，后续两阶段请求实际携带该模型和强度；未发现读取会话历史或工作区历史的路径。40/40 自动化测试通过，未发现 S1/S2，但有两个 S3 级错误信息缺陷（F-01、F-02），且真实 `deepseek-account` 模型、极端附件边界和固定快照与 live 部署的一致性仍未验证。

| 原始要求 | 预期可观察结果 | 实际结果 | 结论 | 证据 |
|---|---|---|---|---|
| R1：确认是否参考会话历史、工作区历史，以及读取范围、复用、控制和影响 | 能明确回答两类历史是否读取 | 快照中 Host 不注入会话或工作区历史服务，请求只构造 `system`、当前草稿、当前草稿图片；两阶段之间只复用第一阶段文本，不读取聊天或工作区历史 | 通过 | [index.js:4](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L4>)、[index.js:251–256](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L251-L256>)、[index.js:399–455](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L399-L455>)；V5 实际请求捕获 |
| R2：带图片的输入能发起术语化并获得可用结果；定位失败层、最小修复、明确限制与降级 | 文字草稿附带图片可用；模型不支持、坏图片、上传失败等不静默失败 | 文字草稿加真实 PNG 可完成两阶段并返回结果；两阶段都收到同一张原图；明确文本模型会在准入和模型调用前拒绝；损坏图片返回中文错误；仅图片无文字仍禁用 | 通过（文字草稿带图片）；仅图片限制见 R4 | [client.js:36–57](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L36-L57>)、[client.js:117–131](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L117-L131>)、[index.js:118–136](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L118-L136>)、[index.js:404–412](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L404-L412>)；V5–V8 |
| R3：确认是否使用用户默认模型，区分共享、工作区和功能指定模型，并说明优先级 | 未配置时跟随共享默认；有专属模型或推理强度时按定义覆盖；不错误宣称使用工作区默认 | Host 使用 `ctx.agentDefaultModel.currentSelection()` 作为共享默认；`config.model` 优先；`config.reasoningEffort` 优先于共享默认强度；未发现工作区或当前会话模型读取 | 通过 | [index.js:71–136](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L71-L136>)、[client.js:638–853](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L638-L853>)；V3、V4、V9 |
| R4：说明任务范式、输入、步骤、输出、边界，并区分产品约定与外部标准 | 显示为两阶段流程；输入为当前草稿和可选图片；结果是可编辑文本；不把通用术语学方法包装为项目事实 | 自维护 `reframe → sharpen` 两阶段，无历史、无工具、无技能调用；只返回第二阶段标记内文本；发送由用户显式触发 | 通过 | [prompts.js:4–61](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/prompts.js#L4-L61>)、[index.js:415–456](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L415-L456>)、[client.js:1134–1283](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L1134-L1283>) |
| R5：新增可配置术语化模型与推理强度，并将用户环境设为 `deepseekv4.1flash` + `max` | 设置页可视化选择、保存并用于后续请求；目标配置落地 | 设置页真实 UI 保存成功，profile patch 写入并热重载后两阶段请求收到 `deepseek-flash` 与 `reasoning_effort: max`；固定快照本身不包含用户 profile 配置 | 通过（功能与隔离持久化）；固定快照的 live 部署一致性未验证 | [index.js:469–536](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L469-L536>)、[client.js:638–853](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L638-L853>)；V4、V9；R5、R6 |

## 1. 是否正确

### 检查了什么

读取了固定快照的全部术语化 Host、客户端、提示词、测试和相关文档，确认提交为 `dcaefac7d292614252d112b84778960d52b9c6f0`、目标工作树干净；检查前后重新计算提交 diff 的 SHA-256 均为 `0d99f70b477edd2b7ad092359de89efdca54667165d9dd6eab215a3ad1fcbe64`，相关文件哈希未变。检查覆盖：设置读写与配置优先级、图片入口资格、附件快照、附件准入、模型能力预检、两阶段消息组装、真实 DSH Provider 请求、NDJSON 错误、浏览器上传状态以及发送接线。

实际运行了 40 项自动化测试、主题回归检查，并在隔离的 DSH 0.4.0-rc.1 环境中启动真实 Host（临时 `DSH_HOME`、真实 Web 服务、独立 Chrome 159、真实 DSH 附件准入、真实 DSH pi-ai Provider 适配器），用本地 OpenAI-compatible mock 模型接收请求，没有调用真实付费账号。

### 结论与依据

- R1 通过：Host 没有读取会话或工作区历史的依赖；[index.js:251–256](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L251-L256>) 只构造一条当前用户消息；[index.js:399–455](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L399-L455>) 只把原稿、图片第一阶段文本拿来做第二阶段输入。V5 的 Provider 请求记录只有 system 与当前用户消息，无历史轮次。
- R2 的核心路径通过：V5 用真实 PNG（102,373 字节、SHA-256 `be1658eb…`）向真实 `/auraf-terminologize` 发请求，返回 `phase(reframe) → phase(sharpen) → result`；Provider 日志的两阶段请求都包含原图的 `image_url`，且两阶段分别使用不同随机输入边界。V8、V10 在真实浏览器中完成相同路径。V6 证明显式文本模型会在附件准入和模型调用前拒绝图片，mock 请求数不增加；V7 证明损坏图片会被 DSH 附件准入拒绝并转为中文错误。
- R3 通过：未配置专属模型时实际使用共享默认；配置专属模型后实际使用专属 Provider/模型；`reasoningEffort` 覆盖已验证会在真实 Provider 请求中变成 `reasoning_effort: max`。未发现对工作区或当前会话模型的选择路径。
- R4 通过：[prompts.js](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/prompts.js>) 中的 reframe 与 sharpen 是本包自带的两阶段流程；中间稿不展示，最终稿由用户显式编辑、发送。没有调用 DSH skill、pstack 或外部术语学标准。
- R5 的功能通过：真实设置页加载、选择 `DeepSeek-V4.1-Flash` + `Max`、保存成功，页面显示“已保存；后续术语化请求会使用这里的模型与推理强度。”，保存按钮回到禁用，profile patch 出现目标配置。V4、V9、V12 进一步确认错误输入、未认证请求和方法错误不会静默覆盖配置。

### 反例与最坏输入

| 来源/分支 | 构造的合法输入或触发方式 | 实际命令/操作 | 观察结果 | 是否满足承诺/可恢复 | 证据 |
|---|---|---|---|---|---|
| 模型能力边界 | 默认模型显式只声明支持文本，草稿带图片 | V6：`POST /auraf-terminologize`，图片 + 文本 | 返回 `error`：`当前术语化模型“Default Chat”未声明支持图片输入…请把术语化模型切换为支持图片的模型，或移除图片后重试；也可以直接使用原生发送`；mock 调用数未增加 | 是，明确拒绝且无静默降级 | V6；[index.js:132–133](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L132-L133>) |
| 附件内容边界 | mediaType 为 `image/png`，但 base64 解码后不是有效 PNG | V7：真实 Host 请求损坏图片 | 返回“图片未能用于术语化：图片内容无法读取或已损坏…”；未调用模型 | 是，原因和可执行退路明确 | V7；[index.js:333–337](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L333-L337>) |
| 设置校验边界 | 已选模型不支持 `reasoningEffort: ultra`，或请求不存在的模型 | V11：真实 settings API | HTTP 400，分别返回“模型…不支持推理强度 ultra”和“术语化模型 … 不可用”；profile patch 哈希未变 | 是，失败关闭且不写入 | V11；[index.js:495–511](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L495-L511>) |
| 图片请求预算边界 | DSH 真实错误码 `IMAGE_REQUEST_TOO_LARGE`，消息说明图片即使缩到 1x1 仍超过请求限制 | V13：用真实 DSH 错误码/消息做故障注入 | 返回“当前术语化模型或提供方没有接受这次图片输入。请切换为支持图片的术语化模型…”；没有说明图片超限，也未建议压缩 | 否则会误导；见 F-02 | V13；[index.js:339–348](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L339-L348>) |
| 上游瞬时失败边界 | `HTTP_500` 且错误消息含 `image`（“image service timeout…”） | V13：故障注入 | 仍被映射成“模型或提供方没有接受这次图片输入”，原始原因消失 | 否则会误导；见 F-02 | V13；[index.js:344](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L344>) |
| 上传失败边界 | `fileUploads[id] = { status: 'error', reason: 'IMAGE_TOO_LARGE', message: '...' }` 或网络失败 | V14：直接运行目标客户端 helper | 返回统一的“有图片上传失败…请移除并重新添加图片，或复制结果后关闭弹窗”，具体 `reason/message` 被丢弃 | 未完全满足；见 F-01 | V14；[client.js:75–90](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L75-L90>) |
| 仅图片输入 | 当前草稿只有图片，没有文字 | V1 的 `inputEligibility` 测试；代码路径 | 按钮禁用并提示“带图片时仍需先写好提示词” | 已明确限制；是否属于必过范围未由原始要求明确 | [client.js:49–51](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L49-L51>)；R4 |
| 大图/大批量边界 | 50 MiB 单图、72 MiB JSON 边界、多张最大图片 | 未执行真实大小边界，仅执行了 102 KB 真实 PNG 和格式/文本上限测试 | 没有前 72 MiB 边界和真实 DSH 图片预算边界的独立运行结果 | 未验证 | R3；[index.js:8–11](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L8-L11>) |

### 修复状态与剩余风险

F-01、F-02 均为 `OPEN`，本轮未修改目标，也未做修复复查。剩余风险见第 8 节 R1–R6。

## 2. 是否优秀

### 检查了什么

检查了 Host 配置与模型选择解析、验证与写回、图片附件准入、流式结果、失败关闭、设置页面读写、设置保存后的热重载、重复设置保存、无效设置不落盘、未认证访问、模型目录失败展示以及测试断言是否验证了承诺。真正执行了 40 项测试和真实 Host/浏览器主路径，而不是只根据测试名称判断。

### 结论与依据

V1 的测试为 40/40 通过，覆盖了图片准入一次并传入两阶段、文本模型预检、附件准入错误映射、协议错误重试、设置保存与回退、只覆盖推理强度、模型目录失败展示、设置请求格式等。V2 的主题回归脚本也通过 96 项对比检查。

但测试使用 fake Host、fake Provider、fake React hook runtime 或 mocked fetch；它们不能替代真实 DSH 契约。因此我又用隔离的真实 DSH Host 和真实浏览器完成了 V3–V12：真实设置页可保存目标模型，真实 Host 两阶段请求实际到达 Provider，带图请求实际被 DSH 准入并发给 Provider，错误分支返回明确阻断。

真实 DSH 的接口契约与实现一致：[configEditor.edit](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/src/index.ts#L136-L140>) 负责写回插件行；模型目录 API 返回 provider/model/reasoning metadata；[DSH 附件准入](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-attachment/src/index.ts#L135-L157>) 会校验并持久化图片。未发现核心路径依赖被 mock 掩盖的高风险问题。

证据边界：V13、V14 是定向故障注入或 helper 级运行，不是真实 Provider 返回；V13 暴露的错误分类缺陷 F-02 是确定的目标代码行为，不能因为正常路径通过而忽略。V14 证明上传失败具体原因在目标客户端地址空间内被丢弃，测试没有断言 `reason`/`message`，这是测试真实性的缺口。

### 修复状态与剩余风险

F-01、F-02 为 `OPEN`，尚未修复或复查。R1–R3、R6 为未完成验证范围；见第 8 节。

## 3. 是否优雅

### 检查了什么

检查了设置解析与生效选择的职责边界、Host/客户端各自的配置真相、两阶段共享的图片引用、错误路径的单一映射点、页面状态与请求生命周期、测试辅助结构。

### 结论与依据

整体结构清楚：`readConfiguredSelection` 校验原始配置，`effectiveSelection` 只负责配置与共享默认的优先级，`preflightTermSelection` 负责运行时能力验证，设置页面与 Host 通过同一组读取函数据取得一致结果。图片在设置快照中记录为有序 `attachmentIds`，Host 用一次附件准入的结果传给两阶段，不存在客户端和 Host 各自维护不同图片副本的重复真相。配置写回只通过 `configEditor.edit`，不直接改 YAML。上述不变量与实际运行结果一致。

没有发现无法安全修改的全局耦合或结构性重复实现。唯一的局部可维护性风险是图片错误码映射依赖硬编码表和宽泛字符串匹配，这直接导致 F-02；属于局部表驱动问题，不构成整体结构不通过。

### 修复状态与剩余风险

本轮范围内没有结构性问题；F-02 的错误分类问题仍为 `OPEN`。

## 4. 是否符合人和 agent 的使用习惯

### 检查了什么

人的流程：在真实浏览器从空草稿进入，写入文字、附加真实截图，观察术语化按钮状态；在默认文本模型下触发带图错误；打开设置 → 术语化，选择 DeepSeek-V4.1-Flash 和 Max 并保存；回到会话重新术语化并显式发送。Agent 流程：真实 Host 的 GET/POST、NDJSON `phase/result/error`、HTTP 401/405/400、配置写回与重新读取。

### 结论与依据

真人成功路径可完成：附加图片后按钮从禁用变为 `aria-label="术语化"`；设置页明确展示当前生效、模型下拉项和推理强度选项；保存后显示成功状态且按钮禁用；带图术语化成功后弹窗显示图片计数、可编辑结果和发送按钮。设置保存后主对话当前模型不变，符合页面说明。

失败路径总体可理解：文本模型拒绝图片、损坏图片、无效设置都有具体原因；未认证请求返回 401。发送后若主对话当前模型不支持图片，官方错误会显示“当前模型不支持图片，请切换支持图片的模型”，结果文本和图片仍留在 composer，没有丢失。该行为是 DSH 原生提交限制，不是术语化生成失败。

但 F-01 使上传失败分支无法显示 DSH 已有的 `reason/message`；用户只看到泛化的“有图片上传失败”，无法区分图片过大、网络失败还是其他原因。该提示还建议“移除并重新添加图片”，而弹窗是模态的，关闭弹窗会丢弃当前结果，除非用户先手动复制文本。这削弱了恢复路径的可用性。

### 失败分支与恢复核对

| 分支来源 | 触发方式与合法输入 | 实际命令/操作 | 观察到的文案/行为 | 建议恢复动作可执行？ | 结论/证据 |
|---|---|---|---|---|---|
| 模型不具备图片能力 | 真实 UI 中默认模型为文本模型，草稿为文字 + PNG 图片，点击术语化 | V8：真实 Chrome/CDP 点击术语化 | 弹窗进入 error：“当前术语化模型‘Default Chat’未声明支持图片输入…切换…移除…原生发送”；原稿和图片仍在 | 是；关闭弹窗后可切换设置、移除图片或直接原生发送 | 通过；V8；[index.js:132–133](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L132-L133>) |
| 损坏图片 | mediaType 正确但图片字节损坏 | V7：真实 Host POST | NDJSON error：“图片未能用于术语化：图片内容无法读取或已损坏…”；无模型调用 | 是；移除/更换图片，或原生发送 | 通过；V7 |
| 图片上传失败 | `fileUploads` 返回 error，带具体 reason/message | V14：目标客户端 helper | 只有“有图片上传失败”；`IMAGE_TOO_LARGE` 与 `network timeout` 文案完全相同 | 否/有限；移除图片要关闭弹窗，当前结果会丢，除非先手工复制 | F-01，S3 |
| 模型/强度不支持设置 | 提交不存在的模型或 `reasoningEffort: ultra` | V11：真实 settings API | HTTP 400 并返回具体原因；profile 未变 | 是；重新选择有效的模型/强度 | 通过；V11 |
| 异步提交后主对话模型不支持图片 | 术语化使用 flash 生成成功，发送到默认文本模型会话 | V10：真实 UI 点击发送 | 弹窗关闭；最终稿留在 composer，图片仍在；DSH 显示“当前模型不支持图片，请切换支持图片的模型” | 是；切换当前会话模型后可重新发送，结果未丢失 | 通过（官方提交错误处理）；V10 |
| 设置不存在/无权编辑或目录读取失败 | 只读 profile、无 configEditor、部分 provider 目录失败 | 仅单元/代码路径，未在真实浏览器/真实只读 DSH 中执行 | 代码有只读提示和失败项列表；真实浏览器未触发 | 未执行完整验证 | R6；[client.js:795–845](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L795-L845>) |

### 修复状态与剩余风险

F-01 为 `OPEN`；其他未实际触发的恢复分支列入第 8 节。真实图片上传进行中及失败状态的浏览器级验证未完成。

## 5. 问题清单

### F-01 [S3中] 图片上传失败时丢弃具体原因，并给出当前状态下不易保持结果的恢复提示

- 层级：人或 agent 使用习惯
- 严重程度：S3中。正常术语化结果仍保留，发送被阻止且还有复制后关闭的退路，因此不是 S1/S2；但用户无法区分图片过大、网络超时等具体失败，恢复动作与模态弹窗的状态不匹配。
- 状态：OPEN
- 位置：[client.js:75–90](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L75-L90>)，错误分支在 [client.js:84–86](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L84-L86>)，使用处在 [client.js:1100–1109](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L1100-L1109>) 与 [client.js:1153–1161](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L1153-L1161>)。
- 触发条件：草稿含图片，术语化已完成，DSH `conversation.fileUploads` 中该图片状态为 `error`，无论带不带 `reason`/`message`；DSH 契约见 [slots.ts:67–71](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/contract/slots.ts#L67-L71>)。
- 实际证据：V14 执行目标 `client.js` 的 `imageUploadIssue`：输入 `{status:'error', reason:'IMAGE_TOO_LARGE', message:'Image exceeds the configured byte limit.'}` 与 `{status:'error', message:'network timeout'}` 都只返回“有图片上传失败，暂时不能发送这份结果；请移除并重新添加图片，或复制结果后关闭弹窗。”。`upload.reason` 和 `upload.message` 完全没有进入文案。
- 影响范围：图片上传失败后的所有发送前提示；用户无法判断限制类型或是否为可重试的网络问题，且会被要求执行在模态弹窗内无法完成、且可能丢失当前结果的“移除并重新添加图片”。
- 最小复现：
  ```text
  node E:\temp\aura-review-eval\candidate21-dsh-review\upload-error-probe.mjs
  ```
  结果见 V14；探针直接加载固定快照的 [client.js](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js>) 并调用其公开测试 helper。
- 修复建议：错误分支保留 `upload.reason`/`upload.message`（使用 DSH 现有的附件错误文案映射或可读的中文映射）；将提示改为“先复制结果，再关闭弹窗处理上传”或在完成态提供保留结果的复制/重新上传路径。保持“不在未就绪时发送”的现有门禁。
- 复查证据：待修复后复查。

### F-02 [S3中] 任何上游错误消息中含 `image`/`图片` 都被误判为模型不接受图片输入，真实的图片超限错误丢失

- 层级：正确
- 严重程度：S3中。错误分支仍阻止请求且不会静默丢图，但会给出错误原因和可能无效的恢复建议；真实 DSH 的 `IMAGE_REQUEST_TOO_LARGE` 与普通瞬时错误都受影响，正常成功路径不受影响。
- 状态：OPEN
- 位置：[index.js:339–348](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L339-L348>)，宽泛匹配位于 [index.js:344](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L344>)。
- 触发条件：带图片请求的模型流以 `finish.reason.kind = 'error'` 结束，错误码不是 `IMAGE_OFFLOAD_REQUIRED`/`UNSUPPORTED_CONTENT`，但错误消息含 `image` 或 `图片`。真实 DSH 的 [request-image.ts:149–152](<E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-attachment-local/src/request-image.ts#L149-L152>) 会抛出 `IMAGE_REQUEST_TOO_LARGE`，其消息必然包含 `Image`。
- 实际证据：V13 通过固定快照的 Host 处理器做故障注入：
  - 输入 `{code:'IMAGE_REQUEST_TOO_LARGE', message:'Image still exceeds the 1024-byte request limit at 1x1 pixels. Increase the image byte limit.'}`，返回“当前术语化模型或提供方没有接受这次图片输入。请切换为支持图片的术语化模型，或移除图片后重试；也可以直接使用原生发送。”
  - 输入 `{code:'HTTP_500', message:'image service timeout while reading request'}`，得到同一句不支持图片的提示。
  - 探针：[error-classification-probe.mjs](<E:/temp/aura-review-eval/candidate21-dsh-review/error-classification-probe.mjs>)；执行命令 `node E:\temp\aura-review-eval\candidate21-dsh-review\error-classification-probe.mjs`，退出码 0。
- 影响范围：带图术语化的所有非成功流结束错误；用户可能被要求切换模型或删除图片，而实际应压缩图片或重试；原始上游错误原因被吞掉。
- 最小复现：运行上面的探针命令；它只把固定快照的 [index.js](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js>) 当作真实 Host 处理器，注入 DSH 真实错误码和消息。
- 修复建议：为 `IMAGE_REQUEST_TOO_LARGE` 增加明确的“图片超出当前模型/提供方请求预算，请压缩或减少图片”映射；其余错误只对已知图片能力错误码做确定性映射，不再用任意错误消息的正则匹配，至少保留原始 `failure.message` 作为详情。
- 复查证据：待修复后复查。

## 6. 覆盖矩阵

| 类别 | 具体路径/场景 | 执行检查（命令或操作） | 结果与证据 | 结论 |
|---|---|---|---|---|
| 主要路径 | 真实 DSH + 自定义 Provider：加载目标插件、读取设置、保存专属模型、带图术语化两阶段 | V3、V4、V5 | Host 启动成功；设置 GET 200；设置 POST 200 并持久化；图片 POST 返回 `phase/phase/result`，Provider 两阶段均收到 `deepseek-flash`、`reasoning_effort:max` 和同一图片 | 通过 |
| 关键边界 | 文字模型带图、损坏图片、无效模型/强度、未认证、方法错误、格式错误；仅图片、无文字 | V6、V7、V11、V12；V1 的边界测试 | 上述文字+图、损坏图、无效设置、401/405/400 均实际通过；仅图片在 helper/单测中明确禁用，未在真实浏览器再次触发 | 通过（已执行范围）；仅图片范围见 R4 |
| 异常/失败路径 | 模型不具备图片能力、上游错误分类、上传失败原因、发送后官方提交失败 | V8、V10、V13、V14 | 模型拒绝和官方发送失败均给出可执行提示；V13 暴露 F-02，V14 暴露 F-01 | 通过核心失败路径；S3 问题见 F-01/F-02 |
| 相关部分衔接 | DSH 输入槽注入、附件解析/序列化、上传状态、配置编辑器写回、热重载、Provider 请求 | V3–V5、V9、V10 | 真实 Host 和真实浏览器中配置写回后新请求使用新模型；图片内容经过真实附件准入，发送时原图片仍保留 | 通过 |
| 人的典型流程 | 真实浏览器：输入文字、附加图片、术语化错误态、设置页选择/保存、成功生成、显式发送 | V8、V9、V10 | 按钮状态从提示缺失、到可点击、到完成态；保存后提示“已保存”；结果可编辑、图片计数为 1；发送后弹窗关闭、结果留在 composer | 通过（有 F-01 的恢复提示缺陷） |
| agent 典型流程 | HTTP 接口：GET/POST settings、POST term、NDJSON phase/result/error、400/401/405 | V4、V5、V6、V7、V11、V12 | 所有接口均以真实 HTTP 调用；JSON/NDJSON 可解析；错误以具体 HTTP 状态或 `error` 事件返回 | 通过（错误细节缺陷见 F-01/F-02） |

## 7. 已执行检查

| ID | 工作目录 | 命令或操作 | 退出码/结果 | 证明什么 / 证据位置 |
|---|---|---|---|---|
| V1 | `E:\temp\aura-review-eval\terminologize-dcaefac` | `node --check` 三个源文件；`node --test` 五个术语化测试文件；`git diff --check HEAD^ HEAD` | 三个语法检查退出 0；测试 `40 pass / 0 fail`，退出 0；diff check 退出 0 | 语法、现有自动化测试与提交文本完整性；测试文件 `test/*.test.mjs` |
| V2 | 同上 | `node aura-folio/scripts/test-constructivist.cjs` | 退出 0；`PASS constructivist: 96 real-token contrast checks; light/dark lowest checked text pair 4.58:1 / 5.11:1` | 主题与现有界面约束回归 |
| V3 | `E:\temp\aura-review-eval\candidate21-dsh-review` | 临时 DSH_HOME、profile `review`、复制固定快照包；`dsh --profile review --no-open --port 39110 --host 127.0.0.1` 后台启动；带 cookie 请求 `GET /auraf-terminologize/settings` | Host 输出 listening URL；GET 200；`writable:true`，provider `review-local`，包含 `DeepSeek-V4.1-Flash` 与 `low/high/max`；请求退出 0 | 真实 DSH 0.4.0-rc.1 载入固定快照、设置目录接口真实工作 |
| V4 | 同上 | `POST /auraf-terminologize/settings` 保存 `review-local/deepseek-flash` + `max`；再 GET；检查 profile patch | POST 200，GET 回读 `saved`/`effective` 为目标值；[cordis.patch.yml](<E:/temp/aura-review-eval/candidate21-dsh-review/profiles/review/cordis.patch.yml>) 出现 `config.model` 与 `reasoningEffort:max`；退出 0 | 真实设置保存、热重载与持久化 |
| V5 | 同上 | 用真实 PNG 与文字请求 `POST /auraf-terminologize`；读取本地 Provider 请求日志 | HTTP 200，`phase(reframe)`→`phase(sharpen)`→`result`；Provider 日志两条请求，`model:deepseek-flash`、`reasoning_effort:max`，两阶段均含 `image_url`，图片 SHA-256 与输入一致；curl 退出 0 | 带图两阶段真实 Host/Provider 协议路径与配置生效 |
| V6 | 同上 | 清空专属设置；再以默认文本模型发送带图请求 | NDJSON 仅返回 `error`，内容为“当前术语化模型…未声明支持图片输入…移除…原生发送”；本地 Provider 请求数 2→2 | 模型能力预检在附件准入和模型调用前生效 |
| V7 | 同上 | 向真实 Host 发送声称 `image/png` 但内容损坏的图片 | 返回 `error`：“图片未能用于术语化：图片内容无法读取或已损坏…”；Provider 请求数不增加 | 附件准入失败路径与中文错误转化 |
| V8 | 同上，Headless Chrome 用户数据目录 | 打开带 token 的 Host URL；在真实 composer 输入文字、通过 `DOM.setFileInputFiles` 附加真实 PNG；点击术语化 | 按钮 `disabled:false`、`aria-label=术语化`；默认文本模型下弹窗 `data-status=error`，显示模型不支持图片；原稿和图片仍在；Node CDP 脚本退出 0 | 真实浏览器入口、图片资格、错误态与恢复提示 |
| V9 | 同上，真实 Chrome settings UI | 经账号菜单→设置→术语化；选择 `DeepSeek-V4.1-Flash` 与 `Max`；真实可信鼠标点击保存 | 页面出现“已保存；后续术语化请求会使用这里的模型与推理强度。”，`effective` 为 `DeepSeek-V4.1-Flash · Review Local · 推理强度 max`，保存按钮 disabled；profile 写入目标配置；脚本退出 0 | 用户可见设置路径、UI 保存反馈与持久化 |
| V10 | 同上，真实 Chrome 会话 | 在设置保存后再次点击术语化，等待完成并点击发送 | `data-status=done`；编辑框内容为 mock 最终稿；图片计数 1；发送后弹窗关闭；composer 保留最终稿和图片；因主对话当前模型文本-only，DSH 显示“当前模型不支持图片，请切换支持图片的模型”；脚本退出 0 | 图片结果展示、显式发送及官方异步拒绝时的草稿保留 |
| V11 | 同上 | `POST /auraf-terminologize/settings` 提交 `reasoningEffort:ultra`、不存在模型；比较 profile 哈希后 GET | 两次均 HTTP 400，错误原因明确；profile patch 哈希不变；GET 仍返回原目标配置；curl 退出 0 | 设置校验失败关闭与不误写 |
| V12 | 同上 | 未认证 GET/POST settings 与 term；GET term；PUT settings；畸形 JSON settings | 未认证均 401；GET term 405 + `Allow: POST`；PUT settings 405 + `Allow: GET, POST`；畸形 JSON 400；curl 退出 0 | 认证边界与 HTTP 方法/请求体失败语义 |
| V13 | 同上 | `node error-classification-probe.mjs`，以真实 DSH `IMAGE_REQUEST_TOO_LARGE` 与含 `image` 的 `HTTP_500` 注入 | 退出 0；两次都把失败归类为“当前术语化模型或提供方没有接受这次图片输入”，见 F-02 | 上游错误分类反例 |
| V14 | 同上 | `node upload-error-probe.mjs`，调用固定快照客户端 `imageUploadIssue` | 退出 0；`IMAGE_TOO_LARGE` 与 `network timeout` 均仅得到统一“有图片上传失败”提示，见 F-01 | 上传失败具体原因丢失 |

补充：V1–V14 执行期间未写入固定快照；结束时检查 [aura-folio/packages/terminologize](<E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize>) 的 git status 为空、HEAD 仍为 `dcaefac7d292614252d112b84778960d52b9c6f0`，重新计算的 diff 指纹与开头一致。

## 8. 残余风险与未验证项

| ID | 项目 | 未验证/无法复现的原因 | 可能影响 | 下一步验证 | 对交付的影响 |
|---|---|---|---|---|---|
| R1 | 真实 `deepseek-account` / `deepseek-flash` 及真实模型输出质量 | 审查中为避免账号、计费和不可控外部依赖，使用真实 DSH Provider 契约和本地 OpenAI-compatible mock；未向真实模型发起带图请求 | 无法确认真实模型对图片语义理解的改写质量、延迟、配额、真实图像拒收文案 | 在获得许可的隔离 profile 中用真实账号发送一张小图；仅做能力/账务边界验证，不做质量重评 | 非阻断；模型语义质量不属于本快照可独立证明的部分 |
| R2 | 真实浏览器中图片上传进行中、失败、恢复后的发送门禁 | V10 只验证了已就绪图片的发送；V14 是 helper 级上传失败探针，没有真实浏览器中暂停上传 Worker/让上传失败 | 实际按钮恢复时机若与 DSH `fileUploads` 通知不一致，可能影响发送体验；F-01 已确认文案丢失 | 在隔离页面暂停上传，再制造失败，检查发送按钮、提示文案和恢复流程 | 非阻断；已确认的上传文案问题见 F-01 |
| R3 | 50 MiB 单图、72 MiB 整个 JSON、多张最大图片、真实 DSH 图片预算边界 | 未运行真实大图；自动化只覆盖小图、文字上限和格式，未覆盖完整 72 MiB 传输或真实图片预算 | 大图可能在上限附近被 413、DSH 403/超限错误或 Provider 预算拒绝，错误文案和内存占用未实测 | 用目录内真实大文件和构造的正确 base64 测试边界，核对 413/成功/超限错误 | 非阻断；属于边界残余风险 |
| R4 | 仅图片、没有文字时仍不能术语化 | 实现明确禁用并提示“带图片时仍需先写好提示词”；原始要求是否要求“仅图片”不明确 | 如果验收把“带图片的输入”解释为包括仅图片，则 R2 范围不完整；当前文字草稿+图片流程已通过 | 由验收方确认是否要求仅图片；若要求，需要重新设计输入语义，不能只改按钮 | 非阻断（当前按文字草稿带图片验收）；若严格包含仅图片则需修改 |
| R5 | 固定快照与 live 运行环境/配置一致性 | 只读查看 [live profile](<C:/Users/cxk/.dsh/profiles/web/cordis.patch.yml#L130-L136>) 可见 `auraf-terminologize` 已配置 `deepseek-account/deepseek-flash`、`reasoningEffort: max`、`disabled: false`，但 live 安装目录的运行时文件哈希与固定快照不一致；live 未被本次审查作为目标，也未在 live 登录页面重新验收 | 无法证明当前运行中的 live 页面加载的是本快照；固定快照本身不携带用户 profile，因此“已为我设置”只能在外部环境核实 | 冻结 live 源码与 profile，重新做一次与固定快照的哈希对照和运行态验收 | 非阻断（本任务限定固定快照）；若要求固定快照就是 live 版本，则需重新冻结 |
| R6 | 只读环境、无 `configEditor`、模型目录部分失败、`configError` 的真实浏览器展示 | 自动化用 fake React/hook 运行时和 fake `ctx`；没有真实只读 profile、真实 provider 目录失败或真实配置错误页 | 只读状态、错误提示和重试按钮的真实布局/焦点行为未验证；Host API 的这些失败路径有单测 | 在隔离 DSH 中移除/覆盖 configEditor，构造部分 provider 失败，再用真实浏览器验证 | 非阻断；设置主路径与错误 API 已实际验证 |