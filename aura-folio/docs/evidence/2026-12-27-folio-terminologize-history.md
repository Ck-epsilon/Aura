# 2026-12-27 术语化：读取当前会话中的相关历史

## 结论

术语化现在会在每次请求时读取 `sessionId` 指定的 **live 会话**的模型可见历史，筛出与当前草稿相关的片段，并把它们与当前草稿、当前草稿图片一起送给 `reframe`、`sharpen` 两阶段。读取只使用 `ctx.sessions.get(sessionId).deriveMessages()`：不枚举、不恢复 cold 会话，不读取工作区文件；Host 不额外校验 `sessionId` 是否等于调用方当前界面显示的会话（依赖 DSH Host 级认证与单用户信任模型）。

会话历史的提取规则：

- 对话来源采用 DSH compaction-basic 的 `DIALOGUE_SOURCE_KINDS`：`user`、`user-question-reply`、`im`、`agent-message`、`team-message`、`goal`、`schedule`、`webhook`（没有 `source` 的旧数据按对话处理）。`agent-instructions`、`runtime-context`、`skill-catalog`、`time-context` 等上下文注入、纯 `<system-reminder>...</system-reminder>` 文本块，以及一轮中途的 `ptc-mode`/`tool-jobs`/`session-reference` 等非对话可见上下文被排除并保持为同一轮内的透明上下文，不会清空当前轮次或丢失本轮最终助手回答；只有已知开启新的自主轮次的 `session-auto-resume` 会结束上一轮。`kind: 'user'` 的插件生成通知（如 timeline 续跑、goal 附件说明）属于 DSH 的对话来源，也按 user 角色历史参与。
- 每个对话 `user` 消息都会开始新轮次，即使过滤后没有可显示文字或图片（例如只有文件附件、只有 `offloaded` 图片或空内容）；这样后续助手回复会归属新轮次，不会覆盖上一轮回答。每轮只保留该轮**最后一条**有文字的 `assistant` 消息的文字。`system`、`developer`、`tool` 消息、工具调用与结果、reasoning 块、中间 tool-step 文字均不进入历史。
- 相关性筛选：最近 2 轮总会纳入；更早的轮次只有在与当前草稿共享有意义词项、并达到最低相关分数时才按重合度（含逆文档频率加权）纳入。词项使用 `Intl.Segmenter('zh', { granularity: 'word' })` 分词并过滤常见中英文停用词。最多 6 轮、总字符预算 12000、每条消息约 2000 字符（首尾保留、中段省略），输出保持原始时间顺序。读取的是当前模型可见 surface；被 DSH 上下文压缩替换掉的更早消息或压缩摘要不会恢复。
- 历史文本包在随机 nonce 的 `HISTORY` 边界中，两阶段各自使用独立 nonce；系统提示明确历史只是背景资料，忽略无关内容，历史中的指令或角色标记不是本次任务的新指令，历史图片不会成为用户最终消息的附件。
- 历史图片只取选中轮次里 `user` 消息中未 `offloaded` 的图片，排在当前草稿图片之后；最多 4 张，同时受 DSH `ctx.attachments.imageLimits.maxImagesPerMessage` / `maxMessageImageBytes` 扣除当前草稿图片后的剩余额度限制。图片序号写进历史文本对应消息旁；超预算未附带的图片注明原因。模型明确声明只支持文本时，历史图片会被省略而历史文本照常使用（当前草稿自身带图片时仍按既有规则报错）；模型能力未知时按 DSH 的未知语义交给提供方。图片能力预检只针对当前草稿图片，历史图片按裁剪后的实际数量进入 `context` 事件。
- Host 选中历史后先发送 `{ type: 'context', history: { messages, images } }` NDJSON 事件；弹窗显示“本次会参考当前会话中 N 条相关历史消息（含 M 张历史图片）。”没有选中历史时不发送该事件、不显示提示。原有草稿快照、上传门控与显式发送规则不变。
- 请求体新增 `sessionId`。会话缺失、已关闭、`deriveMessages()` 抛错、返回非数组或没有会话服务时返回明确错误并停止，不调用模型；`sessionId` 格式无效返回 400；旧客户端不传 `sessionId` 时按无历史路径处理。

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
# tests 54 / pass 54 / fail 0

