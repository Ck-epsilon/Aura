# AuraFolio 汇总包

`@aurafolio/bundle` 是 AuraFolio 增强的清单与接入边界，不是主题、设置或工具卡的实现，不启动第二个 Host，也不自带安装器。当前 bundle 是 `0.1.4`，Folio Desktop 是独立的 `0.3.5` 版本序列。本页说明当前源码的随包内容，不是某台机器已安装副本的验收记录；历史签名的 0.3.5 包含 bundle 加九个增强（含 `terminologize` 与当时发布的 `loop`）。当前源码已移除 Loop，清单为 bundle 加八个增强。

## 本包实际交付什么

- `package.json` 声明 `private: true`、`type: "module"`，要求 DSH `>=0.4.0-rc.1 <0.4.0`。这是兼容声明，不代表每个预发布或补丁版本均已实测；下面三份官方预设副本和四个新角色预设已按 DSH `0.4.0-rc.1` 的官方预设核对（`scripts/test-handoff-presets.cjs`），升级时须重新对照官方声明。
- `dsh.bundle.patch` 是有序数组：先 `./cordis.patch.yml` 汇总 AuraFolio 行及官方 cookie 配置，再依次覆盖 `./presets/standard.patch.yml`、`./presets/ptc.patch.yml`、`./presets/cordis.patch.yml`，最后用 `./presets/deep-roles.patch.yml` 插入四个角色预设。
- 发布清单含入口 `index.js`、根补丁、`presets/*.patch.yml`、locale、本详情所在的 `docs` 与图标。`index.js` 的 `apply()` 为空；包本身不注册工具、槽位、命令、服务、路由或存储。
- 当前 bundle 声明八个实现包：`theme`、`core`、`cardea`、`rail`、`tools`、`settings`、`handoff`、`terminologize`。没有记忆实现包。

## 补丁声明

`cordis.patch.yml` 的 `insert` 行顺序如下；`peerDependencies` 列同样八项，`devDependencies` 是开发链接，不能把开发链接当作发布布局。

| id | 包 | 职责 |
|---|---|---|
| `aurafolio-theme` | `@aurafolio/theme` | 唯一主题构成主义（Constructivist）：工业黑、骨白、朱砂红主命令、铜色微标签、直角厚板、压缩展示字与长读，覆盖设置弹层及主页面递归子页；浅／深色只跟官方外观切换。不再有 AuraFolio 主题选择、`data-study` 或旧主题服务。 |
| `aurafolio-core` | `@aurafolio/core` | 版本、相对时间、路径缩短与客户端显示偏好等共享服务。 |
| `aurafolio-cardea` | `@aurafolio/cardea` | 会话过程台账，聚合工具、推理、上下文与失败。 |
| `aurafolio-rail` | `@aurafolio/rail` | 项目栈主面板、会话头部入口、手机远程与官方侧栏入口。 |
| `aurafolio-tools` | `@aurafolio/tools` | read、bash、pwsh、edit、write、apply_patch 的纸卡展示；不执行工具。 |
| `aurafolio-settings` | `@aurafolio/settings` | 官方设置中的 AuraFolio 分区、外观偏好、诊断及交接入口。 |
| `aurafolio-handoff` | `@aurafolio/handoff` | 「交接」面板：在每个合格的本机普通顶层轮次自然收尾时自动整理并写入当前工作区根目录的 `HANDOFF.md`，可审阅、编辑、保存；`AGENTS.md` 仍仅显式保存。不建独立账本、索引、嵌入或记忆工具；自动整理会使用会话模型路由发起额外请求。当前源码分支新增，未包含在已签名 0.3.5 包内。 |
| `aurafolio-terminologize` | `@aurafolio/terminologize` | 输入区工具栏的「术语化」按钮：点开独立弹窗，查看本包内置的 `reframe → sharpen`（补全需求 → 细化任务）两步状态，手动检查、修改结果，再显式发送。不拦截原生发送，没有开关、二次确认或超时，不依赖 pstack 技能。 |

根补丁还配置两类官方已有行：

