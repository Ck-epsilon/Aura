# AuraFolio 产品简介

> 一句话：AuraFolio 是 DeepSeek Harness（DSH）的**桌面使用方式**——一个自带启动器的窗口，加上一组把项目、手机访问和主题做顺手的客户端插件。

> **方向修订（2026-12-19）：** 本页描述的是已发行 AuraFolio 外壳与插件。新的 Folio 是 DSH **之外**的总体任务/证据/核验层，复用 DSH 官方运行时、设置与远程实现，不另造 harness。新工作的职责、权威边界和首切片验收以[《Folio 总体设计：DSH 之外的总体层》](FOLIO-OUTER-SYSTEM.md)为准；不能用本页的桌面功能清单代替 Folio 的交付验收。

## 1 核心能力

| 能力 | 你得到什么 |
|---|---|
| **项目栈** | 工作区即项目、会话即卡片。每个项目有状态（运行中 / 静默 N 天 / 待写盘）、档案、会话谱系（DAG）；滚轮/方向键翻卡，单击开顶卡，双击摊开。它是加法式面板，不替换官方侧栏。 |
| **记忆** | 每个工作区可以有一份 `.aurafolio/` 项目副档：`dossier.md`（约定 / 决策 / 未决）、`journal.md`（append-only 进展）等**人类可读的普通文件**，让结论跨会话延续。工作区根的 `AGENTS.md` 只携带「开工读摘要、收尾写两行」的协议，不做会话级注入。 |
| **手机远程** | 一个面板里选两种走法：Cloudflare 隧道（任意网络）或 IPv6 直连（需稳定的公网 IPv6 与入站放行）。二维码配对，手机浏览器直接操作这台机器；dsh 的启动 token 不进二维码，手机用官方 token 会话登录，设备出现在 DSH 官方的「设置 → 远程连接」设备列表里。可随时断开，退出应用才停止。`cloudflared` 与 Caddy 随包内置，首次开启**不需要下载**。守护会在隧道/代理退出时退避重连，宿主重启后按上次模式自动恢复。 |
| **主题** | 纸感配色，跟随系统 / 浅色 / 深色；卡片层数、动效等可在「设置 → AuraFolio」调整。 |

## 2 与 DSH 的关系

**AuraFolio 不是另一个 harness。** 它不实现模型调用、工具、权限、会话存储；这些全部由 DSH Host 提供，AuraFolio 只替换"怎么启动、怎么显示"。

- **启动器**（Electron 主进程）：拉起并守护 `dsh`、抓取 Host URL、开 WebView 窗口、托盘与单实例、清理上次残留的 Host、版本门禁、手机远程（Caddy 反代、隧道/IPv6/局域网探测）、文件桥。
- **Tauri 2 外壳（实验）**：用 Rust/Tauri 实现同一启动器职责；已接入托盘、单实例、手机远程与文件桥，0.1.1 起接入独立更新器；2026-12-18 后又接入 cloudflared 运行期下载回退、开机自启、`aurafolio://` 深链、Electron userData 一次性迁移、IPv6 DDNS hostname、`extra-plugins.json` 与 Windows 上启动时的 WebView2 缓存清理。尚未移植 Electron 的 headless 命令行模式，真实运行期验证仍有缺口；当前功能完整度仍以 Electron 版为准。
- **客户端插件包**（`@aurafolio/*`）：装进浏览器版与桌面版共用的 DSH `web` profile，通过 DSH 的客户端插槽补充项目栈、卡片、主题等显示形态；不再单独创建 `aurafolio` profile。
- **安装单元**：共用的 profile 里以 `@aurafolio/bundle` 为入口；子包由启动器在首次启动时显式安装，只增补 AuraFolio 依赖，保留已有的 pstack、模型与界面设置。
- **兼容策略**：按 `docs/compat.md` 的插槽表面做兼容，dsh 升级时只需处理命中的包；兼容区间取随包 bundle 的 `engines.dsh`，`known-good.json` 是推荐基线。区间内（含兼容预发布）只记日志、不弹窗也不强制升级；区间外或读不出版本才阻断，Tauri 可一键重装推荐基线并回滚，Electron 给出手动命令。

## 3 目录结构（安装包内）

Windows zip（`AuraFolio-<ver>-win-x64.zip`，无顶层文件夹）：

```text
AuraFolio.exe
resources/
  app/          启动器：main.js / bridge.js / remote.js / platform/ / ui/ / assets/ / known-good.json
  packages/     客户端插件：core、cardea、rail、tools、theme、settings、bundle
  cloudflared/win32-x64/cloudflared.exe   手机远程隧道客户端（随包，Apache-2.0）
  caddy/win32-x64/caddy.exe               手机远程本机反向代理（随包，Apache-2.0）
  docs/         本简介、INSTALL-windows.md、INSTALL-macOS.md、THIRD-PARTY.md
```

