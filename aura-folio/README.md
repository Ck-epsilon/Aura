# AuraFolio · Folio Desktop 0.3.6

> Windows 上官方 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) Web 的桌面入口与官方插件增强。<br>
> Tauri 2 + React + Rust launcher; the official Host remains authoritative.

**当前产品是 [`folio-desktop/`](folio-desktop/README.md)。** 它启动同一个官方 DSH Web Host，由官方 Host 负责对话、工具、权限、会话、模型与插件加载；Folio 负责无边框原生窗、启动监管、托盘、手机通路和手动签名更新。0.2.0 的独立任务/依据旅程与 SQLite 账本只保留为[历史版本](folio-desktop/RELEASE-0.2.0.md)，0.3.x 不读取、迁移或删除旧资料。

- **当前设计：** [DESIGN.md](folio-desktop/DESIGN.md)（进程/信任边界、无边框窗与窄权限、loopback 桥、手机远程、更新交接）。
- **发布说明：** [RELEASE-0.3.6.md](folio-desktop/RELEASE-0.3.6.md)（[0.3.5 发布说明](folio-desktop/RELEASE-0.3.5.md) 与 [0.3.3 发布说明](folio-desktop/RELEASE-0.3.3.md) 保留为历史）。
- **历史验收：** [Folio 0.3.0 验收记录](docs/evidence/2026-12-20-folio-desktop-0.3.0.md)；0.3.1 的构建、签名、安装、实启与回滚证据记录在工作区本地。
- **下载与隐私：** [DOWNLOAD.md](docs/DOWNLOAD.md) · [PRIVACY.md](docs/PRIVACY.md) · [CODE_SIGNING_POLICY.md](docs/CODE_SIGNING_POLICY.md)。

> **已发布 0.3.5 的发布范围：** Folio Desktop 0.3.5 的签名安装资源包含 `@aurafolio/bundle` 加九个增强，见 [RELEASE-0.3.5.md](folio-desktop/RELEASE-0.3.5.md)。0.3.3 及更早版本的发布说明与验证记录保留为历史；源码发布包不等于每一台机器已安装并验收该版本。

> **当前源码的 Loop 移除：** `@aurafolio/loop`、Folio `/loop`、`loop_delay`、`loop-read`、`/__aura/loop` 和 rail 的循环展示均已移除；旧 profile 中残留的受管链接由启动迁移清理。已签名的 0.3.5 安装包仍保留当时随包的 Loop，属于历史发布物，不代表当前源码仍提供该能力。

## 保留的官方增强

当前 `folio-desktop` 的随包清单包含十个 `@aurafolio/*` 包，由官方 Host 通过 `@aurafolio/bundle` 加载；在原有九个包之外新增了 `@aurafolio/dafeiyu`（大肥鱼聊天桌宠）：聊天、名字、独立记忆、清空确认、可调整大小（默认缩小 20%）、降频待机动作、应用内通话、午夜睡眠与唤醒、可持久化显示开关与关闭确认、10 秒气泡、主动每日问候，可选的 DSH 官方语音输入和默认关闭的回复朗读，以及会新建真实 DSH 会话的受限代办 MVP（默认只读，可单次确认后改默认工作区文件）。核心性格提示只保留在内部，不再在设置中展示或编辑。使用说明、存储、计费、权限边界和素材许可见 [docs/DAFEIYU.md](docs/DAFEIYU.md)。版本号 0.1.x 是这些包自己的版本，桌面壳已是 0.3.6，二者不混写。它进入 0.3.6 的发布范围，但**不在已签名 0.3.5 的安装资源内**。