- `authentication-token.config.cookieMaxAgeDays: 365`：延长官方 token 会话 cookie 有效期；校验、吊销仍归官方。
- 三个 `standard.patch.yml`、`ptc.patch.yml`、`cordis.patch.yml` 不是新增的重复预设：它们按官方 `preset-standard`、`preset-ptc`、`preset-cordis` 的 id 覆盖完整预设行，逐项保留官方 `0.4.0-rc.1` 的配置，只给嵌套的官方 `agent-instructions` 添加 `instructionFileCandidates: [HANDOFF.md, AGENTS.md, CLAUDE.md]`（保留 `maxBytes: 65536`），并在这三份 preset 的 `tool-subagent`（spawn）上添加同一份角色选择配置。这样才能改变实际生效的嵌套加载器；bundle 不创建顶层 `agent-instructions` 行，也不改官方原本没有该加载器的 `chat`、`minimal`。`node scripts/test-handoff-presets.cjs` 在 `DSH_INSTALL_DIR` 指向 0.4.0-rc.1 时逐行校验三份副本除该候选块和这段 spawn 角色选择外与官方一致。普通升级不会自动同步这些静态副本，须先刷新并重验。
- 候选由官方 DSH 在首个符合条件的步骤读取并放入持久会话上下文，属于工作区指导；Folio 不把交接文件当作高于系统指令或用户要求的权限。官方也会读取用户全局、父目录链和嵌套同名候选。本源码分支的 `handoff` 插件在合格轮次自然收尾时通过模型路由生成摘要，有效自动区块原位更新，手改正文保留并在文末追加新区块，保持区块外手写文字（混合或裸 CR 换行按共享保存器统一为 LF）；失败保留旧稿。完整边界见 [交接说明](../../handoff/docs/DETAIL.md)。

`handoff` API 对每份文档设置独立的 1 MiB 字节上限，以保留换行和原始字节哈希作版本比较；保存时检测冲突，不自动覆盖外部更新。自动更新也先读 revision、生成后再校验，并在保存时以同一队列与原子替换落盘；自动区块正文上限 24 KiB，写入后的整个 `HANDOFF.md` 上限 60 KiB。`AGENTS.md` 的官方加载预算与 Folio 编辑上限是两个不同限制。

## 四个默认子智能体角色

`presets/deep-roles.patch.yml` 用 `insert` 新增四个 `@deepseek-ai/dsh-agent-preset`，复用 0.4.0-rc.1 已安装的官方 persona、指令、技能、文件和网页工具；Folio 没有另写工具执行器。`preset-standard`、`preset-ptc`、`preset-cordis` 的 spawn `subagent` 工具都列出这四个 id，调用方显式选择角色；省略 `agent_preset` 时保持 DSH 原生继承行为，不强制默认某个新角色，以免改变已有子智能体的权限和工具面。`subagent_fork` 不支持独立 preset，仍继承父 preset。角色 `id` 是模型可见的稳定名称，中文 `name` 和用途 `description` 只用于展示。