macOS zip（`AuraFolio-<ver>-mac-arm64.zip` / `AuraFolio-<ver>-mac-x64.zip`）：

```text
AuraFolio.app/
  Contents/MacOS/AuraFolio
  Contents/Resources/app/
  Contents/Resources/packages/
  Contents/Resources/cloudflared/darwin-<arch>/cloudflared   手机远程隧道客户端（随包，ad-hoc 签名）
  Contents/Resources/caddy/darwin-<arch>/caddy               手机远程本机反向代理（随包，ad-hoc 签名）
  Contents/Resources/docs/
```

Tauri 实验版（`AuraFolio-Tauri-Setup-<ver>.exe`，当前仅 Windows x64）：安装根包含 `aurafolio.exe`、`uninstall.exe`、`packages/`、`docs/`、`known-good.json`、`caddy/` 与 `cloudflared/`，以 **AuraFolio Tauri** 独立安装，可与 Electron 版并装。它的更新源是单独的 `aurafolio-tauri-feed`，不是 Electron 的 `aurafolio-feed`；详见 [Tauri 外壳说明](https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/launcher-tauri/README.md)。

### 包内已含 cloudflared + Caddy（正常首次开启无需下载）

手机远程所需的 `cloudflared` 与 Caddy 随发行包提供：Electron 的 Windows x64、macOS arm64、macOS x64 各带对应架构的一份，Tauri 当前 Windows x64 构建也带相同副本。正常首次开启手机访问不访问 GitHub，启动器日志为 `remote: using bundled cloudflared (path)`；包内副本不可用时先尝试 `tools/` 下的缓存，只有两者都不可用（缺失、过小或非 Windows 不可执行）时才回退到下载（日志 `remote: downloading cloudflared`），**Electron 与 Tauri 都已支持这个回退**。两版的 Caddy 都没有运行时下载兜底：包内副本缺失时手机远程会明确报错，打包脚本也会失败。

**包体积代价**：解压后增加约 92–108 MB（cloudflared 2026.11.2：Windows x64 55.5 MB、macOS arm64 约 39.6 MB、macOS x64 约 42.6 MB；Caddy v2.11.9 Windows x64 约 52 MB）；zip 因压缩增量更小（cloudflared Windows 版实测增加约 18 MB，Caddy 另计）。这是「首次开启即可用」换来的体积，许可证与来源见 [THIRD-PARTY.md](THIRD-PARTY.md)。

源码仓库对应关系：`launcher/`（启动器）、`packages/`（插件）、`scripts/package.ps1`（本地便携包）、`scripts/prepare-cloudflared.cjs` 与 `scripts/prepare-caddy.cjs`（随包二进制准备）、`.github/workflows/aura-folio.yml`（CI zip）、`docs/`（文档）。

## 4 数据与隐私边界

**本地优先**：会话、凭据、项目副档、日志都写在本机磁盘——DSH home（默认 `%USERPROFILE%\.dsh`）、启动器数据目录、工作区的 `.aurafolio/`。AuraFolio 不建立账号，也不上传项目内容。

**网络访问**：AuraFolio 自身不新增账号体系或遥测；经由它发生的网络访问是：

1. 模型服务：DSH Host 按你的配置访问模型 API；
2. 手机远程：开启时建立 Cloudflare 隧道；`cloudflared` 与 Caddy 随包提供，首次开启不需要下载（cloudflared 包内副本不可用时，Electron 与 Tauri 都回退到从 GitHub 下载）。Caddy 只监听本机与当前模式需要的网络地址，认证由 DSH 官方 token 会话完成，没有额外的 AuraFolio 账号；
3. 你主动使用的联网工具（例如 `web_search` / `web_fetch`）；
4. 手动「检查更新…」：仅在托盘点击后访问 GitHub Releases。Electron 版读取 `aurafolio-feed` 的 `latest.yml` 并下载 NSIS 安装包；实验性 Tauri 安装版读取独立的 `aurafolio-tauri-feed` 的 `latest.json` 并下载带 minisign 签名的 Setup EXE。两者启动时都不会后台检查。

**二维码即授权**：任何拿到二维码或链接的人都能操作这台机器。二维码里是 AuraFolio 配对码，不是 dsh 启动 token；手机用官方 token 会话登录后持有 DSH 的 `HttpOnly` 会话 cookie。设备可在 DSH 的「设置 → 远程连接」里查看和退出；不需要时立即「断开手机访问」，退出应用会关闭隧道。