| 包 | 作用 |
|---|---|
| `bundle` | 单一安装入口与插件清单；九个增强由 bundle 声明、由应用逐项随包携带 |
| `rail` | 独立项目栈主面板、会话头部状态入口、手机远程面板与官方侧栏入口 |
| `cardea` | 按类聚合的过程台账、工具/推理/上下文与失败统计 |
| `tools` | read / bash / pwsh / edit / write / apply_patch 的工具卡展示 |
| `dafeiyu` | 大肥鱼聊天桌宠：聊天、名字、独立记忆、清空确认、应用内通话、睡眠与唤醒、显示开关与关闭确认、点击穿透、官方语音输入和默认关闭的回复朗读、可调大小与受限 DSH 代办；见 [DAFEIYU.md](docs/DAFEIYU.md) |
| `theme` | 唯一主题「构成主义 / Constructivist」：工业黑、骨白、朱砂红主命令、铜色微标签、直角板、压缩展示字与 39rem 正文书页，覆盖设置弹层和主页面／递归子页面；只随官方浅色／深色切换。不再提供 AuraFolio 皮肤选择或旧主题服务，见[构成主义主题记录](docs/evidence/2026-12-26-constructivist-theme.md) |
| `settings` | 官方设置里的 AuraFolio 分节：唯一静态构成主义身份卡、轻动效、纸叠厚度、声音与提示及诊断 |
| `core` | 输入框行为与共享小工具 |
| `handoff` | 交接与规则：当前源码分支在每个合格的本机普通顶层轮次自然收尾时自动整理并写入当前工作区根的 `HANDOFF.md`，可审阅、编辑、保存；会额外调用当前模型路由，把 `role/source` 为 user/user 或 assistant/model 的文字（user 来源可能含官方插件生成的续跑／附注）及已有交接交给当前模型提供方。`AGENTS.md` 仍仅显式保存。官方指令加载器读取；不建独立账本、索引或记忆工具。已签名 0.3.5 不含该自动整理改动 |
| `terminologize` | 输入区工具栏的「术语化」按钮：对带零张或多张图片的文字草稿打开独立弹窗，查看本包内置的 `reframe → sharpen` 两步状态；两阶段都参考当前会话中与本次输入相关的历史消息（含最新上下文压缩摘要、可用历史图片；最多 6 轮对话 / 摘要 4000 码点 / 全文 12000 Unicode 码点 / 4 张历史图片）和当前图片，发送时原图片仍随稿保留。手动检查、修改结果，再显式发送到当前会话。`设置 → 术语化`（也是本插件的配置页）可单独选择术语化模型与推理强度；未配置时跟随共享默认模型。不支持普通文件附件、引用或仅图片无文字；不拦截原生发送，没有开关、二次确认或 3 秒超时 |

术语化的预注册真实模型对照与结论边界见[评测记录](docs/evidence/2026-12-24-folio-terminologize-real-eval.md)，图片输入修复及隔离 UI/协议验证见[2026-12-27 证据](docs/evidence/2026-12-27-folio-terminologize-images.md)，旧弹窗的隔离 UI 复核见[2026-12-25 证据](docs/evidence/2026-12-25-folio-terminologize-dialog-ui.md)；旧开关流程的 2026-12-24 UI 记录仅作历史保留。评测报告的 §2.1 说明评分 rubric 与候选提示同源，这是内部规范贴合度结果，**不是独立效度证明**；2026-12-26 的主动补全盲评冻结在图片指令加入之前，本轮未对它重评，其 21 项测试数也只是当时快照。这些记录只描述各自评测时点；用户随后明确认可并授权，live `dsh-pstack` 已于 2026-12-24 20:11 +08:00 卸载，见[live 卸载记录](docs/evidence/2026-12-24-folio-terminologize-live-uninstall.md)。0.3.5 的发布范围包含这套弹窗流程；该记录只覆盖隔离浏览器、协议与发送接线，不代表 0.3.5 的公开包或本机安装版已经验收。

`packages/folio` 是另一个试验性的总体层 mock，不属于上面十个包，也不在 0.3.5 的安装资源内。增强的源码和官方兼容范围仍是真实接口：bundle 的 `engines.dsh = ">=0.3.0-rc.1 <0.4.0"`，推荐基线见 [launcher/known-good.json](launcher/known-good.json)，维护映射见 [docs/compat.md](docs/compat.md)。兼容范围外的官方 DSH 不会被启动器暗装或强升；只有确认是 npm 管理的全局安装且当前版本低于支持范围时，Folio 才可在用户按下按钮后按受保护的备份、安装、重探与回滚流程升级到满足范围的官方 `latest`。完整契约与边界见 [0.3.5 发布说明](folio-desktop/RELEASE-0.3.5.md)。