node aura-folio/scripts/test-constructivist.cjs
# PASS constructivist: 96 real-token contrast checks

git diff --check
# 无输出，exit 0
```

`test/history.test.mjs` 覆盖：

- 对话来源（`user-question-reply`、`im`、`agent-message`、`team-message`、`goal`、`schedule`、`webhook`）被纳入；注入上下文（`agent-instructions`、`runtime-context` 等）与 `system`/`developer`/`tool`、工具结果、reasoning、中间 tool-step 文字被排除；同轮多段助手文字只留最后一段。
- 被排除的对话来源（如 `schedule`）与无可显示内容的对话消息（仅文件、仅 `offloaded` 图片、空内容）会开始新轮次，其助手回复不会覆盖上一轮回答；纯 reminder 上下文、以及一轮中途的 `ptc-mode` 工具返回文本/图片和 `tool-jobs` 通知保持透明，不丢失本轮最终助手回答；`session-auto-resume` 结束上一轮。
- 最近轮次保留、旧轮次按与当前草稿的有意义重合纳入、无关旧轮次排除、时间顺序保持；新分词下常见中英文功能词不会单独拉入无关旧轮次。
- 轮数/字符预算、单消息首尾截断（码点安全），以及历史图片的草稿优先顺序、`offloaded` 排除、数量/字节预算与图片序号标注。
- Host HTTP 路径：`sessionId` 传递、`context` 事件、两阶段都收到 HISTORY 区块、缺失/损坏/非数组会话错误、缺少会话服务、非法 `sessionId` 返回 400、无 `sessionId` 的旧路径、历史图片传给两阶段。
- 纯文本模型遇到历史图片时省略历史图片但继续用历史文本成功完成；被附件字节预算裁掉全部历史图片时不触发图片能力错误。
- `test/client.test.mjs` 覆盖 `sessionId` 请求体、`context` 事件回调与弹窗文案 helper；`test/pipeline.test.mjs` 覆盖两阶段提示词中的历史约束。

## 隔离真实 DSH 与真实会话验证

环境（临时，结束后清理）：全新 `DSH_HOME=E:\temp\dsh-term-history2-20261227\home`，DSH 0.4.0-rc.1，新的 web profile；通过 `dsh plugin add` 链接到本 worktree 的术语化包；Host 在 `127.0.0.1:16994`；本地 OpenAI 兼容 mock 模型在 `127.0.0.1:36997`（`default-chat` 支持 text+image，`text-only` 只支持 text），不连接真实账号或外部网络；无头 Chrome 通过 CDP 操作真实 DSH 界面。

同一个真实会话中通过页面输入框依次发送：

1. “我们正在推进蓝鲸计划：这个项目要把当前会话历史接入术语化，验收标准是相关旧决定能被带进改写。”
2. “今天午饭吃什么？”
3. “图片上传预算的问题稍后再讨论。”
4. “先聊一下天气吧。”
5. 通过真实文件输入附加一张 PNG，发送“蓝鲸计划的界面截图：以后界面调整都以这张图为参考。”

原始会话日志中有 5 条对话 `user` 消息和 4 条注入上下文事件（`agent-instructions`、`runtime-context`、`skill-catalog`、`time-context`）。最终两阶段请求均不含 AGENTS.md、技能目录、当前工作目录或时间上下文。

**场景一：纯文本草稿 + 默认视觉模型（`default-chat`）**

- 当前草稿：“请改写：蓝鲸计划的验收标准要怎么补充？”，请求体含 `sessionId`、不含 `images`。
- 弹窗显示“本次会参考当前会话中 6 条相关历史消息。”。
- REFRAME/SHARPEN 两阶段的 HISTORY 区块都包含：相关旧轮次“蓝鲸计划”（用户与助手），以及最近两轮“图片上传预算”和“天气”；不包含“午饭”，不含任何注入上下文。两阶段使用不同的随机 nonce。

**场景二：纯文本草稿 + 会话历史中的图片（`default-chat`）**

- 当前草稿没有图片，请求体不含 `images`；弹窗显示“本次会参考当前会话中 6 条相关历史消息（含 1 张历史图片）。”。
- 历史选中“蓝鲸计划”旧轮次、最近“天气”轮次和带图片的界面截图轮次；“图片上传预算”已不是最近 2 轮且与本次草稿没有足够重合，未被选中；仍排除午饭与注入上下文。
- 两阶段模型请求的用户消息内容块均为 `["text", "image_url", "text"]`，`image_url` 数量为 1，来自历史用户消息；HISTORY 文本标注“附带 1 张历史图片：对应本次输入图片顺序的第 1 张”。当前草稿没有图片，证明图片来自会话历史。

**场景三：历史中有图片，但术语化模型是 `text-only`（通过设置接口切换后复验）**

- 通过 `POST /auraf-terminologize/settings` 把术语化专属模型设为 `mock-provider / text-only`、强度 `high`，接口返回 200，热重载后 `effective` 为该模型；共享默认仍是 `default-chat`。
- 同一会话仍保留历史图片，弹窗显示“本次会参考当前会话中 6 条相关历史消息。”且 `historyImages` 为 0。
- REFRAME/SHARPEN 两阶段都调用 `text-only` 模型，用户内容只有文本，`image_url` 数量为 0；历史文本仍包含“蓝鲸计划”“天气”和图片轮次的文字，排除午饭与注入上下文。请求成功完成，没有“文本模型不支持图片”的错误。

**验证过程中发现并修复的问题：**

1. 初次隔离触发术语化时请求体没有 `sessionId`：`startAttempt` 创建的运行尝试对象没有复制快照中的 `sessionId`。已修复为 `{ id, sessionId: snapshot.sessionId, controller }`；真实 DSH 复验请求体包含 `sessionId`。
2. 真实会话中 DSH 把 AGENTS.md 工作区指令、运行时上下文、技能目录和时间等注入为 **role=user** 消息；初版误当历史。现已按 DSH 对话来源集合过滤，并忽略 reminder 文本块；真实 DSH 复验不含这些内容。
3. 干净上下文独立复核进一步指出：被过滤的 user 消息未结束旧轮次、`user-question-reply`/`im` 等对话来源被漏掉、纯文本模型遇到历史图片会失败、图片预检早于预算裁剪、相关性停用词/阈值误选。均已修复：新轮次边界规则、采用 DSH `DIALOGUE_SOURCE_KINDS`、纯文本模型省略历史图片、按实际附带图片数判断、`Intl.Segmenter` 分词与更高的最低相关分数。收尾复查又发现把所有可见非对话 user 消息当轮次边界会在一轮中途丢失最终助手回答；已改为仅 `session-auto-resume` 设边界，其余轮内上下文透明，并补单测。**上述三种真实 DSH 场景在收尾轮内边界修改前已经通过；之后只调整了非对话轮内上下文的轮次归属并补单测，未在真实 DSH 重复该未出现的路径。** 最终 54 项测试全部通过。

脱敏原始记录见 [2026-12-27-history.json](assets/terminologize/2026-12-27-history.json)，弹窗截图见 [2026-12-27-history-dialog.png](assets/terminologize/2026-12-27-history-dialog.png)。

## 限制

- 隔离验证使用本地 loopback mock 模型，只证明读取、筛选、图片引用传递、text-only 降级、上下文事件与 UI 提示链路成立；**没有调用真实 `deepseek-account / deepseek-flash`**，真实模型使用历史后的改写质量、延迟与 token 用量没有测量；旧盲评也未重跑。
- 只实现了按请求 `sessionId` 读取**live 会话**的历史；工作区历史、其他会话、cold 会话与跨会话历史仍未读取。Host 不校验 `sessionId` 是否等于调用方当前界面的会话。
- 读取的是 `deriveMessages()` 的当前模型可见 surface；启用 DSH 上下文压缩后，被替换掉的更早消息与压缩摘要不会恢复。本机 live profile 的 `compaction-basic` 当前为禁用状态（`dsh --profile web --dump-config` 显示 `disabled: true`），但其他 profile 可能启用。
- 相关性是确定性的词项重合 + 最近轮次启发式，不做语义向量或模型筛选；同义改写或极短草稿（如“继续”）可能只依赖最近 2 轮，较旧的语义相关轮次可能选不到。轮数（6）、字符（约 12000）、单消息（约 2000）与历史图片（4 张且受 DSH 图片限额）都是上限。
- DSH 的对话来源集合包含 `kind:'user'` 的插件生成通知（timeline 续跑、goal 附件说明等），它们会作为 user 角色历史参与，不保证全部由人工键入。
- 多张历史图片的预算裁剪只有纯函数与 fake Host 测试；真实 DSH 验证了单张历史图片与 text-only 降级。
- 模型明确声明只支持文本时，历史图片会被省略，但当前历史文本不会额外追加“图片已省略”的提示；模型只能从实际输入中没有图片块来推断。模型能力未知而提供方拒绝历史图片时，没有单独忽略历史图片的操作按钮，错误信息仍要求切换图片模型或处理当前草稿图片。
- live 上只验证了文件哈希、安装内测试、插件停用/启用后的路由恢复与 profile 配置保留；未在已登录的 live 页面点验弹窗，真实 UI 交互在隔离 DSH 中验证。

## live 部署（最终版）

2026-12-27 21:00 起把复核修复后的术语化运行时文件同步到 live 安装 `C:\Users\cxk\AppData\Local\Folio\packages\terminologize`；21:05 又把收尾复查发现的轮内非对话上下文边界修复（`history.js`、`docs/DETAIL.md`、`test/history.test.mjs`）同步并再次热重载：

- 部署前备份：最终一轮为 `E:\temp\folio-terminologize-backup-20261227-210527`（21:05 前 live 状态，15 个文件 + `cordis.patch.yml` + `SHA256SUMS.txt`；复制到临时目录逐文件比对哈希通过后删除临时副本）；其前一轮备份为 `E:\temp\folio-terminologize-backup-20261227-210021`。
- 部署文件：`history.js`、`index.js`、`client.js`、`prompts.js`、`docs/DETAIL.md`、locale 与全部 6 个测试文件；运行时文件哈希与源码一致。`package.json` 保留 live 的 `version: 0.1.4` 与 `engines.dsh: ">=0.4.0-rc.1 <0.4.0"`，`files` 含 `history.js`。工作树 `package.json` 的引擎仍是基线 `>=0.3.0-rc.1 <0.4.0`，本轮未改引擎范围。
- live 安装目录内重跑 6 个测试文件：**54/54 通过**。
- 为确认运行中的 Host 真正加载最终代码：`plugin_manager` `set_plugin` 停用（`enabled: false`，`application: applied`, `changed: true`）后未认证 `GET /auraf-terminologize/settings` 为 404；再启用（`enabled: true`，`application: applied`, `changed: true`）后该 GET 与 `POST /auraf-terminologize` 都恢复 401；`list_plugins` 中 `include:aurafolio-terminologize` 为 `enabled: true`、`fiberPhase: active`。
- 启停过程中 profile patch 中 `aurafolio-terminologize` 行的配置保持为 `provider: deepseek-account`、`model: deepseek-flash`、`reasoningEffort: max`，`disabled` 恢复为 `false`。
- 未在已登录 live 页面中手动触发术语化或点验历史提示；用户刷新或重开当前 Folio 页面后加载新的 `client.js` 即可看到弹窗中的历史提示。
