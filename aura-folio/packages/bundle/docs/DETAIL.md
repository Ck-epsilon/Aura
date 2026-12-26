# AuraFolio 汇总包

`@aurafolio/bundle` 是 AuraFolio 增强的清单与接入边界，不是主题、设置或工具卡的实现，不启动第二个 Host，也不自带安装器。当前 bundle 是 `0.1.4`，Folio Desktop 是独立的 `0.3.5` 版本序列。本页说明 0.3.5 的随包源码与安装资源，不是某台机器已安装副本的验收记录；签名的 0.3.5 包含 bundle 加九个增强（含 `terminologize`）。

## 本包实际交付什么

- `package.json` 声明 `private: true`、`type: "module"`，要求 DSH `>=0.3.0-rc.1 <0.4.0`。这是兼容声明，不代表每个预发布或补丁版本均已实测；下面三份预设副本只按 DSH `0.3.0-rc.4` 核对，升级时须重新对照官方声明。
- `dsh.bundle.patch` 是有序数组：先 `./cordis.patch.yml` 汇总 AuraFolio 行及官方 cookie 配置，再依次覆盖 `./presets/standard.patch.yml`、`./presets/ptc.patch.yml`、`./presets/cordis.patch.yml`。
- 发布清单含入口 `index.js`、根补丁、`presets/*.patch.yml`、locale、本详情所在的 `docs` 与图标。`index.js` 的 `apply()` 为空；包本身不注册工具、槽位、命令、服务、路由或存储。
- 当前 bundle 声明九个实现包：`theme`、`core`、`cardea`、`rail`、`tools`、`settings`、`loop`、`handoff`、`terminologize`。没有记忆实现包。

## 补丁声明

`cordis.patch.yml` 的 `insert` 行顺序如下；`peerDependencies` 列同样九项，`devDependencies` 是开发链接，不能把开发链接当作发布布局。

| id | 包 | 职责 |
|---|---|---|
| `aurafolio-theme` | `@aurafolio/theme` | 唯一主题北窗（North Light）：暖瓷纸、冷蓝四格窗、暖金日晕、统一衬线标题与长读，覆盖设置弹层及主页面子页；浅／深色只跟官方外观切换，第四轮加深夜色。不再有 AuraFolio 主题选择、`data-study` 或旧主题服务。 |
| `aurafolio-core` | `@aurafolio/core` | 版本、相对时间、路径缩短与客户端显示偏好等共享服务。 |
| `aurafolio-cardea` | `@aurafolio/cardea` | 会话过程台账，聚合工具、推理、上下文与失败。 |
| `aurafolio-rail` | `@aurafolio/rail` | 项目栈主面板、会话头部入口、手机远程与官方侧栏入口。 |
| `aurafolio-tools` | `@aurafolio/tools` | read、bash、pwsh、edit、write、apply_patch 的纸卡展示；不执行工具。 |
| `aurafolio-settings` | `@aurafolio/settings` | 官方设置中的 AuraFolio 分区、外观偏好、诊断及交接入口。 |
| `aurafolio-loop` | `@aurafolio/loop` | Host 侧会话循环提示词投递。 |
| `aurafolio-handoff` | `@aurafolio/handoff` | 「交接」面板：在每个合格的本机普通顶层轮次自然收尾时自动整理并写入当前工作区根目录的 `HANDOFF.md`，可审阅、编辑、保存；`AGENTS.md` 仍仅显式保存。不建独立账本、索引、嵌入或记忆工具；自动整理会使用会话模型路由发起额外请求。当前源码分支新增，未包含在已签名 0.3.5 包内。 |
| `aurafolio-terminologize` | `@aurafolio/terminologize` | 输入区工具栏的「术语化」按钮：点开独立弹窗，查看本包内置的 `reframe → sharpen`（补全需求 → 细化任务）两步状态，手动检查、修改结果，再显式发送。不拦截原生发送，没有开关、二次确认或超时，不依赖 pstack 技能。 |

