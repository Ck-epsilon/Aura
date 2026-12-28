# 兼容映射（slot / service → 包 → 规则）

维护规则：每次开工前用 `cordis_inspect_query` 取真实契约；dsh 升级时按此表定位
`docs/upgrade-guide/v<旧版本>/` 条目。

> 这张表按**代码实际注册的槽位**维护，不按设计文档。2026-12-23 加入 `terminologize`、2026-12-27 再为它加入自己的
> 设置页后，本表覆盖 **9 个不同槽位**（`settings.section` 由 `@aurafolio/settings` 与 `@aurafolio/terminologize`
> 各注册一次，`main`、`sidebar.panellist`、`conversation.session.header.actions` 各有多个注册点）；
> 其余槽位仍是 2026-12-14 的校验。旧表写的 `conversation.composer.dock` **从未注册**（只留在 theme 的
> DETAIL.md 文案里）；旧表把 `openSession` / `formatRelative` 当成标准 prop，实际
> `openSession` 来自 `ctx.uiWorkspace.openSession`、`formatRelative` 来自
> `ctx.aurafolio.formatRelative`，都是 rail 自己组装的 props，不是槽位契约。

| 表面 | 用到的槽位/服务 | 所属包 | 风险 | 状态（未另注时为 rc.1 证据；rc.4 隔离复核见下） |
|---|---|---|---|---|
| 主题令牌 + 字体 | `theme.overrideTokens`、`theme.setFontFamily`、`theme.setTheme`（服务，不是槽位） | `@aurafolio/theme` | 低（命名/语义变化只降级外观） | ✅ 冒烟：设置页「实际生效」显示 Sarasa Gothic SC |
| 帧级浮层 | `shell.overlay`（list，replaceRisk:none） | `@aurafolio/rail` | 低 | ✅ 随面板加载 |
| 工具卡 | `tool.call.toolview`（keyed；**占座需 `priority:-1`**） | `@aurafolio/tools` | 中（实占 6 个 key） | ✅ 会话内 tool 行正常渲染 |
| 主面板 | `main`（keyed `aurafolio` / `auraf-remote`） | `@aurafolio/rail` | 低 | ✅ 项目栈面板出内容（工作区/会话/时间） |
| 官方侧栏入口 | `sidebar.panellist`（list；**不替换 `sidebar`**） | `@aurafolio/rail` | 中 | ✅ 项目栈 / 手机远程 两个入口 |
| 设置页 | `settings.section`（list，none） | `@aurafolio/settings` | 低 | ✅ 设置里出现 AuraFolio 页（build 299） |
| 术语化设置页 | `settings.section`（list；`aurafolio-terminologize` order 42；模块为 `@aurafolio/terminologize` 的插件行也会认领它作为该行配置入口） | `@aurafolio/terminologize` | 中（通过 `ctx.fiber.entry` 与可选的 `ctx.get('configEditor')` 把 `config.model` / `config.reasoningEffort` 写回该插件行；模型目录来自 `ctx.llm` 的提供方/模型列表与 `resolveModelInfo`，无编辑器时只读） | ✅ 2026-12-27 隔离 DSH 0.4.0-rc.1 真实验证：设置页显示、保存与刷新后回读正常，配置写回 profile，两阶段请求收到所选模型与 `reasoning_effort: max`（[记录](evidence/2026-12-27-folio-terminologize-model-settings.md)） |
| 会话头左侧 | `conversation.header.leading`（**single**，0.3 契约） | `@aurafolio/rail` | 中（单座；与其它占位者冲突会抛错，当前官方无占位） | ✅ 会话头 chip 正常；长期自有座位或与官方协调策略待定 |
| 会话头动作 | `conversation.session.header.actions`（list；`auraf-prev` order -6、`auraf-chip` order -4） | `@aurafolio/rail` | 中（窄行会被 `.titleCluster` 裁剪） | ✅ 窄屏已改 |
| Chat 节点 | `conversation.chat.node`（keyed `turn-process`，`priority:-1`；读 `usePresentation`） | `@aurafolio/cardea` | 高（占位即替换） | ✅ 0.3.0-rc.1：四模式折叠语义接入；完全展开无隐藏规则、官方过程行与程序调用可见；台账用 `turnProcess.open`；Cardea 无独立折叠开关，官方策略让位时仍保留只读台账头。程序子调用纯逻辑通过，真实 `run_code` 浏览器回归待补；空闲 rAF 151→0（见 `evidence/2026-12-15-cardea-v2.md`） |
| 输入区工具栏 | `conversation.input.left`（list；`auraf-terminologize` order -5；消费 `useInput` / `inputActions` / `sessionId`，并经 `ctx.conversation` 读取/串行化当前草稿附件及订阅上传状态） | `@aurafolio/terminologize` | 中（弹窗依赖官方输入状态、草稿附件与上传状态读取、快照与草稿/提交动作；不走原生发送按钮路径，样式挂在 portal 与主题 token 上） | ✅ 2026-12-25 隔离 UI 复核通过（[记录](evidence/2026-12-25-folio-terminologize-dialog-ui.md)）；2026-12-27 图片链路在隔离 DSH 0.4.0-rc.1 的 UI 与本地 loopback 模型上验证，限真实单图草稿、生成/上传等待/发送与普通文件禁用提示（[记录](evidence/2026-12-27-folio-terminologize-images.md)）。模型质量评测的效度边界见[评测](evidence/2026-12-24-folio-terminologize-real-eval.md) |
| 术语化历史读取 | Host 服务 `ctx.sessions`（不新增客户端槽位；术语化请求体新增 `sessionId`，NDJSON 的 `context` 事件区分最近轮、相关旧轮、压缩摘要与未附带图片） | `@aurafolio/terminologize` | 中（只调用 `ctx.sessions.get(sessionId)` 读取请求指定的 **live** 会话的 `deriveMessages()`；按 DSH 对话来源集合过滤，排除注入上下文与 system/developer/tool 消息；最新 `compact-checkpoint` 按 DSH `frameSummary` 形状解析为单独标注的背景摘要，不混入 preamble/note，检查点后的助手最终回复单独保留；不枚举或读取 cold 会话、工作区文件；不校验 `sessionId` 与调用方当前界面的绑定，依赖 DSH Host 认证/单用户信任模型） | ✅ 2026-12-27 隔离 DSH 0.4.0-rc.1 + 真实多轮/图片会话 + 本地 loopback 模型复验：真实 `/compact` 后的压缩摘要干净进入两阶段；历史图片以 `image_url` 传入；提供方图片预算拒绝时仅去掉历史图片并以同一阶段重试；text-only 模型省略历史图片并保留文本；弹窗区分最近轮、相关旧轮、摘要与未附带图片（[记录](evidence/2026-12-27-folio-terminologize-history.md)） |

