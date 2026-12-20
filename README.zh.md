# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[English](README.md)

**Folio Desktop 0.3.1** 是这个仓库当前的 Windows 应用：用 **Tauri 2 + React + Rust** 为官方 DeepSeek Harness（DSH）Web Host 做桌面启动器。Folio 拥有窗口和自己启动的 Host 进程，并在同一个窗口打开真正的官方界面；`@aurafolio/*` 增强仍通过官方插件机制加载。

Folio **不**实现聊天、工具、权限、会话、模型或凭据。它不是 DeepSeek 官方产品；官方 DSH 需另行安装，不随 Folio 打包。

![Folio 0.3.0 在官方 DSH 界面上的无边框桌面壳，历史截图](aura-folio/docs/evidence/assets/folio-0.3.0-frameless-official.webp)

## Folio 0.3.1 保留了什么

- **官方 Host，不是第二个助手。** Folio 在动任何配置前先查已有官方 Host；若已存在，只显示它的回环端口，不停止、重启、修改或注入。没有时才通过官方 DSH CLI 准备共用的 `web` profile，启动并监管一个属于自己的 Host，并在适当的时候只回收这个进程树。
- **九个随包 `@aurafolio/*` 包。** bundle 与八个它声明的增强：`rail`、`cardea`、`tools`、`theme`、`settings`、`core`、`loop`、`memory`。已退役的 AuraFolio 独立审查插件不再随包、也不再被声明。试验性的 `@aurafolio/folio` 目录不随应用安装。bundle 的 `engines.dsh` 范围为 `>=0.3.0-rc.1 <0.4.0`，已验证基线为 `0.3.0-rc.4`。
- **真正的无边框窗口。** 本地 React 启动/恢复页与远程官方 UI 上都有可用的最小化、最大化/还原、关闭按钮。官方顶栏空白区保持可拖动、双击可最大化、窗口边缘仍由 Windows 原生调整大小；右侧操作组获得避让空间，不被按钮盖住。官方回环页面只通过独立 capability 得到六个窗口动作。
- **原生托盘。** 显示 Folio、回到 Folio 左栏的手机远程入口、手动检查更新（仅 NSIS 安装版）与退出。再次启动只聚焦已有实例。正常退出只回收本启动器拥有的 Host 与手机远程进程。
- **手机远程。** Folio 左栏保留官方 token/设备会话、Caddy 反代、Cloudflare 隧道、局域网选择、`auto` 与 IPv6 `direct6`。登录和设备吊销归官方 DSH。真实手机、公网隧道、真实路由器与 UAC/防火墙弹窗仍是明确未验边界。
- **签名的桌面更新。** 安装版托盘手动检查；Tauri updater 用内嵌公钥验证安装包的版本绑定 minisign 签名，下载与安装分别确认。交接只停止属于本启动器的进程；安装器无法启动时恢复自己停掉的 Host。这里的 minisign 签名不是 Windows Authenticode。

0.2.0 的「安静旅程」和 SQLite 账本已成为历史，不是 0.3.x 的功能；Folio 不读取、迁移或删除那些记录。Electron 与实验性的 `launcher-tauri` 目录及其旧文档、旧更新通道保留作历史，不是当前桌面应用。

## 从这里开始

- [Folio Desktop 使用与构建](aura-folio/folio-desktop/README.md) — 使用、数据位置、验证命令。
- [Folio Desktop 设计](aura-folio/folio-desktop/DESIGN.md) — 进程与信任边界、无边框窗、loopback 桥、远程恢复、更新交接。
- [Folio 0.3.1 发布说明](aura-folio/folio-desktop/RELEASE-0.3.1.md) — 阅读台、项目索引、记忆控制与旧审查插件的退役。
- [0.3.0 历史验收记录](aura-folio/docs/evidence/2026-12-20-folio-desktop-0.3.0.md) — 上一版的产物、隔离验证与验收差距。
- [隐私政策](aura-folio/docs/PRIVACY.md) · [下载说明](aura-folio/docs/DOWNLOAD.md) · [代码签名政策](aura-folio/docs/CODE_SIGNING_POLICY.md)。

## 一屏看清数据与安全

Folio 默认沿用官方 `~/.dsh`（或显式 `DSH_HOME`）与官方 `web` profile；没有私有的任务数据库。`%APPDATA%\dev.aurafolio.folio` 只放少量启动器偏好、日志和手机远程偏好（仅开关、模式和端口）；可复用配对值只存在进程内存、不落盘，日志避开启动令牌与配对材料。远程模式日志可能包含所选基础地址。本地插件桥只监听回环、使用每次启动随机令牌并要求请求携带与当前官方 Host 精确相等的 Origin，缺 Origin 拒绝。文件访问限制在 Host 登记的工作区根，写入仅限侧车目录，`open` 使用明确的文档/数据/源码/图片原生白名单，写入/打开拒绝路径链接别名。启动时没有遥测、没有随包模型凭据，也不静默升级官方 Host。

## 源码与发布工程

当前维护的桌面项目在 [`aura-folio/folio-desktop`](aura-folio/folio-desktop)。锁定的 JavaScript 依赖构建 React 资源，`cargo test --lib` 验证 Rust 启动器。签名发布 workflow 是 `.github/workflows/folio-desktop-feed.yml`：它需要仓库 Actions 中保存的 minisign 私钥 secrets，生成 NSIS 安装包与 `.sig`，再汇总 `latest.json` 和校验和到独立的 `folio-desktop-feed` 通道。发布是另一个显式 workflow 动作。0.3.1 安装器已用生产 minisign 密钥在本机构建、签名并验签，但尚未上传或发布到 feed。

[`aura-folio/packages`](aura-folio/packages) 中的增强按 [`docs/compat.md`](aura-folio/docs/compat.md) 维护官方 DSH 兼容性。旧启动器说明保留作历史，不覆盖上面的当前 Folio 文档。

## 许可

[MIT](LICENSE)。AuraFolio 不是 DeepSeek 官方项目；DSH 和相关插件按其自身条款分发。
