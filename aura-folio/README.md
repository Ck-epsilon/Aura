# AuraFolio · Folio Desktop 0.3.3

> Windows 上官方 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) Web 的桌面入口与官方插件增强。<br>
> Tauri 2 + React + Rust launcher; the official Host remains authoritative.

**当前产品是 [`folio-desktop/`](folio-desktop/README.md)。** 它启动同一个官方 DSH Web Host，由官方 Host 负责对话、工具、权限、会话、模型与插件加载；Folio 负责无边框原生窗、启动监管、托盘、手机通路和手动签名更新。0.2.0 的独立任务/依据旅程与 SQLite 账本只保留为[历史版本](folio-desktop/RELEASE-0.2.0.md)，0.3.x 不读取、迁移或删除旧资料。

- **当前设计：** [DESIGN.md](folio-desktop/DESIGN.md)（进程/信任边界、无边框窗与窄权限、loopback 桥、手机远程、更新交接）。
- **发布说明：** [RELEASE-0.3.3.md](folio-desktop/RELEASE-0.3.3.md)（[0.3.1 发布说明](folio-desktop/RELEASE-0.3.1.md) 保留为历史）。
- **历史验收：** [Folio 0.3.0 验收记录](docs/evidence/2026-12-20-folio-desktop-0.3.0.md)；0.3.1 的构建、签名、安装、实启与回滚证据记录在工作区本地。
- **下载与隐私：** [DOWNLOAD.md](docs/DOWNLOAD.md) · [PRIVACY.md](docs/PRIVACY.md) · [CODE_SIGNING_POLICY.md](docs/CODE_SIGNING_POLICY.md)。

> **已发布版与未发布源码的边界：** 已发布、签名的 Folio Desktop 0.3.3 的安装资源是 `@aurafolio/bundle` 加八个增强，见 [RELEASE-0.3.3.md](folio-desktop/RELEASE-0.3.3.md)。本工作树把 `terminologize` 接入了源码和下一版资源清单，但**没有重建、签名、发布或安装**；下面“十个包／九个增强”只描述当前未发布工作树，不是已发布 0.3.3 或本机已安装版的能力声明。

## 保留的官方增强

当前未发布工作树的 `folio-desktop` 安装资源包含十个 `@aurafolio/*` 包，由官方 Host 通过 `@aurafolio/bundle` 加载。版本号 0.1.x 是这些包自己的版本，桌面壳是 0.3.3，两者不混写。

| 包 | 作用 |
|---|---|
| `bundle` | 单一安装入口与插件清单；九个增强由 bundle 声明、由应用逐项随包携带 |
| `rail` | 独立项目栈主面板、会话头部状态入口、手机远程面板与官方侧栏入口 |
| `cardea` | 按类聚合的过程台账、工具/推理/上下文与失败统计 |
| `tools` | read / bash / pwsh / edit / write / apply_patch 的工具卡展示 |
| `theme` | 当前未发布工作树的唯一主题「北窗 / North Light」：暖瓷纸、冷蓝天光、四格窗、统一衬线标题与 39rem 窄书页，并延伸到设置弹层和主页面子页；只随官方浅色／深色切换，第四轮已把深色表面压得更深。不再提供 AuraFolio 皮肤选择或旧主题服务，见[单一主题实现记录](docs/evidence/2026-12-24-northlight-single-theme.md) |
| `settings` | 官方设置里的 AuraFolio 分节：唯一静态北窗身份卡、轻动效、纸叠厚度、声音与提示及诊断 |
| `core` | 输入框行为与共享小工具 |
| `loop` | 会话内循环的 Host 侧提示词投递 |
| `handoff` | 交接与规则：在 Folio 的「交接」面板读取、编辑并显式保存工作区根的 `HANDOFF.md` 与 `AGENTS.md`；由官方指令加载器读取，不采集会话、不建索引、不注册记忆工具 |
| `terminologize` | 输入区工具栏的「术语化」开关：默认关闭；开启后发送先询问，确认才运行本包内置的 `reframe → sharpen`，只把最终稿写回输入框而不自动发送；`Esc` 或 3 秒无操作按原样原方式发送 |