## 标准 prop 依赖（不是槽位，但同样会变）

0.3.0-rc.1 起可用的框架级标准 props 比 0.2.2 多：`useTheme`（0.2.3-alpha.2 起）、
`useMediaQuery` / `useMobile`（0.2.3-alpha.2 起，需 `uiResponsive` 服务）、
`useDocumentPortal` / `useDocumentViewport`。**AuraFolio 不手工构造槽位 props**
（没有 TypeScript 侧、也没有测试桩），所以这些新增不会造成编译或运行破坏；
插件只消费自己注册时拿到的 owner props 和 `ctx.*` 服务。

真正会变的是 owner props：`useWorkspaces`、`useSessions`（`byId` /
`projectionsBySession` / `retainedBy`）、`useSessionStatus`（`running` /
`pendingInteraction` / `completionUnread`）、`useChat`、`turnProcess`、`loadImage`、
`useDisclosure`；0.3 起节点 renderer 还直接获得 `usePresentation`。升级时优先看
`conversation.chat.node` / `tool.call.toolview` 两处。

## 槽位契约要点（实测）

1. **keyed 槽位「占用即替换」是有条件的**：同 key 同名 priority 注册会抛错，必须用更低的
   `priority`（最低者渲染）才覆盖官方视图。
2. **apply 期抛错会带崩整个 Client 启动**（整页空白），不只是空一个槽位。所有
   `ctx.slots.register` 必须 try/catch 兜底。
3. `dsh.client.inject`（package.json）只排加载顺序；client 模块返回的 `inject: [...]`
   才是服务注入。两者不同层。
4. 单包禁用 = 从 profile 依赖与 `bundles` 移除 + 重启；改链接包源码后强制刷新页面可加载新
   bundle，但 HMR 在本机 `--profile` 启动方式下不热重组；profile 组合/禁用变化仍需重启。

## 安装与选中语义（0.3.0 变了，实测）

