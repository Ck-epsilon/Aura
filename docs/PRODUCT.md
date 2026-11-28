# AuraFolio 产品简介

> 一句话：AuraFolio 是 DeepSeek Harness（DSH）的**桌面使用方式**——一个自带启动器的窗口，加上一组把项目、记忆、文件整理、手机访问和主题做顺手的客户端插件。

## 1 核心能力

| 能力 | 你得到什么 |
|---|---|
| **项目栈** | 工作区即项目、会话即卡片。每个项目有状态（运行中 / 静默 N 天 / 待写盘）、档案、会话谱系（DAG）；滚轮/方向键翻卡，单击开顶卡，双击摊开。它是加法式面板，不替换官方侧栏。 |
| **记忆** | 每个工作区可以有一份 `.aurafolio/` 项目副档：`dossier.md`（约定 / 决策 / 未决）、`journal.md`（append-only 进展）等**人类可读的普通文件**，让结论跨会话延续。工作区根的 `AGENTS.md` 只携带「开工读摘要、收尾写两行」的协议，不做会话级注入。 |
| **文件整理** | 对已注册工作区递归 3 层扫描，按类别移动文件；只移动不删除，重名加 `(1)`，每次整理写入撤销记录，可一键撤销。项目目录、`.git`、`.aurafolio`、`node_modules`、隐藏项和符号链接会被跳过。 |
| **手机远程** | 一个面板里选两种走法：Cloudflare 隧道（任意网络）或 IPv6 直连（需稳定的公网 IPv6 与入站放行）。二维码配对，手机浏览器直接操作这台机器；dsh 的 token 不进二维码。可随时断开，退出应用才停止。隧道客户端 `cloudflared` 随包内置，首次开启**不需要下载**。守护会在隧道/代理退出时退避重连，宿主重启后按上次模式自动恢复。 |
| **主题** | 纸感配色，跟随系统 / 浅色 / 深色；卡片层数、动效等可在「设置 → AuraFolio」调整。 |

## 2 与 DSH 的关系

**AuraFolio 不是另一个 harness。** 它不实现模型调用、工具、权限、会话存储；这些全部由 DSH Host 提供，AuraFolio 只替换"怎么启动、怎么显示"。

- **启动器**（Electron 主进程）：拉起并守护 `dsh`、抓取 Host URL、开 WebView 窗口、托盘与单实例、清理上次残留的 Host、版本门禁、手机远程代理、文件桥。
- **客户端插件包**（`@aurafolio/*`）：装进名为 `aurafolio` 的 DSH profile，通过 DSH 的客户端插槽补充项目栈、卡片、主题等显示形态。
- **安装单元**：profile 里以 `@aurafolio/bundle` 为入口；子包由启动器在首次启动时显式安装。
- **兼容策略**：按 `docs/compat.md` 的插槽表面做兼容，dsh 升级时只需处理命中的包；启动器用 `known-good.json` 做版本门禁，版本不符会明确弹窗，而不是静默降级。

## 3 目录结构（安装包内）

Windows zip（`AuraFolio-<ver>-win-x64.zip`，无顶层文件夹）：

```text
AuraFolio.exe
resources/
  app/          启动器：main.js / bridge.js / remote.js / platform/ / ui/ / assets/ / known-good.json
  packages/     客户端插件：core、cardea、rail、tools、theme、settings、context、bundle、organizer
  cloudflared/win32-x64/cloudflared.exe   手机远程隧道客户端（随包，Apache-2.0）
  docs/         本简介、INSTALL-windows.md、INSTALL-macOS.md、THIRD-PARTY.md
```

macOS zip（`AuraFolio-<ver>-mac-arm64.zip` / `AuraFolio-<ver>-mac-x64.zip`）：

```text
AuraFolio.app/
  Contents/MacOS/AuraFolio
  Contents/Resources/app/
  Contents/Resources/packages/
  Contents/Resources/cloudflared/darwin-<arch>/cloudflared   手机远程隧道客户端（随包，ad-hoc 签名）
  Contents/Resources/docs/
```

### 包内已含 cloudflared（无需首次下载）

手机远程所需的 `cloudflared` 随每个 zip 提供：Windows x64、macOS arm64、macOS x64 各带对应架构的一份。首次开启手机访问不再访问 GitHub，启动器日志为 `remote: using bundled cloudflared (path)`；只有包内副本缺失、过小或不可执行时，才回退到原有下载（日志 `remote: downloading cloudflared`）。

**包体积代价**：解压后增加约 39.6–55.5 MB（cloudflared 2026.11.2：Windows x64 55.5 MB、macOS arm64 约 39.6 MB、macOS x64 约 42.6 MB；macOS 副本会因 ad-hoc 签名略有变化），zip 因压缩增量更小（Windows 版实测增加约 18 MB）。这是「首次开启即可用」换来的体积，许可证与来源见 [THIRD-PARTY.md](THIRD-PARTY.md)。

源码仓库对应关系：`launcher/`（启动器）、`packages/`（插件）、`scripts/package.ps1`（本地便携包）、`.github/workflows/build.yml`（CI zip）、`docs/`（文档）。

## 4 数据与隐私边界

**本地优先**：会话、凭据、项目副档、日志都写在本机磁盘——DSH home（默认 `%USERPROFILE%\.dsh`）、启动器数据目录、工作区的 `.aurafolio/`。AuraFolio 不建立账号，也不上传项目内容。

**网络访问**：AuraFolio 自身不新增账号体系或遥测；经由它发生的网络访问是：

1. 模型服务：DSH Host 按你的配置访问模型 API；
2. 手机远程：开启时建立 Cloudflare 隧道；`cloudflared` 随包提供，首次开启不需要下载（包内副本不可用时才回退到从 GitHub 下载）；
3. 你主动使用的联网工具（例如 `web_search` / `web_fetch`）。

**远程链接即授权**：任何拿到二维码或链接的人都能操作这台机器。链接里含配对密钥，配对成功后手机持有 cookie；不需要时立即「断开手机访问」，退出应用会关闭隧道。

**日志位置**：

- 启动器：`%APPDATA%\aurafolio-launcher\launcher.log`（超过 5 MB 轮转为 `.1`）；macOS 为 `~/Library/Application Support/aurafolio-launcher/launcher.log`；
- DSH Host：`<dsh home>\logs\startup-*.log`（默认 `%USERPROFILE%\.dsh\logs\`；macOS 为 `~/.dsh/logs/`）。

日志可能含本机路径、会话标题、端口等，外发前请自行检查。DSH 自身可能在 home 里维护匿名标识（例如 `.anonymous-user-id`），那属于 DSH 的官方行为；AuraFolio 插件不额外收集或上报。

**不自动更新**：启动器不做远程更新检查；升级由你替换安装目录完成（见各平台安装说明）。

## 5 版本与支持范围

- 产品版本唯一来源：`launcher/package.json` 的 `version`；所有 zip 名与便携包的 `build-info.json` 都取这个值。
- dsh 基线：`launcher/known-good.json`；启动器在启动时比对 `dsh --version`。
- 支持：Windows x64、macOS arm64 / x64。产物未签名，按平台安装说明绕过 Gatekeeper / SmartScreen。

## 6 文档

- Windows：[INSTALL-windows.md](INSTALL-windows.md)
- macOS：[INSTALL-macOS.md](INSTALL-macOS.md)
- 仓库内：`docs/compat.md`（兼容映射）、`docs/acceptance.md`（验收表）、`docs/DELIVERY.md`（交付状态）、`docs/dev-loop.md`（开发内层循环）。
- 第三方组件与许可证：[THIRD-PARTY.md](THIRD-PARTY.md)。
