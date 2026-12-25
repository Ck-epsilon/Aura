# Aura

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

[English](README.md)

**Folio Desktop 0.3.4** 是这个仓库当前的 Windows 应用：用 **Tauri 2 + React + Rust** 为官方 DeepSeek Harness（DSH）Web Host 做桌面启动器。Folio 拥有窗口和自己启动的 Host 进程，并在同一个窗口打开真正的官方界面；`@aurafolio/*` 增强仍通过官方插件机制加载。

Folio **不**实现聊天、工具、权限、会话、模型或凭据。它不是 DeepSeek 官方产品；官方 DSH 需另行安装，不随 Folio 打包。

![Folio 0.3.0 在官方 DSH 界面上的无边框桌面壳，历史截图](aura-folio/docs/evidence/assets/folio-0.3.0-frameless-official.webp)

## Folio 0.3.4 保留了什么

- **官方 Host，不是第二个助手。** 正常启动时，Folio 在动任何配置前先查已有官方 Host；若已存在，只显示它的回环端口，不停止、重启、修改或注入。没有时才通过官方 DSH CLI 准备共用的 `web` profile，启动并监管一个属于自己的 Host，并在适当的时候只回收这个进程树。正常的 0.3.4 构建忽略继承来的测试覆盖（例如 `FOLIO_TEST_ALLOW_CONCURRENT_HOST`）；这些只存在于显式启用的编译期 `folio-test-harness` 测试构建，不在发布版中。日常使用不要设置。
- **十个随包 `@aurafolio/*` 包。** bundle 与九个它声明的增强：`rail`、`cardea`、`tools`、`theme`、`settings`、`core`、`loop`、`handoff`、`terminologize`。`handoff` 让用户在「交接」面板显式读取、编辑并保存当前已注册工作区根的 `HANDOFF.md` 与 `AGENTS.md`，由官方 DSH 指令加载器读取。跨会话记忆的采集、账本、索引、召回、工具与页边注面板均已移除，没有兼容回退。已退役的 AuraFolio 独立审查插件不再随包，bundle 也不再声明它。没有已有 Host 时，0.3.4 会在自身启动引导前对已存在的 `web` profile 做一次定向迁移：先把原清单备份到 `backups\profile-migration`，只移除匹配的 `@aurafolio/review` 清单选择与受管依赖及其 `@aurafolio/review` 链接，跳过真实文件/目录及无关条目，再原子写回清单。它不覆盖其它旧产物，因此不是通用 profile 清理。试验性的 `@aurafolio/folio` 目录不随应用安装。bundle 的 `engines.dsh` 范围为 `>=0.3.0-rc.1 <0.4.0`，已验证基线为 `0.3.0-rc.4`。
- **真正的无边框窗口。** 本地 React 启动/恢复页与远程官方 UI 上都有可用的最小化、最大化/还原、关闭按钮。官方顶栏空白区保持可拖动、双击可最大化、窗口边缘仍由 Windows 原生调整大小；右侧操作组获得避让空间，不被按钮盖住。官方回环页面只通过独立 capability 得到六个窗口动作。
- **原生托盘与关窗选择。** 显示 Folio 或把窗口带到前台以便使用左栏的手机远程入口（托盘项只显示/聚焦窗口，不会自动切换面板）、手动检查更新（仅 NSIS 安装版）、开启或关闭开机自动启动（仅安装版且默认关闭）、重新询问关窗选择或退出。关闭主窗口会询问“最小化到托盘”还是“退出 Folio”，可记住选择；取消会保持打开。最小化让 Folio、它拥有的 Host 与手机远程继续运行，退出则正常回收。显式启用的开机项写当前用户 Run 值，并按注册表回读（含 Windows 启动批准标记）报告真实状态。再次启动只聚焦已有实例；正常退出只回收本启动器拥有的 Host 与手机远程进程。
- **手机远程。** 左栏实际提供局域网、IPv6 `direct6` 与 Cloudflare 隧道三张卡；自建中继卡被禁用并标明尚未接入。后端遗留分支仍识别 `auto`，但当前已签名的界面没有自动模式卡或入口。Folio 沿用官方 token/设备会话，并负责自己的 Caddy helper 与反代。登录和设备吊销归官方 DSH。随包配置把官方 authentication-token 登录 Cookie 的绝对有效期设为 365 天，长于官方默认的 30 天；官方校验与吊销仍然适用。正常的 0.3.4 构建忽略继承的测试环境变量覆盖（Caddy／隧道命令与参数、远程期限）；这些接缝只存在于显式启用的编译期 `folio-test-harness` 测试构建，不在发布版中。日常使用不要设置。真实手机、公网隧道、真实路由器与 UAC/防火墙弹窗仍是明确未验边界。
- **在 Folio 自己的纸面更新窗里手动更新。** 安装版托盘手动检查后打开应用自有更新窗，以北窗配色和衬线阶段视图覆盖检查、下载、验签和显式安装确认。已知总长按实际已接收字节与百分比显示；未知总长和验签不编造百分比。只有用内嵌公钥验签通过的安装包才进入安装确认，默认焦点落在次按钮。忙碌阶段没有操作按钮并忽略关闭；可恢复失败留在窗内说明。Tauri updater 核对安装包的版本绑定 minisign 签名，下载与安装分别确认；交接只停止属于本启动器的进程，安装器无法启动时尝试恢复自己停掉的 Host，安装器开始后的 NSIS 失败不回滚。这里的 minisign 签名不是 Windows Authenticode。
- **唯一北窗主题。** AuraFolio 不再提供单独的主题选择器。浅色与深色只由官方 DSH 外观切换，共用暖瓷纸、冷蓝天光、四格窗、衬线阅读字体与 39rem 窄书页，深色表面进一步压暗；AuraFolio 外观页只保留静态北窗身份卡。旧主题选择值会被清除，且不再写入。
- **可选的术语化发送与合成提示音。** 默认关闭的「术语化」开关会在改写符合条件的草稿前询问，经两个内置阶段处理后只把最终稿写回输入框，绝不自动发送。设置页还提供两枚浏览器实时合成的木槌式提示音（待决策与稳定空闲），默认开启、60%，首次点击或按键后解锁；「已完成」只是回合收束提醒，不是成功回执。细节与验证边界见[本版发布说明](aura-folio/folio-desktop/RELEASE-0.3.4.md)。

