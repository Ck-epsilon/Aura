# Folio Desktop 0.3.0

Folio 回到它最清楚的位置：**官方 DSH 的桌面入口与增强，不是另一套任务运行时**。

> **当前交付状态：** 最终冻结的 0.3.0 安装器已用生产 minisign 密钥签名，未改动安装器字节；签名通过内嵌生产公钥独立验签，并在只信任该公钥的隔离 0.2.9 → 0.3.0 升级中通过了下载校验、二次确认、NSIS 覆盖、重启与清理。产物仍是本地暂存，**没有上传到公开 `folio-desktop-feed`**。验收后已按用户要求把这份签名安装器安装到本机默认位置，本机原 0.2.0 安装文件已由新版布局替换；公开 feed 与默认安装是两件事。安装器和应用仍为 Windows Authenticode `NotSigned`。

## 这一版是什么

- 用 **Tauri 2 + React + Rust** 重做 Windows 桌面壳。官方 DSH Web Host 仍是唯一的聊天、工具、权限、会话、模型和插件运行时。
- 启动页只做环境检查、首次共享 `web` profile 准备、启动/恢复和已有 Host 的只读提示。就绪后，同一个 WebView 打开官方 UI；不再提供 0.2.0 的独立一句话任务、文件依据或 SQLite 账本。
- 恢复并保留随包的十个 `@aurafolio/*` 包：bundle、rail、cardea、tools、theme、settings、core、loop、memory、review。它们通过官方 Host 的插件机制加载，模型循环和权限不搬进桌面壳。
- 若已有官方 Host，Folio 只提示端口，不停止、重启或修改它，也不把本次增强注入这个 Host。只有 Folio 自己启动的 Host 才在退出/更新交接时收回。
- 沿用官方 `~/.dsh`（或显式 `DSH_HOME`）与官方 profile/凭据，不接管、迁移或删除旧账本与旧 Folio home。

## 无边框窗口

- 本地启动/恢复页和官方页面都是无边框窗；右上角保留最小化、最大化/还原、关闭三个真实、可聚焦按钮，图标和中文无障碍标签随最大化状态变化。
- 官方 Host 顶栏的空白区可以按住拖动；双击切换最大化；Windows 边缘仍可调整大小。迁移标题和右侧操作组，不替换官方按钮，也不覆盖它们。
- 官方页面加载时若尚无顶栏，提供仅在该状态生效的透明拖动条。官方页面上的原生窗控只给回环来源六个窄权限，不给文件、shell、对话框或 `core:default`。

## 托盘、手机与有签名的桌面更新

- 原生托盘恢复显示窗口、手机远程入口、手动检查更新和退出；再次启动只聚焦已有实例。
- 手机远程沿用官方 token/设备会话、Caddy 反代、cloudflared 隧道与 IPv6 直连；`tunnel`、`lan`、`auto`、`direct6` 的启动/撤销/恢复仍归 Folio 自己的进程。
- 安装版可从托盘手动检查 `folio-desktop-feed`，下载与安装分别确认。内嵌公钥验证安装包的 minisign 签名及版本绑定；只停属于 Folio 的 Host/远程，安装器无法启动时恢复 Host。
- minisign 是应用内更新的签名，不是 Windows Authenticode。本版不声称消除 SmartScreen 未知发布者提示；生产签名已在隔离本机回环 feed 上通过真实升级，但尚未在公开 feed 上完成发布后的升级验收。

## 验证与下载

具体自动化、真实隔离运行、构建产物和仍未验证的边界见[0.3.0 验收记录](../docs/evidence/2026-12-20-folio-desktop-0.3.0.md)。构建与使用见 [README](README.md)，架构与信任边界见 [DESIGN](DESIGN.md)。

0.1.x/0.2.0 的说明保留为历史，不描述本版入口或数据。
