# 2026-12-27 术语化图片输入修复与验证

## 范围与环境

- 被测源码：当前 worktree 的 `aura-folio/packages/terminologize`（`@aurafolio/terminologize` 0.1.4）。
- 当前安装对照：图片验证当时，本机 Folio 0.3.7 的术语化 `index.js`、`client.js`、`prompts.js` 与本轮改动前的当前源码哈希一致（尚未更新）；之后于 2026-12-27 20:11 起把本 worktree 的运行时文件部署到 live 安装并热重载，见本文第 59 行与[模型设置记录](2026-12-27-folio-terminologize-model-settings.md)。图片验证本身仍只在隔离环境执行。
- DSH：`0.4.0-rc.1`，Node `v24.22.3`。
- 运行验证：独立 `DSH_HOME` 中的 fresh `web` profile，通过 `dsh plugin` 链接当前 worktree 的术语化包；模型是 `127.0.0.1` 上的本地 OpenAI-compatible loopback，声明 `input: [text, image]`，不连接真实模型或外部网络。独立 Host 在临时端口运行，未改动本机 live profile 或 live Host。
- 浏览器验证：独立 user-data-dir 的 Headless Chrome，通过真实文件输入、React 输入事件、Host HTTP 路由和实际 DSH 附件准入完成。

## 修复前的稳定失败

修复前 `client.js` 的 `inputEligibility` 在 `input.attachmentIds` 非空时直接返回“带附件的消息暂不术语化”，按钮因此保持原生 `disabled`，不会发出请求。Host 路由也只接收 `{ text }`，`completeText` 只构造一个 `text` 内容块，所以即使移除入口限制也不会把图片交给模型。现有全部 21 项测试通过，其中客户端资格测试本身就把带附件输入断言为不可用。

这是当前实现对所有图片附件的稳定入口限制，不是某一图片格式、视觉模型或网络环境特有；当时前端在请求发出前就关闭了入口，无法从该结果判断具体模型是否支持图片。

## 本轮实现

- 客户端通过当前 DSH 的 `conversation.resolveDraftAttachments()` 区分当前草稿的图片与普通文件；仅图片可进入术语化。`conversation.serializeDraftAttachments()` 只读取并编码图片字节，不发送、不释放、不替换草稿附件。普通文件、引用、slash 命令和仅有图片没有文字仍不可用，按钮的 `aria-label`/`title` 给出具体原因。
- 打开时快照同时记录有序 `attachmentIds`；工作阶段草稿或图片集合变化会中止，完成后任一变化会让发送停用，原稿和图片均不被本插件写回。
- 弹窗完成态的发送与 DSH 官方发送按钮使用相同门槛：通过 `conversation.fileUploads` 读取当前草稿图片的上传状态。已跟踪图片仍在上传或上传失败时，发送按钮停用、Enter 不提交、提示条给出原因，弹窗和原草稿保留；上传状态变为就绪后自动恢复可发送。
- Host 通过 `ctx.attachments.admitPromptContent()` 将图片准入一次，并用同一组持久图片引用构造两阶段的消息；图片位于用户文字边界之外，Stage 1 与 Stage 2 各收到同一组原图，Stage 2 仍同时收到原稿与 Stage 1 输出。没有图片的请求体与两阶段消息保持不变。
- Host 在处理图片前调用当前默认模型的 `ctx.llm.resolveModelInfo()`。模型明确声明只支持文本时，在附件准入和模型调用前返回可操作的中文错误；未声明输入模态时遵循 DSH 的“未知”语义，不擅自当作已知文本模型，也不静默删除图片。附件准入错误会映射成具体原因和重试/移除图片/原生发送的退路。
- 请求文字仍限 1 MiB；含图片编码的整个 JSON 上限提高到 72 MiB。该上限允许 DSH 默认的单张 50 MiB 图片（base64 后约 66.7 MiB）加 1 MiB 文字，但不允许同时发送多张最大尺寸图片。

## 验证结果

### 自动测试

```powershell
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\terminologize\index.js'
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\terminologize\client.js'
& 'E:\software\node-v24.22.3\node.exe' --check 'aura-folio\packages\terminologize\prompts.js'
& 'E:\software\node-v24.22.3\node.exe' --test 'aura-folio\packages\terminologize\test\pipeline.test.mjs' 'aura-folio\packages\terminologize\test\protocol.test.mjs' 'aura-folio\packages\terminologize\test\client.test.mjs' 'aura-folio\packages\terminologize\test\image.test.mjs'
& 'E:\software\node-v24.22.3\node.exe' 'aura-folio\scripts\test-constructivist.cjs'
```

结果：3 项 `node --check` 通过；术语化测试 **31/31 通过**（原 21 项加 10 项图片/资格/快照/请求体/上传门控测试）；主题护栏通过 96 项真实令牌对比检查。`git diff --check` 通过。