- `dsh plugin add <目录>` = pnpm 链接安装 + （若声明 `dsh.bundle`）写入 `dsh.profile.bundles`。
- **bundle 插入的行加载「bundle 自己声明的包」**（0.2.3-alpha.2 `bundle-row-package-selection`）：
  bundle 的 `dependencies` 里声明了子包、但 bundle 目录没有 `node_modules` 时，这些行
  **不再回退到 profile 里的副本**，启动时报 `entries did not activate ... Cannot find
  package '@aurafolio/theme'`（移除 Loop 前该清单有 9 条，当时报错为 `9 entries...`）。
- 因此 `@aurafolio/bundle` 的子包声明必须放在 `peerDependencies`（+ 本地 `devDependencies`
  用 `link:`），让行从 profile 解析。正确配方（一条命令）：
  `dsh plugin --profile web add <core> <rail> <tools> <theme> <settings> <cardea> <handoff> <terminologize> <bundle>`
- bundle 的 `link:` 依赖**不会**被自动装进 profile 根 → 必须显式 add 每个子包；
  子包不声明 `dsh.bundle` 时 CLI 会提示按普通依赖安装，不会被当作 profile 层。

## dsh 基线与支持区间

- **限制**来自随包 `packages/bundle/package.json` 的 `engines.dsh`：当前 `>=0.3.0-rc.1 <0.4.0`，按 npm `includePrerelease` 规则解释（`0.4.0-rc.*` 按 semver 仍小于 `0.4.0`，会放行）。`engines.dsh` 是判断兼容与否的唯一来源。
- **推荐**来自 `launcher/known-good.json`：`dsh 0.3.0-rc.4`、Node `^24.22.3 || >=26.13.1`、pnpm `11.22.0`。rc.4 已在隔离的全新 home、复制的现有 web profile 与 fresh Host 上复核，并已于 2026-12-19 在本机 live `:3080` 实机生效（见 [`evidence/2026-12-19-dsh-0.3.0-rc.4.md`](evidence/2026-12-19-dsh-0.3.0-rc.4.md)）。推荐基线不是精确锁：启动器探测当前 `dsh --version`，支持区间内的其他版本（包括 rc.1）直接沿用并只写日志，**不弹窗、不强制升级**；Node/pnpm 字段只为历史实验外壳的旧 helper 保留建议值，当前 `folio-desktop` 不读取该文件（也不校验或安装 Node/pnpm），见下条。
- 区间内直接沿用，区间外或无法读取版本时阻断；当前 `folio-desktop` 通过 `dsh_setup::probe` / `classify` / `support_range` 读取同一支持区间。仅当前版本低于支持范围、入口经确认是 npm 在该前缀管理的全局安装，且只读查询到的官方 `latest` 也在范围内并满足当前 Node 的引擎要求时，启动页才提供“备份并升级 DSH”。它不是自动/静默升级：点击后重新确认无官方 Host 且版本未变，校验持久数据与旧程序快照，在同一前缀安装并真实入口重探；恢复范围与限制见 [0.3.5 发布说明](../folio-desktop/RELEASE-0.3.5.md)，不是降级、跨通道切换或兼容矩阵签名推荐。`known-good.json` 未被当前启动器读取，只是仓库推荐基线资料。历史实验性 `launcher-tauri` 的 `main.rs` 仍调用其同目录旧 `dsh_setup.rs` 副本中的安装函数，不属于当前应用；没有重跑或改动旧实验路径。Electron 当前也只做同一支持区间的阻断与手动修复提示。
- 会话落盘格式未变（`session.v4.jsonl.zstd`）。

## 升级流程（每次升级照做）

1. `npm view @deepseek-ai/dsh versions` 取新版本；确认与 `known-good.json` 不同。
2. 读新版本安装目录 `docs/upgrade-guide/README.md` 的索引，取 v<当前版本> 到目标之间的
   所有 `v<T>` 段（每段描述「从 T 到下一个版本」），只读命中上表的条目。