根补丁还配置两类官方已有行：

- `authentication-token.config.cookieMaxAgeDays: 365`：延长官方 token 会话 cookie 有效期；校验、吊销仍归官方。
- 三个 `presets/*.patch.yml` 不是新增的重复预设：它们按官方 `preset-standard`、`preset-ptc`、`preset-cordis` 的 id 覆盖完整预设行，逐项保留官方 `0.3.0-rc.4` 的配置，只给嵌套的官方 `agent-instructions` 添加 `instructionFileCandidates: [HANDOFF.md, AGENTS.md, CLAUDE.md]`（保留 `maxBytes: 65536`）。这样才能改变实际生效的嵌套加载器；bundle 不创建顶层 `agent-instructions` 行，也不改官方原本没有该加载器的 `chat`、`minimal`。`node scripts/test-handoff-presets.cjs` 在 `DSH_INSTALL_DIR` 指向 rc.4 时逐行校验三份副本除该候选块外与官方一致。普通升级不会自动同步这些静态副本，须先刷新并重验。
- 候选由官方 DSH 在首个符合条件的步骤读取并放入持久会话上下文，属于工作区指导；Folio 不把交接文件当作高于系统指令或用户要求的权限。官方也会读取用户全局、父目录链和嵌套同名候选。本源码分支的 `handoff` 插件在合格轮次自然收尾时通过模型路由生成摘要，有效自动区块原位更新，手改正文保留并在文末追加新区块，保持区块外手写文字（混合或裸 CR 换行按共享保存器统一为 LF）；失败保留旧稿。完整边界见 [交接说明](../../handoff/docs/DETAIL.md)。

`handoff` API 对每份文档设置独立的 1 MiB 字节上限，以保留换行和原始字节哈希作版本比较；保存时检测冲突，不自动覆盖外部更新。自动更新也先读 revision、生成后再校验，并在保存时以同一队列与原子替换落盘；自动区块正文上限 24 KiB，写入后的整个 `HANDOFF.md` 上限 60 KiB。`AGENTS.md` 的官方加载预算与 Folio 编辑上限是两个不同限制。

## 与 Folio Desktop 的装载关系

`folio-desktop/src-tauri/tauri.conf.json` 的 `bundle.resources` 把十个 `@aurafolio/*` 源码目录装入 `packages/`：bundle 与上述九个实现包。桌面准备流程把这组本地包链接到所选官方 profile 的依赖；`prepare-release.mjs` 的显式清单也必须同步。是否真正加载仍由官方 DSH 决定。

当前桌面版在无已有 Host 时准备同一官方 `web` profile 并启动自己的 Host；发现已有官方 Host 时只显示只读提示，不向它热加载本次源码。修改源码不更新正在运行的 Host 或已安装副本；安装版升级由用户确认，隔离验证可使用独立的 DSH home。

## 迁移与边界

- 旧 `@aurafolio/memory` 源码、测试、配置、客户端入口及描述已从当前产品移除。记忆工具、采集器、账本／索引、召回和页边注不再加载；旧 `.aurafolio/memory` 数据不读取、不自动删除。
- 交接面板只读写工作区根的 `HANDOFF.md` 和 `AGENTS.md`。用户保存是带 revision 的替换；`HANDOFF.md` 还会在自然轮次收尾自动更新，`AGENTS.md` 不会。写入不是跨进程事务锁，极端外部并发可能竞争最后一次 rename；自动更新若读到新 revision 就放弃候选，不覆盖用户保存。界面草稿只在当前页面内存中，不会自动写盘或跨重启同步到其他窗口。自动整理只把结果写入 `HANDOFF.md` 的自动区块，运行状态只留在进程内存。
- 补丁只声明加载行和配置，不是热更新或卸载引擎。修改后是否体现在安装版，以重新构建、安装与隔离运行验收为准；历史发布附件不是当前源码的验证。