图片测试覆盖：两阶段都收到同一组图片引用且只准入一次、文本请求的原消息形状不变、明确文本模型在准入/调用前失败、未知模态放行、附件准入错误的原因映射、图片预算/提供方拒绝的中文错误、不支持格式在开始阶段前返回 400、文字超 1 MiB 返回 413、上传中/上传失败/就绪时能否发送。测试没有覆盖真实计费模型的质量、72 MiB 边界处的完整传输或真实浏览器的全部失败路径；上传失败分支由 helper 单元测试覆盖，没有在浏览器中单独制造失败响应。

### 独立 Host + 浏览器验证

用真实截图 `aura-folio/docs/evidence/assets/terminologize/2026-12-24-terminologize-prompt.png`（1258×902）在隔离页面操作：

1. 仅有图片、尚无文字：术语化按钮原生 `disabled=true`，`aria-label` 为“术语化，不可用：带图片时仍需先写好提示词”。
2. 输入文字后按钮启用，`aria-label="术语化"`。点击后弹窗经过 `reframe`、`sharpen` 到 `data-status="done"`；弹窗显示“本次会连同 1 张图片一起理解；最终只改写文字，发送时原图片仍保留。”，可编辑结果得到 loopback 的最终稿。
3. Host 传给 `ctx.llm.stream` 的规范消息按代码测试为“一个 image 块在前、一个带随机边界的 text 块在后”；经 DSH 的 pi-ai 适配器投影到本地 loopback 后，两阶段用户内容都是 `["text","image_url","text"]`。第一段是 DSH 生成的图片句柄文本（名称、SHA-256、预览尺寸、归一化只读路径等），中间是归一化后的 `data:image/png;base64,...`，最后是 Host 的带边界文字。这解释了两层表示顺序不同，不能把第一段误称为协议说明。
4. 在弹窗显式点击发送后，弹窗关闭、composer 清空，当前会话显示编辑后的最终稿并保留同一张图片；官方普通对话请求的 loopback body 也含最终稿与 `image_url`。即术语化只生成文字，显式发送时图片仍随消息发给当前模型。
5. 普通文本回归：新会话无图片时点击术语化，弹窗完成且不显示图片提示，两个 loopback 阶段请求的用户内容都只有 `["text"]`。
6. 普通文件回归：附加一个 `.txt` 并输入文字后，术语化按钮的原生 `disabled=true`，`aria-label` 为“术语化，不可用：术语化目前只支持图片附件，其他文件请使用原生发送”。
7. 将同一隔离 profile 的 loopback 模型改为只声明 `input: [text]` 后，对术语化路由发送带图片请求，返回的 NDJSON 只有一条 `error`：“当前默认模型‘Deterministic Text Only’未声明支持图片输入，无法术语化带图片的草稿。请把默认模型切换为支持图片的模型，或移除图片后重试；也可以直接使用原生发送（保留图片和原文）。”模型请求日志新增数为 0。
8. 上传门控：在独立 Chrome 中让连接自动附加并把图片上传 Worker 暂停在启动处（DSH 的文件上传在 Worker 中执行），附上真实截图和文字并完成术语化。此时弹窗 `data-status="done"`、可编辑最终稿已生成，但发送按钮为禁用，提示为“图片仍在上传，完成后才能发送这份结果；请稍候。”，屏幕阅读器 live 区播报“图片上传尚未就绪，暂时不能发送。”；在编辑框按 Enter 后弹窗仍打开，composer 原稿未变。恢复该 Worker 后，发送按钮自动启用、提示恢复发送快捷键、live 区改为“右下角的发送按钮已可用”；点击发送才关闭弹窗并出现最终稿，原会话中的图片仍在。

上传门控的原始驱动输出见 [2026-12-27 上传门控记录](assets/terminologize/2026-12-27-upload-gate.txt)。两阶段最终 loopback 请求中脱去图片 base64 与本机附件路径后的结构记录见 [2026-12-27 loopback 请求结构](assets/terminologize/2026-12-27-loopback-request-shape.json)：两阶段都包含 DSH 图片句柄文本、同一内容的 `image_url`（1258×902 PNG）和各自的 Host 边界文字，且两阶段随机 nonce 不同。

## 边界

这是图片链路的 UI、协议、附件保真、上传门控和本地模型消息形状验证，不是真实视觉模型对图片内容理解质量或真人用户验收。2026-12-27 20:11 起已把本 worktree 的术语化运行时文件（含本图片修复）部署到 live 安装 `C:\Users\cxk\AppData\Local\Folio\packages\terminologize`，并通过 `plugin_manager` 热重载插件行；部署前备份、部署校验与 live 配置见 [2026-12-27 模型设置记录](2026-12-27-folio-terminologize-model-settings.md) 的“live 部署与配置”一节。本文件的浏览器与 loopback 验证仍来自隔离环境，未在 live 上重新执行图片操作。文本模型和实际 Host 的图片能力预检已由隔离 Host 路由验证；浏览器实际走到成功、上传中等待、恢复后发送与普通文件禁用路径。真实提供方的图片预算/拒图错误由集成测试覆盖，未在本机真实账号模型上触发。
