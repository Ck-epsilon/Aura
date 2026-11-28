# 兼容映射（slot / service → 包 → 规则）

维护规则：每次开工前用 `cordis_inspect_query` 取真实契约；dsh 升级时按此表定位
`docs/upgrade-guide/v<旧版本>/` 条目。

| 表面 | 用到的槽位/服务 | 所属包 | 风险 | 状态 |
|---|---|---|---|---|
| 主题令牌 | `theme.overrideTokens`（`Record<string,{light,dark}>`）+ `Theme.listTokens`（14 个 alias） | `@aurafolio/theme` | 低（令牌改名只降级外观） | ✅ 像素验证 |
| 帧级浮层 | `shell.overlay`（list，replaceRisk:none） | `@aurafolio/rail` | 低 | ✅ 验证 |
| 工具卡 | `tool.call.toolview`（keyed；**占用座位需 `priority:-1`**） | `@aurafolio/tools` | 中 | ✅ `read` 已替换 |
| 左栏 | `sidebar`（single，`shadows-shipped-ui`） | `@aurafolio/rail`（未开工） | 高 | 待 M3 |
| 设置页 | `settings.section`（list，none） | `@aurafolio/settings`（未开工） | 低 | 待 M4 |

## 槽位契约要点（实测）

1. **keyed 槽位「占用即替换」是有条件的**：同 key 同名 priority 注册会抛错，必须用更低的
   `priority`（最低者渲染）才覆盖官方视图。
2. **apply 期抛错会带崩整个 Client 启动**（整页空白），不只是空一个槽位。所有
   `ctx.slots.register` 必须 try/catch 兜底。
3. `dsh.client.inject`（package.json）只排加载顺序；client 模块返回的 `inject: [...]`
   才是服务注入。两者不同层。
4. 单包禁用 = 从 profile 依赖与 `bundles` 移除 + 重启；改链接包源码 = 免刷新即时生效。

## 安装与选中语义（实测）

- `dsh plugin add <目录>` = pnpm 链接安装 + （若声明 `dsh.bundle`）写入 `dsh.profile.bundles`。
- bundle 的 `link:` 依赖**不会**被自动装进 profile 根 → 必须显式 add 每个子包；
  子包不声明 `dsh.bundle` 时 CLI 会提示按普通依赖安装，不会被当作 profile 层。
- 正确配方（一条命令）：
  `dsh plugin --profile aurafolio add <core> <rail> <tools> <theme> <bundle>`

## dsh 基线

- 锁定 `dsh 0.2.2-rc.5`；会话落盘格式为 `session.v4.jsonl.zstd`（zstd 帧，非纯文本）。
- 启动器版本门禁：`launcher/known-good.json` 记录基线；不匹配只告警，不阻断。

## 升级流程（每次升级照做）

1. `npm view @deepseek-ai/dsh version` 取新版本；确认与 `known-good.json` 不同。
2. 读安装目录 `docs/upgrade-guide/v<当前版本>/README.md`，筛出命中上表的条目
   （我们只用 6 个表面：`theme.overrideTokens`、`shell.overlay`、`tool.call.toolview`、
   `main`、`sidebar.panellist`、`settings.section`）。
3. 只改命中包；每个命中 = 预期 1 个包内文件 + 本表 1 行更新。
4. 跑 `docs/acceptance.md` 全表（至少 D1/D3/D4）。
5. 记录：命中条目数、改动文件数、是否出现「改到 ≥3 个包」的情况（出现即包边界有问题）。
6. 更新 `known-good.json` 与本文档的基线行。

## 变更半径基准（历史实测）

- v0.2.2-rc.4（最新可用指南）：1 条（web 搜索默认）→ **0 个文件**。
- 历史上真正命中客户端表面的条目（v0.2.1-rc.2 context-menu-services、v0.2.1-rc.4
  reasoning-body-props、v0.2.2-alpha.2 context-menu-target）均为「单 surface、单文件级」。
- 因此 AuraFolio 的升级成本应按「命中的包数」估算：1–2 个包属正常，≥3 个包即视为需要重构包边界。
