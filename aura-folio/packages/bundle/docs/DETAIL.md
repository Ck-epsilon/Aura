# AuraFolio 汇总包

`@aurafolio/bundle` 是 AuraFolio 增强的清单与接入边界，不是主题、设置或工具卡的实现，不启动第二个 Host，也不自带安装器。当前 bundle 的版本是 `0.1.4`；Folio Desktop 是另一个版本序列（本基线为 `0.3.1`）。本页依据当前工作区源码，不是对某个已安装副本或运行中 Host 的实测记录。

## 本包实际交付什么

- `package.json` 声明 `private: true`、`type: "module"`，`dsh.bundle.patch` 指向 `./cordis.patch.yml`，并要求 DSH `>=0.3.0-rc.1 <0.4.0`。这是兼容声明，不是对所有预发布／补丁版本行为的保证。
- 发布清单只含入口 `index.js`、补丁、中文／英文 locale、本详情所在的 `docs` 与 `icon.svg`；导出入口、locale 与图标。locale 只提供标题、简介与详情路径，不注册界面。
- `index.js` 的 `apply()` 是空的，没有工具、槽位、命令、服务、路由或存储。装上并选中它，不等于已经启动或验收了八个增强；加载仍由官方 DSH 与桌面启动流程负责。

## 补丁声明哪些行

`cordis.patch.yml` 的 `insert` 列出八个增强，顺序与包名如下。每行用独立 id 指定 `@aurafolio/*` 包名；`package.json` 的 `peerDependencies` 恰好同样列八项，`devDependencies` 则另给开发时的 `link:../…` 路径。两者用途不同，不能把开发时链接当成发布包布局，也不能把 peer 声明说成 npm 会自动替 profile 根安装全部实现包。

| id | 声明加载的包 | 职责摘要 |
|---|---|---|
| `aurafolio-theme` | `@aurafolio/theme` | 纯视觉主题与共享材质、形状令牌；当前为朱砂动势／石序两套方向，并各有浅、深色取值。 |
| `aurafolio-core` | `@aurafolio/core` | 共享 `aurafolio` 客户端服务，含版本、相对时间、路径缩短与偏好存储等，并承接输入增强。 |
| `aurafolio-cardea` | `@aurafolio/cardea` | 接在 `conversation.chat.node` 的过程展示位，把中间步骤聚合成可展开的过程台账；不接管聊天正文或模型循环。 |
| `aurafolio-rail` | `@aurafolio/rail` | 独立项目栈主面板、会话头部状态入口、手机远程面板与官方侧栏入口；增量注册并保留官方 `sidebar`。它是现有的客户端实现，不再是早期 M0 的一行回执占位。 |
| `aurafolio-tools` | `@aurafolio/tools` | 在 `tool.call.toolview` 注册 `read`、`bash`、`pwsh`、`edit`、`write`、`apply_patch` 六 key 的纸卡展示；不执行工具，不保证注册失败后的官方视图。 |
| `aurafolio-settings` | `@aurafolio/settings` | 官方设置中的 AuraFolio 分区：外观、动效、纸叠、诊断及相关入口。 |
| `aurafolio-loop` | `@aurafolio/loop` | Host 侧会话循环：注册 `/loop` 与 `loop_delay`，在轮次间经 `Agent.followup` 投递；任务与等待规则归 loop 自身，不在 bundle 里。 |
| `aurafolio-memory` | `@aurafolio/memory` | 工作区记忆的追加日志、可重建索引、`memory_search`／`memory_fetch`／`memory_status` 与页边注入口。数据不属于 bundle。 |

表只说明归属。各卡或服务的参数、样式、失败处理与数据边界，以对应实现的当前源码为准；汇总包不重新实现或兜底这些行为。

### 同一补丁还有一项配置

八个 `insert` 行之后，补丁还针对已有的 `authentication-token` 行设置 `config.cookieMaxAgeDays: 365`，不是第九个增强包。相邻注释说明其目的是延长手机／扫码登录所用官方 token 会话的 cookie 期限。这里能核实的是补丁写入了这个值，而不是任意 DSH 版本都会接受它，或某个设备、浏览器实际发出了怎样的 cookie；会话校验和设备管理仍归官方。不能把这份补丁描述成「只插入八行、没有别的作用」。

## 与 Folio Desktop 的装载关系

当前桌面版的 `src-tauri/tauri.conf.json` 资源表明确列出九个目录：本 bundle、八个增强包，以及独立的 `known-good.json` 和远程 helper 资源。`src-tauri/src/dsh_setup.rs` 的兼容检查优先读取随包的 bundle `package.json` 的 `engines.dsh`，缺失时才回退到编译进程序的同份清单。当前桌面设计则说明：无已有 Host 时由 bootstrap 解析九个包、调用官方 `dsh plugin` 路径准备共用 `web` profile，并核对随包依赖链接；已有官方 Host 时不走启动新实例的分支。官方 Host 负责真正的插件加载、聊天、工具、权限和会话。

因此，「安装 Folio Desktop」「在 profile 里选中 bundle」「八个实现包能从该 profile 解析」是三件事。bundle 只有声明并不足以让裸 profile 自动得到子包；当前桌面版把实现包一起随包携带并在 bootstrap 中处理链接。不要把旧的 `devDependencies` 路径当成已部署位置，也不要把九个源码目录的存在当成安装、签名或真实加载已经成功的证据。手工在别的 DSH／profile 中安装、切换或卸载时，应交由相应的官方 CLI 与当前桌面流程；本页不提供未经本轮运行验证的命令或回滚承诺。

## 修改、卸载与未验证边界

- **源码不等于安装副本。** 改了这里的文档或任何增强包源码，不会改写已打包的桌面资源，更不会自动替换官方 Host 已加载的模块。需要重新构建并按项目流程安装后才可能体现在安装版；这会改变运行产物，应在允许构建的后续阶段做。
- **补丁不是热更新引擎。** 它只声明行与配置；重组 profile 后哪些模块需要重启、旧行是否自动清理、卸载 bundle 后界面是否立刻恢复，都取决于官方 Host／桌面版本及实际安装状态。旧稿对这些给出了无条件的「一定」「实测」，当前静态证据不能支持，故删除；本轮没有重装、开关插件或验证运行时回退。
- **没有旧记忆包的搬迁承诺。** 当前仓库没有 `packages/context` 目录，补丁和 peer 清单也不引用它。仓库另有实验性的 `packages/folio`，同样既非这里的 peer，也不在当前桌面资源表内；不要把它当作第九个增强。历史位置是否存在旧实现、是否会被加载，不由本 bundle 清理。
- **不要为验证本包再起一个 Host。** 多实例、共享 `DSH_HOME` 的争用与手机远程状态由 Folio Desktop 和官方 Host 管理；本轮只读检查不启动、不重启、不停止任何运行实例。

本轮只重写这一份说明，不修改实现、locale、清单、补丁、签名或安装资源。能否在真实安装版与不同 WebView 里正确显示、八包是否全部协同工作，以及认证配置和卸载后的最终状态，都仍需允许实际运行后的单独验收。