| preset id | 名称 | 角色职责与工具选择 |
|---|---|---|
| `deep-research` | 深度检索 | 只读查仓库与网页，返回带文件行号、URL、矛盾证据和未知项的发现。允许 `read`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`、`skill`、`send_message`、`list_agents`。 |
| `deep-planning` | 深度规划 | 只读核实现状，产出目标、改动点、顺序、边界、失败模式、验收和假设完整的可实施方案。工具与深度检索相同；不会替调用方执行计划。 |
| `deep-execution` | 深度执行 | 在工作区检查、修改、运行检查并复核最终 diff。除三个只读角色的工具外，还允许 `write`、`edit`、`apply_patch`、当前平台的 `pwsh`（Windows）或 `bash`（非 Windows），以及 `job_output`、`job_list`、`job_kill`。 |
| `deep-independent-review` | 深度独立审查 | 用独立上下文只读核验原始要求、实现、测试和文档，优先返回带位置与证据的缺陷。工具与深度检索相同，不接收继承的作者上下文，也不能修改或执行。 |

“只读”在文件/命令工具面强制成立：每个角色先在 preset scope 安装官方 `@deepseek-ai/dsh-tool-registry-native` 的 `allow` 清单，再挂载对应官方工具插件，所以宿主继承的额外工具也在该角色内被过滤；三个只读角色的 `dsh-tool-fs` 关闭 `write`、`edit`、`applyPatch` 且不挂 bash/pwsh 或 jobs。执行角色的只读文件配置保持开启，只启用当前平台的一份 shell（`disabled` 由平台表达式选择），因此当前 Windows 的可见命令工具是 `pwsh`。所有角色都没有递归委派入口：不挂 `subagent`、`subagent_fork`、`workflow`、计划模式、目标/时间表、插件管理、向用户提问或 `present` 等编排/界面工具。0.4.0-rc.1 给每个 in-process 子智能体固定注入可向其他 agent 发消息的上下文，因此四个角色挂了官方 `dsh-tool-subagent-control`（`interrupt: false`），但 allow 只放行 `send_message` 和 `list_agents`：子智能体可以按注入的协议发消息并发现收件人，不能中断其他 agent，`wait_agent` 也不出现在模型工具表中。`send_message` 会唤醒或影响同一子智能体树里的其他 agent，因此这里的“只读”仅指没有文件写工具和 shell，不是零副作用；`list_agents` 只读树状态。这是模型工具面的边界，不是 OS 文件沙箱；执行角色的修改权限仍由宿主当前会话的 sandbox/permission 设置决定。

`web_search` / `web_fetch` 是否出现在某个 Agent 的实际工具表由 0.4.0-rc.1 `dsh-tool-web` 的模型路由就绪检查决定，`read_image` 随宿主附件服务条件注册；不在 `allow` 清单里的宿主工具不可能由该角色调用，但清单里的条件工具也可能在服务未就绪时不出现。三个只读角色没有 shell，因此能做源码、文档、测试和证据审查，不能自行跑测试或复现运行时缺陷；0.4.0-rc.1 的权限是会话级的，没有 preset 级只读命令工具，要“只读地跑测试”只能信任提示词或另做进程隔离，不应当作已强制的只读能力。`node scripts/test-deep-roles.cjs` 在 `DSH_INSTALL_DIR` 指向 0.4.0-rc.1 时检查默认加载顺序、四个 id、职责说明、工具插件配置和精确的 native allow 清单；运行时实际可见工具另按 DSH 加载结果核验。

## 与 Folio Desktop 的装载关系

`folio-desktop/src-tauri/tauri.conf.json` 的 `bundle.resources` 把九个 `@aurafolio/*` 源码目录装入 `packages/`：bundle 与上述八个实现包。桌面准备流程把这组本地包链接到所选官方 profile 的依赖；`prepare-release.mjs` 的显式清单也必须同步。是否真正加载仍由官方 DSH 决定。

当前桌面版在无已有 Host 时准备同一官方 `web` profile 并启动自己的 Host；发现已有官方 Host 时只显示只读提示，不向它热加载本次源码。修改源码不更新正在运行的 Host 或已安装副本；安装版升级由用户确认，隔离验证可使用独立的 DSH home。

## 迁移与边界

- 旧 `@aurafolio/memory` 源码、测试、配置、客户端入口及描述已从当前产品移除。记忆工具、采集器、账本／索引、召回和页边注不再加载；旧 `.aurafolio/memory` 数据不读取、不自动删除。
- 旧 `@aurafolio/loop` 已从当前源码移除：bundle 不再声明它，桌面端不再暴露 `/loop`、`loop_delay`、`loop-read` 或 `/__aura/loop`，rail 不再展示循环任务。旧 profile 里残留的受管包链接由启动迁移清理。
- 交接面板只读写工作区根的 `HANDOFF.md` 和 `AGENTS.md`。用户保存是带 revision 的替换；`HANDOFF.md` 还会在自然轮次收尾自动更新，`AGENTS.md` 不会。写入不是跨进程事务锁，极端外部并发可能竞争最后一次 rename；自动更新若读到新 revision 就放弃候选，不覆盖用户保存。界面草稿只在当前页面内存中，不会自动写盘或跨重启同步到其他窗口。自动整理只把结果写入 `HANDOFF.md` 的自动区块，运行状态只留在进程内存。
- 补丁只声明加载行和配置，不是热更新或卸载引擎。修改后是否体现在安装版，以重新构建、安装与隔离运行验收为准；历史发布附件不是当前源码的验证。
