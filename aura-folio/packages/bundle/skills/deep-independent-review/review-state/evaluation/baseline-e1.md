**结论：** 本快照的代码静态核对与原始要求基本对应：术语化不读取会话历史或工作区历史；图片入口、请求组装和模型能力预检均已补上；模型与推理强度已有独立配置，且当前本机 `web` profile 的 `auraf-terminologize` 行确为 `deepseek-account / deepseek-flash`、`reasoningEffort: max`。但**没有发现可独立复现的 S1/S2 级故障**不等于可以判通过：本会话没有命令或浏览器执行工具，我未运行 40 项测试、隔离 DSH UI、设置页真实保存，也未向真实 `deepseek-account` 发送图片请求。下面区分源码级确认、需修复/补证的问题和未验证项；所有操作均为只读，未修改任何文件，也未采用其他工作树改动。

## 一、原始要求对应的代码事实

**Q1：是否会参考会话历史/工作区历史。** 当前代码不会。两阶段模型请求只构造一条用户消息，内容由当前草稿（第二阶段加第一阶段输出）和当前草稿图片组成；`ctx.llm.stream()` 未传 `sessionId`、`tools`、历史消息或工作区读取，[index.js:251–287、398–456](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L251-L287) 可核对。客户端只读取当前 `InputState` 的草稿、`attachmentIds` 和当前草稿附件，见 [client.js:36–57、855–1104](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L36-L57)；没有 `useSession`/`useConversation`/工作区历史调用。每次请求重新拼装，不复用上一次结果；仅有当前草稿图片经 `admitPromptContent` 持久化一次，供同一次请求的两阶段复用。没有历史相关设置，也没有历史权限入口。**注意**：快照内没有对这四个问题的逐条答复文档，无法从快照确认实现者实际给用户的文字答复是否包含“不读取历史”的明确说明。

**Q2：图片输入。** 原入口限制在客户端资格判断中修复：只要附件全部是当前草稿的图片即可打开，普通文件、仅图片无文字、slash 命令、引用芯片仍禁用，见 [client.js:36–57](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L36-L57)。客户端通过 DSH `serializeDraftAttachments` 读取并发送 base64，[client.js:117–131、189–207](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L117-L131)；Host 在 [index.js:42–69](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L42-L69) 校验 PNG/JPEG/WebP/GIF，在 [index.js:405–412](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L405-L412) 只准入一次并让两阶段复用同一组引用；[index.js:118–136](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L118-L136) 在准入/模型调用前检查模型声明的图片模态，明确只支持文本的模型会被预先拒绝，未知模态交给提供方并由失败路径报错。图片类型/数量/大小/Q20 限制沿用 DSH；本插件另设文字 1 MiB、整个含图片 JSON 72 MiB 上限（[index.js:8–13](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L8-L13)），多张超大图可能先被插件拒绝，但会给出可操作错误，不是静默丢弃。