0.2.0 的「安静旅程」和 SQLite 账本已成为历史，不是 0.3.x 的功能；Folio 不读取、迁移或删除那些记录。Electron 与实验性的 `launcher-tauri` 目录及其旧文档、旧更新通道保留作历史，不是当前桌面应用。

## 从这里开始

- [Folio Desktop 使用与构建](aura-folio/folio-desktop/README.md) — 使用、数据位置、验证命令。
- [Folio Desktop 设计](aura-folio/folio-desktop/DESIGN.md) — 进程与信任边界、无边框窗、loopback 桥、远程恢复、更新交接。
- [Folio 0.3.4 发布说明](aura-folio/folio-desktop/RELEASE-0.3.4.md) — 唯一北窗主题、可选的术语化发送与合成提示音。 [0.3.3 发布说明](aura-folio/folio-desktop/RELEASE-0.3.3.md) 仍保留作历史。
- [0.3.0 历史验收记录](aura-folio/docs/evidence/2026-12-20-folio-desktop-0.3.0.md) — 上一版的产物、隔离验证与验收差距。
- [隐私政策](aura-folio/docs/PRIVACY.md) · [下载说明](aura-folio/docs/DOWNLOAD.md) · [代码签名政策](aura-folio/docs/CODE_SIGNING_POLICY.md)。

## 一屏看清数据与安全

Folio 默认沿用官方 `~/.dsh`（或显式 `DSH_HOME`）与官方 `web` profile；没有私有的任务数据库。`%APPDATA%\dev.aurafolio.folio` 保存少量启动器偏好、日志、未读标记及手机远程偏好（`remotePref`、`remoteMode`、`remoteLanPort` 与持久化的 `direct6` 布尔值；自动选出的 IPv6 地址不保存）；远程启用期间还会在此临时写入 Caddy／helper 配置；若随包 cloudflared 缺失或不可用，例外回退路径还可能把下载的第三方可执行文件持久化到该目录的 `tools\` 子目录（记录的本地冒烟未显示发生此回退）。可复用配对值只存在进程内存、不落盘。日志避开启动令牌与配对材料，但不是脱敏文本：启动器每条消息限长，运行中文件仍可增长，只在启动时尝试轮转；另行保留的 Host stderr 也只是有限的尾部并仅做部分替换。远程模式日志可能包含所选基础地址。本地插件桥只监听回环、使用每次启动随机令牌并要求请求携带与当前官方 Host 精确相等的 Origin，缺 Origin 拒绝。桥的工作区文件操作只保留 `read`、`stat` 与 `open`，限制在 Host 登记的工作区根内，不提供工作区文件写入操作；`open` 使用明确的文档/数据/源码/图片原生白名单。工作区交接文档只经 `@aurafolio/handoff` 的同源认证 Host 接口显式保存：接口只接受已注册工作区 id 与两个固定文件名，以原始字节版本检测冲突，仅用户点保存才写盘。启动时没有遥测、没有随包模型凭据，也不静默升级官方 Host。

## 源码与发布工程

当前维护的桌面项目在 [`aura-folio/folio-desktop`](aura-folio/folio-desktop)。**0.3.4 是当前公开版本**；0.3.1 及其冻结基线的本地签名、安装与回退记录保留为历史，不是公开更新证据。0.3.4 的 Windows x64 NSIS 安装包由 [`.github/workflows/folio-desktop-feed.yml`](.github/workflows/folio-desktop-feed.yml) 在精确的 `folio-desktop-v0.3.4` 标签上显式发布：先跑锁定依赖的 Node、插件与 Rust 回归，再用受门控的 `desktop:build` 脚本在隔离签名环境的编译步骤之后调用独立 Tauri signer；随包公钥验签、装配与独立校验通过后才上传 `folio-desktop-feed`。`prepare-release.mjs` 生成 `latest.json`、`SHA256SUMS.txt` 与 `release-receipt.json`；元数据和安装包不可变，发布收据、哈希、版本和签名均可在公开源复核。详见 [0.3.4 发布说明](aura-folio/folio-desktop/RELEASE-0.3.4.md)、[下载说明](aura-folio/docs/DOWNLOAD.md) 与[代码签名政策](aura-folio/docs/CODE_SIGNING_POLICY.md)。签名是 Tauri updater minisign，不是 Windows Authenticode；Windows 仍可能显示未知发布者，安装开始后的 NSIS 失败不回滚。

[`aura-folio/packages`](aura-folio/packages) 中的增强按 [`docs/compat.md`](aura-folio/docs/compat.md) 维护官方 DSH 兼容性。旧启动器说明保留作历史，不覆盖上面的当前 Folio 文档。

## 许可

[MITNC-1.0](LICENSE)（MIT + NO CLAUDE，源代码可用，非 OSI 开源）。向许可证定义的排除方（Anthropic, PBC、其关联方及代表其行事者）以外的所有人提供 MIT 式许可。AuraFolio 不是 DeepSeek 官方项目；DSH 和相关插件按其自身条款分发。