3. 只改命中包；每个命中 = 预期 1 个包内文件 + 本表 1 行更新。
4. 当前 `folio-desktop` 按[其验证入口](../folio-desktop/README.md#从源码验证)选与改动对应的 Node/Rust 测试及所需隔离验收；[acceptance.md](acceptance.md) 开头的历史范围声明说明它记录的是截至 2026-12-19 的旧外壳，不是当前 0.3.x 的验收清单。只有仍维护旧 Electron 或实验性 Tauri 壳时，才按该历史表独立核对，不能把结果计入当前桌面。
5. 记录：命中条目数、改动文件数、是否出现「改到 ≥3 个包」的情况（出现即包边界有问题）。
6. 更新 `known-good.json`（推荐 DSH 基线；Node/pnpm 仅按需维护给历史实验外壳）与本文档的基线行；若新版本超出 `engines.dsh`，同时更新相关包的 `engines.dsh`（启动器的支持区间取 bundle 的值）并复测。

## 升级时必查的 profile 配置（0.3.0 起，漏了会开不出窗口）

`dsh --profile <name> --dump-config` **只组合 patch，不校验插件 config**：它在这些
残留键上照样 exit 0，然后真正启动时报 `startup failed: N required plugins did not activate`。
实测踩过两条：

| 残留键 | 插件 | 症状 | 迁移 |
|---|---|---|---|
| `agent-loop.config.agents: []` | `@deepseek-ai/dsh-agent-loop` | `ValidationError: $.agents expected nullable but got` → **required 插件失败，进程退出** | 删掉该键（0.3.0 用 `ctx.agents`，不再接受声明式 agents） |
| `llm-deepseek` 模型项里的 `imageMaxBytes` | `@deepseek-ai/dsh-llm-deepseek` | `replace model imageMaxBytes with imageTargetBytes for the encoded-byte target` → 进程退出 | 改名为 `imageTargetBytes`（同一字节数） |

升级脚本因此有两道闸：`Get-RemovedConfigHits` 预检（默认拒绝，`-MigrateConfig` 才改，
改前备份 `.bak-<stamp>`），以及装完后的 `-SkipBootCheck` 可关的**真实启动冒烟**——
起一个 `--host 127.0.0.4 --port 0` 的临时实例，必须打印 `dsh web: …` 才算通过，
失败时把最新 `logs/startup-*.log` 的 Failed plugins 段带进错误里并回滚。

## 变更半径基准（历史实测）

- 2026-12-19 rc.1 → 0.3.0-rc.4：目标 tarball 内命中路径为 rc.1 段 1 条（旧 CUA bundle 退役）
  与 rc.2 段 4 条（chat 预设工具、CUA skill 默认值/默认开启、源码构建清理），没有 rc.3 段；
  全部属于 CUA 或内置 chat 预设，AuraFolio 命中 **0** 条、兼容性代码改动 **0** 个文件。
  推荐基线更新为 rc.4，`engines.dsh` 保持 `>=0.3.0-rc.1 <0.4.0`。隔离安装 rc.4 后在全新
  home 与复制的现有 web profile 上都完成 `plugin add` + dump，fresh Host 的 Web UI 返回
  HTTP 200；副本中观察到 DSH 自动移除 `@deepseek-ai/dsh-cua-bundle` 并向 patch 写入
  `ui-cua.enabled: true`。同日晚实机切换成功：全局包与 live Host 均为 rc.4，真实 profile
  执行了同一条迁移，`dsh-pstack` 保留（dump 17 条、无失败标记）。实机首次 npm `EEXIST`
  旧手工 shim 后自动回滚 rc.1，修正 shim 处理并重试成功；证据见
  [`evidence/2026-12-19-dsh-0.3.0-rc.4.md`](evidence/2026-12-19-dsh-0.3.0-rc.4.md)。
- 2026-12-14 rc.5 → 0.3.0-rc.1：6 个 guide 段、约 90 条，命中 4 条
  （bundle 行选包、chat node `usePresentation`、agent-loop `config.agents`、
  llm-deepseek `imageMaxBytes`）；代码改动 **1 个文件**（`packages/bundle/package.json`，
  deps → peerDeps），加 engines 10 个文件、profile 两条配置迁移与文档。
  冒烟见 `docs/evidence/2026-12-14-dsh-0.3.0-rc.1.md`。
  - 后续 T7（2026-12-15）：cardea 已接入 `usePresentation` 并按四模式让位，见
    `docs/evidence/2026-12-15-cardea-v2.md`；当日升级记录里的“待接入”状态已结束。
- v0.2.2-rc.4 演练：1 条（web 搜索默认）→ 0 个文件。
- 历史上真正命中客户端表面的条目（v0.2.1-rc.2 context-menu-services、v0.2.1-rc.4
  reasoning-body-props、v0.2.2-alpha.2 context-menu-target）均为「单 surface、单文件级」。
- 因此 AuraFolio 的升级成本应按「命中的包数」估算：1–2 个包属正常，≥3 个包即视为需要重构包边界。