术语化的预注册真实模型对照与结论边界见[评测记录](docs/evidence/2026-12-24-folio-terminologize-real-eval.md)，无 pstack 隔离 UI 复核见[证据](docs/evidence/2026-12-24-folio-terminologize-ui.md)。评测报告的 §2.1 说明评分 rubric 与候选提示同源，这是内部规范贴合度结果，**不是独立效度证明**。两份记录只描述评测时点；用户随后明确认可并授权，live `dsh-pstack` 已于 2026-12-24 20:11 +08:00 卸载，见[live 卸载记录](docs/evidence/2026-12-24-folio-terminologize-live-uninstall.md)。这不代表术语化源码已发布或安装到本机。

`packages/folio` 是另一个试验性的总体层 mock，不属于上面十个包，也不在已发布 0.3.3 的安装资源内。增强的源码和官方兼容范围仍是真实接口：bundle 的 `engines.dsh = ">=0.3.0-rc.1 <0.4.0"`，推荐基线见 [launcher/known-good.json](launcher/known-good.json)，维护映射见 [docs/compat.md](docs/compat.md)。兼容范围外的官方 DSH 不会被启动器暗装或强升。

**当前未发布工作树新增的提示音（未包含在已发布、签名的 0.3.3 安装包中）：** 没有音频文件，两枚木槌式三音由浏览器实时合成，共用根音、八度和三音轮廓。待决策用 D4–G♯4–D5 的三全音与短余韵，已完成用 D4–A4–D5 的纯五度、八度收束；「已完成」实际是运行稳定回落的回合收束提醒，不是成功回执。当前源码的设置页「AuraFolio → 声音与提示」提供总开关、音量和两枚试听；默认开启、60%，首次页面点击或按键解锁后才会自动出声。这部分尚未重建、签名、发布或安装。触发规则、频率与分音设计、验证证据和未验范围见 [docs/SOUND.md](docs/SOUND.md)。

## 目录与历史

| 路径 | 现在是什么 |
|---|---|
| `folio-desktop/` | **当前桌面应用**：React 本地启动/恢复面、Rust 启动器与 Tauri 配置、0.3.3 文档 |
| `packages/` | 官方 DSH 插件与 bundle 源码；当前未发布工作树清单中的十个包由 `folio-desktop` 随包安装 |
| `docs/` | 当前入口文档、兼容映射、证据；`FOLIO-*` 等历史设计稿不自动成为实现承诺 |
| `docs/evidence/` | 各日期验收原件与仍可复查的截图 |
| `launcher/`（Electron）、`launcher-tauri/`（旧实验 Tauri）、`preview/` | 历史外壳/预览；不是 0.3.3 的入口、更新通道或数据所有者 |

旧 shell 的说明、0.1.x/0.2.0 发布说明、旧备份、旧安装包名（如 AuraFolio-Tauri）仍可在原位置查到，只能用于理解历史。不要把它们混同于当前 `Folio` 的 `folio-desktop-feed` 签名更新通道，也不要把旧静态资源目录当成当前已安装插件列表。

## 当前运行约束

- Windows x64；Node 24 用于构建；官方 DSH 与模型凭据由用户另行安装/配置，Folio 不随包分发。
- 默认共用官方 `~/.dsh` 与 `web` profile；显式 `DSH_HOME` 受尊重。正常启动若发现已有官方 Host 只显示只读提示，不杀掉或接管。
- 无边框窗的本地和官方来源各有窄窗口权限；官方页面只能对回环来源使用六个已声明窗口操作。手机远程、签名更新和插件桥均有真实安全边界，见当前设计和验收记录。
- **0.3.3** 的 Windows x64 安装包由仓库 CI 在精确标签上构建、用项目生产 Tauri minisign 密钥签名并独立验签，经哈希、版本绑定与不可变上传核验后发布到公开 `folio-desktop-feed`；已有 0.3.2 的“检查更新”可以发现它。CI 产物与公开收据是发布证据，实际下载、安装确认与 UAC 由用户在本机触发。该签名不是 Windows Authenticode；安装开始后的失败不回滚。详见 [0.3.3 发布说明](folio-desktop/RELEASE-0.3.3.md) 与 [下载说明](docs/DOWNLOAD.md)。
- **0.3.1** 保留为历史：其安装器只在本地使用生产密钥签署并验证覆盖安装、受控实启与回退演练，没有上传公开更新源；当时那次冒烟隔离了官方 Host、profile、会话、记忆与 WebView 数据，但未完全隔离 Folio appdata（追加真实日志并短暂改写 `unread.json` 后从原字节恢复）。它不是 0.3.3 的测试或发布证据。

## 许可

[MIT](LICENSE)。非官方项目，与 DeepSeek 官方无隶属关系；DSH 按自身条款分发，本仓库不包含其模型或完整运行时。