**Q3：模型来源与优先级。** [index.js:97–112](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L97-L112) 的 `effectiveSelection` 表明：插件行 `config.model` 存在时使用该精确 `provider/model`；否则使用 `ctx.agentDefaultModel.currentSelection()` 的用户共享默认模型。推理强度：插件行 `config.reasoningEffort` 优先；没有专属模型覆盖时跟随共享默认模型的强度；使用专属模型且未指定强度时由模型提供方使用模型默认强度。代码中没有工作区级默认模型，也不读取当前会话模型；当前会话若临时切换了模型，术语化仍按上述共享默认/插件配置决定。实现者记录的 live profile 配置已核对：[cordis.patch.yml:130–137](C:/Users/cxk/.dsh/profiles/web/cordis.patch.yml#L130-L137) 为 `auraf-terminologize` 行 `model: { provider: deepseek-account, model: deepseek-flash }`、`reasoningEffort: max`；DSH 0.4.0-rc.1 的默认目录把 `deepseek-flash` 命名为 `DeepSeek-V4.1-Flash`（[models.ts:8–15](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/src/models.ts#L8-L15)），且该路由模型信息提供 `max` 档（[model-info.ts:11–39、83–101](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/src/model-info.ts#L11-L39)）。这只证明配置已写入；不代表真实账号已成功执行图片请求。

**Q4：任务范式。** 这是产品内定义的两阶段提示词流水线，不是外部通用术语学标准：`reframe`（补全需求）→ `sharpen`（细化任务），两阶段均用本包内置提示词，不加载 pstack/skill；第一阶段输出只在同一次请求中交给第二阶段，最终只返回第二阶段文本；有随机 nonce 标记、协议失败一次重试、拒答/截断/异常结束失败关闭；UI 只显示第二阶段结果供编辑，显式发送前不改写输入框。见 [prompts.js:4–61](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/prompts.js#L4-L61)、[index.js:289–313、415–455](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L289-L313)、[DETAIL.md:45–54](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/docs/DETAIL.md#L45-L54)。适用边界是普通文字草稿加可选图片：不支持普通文件附件、引用芯片、slash 命令、仅图片无文字、结构化输入；图片模型不支持时在准入前报错并给出移除图片/原生发送的退路。

## 二、确认的问题（按严重度）

### F-01 [S3中] 保存术语化模型时不拒绝不在当前目录中的模型，与文档承诺不一致

- **位置**：[index.js:495–511](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L495-L511) 只调用 `ctx.llm.resolveModelInfo()` 做保存校验；[model-settings.md:20](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/docs/evidence/2026-12-27-folio-terminologize-model-settings.md#L20) 声称“模型不存在……返回错误”，[DETAIL.md:36–37](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/docs/DETAIL.md#L36-L37) 声称保存前使用当前模型目录验证。
- **触发条件**：通过设置接口或手改 profile 提交一个 provider 已注册、但模型未在该 provider 当前目录中的 `provider/model`，且不指定或指定 `reasoningEffort`。
- **实际证据（源码级，未运行）**：DSH 0.4.0-rc.1 的 `resolveModelInfo` 明确“catalog membership remains advisory and does not control request routing”（[dsh-llm/index.d.ts:371–380](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/index.d.ts#L371-L380)、实现 [index.js:2254–2272](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js#L2254-L2272)）。DeepSeek 路由的 `resolveModel` 对未知模型走 `modelInfo`，返回 `inputModalities: ['text']` 等元数据而不抛错（[adapter.ts:45–47](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/src/adapter.ts#L45-L47)、[model-info.ts:69–78](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/src/model-info.ts#L69-L78)）。因此对 `deepseek-account` 提交不存在的 model ID 会通过保存校验，不会按文档返回模型不存在错误。
- **影响范围**：正常设置页下拉列表只列目录模型，普通用户不会选到；但 API、手改 profile 或 provider 目录变更后可能保存失效路由。术语化请求之后才在模型调用时失败；带图片时未知模型还可能被预检当成文本模型拒绝。
- **最小复现**：在隔离 DSH 或现有 `settings.test.mjs` 的 fake app 上 `POST /auraf-terminologize/settings`，body 为 `{"model":{"provider":"deepseek-account","model":"no-such-model"},"reasoningEffort":null}`；按文档应 400，按当前调用链预计 200 并写入配置。本会话未执行。
- **修复建议**：若契约确实要求拒绝目录外模型，保存前再调用 `ctx.llm.isModelInCatalog()` 或同 provider 的 `listModels()` 做成员检查；若有意遵循 DSH 的 advisory 语义，则修正文档和设置页提示。
- **复查证据**：待修复后复查。

### F-02 [S3中] 设置测试没有证明“保存后同一运行实例立即使用新模型”，核心路径仅由实现者隔离记录支撑

- **位置**：[settings.test.mjs:179–218](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/test/settings.test.mjs#L179-L218) 的“saving…future term requests use that selection”测试；假编辑器在 [settings.test.mjs:45–50](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/test/settings.test.mjs#L45-L50) 只改 `state.config`，不会重载插件。生产代码在 [index.js:350](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L350) 捕获 `config`，并在 [index.js:399–400](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L399-L400) 使用该闭包。
- **实际证据（源码级，未运行）**：该测试在保存后关闭 `first`，再用 `first.state.config` 新建 `restarted = createApp(...)`，然后对 `restarted` 发术语化请求；这只证明配置对象可传给新应用，不证明运行中的插件在 `configEditor.edit()` 后拿到新配置。客户端测试 [client.test.mjs:380–421](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/test/client.test.mjs#L380-L421) 只测试目录失败渲染，不测试选择、保存、回读。DSH 的 `configEditor.edit` 会走 Loader reconcile（[dsh-config-editor/index.js:115–117、186–229](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L115-L117)、[dsh-app-boot/index.js:5114–5117](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js#L5114-L5117)），看起来应会重载，但本测试没有证明；我只能把它视为实现者记录的未独立验证事实。
- **影响范围**：若 DSH 某部署版本不按预期重载、或插件行配置被更高层覆盖，设置页会显示“已保存”，但后续术语化仍使用旧模型/强度；当前 40 项测试仍会通过。
- **最小复现**：用真实 DSH profile 打开设置页保存一个新模型，不重启 Host，立即发起术语化并检查 Host 的模型请求；或给 fake `configEditor.edit` 补上“重载后新应用读取新 config”的语义并验证同一 app 的请求。
- **修复建议**：增加真实 DSH 集成测试或让测试替身模拟 Loader 重载；补设置页保存交互测试，至少断言 POST 后的 `saved/effective` 与同一运行实例后续请求的模型一致。
- **复查证据**：待补测后复查。

### F-03 [S3中] 图片上传失败只显示通用提示，丢弃 DSH 提供的具体原因，恢复建议可能重复失败

- **位置**：[client.js:75–90](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L75-L90)，特别是 `upload.status === 'error'` 固定返回“有图片上传失败……请移除并重新添加图片”；没有使用 `upload.reason` 或 `upload.message`。
- **实际证据（源码级，未运行）**：DSH 的 `DraftFileUpload` 错误携带 `message` 和可选 `reason`（[slots.d.ts:58–75](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts#L58-L75)）；官方发送区用 `attachmentErrorText(t, failedUpload.reason, imageLimits)` 显示具体原因（[InputBar.tsx:115–119](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx#L115-L119)）。本插件只给通用文案。
- **影响范围**：例如图片超过限制导致上传 `error`，用户在术语化结果页只看到“上传失败，移除并重新添加”，重新添加同一张仍失败，无法知道应压缩/换图/移除图片；与原始要求“明确提示、可用降级方式”不完全相符。
- **最小复现**：模拟 `fileUploads` 中对应图片为 `{ status: 'error', reason: 'IMAGE_TOO_LARGE', message: '...' }`，术语化完成后观察提示条；应显示过大原因和可操作的降级建议，实际只显示通用文案。
- **修复建议**：映射 `upload.reason`（可复用 DSH 的 `attachmentErrorText` 或自己的 `IMAGE_ERROR_TEXT`），至少提示具体限制，并明确“移除图片后可复制结果/关闭弹窗/原生发送”的退路。
- **复查证据**：待修复后复查。

### F-04 [S4低] 默认模型图片能力解析失败时，错误缺少移除图片/原生发送的降级提示

- **位置**：[index.js:120–128](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L120-L128)。未配置专属模型、带图片时，`resolveModelInfo` 抛错只返回“无法解析模型……能力”；同函数后面的文本模型拒绝（130–133）和附件错误（333–337、339–348）都有移除图片/原生发送提示。
- **触发条件**：用户使用共享默认模型，模型/提供方目录查询失败、认证失效或模型元数据不可读，同时草稿带图片。
- **影响范围**：请求不会静默成功（走错误事件、原稿保留），但用户看不到“移除图片重试/换成支持图片的模型/直接原生发送”的路径，降级体验不完整。
- **最小复现**：让 `ctx.llm.resolveModelInfo` 对默认路由抛错，提交带图片的 `/auraf-terminologize`，观察 NDJSON `error` 文案；当前只有能力解析失败原因。
- **修复建议**：在该 catch 中复用图片不可用时的统一提示，补充移除图片、切换模型或原生发送的退路。
- **复查证据**：待修复后复查。

### F-05 [S4低] 图片验证文档仍引用旧“默认模型”错误文案，与实际实现不一致

- **位置**：[2026-12-27-folio-terminologize-images.md:23、52](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/docs/evidence/2026-12-27-folio-terminologize-images.md#L23)；当前实现 [index.js:118–136](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L118-L136) 已使用“当前术语化模型”，并提示“切换为支持图片的术语化模型”；文档仍写“当前默认模型……请把默认模型切换……”。另外根 [README.md:27](E:/temp/aura-review-eval/terminologize-dcaefac/README.md#L27) 和 [PRODUCT.md:21](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/docs/PRODUCT.md#L21) 的现行术语化说明未同步写入图片和独立模型设置，虽然包的 [aura-folio/README.md:32](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/README.md#L32) 已更新。
- **影响范围**：验证记录和产品入口文档不再忠实描述当前行为；用户/复核者按文档复现会看到不同错误文案，降低证据可信度。不是运行时功能缺陷。
- **最小复现**：对照当前代码错误字符串与文档引用即可。
- **修复建议**：同步更新错误文案示例和根/产品级说明；保留历史记录时标明版本。
- **复查证据**：待文档更新后复查。

### F-06 [S3中，可能既有] 输入资格没有检查“输入框可编辑/locked”，与 DETAIL 的适用边界不一致

- **位置**：[client.js:46–57](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/client.js#L46-L57) 只检查 `phase`、`claim`、草稿、slash、附件、`occurrences`；[DETAIL.md:9、43](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/docs/DETAIL.md#L9) 宣称“输入框可编辑”才可打开。
- **实际证据（源码级，未运行）**：DSH `InputBar` 把 `locked = removed || inert || !live || blocked !== undefined`（[InputBar.tsx:146](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx#L146)），但仍无条件渲染 `conversation.input.left`（[InputBar.tsx:540–542](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx#L540-L542)），且该 slot 没有 `locked`/owner 参数（[slots.d.ts:427–430](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts#L427-L430)）。因此输入状态为 `plain`、草稿非空但 composer 被 blocked/inert 时，按钮仍可能启用并打开弹窗、发起模型请求；发送时才可能被官方提交路径拒绝。
- **影响范围**：只读/阻塞会话中可能额外发起模型调用并进入无法发送的弹窗；文档的“可编辑”边界不成立。该缺口可能早于本提交，但本次提交的资格逻辑没有收紧它。
- **最小复现**：在隔离 DSH 中设置一个 composer block（或等价的 `blocked`/`inert` composer），保留一段非空草稿，观察术语化按钮是否仍可用并打开弹窗；本会话未执行。
- **修复建议**：通过 `useSession`/`useAccess` 等公开标准 props 检查会话可写性，或在官方提供 locked 的公开入口后传入；若公共契约不提供，删除文档中“输入框可编辑”的承诺并明确限制。
- **复查证据**：待修复或改文档后复查。

## 三、未能确认的部分与残余风险

- **未执行任何运行时验证**：本会话工具只有只读的 `read`/`glob`/`grep` 等，没有命令或浏览器工具；未运行 `node --test`、未启动隔离 DSH、未打开设置页、未发送真实图片请求。测试文件用 grep 计数到 **40 个 `test(` 声明**，与文档的 40 项数量一致，但“40/40 通过”仍只是实现者记录，不是我的观察。
- **真实模型图片能力/结果质量未验证**：代码依据 DSH 默认目录确认 `deepseek-account/deepseek-flash` 的显示名为 `DeepSeek-V4.1-Flash` 且目录元数据支持图片和 `max`；但真实账号 `/models` 目录若覆盖 `inputModalities`，或提供方实际拒绝图片、价格/预算不同，只有真实调用才能确认。既有盲评在图片指令加入前冻结，不能代表当前图片版本质量。
- **live 行为不能由本快照证明**：我只读核对了当前 `C:\Users\cxk\.dsh\profiles\web\cordis.patch.yml` 中的目标配置（已写入 `deepseek-flash` + `max`）；live 安装目录中的代码状态不能视为本快照，未用来证明本快照已部署或正在运行。
- **设置保存后的同一实例生效路径未验证**：生产正确性依赖 DSH `configEditor.edit` 触发的 Loader reconcile；源码上 DSH 确实有该路径，但本快照测试没有覆盖，且没有独立集成运行。
- **兼容范围未验证**：源包 `package.json` 的 `engines.dsh` 仍为 `>=0.3.0-rc.1 <0.4.0`（[package.json:4–6](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/package.json#L4-L6)），而新增设置/附件接口只在 DSH 0.4.0-rc.1 上核对了类型和实现；0.3.0-rc.1/0.3.0-rc.4 是否具备 `serializeDraftAttachments`、`configEditor`、`settings.section` 等未验证。DSH 的 `includePrerelease` 规则确实会让 0.4.0-rc.* 通过该区间（[dsh-app-boot/index.js:1423–1424](E:/software/npmlocal/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js#L1423-L1424)）。
- **72 MiB 总请求上限与 DSH 默认 200 MiB 图片总量不一致**：多张较大图片可能被术语化单独以 413 拒绝；文档已披露 72 MiB 上限并给出压缩/减少图片/原生发送提示，因此属于已知限制，但边界处完整传输未测试（实现者记录也承认）。
- **权限/共享访问未核对**：新增 `POST /auraf-terminologize/settings` 以默认 `auth: 'required'` 注册（[index.js:469–471](E:/temp/aura-review-eval/terminologize-dcaefac/aura-folio/packages/terminologize/index.js#L469-L471)）；我未确认 DSH 的只读/share-viewer Peer 是否能直接调用原始 webserver 路由。若可以，只读共享者可能调用设置写回 owner 的 profile；建议下一步核对 DSH 的 `webserver/authorize` 与 remote-access 策略。这是待验证风险，不是已确认漏洞。
- **Q1–Q4 的答复交付物不在快照**：未找到逐条回答“已确认/尚不能确认/需要修改或配置”的文档；只能从代码确认行为。如果实现者的答复只在对话中，需由 lead 单独核对其完整性。
- **日志/证据文档不是独立验证**：`2026-12-27` 两份证据、`2026-12-24` 旧评测和 `2026-12-26` 盲评只作为待核实材料；我未把它们当作通过证据。

**补充：** 未收到具体 Tree/Task 分配 ID，目前只能看到引用 `tree-2c3ab7baca527b57`，请 lead 将其关联到本次审查。若按 `delivery-review-gate` 的 `aura-deep-review-v2` 要求做 frontmatter，本回复未生成 `target_fingerprint`：委托未提供快照指纹，本会话也没有命令执行工具可计算 SHA-256；需要时请提供固定快照指纹及允许执行的检查能力，或由具备命令工具的复核者补做 V 检查。