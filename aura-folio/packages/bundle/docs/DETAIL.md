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
| `deep-research` | 深度检索 | 从原始源码、官方文档与网页多源查证，执行受控安全探针，按契约返回直接结论、证据台账、反证/矛盾、已执行检查和未知项。允许只读文件/搜索/网页/技能工具及当前平台 shell 与 jobs，用于临时目录中的检查；不授予文件写工具。 |
| `deep-planning` | 深度规划 | 核实仓库、接口、依赖和约束后，产出可执行、可验收、有失败/回滚方案的实施计划；可运行只读探针，不实现计划。工具与深度检索相同，不授予文件写工具。 |
| `deep-execution` | 深度执行 | 按原始需求和授权完成最小实现，运行真实测试、边界/失败探针并复核最终 diff；按交付契约返回要求映射、变更、验证证据、残余风险和独立复查交接，不把自测当独立审查。除只读调查工具外，还允许 `write`、`edit`、`apply_patch` 与 shell/jobs。 |
| `deep-independent-review` | 深度独立审查 | 交付前必用的独立审查门禁：在干净上下文中对照原始要求，按正确、优秀、优雅、人和 agent 使用习惯四层检查实际产物，运行针对性测试与最小复现，返回缺陷、修复复查和残余风险报告。它没有源码写工具，但允许当前平台的 shell 与后台作业用于检查；必须加载随包 `deep-independent-review` 技能，按固定契约输出报告。 |

“只读”与“可执行”在工具注册面分别成立：每个角色先在 preset scope 安装官方 `@deepseek-ai/dsh-tool-registry-native` 的 `allow` 清单，再挂载对应官方工具插件，所以宿主继承的额外工具也在该角色内被过滤。`deep-research`、`deep-planning`、`deep-independent-review` 的 `dsh-tool-fs` 关闭 `write`、`edit`、`applyPatch`，但挂载当前平台的一份 shell 与 jobs，用于只读查询、临时副本检查或隔离测试；`deep-execution` 有文件写改和同样的命令工具。因此这三个角色不是“强制只读执行”：shell 本身在操作系统层仍可能写文件，当前 DSH 只有会话级权限而没有 preset 级只读 shell。它们用提示词、固定输入、临时副本、前后哈希和报告证据约束自己，不把提示词约束冒称为 OS 沙箱；需要强隔离时由调用环境提供。所有角色都没有递归委派入口：不挂 `subagent`、`subagent_fork`、`workflow`、计划模式、目标/时间表、插件管理、向用户提问或 `present` 等编排/界面工具。DSH 给每个 in-process 子智能体固定注入可向其他 agent 发消息的上下文，因此四个角色挂了官方 `dsh-tool-subagent-control`（`interrupt: false`），但 allow 只放行 `send_message` 和 `list_agents`：子智能体可以按注入的协议发消息并发现收件人，不能中断其他 agent，`wait_agent` 也不出现在模型工具表中。`send_message` 会唤醒或影响同一子智能体树里的其他 agent，不是零副作用；`list_agents` 只读树状态。

`web_search` / `web_fetch` 是否出现在某个 Agent 的实际工具表由 `dsh-tool-web` 的模型路由就绪检查决定，`read_image` 随宿主附件服务条件注册；不在 `allow` 清单里的宿主工具不可能由该角色调用，但清单里的条件工具也可能在服务未就绪时不出现。`node scripts/test-deep-roles.cjs` 检查默认加载顺序、四个角色 id、职责说明、工具插件配置、精确 native allow 清单、随包角色技能及报告校验器；运行时实际可见工具和冷启动调用另按 DSH 加载结果核验。

四个角色分别必须加载自己的随包技能 `deep-research`、`deep-planning`、`deep-execution`、`deep-independent-review`，各有执行手册和固定报告模板。前三个输出契约分别为 `aura-deep-research-v1`、`aura-deep-planning-v1`、`aura-deep-execution-v1`，要求结论先行、已核实事实与推断分开、真实检查写进已执行表、未知/残余风险不能省略；可用 `node packages/bundle/scripts/validate-deep-role-report.cjs <report.md>` 做结构检查。三者共用按风险分档的收束预算：调查/规划类约 5/10/15 分钟、≤15/30/45 条命令；常规用 `high`，安全、数据或核心架构高风险才用 `max`。`deep-execution` 的预算另含实现与回归，完成原始验收优先，但达到上限仍未完成时只能如实返回 `PARTIAL`/`BLOCKED`，不得把未验证项写成通过。

审查角色必须加载随包 `skills/deep-independent-review/SKILL.md`，其中按顺序定义正确、优秀、优雅、人和 agent 使用习惯四层的通过门槛与证据要求，另附执行手册和固定报告模板。调用方在每次代码或可运行产物交付前，应以非 fork 的干净子智能体运行 `deep-independent-review`，只给原始需求、明确约束和固定目标，不传实现者结论；保存报告后运行 `skills/deep-independent-review/scripts/validate-report.cjs` 检查契约，再对发现修复并让审查者复查原最小复现与受影响回归。发现 S1/S2 未解决、原始需求未验证或关键路径无法验证时必须 `BLOCK`；低/中风险或未验证项只能作为明确的残余风险，不能写成无问题。

同一目录还随包 `skills/delivery-review-gate/SKILL.md`，把上述执行方式固化为父代理每次代码或可运行产物交付前的门禁步骤：冻结不可变快照、逐字带入原始需求、启动干净审查、先校验报告契约、修复后另做复查。本机已把同名入口安装到用户级技能目录，后续会话可按技能目录直接发现并加载。

## 与 Folio Desktop 的装载关系

`folio-desktop/src-tauri/tauri.conf.json` 的 `bundle.resources` 把九个 `@aurafolio/*` 源码目录装入 `packages/`：bundle 与上述八个实现包。桌面准备流程把这组本地包链接到所选官方 profile 的依赖；`prepare-release.mjs` 的显式清单也必须同步。是否真正加载仍由官方 DSH 决定。

当前桌面版在无已有 Host 时准备同一官方 `web` profile 并启动自己的 Host；发现已有官方 Host 时只显示只读提示，不向它热加载本次源码。修改源码不更新正在运行的 Host 或已安装副本；安装版升级由用户确认，隔离验证可使用独立的 DSH home。

## 迁移与边界

- 旧 `@aurafolio/memory` 源码、测试、配置、客户端入口及描述已从当前产品移除。记忆工具、采集器、账本／索引、召回和页边注不再加载；旧 `.aurafolio/memory` 数据不读取、不自动删除。
- 旧 `@aurafolio/loop` 已从当前源码移除：bundle 不再声明它，桌面端不再暴露 `/loop`、`loop_delay`、`loop-read` 或 `/__aura/loop`，rail 不再展示循环任务。旧 profile 里残留的受管包链接由启动迁移清理。
- 交接面板只读写工作区根的 `HANDOFF.md` 和 `AGENTS.md`。用户保存是带 revision 的替换；`HANDOFF.md` 还会在自然轮次收尾自动更新，`AGENTS.md` 不会。写入不是跨进程事务锁，极端外部并发可能竞争最后一次 rename；自动更新若读到新 revision 就放弃候选，不覆盖用户保存。界面草稿只在当前页面内存中，不会自动写盘或跨重启同步到其他窗口。自动整理只把结果写入 `HANDOFF.md` 的自动区块，运行状态只留在进程内存。
- 补丁只声明加载行和配置，不是热更新或卸载引擎。修改后是否体现在安装版，以重新构建、安装与隔离运行验收为准；历史发布附件不是当前源码的验证。