**本版包含的提示音：** 没有音频文件，两枚木槌式三音由浏览器实时合成，共用根音、八度和三音轮廓。待决策用 D4–G♯4–D5 的三全音与短余韵，已完成用 D4–A4–D5 的纯五度、八度收束；「已完成」实际是运行稳定回落的回合收束提醒，不是成功回执。设置页「AuraFolio → 声音与提示」提供总开关、音量和两枚试听；默认开启、60%，首次页面点击或按键解锁后才会自动出声。触发规则、频率与分音设计、验证证据和未验范围见 [docs/SOUND.md](docs/SOUND.md)；源码与浏览器验证不等于安装版上的真实听感验收。

## 目录与历史

| 路径 | 现在是什么 |
|---|---|
| `folio-desktop/` | **当前桌面应用**：React 本地启动/恢复面、Rust 启动器与 Tauri 配置、0.3.6 文档 |
| `packages/` | 官方 DSH 插件与 bundle 源码；当前清单中的十个包由 `folio-desktop` 随包安装 |
| `docs/` | 当前入口文档、兼容映射、证据；`FOLIO-*` 等历史设计稿不自动成为实现承诺 |
| `docs/evidence/` | 各日期验收原件与仍可复查的截图 |
| `launcher/`（Electron）、`launcher-tauri/`（旧实验 Tauri）、`preview/` | 历史外壳/预览；不是 0.3.5 的入口、更新通道或数据所有者 |

旧 shell 的说明、0.1.x/0.2.0 发布说明、旧备份、旧安装包名（如 AuraFolio-Tauri）仍可在原位置查到，只能用于理解历史。不要把它们混同于当前 `Folio` 的 `folio-desktop-feed` 签名更新通道，也不要把旧静态资源目录当成当前已安装插件列表。

## 当前运行约束

- Windows x64；Node 24 用于构建；官方 DSH 与模型凭据由用户另行安装/配置，Folio 不随包分发。
- 默认共用官方 `~/.dsh` 与 `web` profile；显式 `DSH_HOME` 受尊重。正常启动若发现已有官方 Host 只显示只读提示，不杀掉或接管。
- 无边框窗的本地和官方来源各有窄窗口权限；官方页面只能对回环来源使用六个已声明窗口操作。手机远程、签名更新和插件桥均有真实安全边界，见当前设计和验收记录。
- **0.3.5** 的 Windows x64 安装包由仓库 CI 在精确标签上构建、用项目生产 Tauri minisign 密钥签名并独立验签，经哈希、版本绑定与不可变上传核验后发布到公开 `folio-desktop-feed`；已有 0.3.3 的“检查更新”可以发现它。CI 产物与公开收据是发布证据，实际下载、安装确认与 UAC 由用户在本机触发。该签名不是 Windows Authenticode；安装开始后的失败不回滚。详见 [0.3.5 发布说明](folio-desktop/RELEASE-0.3.5.md) 与 [下载说明](docs/DOWNLOAD.md)。
- **0.3.1** 保留为历史：其安装器只在本地使用生产密钥签署并验证覆盖安装、受控实启与回退演练，没有上传公开更新源；当时那次冒烟隔离了官方 Host、profile、会话、记忆与 WebView 数据，但未完全隔离 Folio appdata（追加真实日志并短暂改写 `unread.json` 后从原字节恢复）。它不是 0.3.5 的测试或发布证据。

## 许可

[MITNC-1.0](LICENSE)（MIT + NO CLAUDE，源代码可用，非 OSI 开源）。向许可证定义的排除方以外的所有人提供 MIT 式许可。非官方项目，与 DeepSeek 官方无隶属关系；DSH 按自身条款分发，本仓库不包含其模型或完整运行时。