**手机会话的代理细节**：Caddy 把请求的 Host/Origin 改写到 dsh 的 loopback 地址；响应中去掉 `Set-Cookie` 的 Domain、把官方 cookie 的 `SameSite=Strict` 放宽为 `SameSite=Lax`，并把指向 loopback 的绝对 `Location` 改成相对路径。官方 token provider 仍负责签名会话，Device Hub 仍负责设备身份与退出；`Lax` 允许跨 origin 的顶层导航携带 cookie（自动线路切换所需），跨站 API/表单请求仍不携带。

**日志位置**：

- Electron 启动器：`%APPDATA%\aurafolio-launcher\launcher.log`（超过 5 MB 轮转为 `.1`）；macOS 为 `~/Library/Application Support/aurafolio-launcher/launcher.log`；
- Tauri 实验版：`%APPDATA%\dev.aurafolio.desktop\launcher.log`（同样按 5 MB 轮转）；
- DSH Host：`<dsh home>\logs\startup-*.log`（默认 `%USERPROFILE%\.dsh\logs\`；macOS 为 `~/.dsh/logs/`）。

日志可能含本机路径、会话标题、端口等，外发前请自行检查。DSH 自身可能在 home 里维护匿名标识（例如 `.anonymous-user-id`），那属于 DSH 的官方行为；AuraFolio 插件不额外收集或上报。

**Tauri 数据目录与迁移**：实验性 Tauri 外壳使用 `%APPDATA%\dev.aurafolio.desktop` 保存窗口状态、设置、远程状态、未读标记、日志和可选下载的 cloudflared。首次启动会从 Electron 的 `%APPDATA%\aurafolio-launcher` 一次性导入启动器偏好、未读标记和 `extra-plugins.json`；Tauri 已有文件优先，之后两边不再同步，Electron 的登录项不导入。`host.json`、日志、WebView 缓存和 cloudflared 缓存不迁移。Tauri 在 Windows 上启动时清除一组 WebView2 缓存（磁盘缓存、Cache Storage、IndexedDB、Service Workers），保留 Cookie、localStorage 等其它数据。托盘开机自启写入当前用户 Run 项，`aurafolio://` 在 HKCU 注册；Tauri NSIS 卸载器会删除自己的 Run 值，并只在深链仍指向本安装时移除注册，用户数据默认保留；便携包没有卸载器，需手动清理。

**更新由你发起**：启动器不做后台静默更新，也不会在启动时检查更新。Windows 的 Electron 安装版可在托盘选择「检查更新…」，确认后才下载并运行 NSIS 安装器；安装前会先退出 dsh 与手机远程。实验性 Tauri 安装版也从托盘手动检查独立 feed，确认后才下载；它只停止本启动器启动的 Host 与手机远程，若安装器无法启动则恢复 Host 并保留当前版本。便携 zip 不会自动更新，仍按安装说明手动覆盖。两者都未获得 Authenticode 签名，首次安装或更新时可能触发 SmartScreen；Tauri 的 minisign 签名只用于应用内更新校验，不是 Authenticode。

## 5 版本与支持范围

- Electron 产品版本唯一来源：`launcher/package.json` 的 `version`；zip 名、NSIS 安装包名、更新 feed 的 `latest.yml` 与 `build-info.json` 都取这个值。Tauri 实验版的版本来源是 `launcher-tauri/tauri.conf.json`，必须与 `launcher-tauri/Cargo.toml` 一致；`aurafolio-tauri-feed` 的 `latest.json` 与安装器文件名取该版本。
- dsh 兼容范围：随包 `packages/bundle/package.json` 的 `engines.dsh`；推荐基线为 `launcher/known-good.json`（不等于精确锁）。启动器在启动时读取 `dsh --version`：区间内的其他版本直接沿用并记日志，区间外或读不出版本时才明确提示。
- 支持：Electron 版为 Windows x64、macOS arm64 / x64；Tauri 实验版当前只构建和发布 Windows x64。产物未获 Authenticode 签名，按平台安装说明绕过 Gatekeeper / SmartScreen。

## 6 文档

- Windows：[INSTALL-windows.md](INSTALL-windows.md)
- macOS：[INSTALL-macOS.md](INSTALL-macOS.md)
- Tauri 实验版：[launcher-tauri/README.md](https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/launcher-tauri/README.md)；更新器验证见 [2026-12-18-tauri-updater.md](evidence/2026-12-18-tauri-updater.md)（生产 feed 的 0.1.0 → 0.1.1 已验证），桌面细节与迁移见 [2026-12-18-tauri-parity.md](evidence/2026-12-18-tauri-parity.md)
- 仓库内：`docs/compat.md`（兼容映射）、`docs/acceptance.md`（验收表）、`docs/DELIVERY.md`（交付状态）、`docs/dev-loop.md`（开发内层循环）。
- 第三方组件与许可证：[THIRD-PARTY.md](THIRD-PARTY.md)。
