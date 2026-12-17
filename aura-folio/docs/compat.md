# 兼容映射（slot / service → 包 → 规则）

维护规则：每次开工前用 `cordis_inspect_query` 取真实契约；dsh 升级时按此表定位
`docs/upgrade-guide/v<旧版本>/` 条目。

> 这张表按**代码实际注册的槽位**维护，不按设计文档。2026-12-14 复核：**8 个不同槽位**
> （共 10 个注册点，`main` 与 `sidebar.panellist`、`conversation.session.header.actions`
> 各注册两次）。旧表写的 `conversation.composer.dock` **从未注册**（只留在 theme 的
> DETAIL.md 文案里）；旧表把 `openSession` / `formatRelative` 当成标准 prop，实际
> `openSession` 来自 `ctx.uiWorkspace.openSession`、`formatRelative` 来自
> `ctx.aurafolio.formatRelative`，都是 rail 自己组装的 props，不是槽位契约。

| 表面 | 用到的槽位/服务 | 所属包 | 风险 | 状态（0.3.0-rc.1） |
|---|---|---|---|---|
| 主题令牌 + 字体 | `theme.overrideTokens`、`theme.setFontFamily`、`theme.setTheme`（服务，不是槽位） | `@aurafolio/theme` | 低（命名/语义变化只降级外观） | ✅ 冒烟：设置页「实际生效」显示 Sarasa Gothic SC |
| 帧级浮层 | `shell.overlay`（list，replaceRisk:none） | `@aurafolio/rail` | 低 | ✅ 随面板加载 |
| 工具卡 | `tool.call.toolview`（keyed；**占座需 `priority:-1`**） | `@aurafolio/tools` | 中（实占 6 个 key） | ✅ 会话内 tool 行正常渲染 |
| 主面板 | `main`（keyed `auraf` / `auraf-remote`） | `@aurafolio/rail` | 低 | ✅ 项目栈面板出内容（工作区/会话/时间） |
| 左栏入口 | `sidebar.panellist`（list；**不替换 `sidebar`**） | `@aurafolio/rail` | 中 | ✅ 项目栈 / 手机远程 两个入口 |
| 设置页 | `settings.section`（list，none） | `@aurafolio/settings` | 低 | ✅ 设置里出现 AuraFolio 页（build 299） |
| 会话头左侧 | `conversation.header.leading`（**single**，0.3 契约） | `@aurafolio/rail` | 中（单座；与其它占位者冲突会抛错，当前官方无占位） | ✅ 会话头 chip 正常；长期自有座位或与官方协调策略待定 |
| 会话头动作 | `conversation.session.header.actions`（list；`auraf-prev` order -6、`auraf-chip` order -4） | `@aurafolio/rail` | 中（窄行会被 `.titleCluster` 裁剪） | ✅ 窄屏已改 |
| Chat 节点 | `conversation.chat.node`（keyed `turn-process`，`priority:-1`；读 `usePresentation`） | `@aurafolio/cardea` | 高（占位即替换） | ✅ 0.3.0-rc.1：四模式折叠语义接入；完全展开无隐藏规则、官方过程行与程序调用可见；台账用 `turnProcess.open`；`cardeaFold` 关闭不丢头。程序子调用纯逻辑通过，真实 `run_code` 浏览器回归待补；空闲 rAF 151→0（见 `evidence/2026-12-15-cardea-v2.md`） |

## 标准 prop 依赖（不是槽位，但同样会变）

0.3.0-rc.1 的框架级标准 props 比 0.2.2 多：`useTheme`（0.2.3-alpha.2 起）、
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
  **不再回退到 profile 里的副本**，启动时报 `9 entries did not activate ... Cannot find
  package '@aurafolio/theme'`。
- 因此 `@aurafolio/bundle` 的子包声明必须放在 `peerDependencies`（+ 本地 `devDependencies`
  用 `link:`），让行从 profile 解析。正确配方（一条命令）：
  `dsh plugin --profile aurafolio add <core> <rail> <tools> <theme> <settings> <cardea> <loop> <memory> <review> <bundle>`
- bundle 的 `link:` 依赖**不会**被自动装进 profile 根 → 必须显式 add 每个子包；
  子包不声明 `dsh.bundle` 时 CLI 会提示按普通依赖安装，不会被当作 profile 层。

## dsh 基线

- 锁定 `dsh 0.3.0-rc.1`（2026-12-14 升级）；Node 要求 `^24.22.3 || >=26.13.1`。
- 会话落盘格式未变（`session.v4.jsonl.zstd`）。
- 启动器版本门禁：`launcher/known-good.json` 记录基线；不匹配只告警，不阻断。

## 升级流程（每次升级照做）

1. `npm view @deepseek-ai/dsh versions` 取新版本；确认与 `known-good.json` 不同。
2. 读新版本安装目录 `docs/upgrade-guide/README.md` 的索引，取 v<当前版本> 到目标之间的
   所有 `v<T>` 段（每段描述「从 T 到下一个版本」），只读命中上表的条目。
3. 只改命中包；每个命中 = 预期 1 个包内文件 + 本表 1 行更新。
4. 跑 `docs/acceptance.md` 全表（至少 D1/D3/D4）。
5. 记录：命中条目数、改动文件数、是否出现「改到 ≥3 个包」的情况（出现即包边界有问题）。
6. 更新 `known-good.json` 与本文档的基线行。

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
