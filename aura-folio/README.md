# AuraFolio

> DSH（DeepSeek Harness）的桌面使用方式：官方 Web UI + 一组客户端插件 + 自带启动器。
> A Windows desktop shell and UI layer for [DeepSeek Harness](https://github.com/deepseek-ai).

> **新的 Folio 方向（2026-12-19）：** AuraFolio 的存量外壳与插件保持原有职责。Folio 新工作转向 DSH **之外**的总体层：长期总体目标、独立执行与核验安排、证据和未知的显式管理；执行、工具、权限、设置和远程仍复用 DSH 官方实现。见[总体设计](docs/FOLIO-OUTER-SYSTEM.md)。旧 `packages/folio` 纯 mock 已降为试验原型，不是该层运行时。

- **不重写**聊天、工具、权限、会话存储：全部复用官方实现，只替换显示形态与启动方式。
- **一个安装单元**：`@aurafolio/bundle`，profile 只选它，插件行由它汇总。
- **可跟随**：DSH 升级时只改命中槽位所属的包，映射表见 [`docs/compat.md`](docs/compat.md)。

> 非官方项目，与 DeepSeek 官方无隶属关系。需要先安装官方 DSH。

## 它提供什么

| 包 | 作用 |
|---|---|
| `@aurafolio/rail` | 项目栈：工作区即项目、会话即卡片；左栏入口、会话头 chip、手机远程面板 |
| `@aurafolio/cardea` | 过程台账：按类聚合工具/推理/上下文，接 DSH 工作步骤四模式，含程序子调用与失败统计 |
| `@aurafolio/tools` | 工具卡：read / bash / pwsh / edit / write / apply_patch 的展示形态 |
| `@aurafolio/theme` | 纸感主题：令牌覆盖 + 字体 |
| `@aurafolio/settings` | 「设置 → AuraFolio」分节 |
| `@aurafolio/core` | 输入框行为与共享小工具 |
| `@aurafolio/loop` | 会话内循环：回合之间投递提示词（Host 侧） |
| `@aurafolio/memory` | 工作区记忆：append-only 原文日志 + 可重建索引（Host 侧） |
| `@aurafolio/review` | 独立审查：`/review` + `review_verdict`（Host 侧） |

## 目录

```
packages/       客户端插件与 Host 插件（bundle 汇总）
launcher/       Electron 启动器：拉起 dsh、抓 URL、建窗、托盘、手机远程（Caddy 反代）、文件桥
launcher-tauri/ Tauri 2 工程（实验）：首启、托盘、文件桥、手机远程（隧道/自动/局域网/IPv6 直连）、cloudflared 运行期下载回退、minisign 更新器（0.1.1）、Electron userData 一次性迁移、IPv6 DDNS、开机自启、`aurafolio://` 深链、`extra-plugins.json` 与启动时 WebView2 缓存清理已接入；Electron 的 headless 模式尚未移植
preview/        工具卡与项目栈预览壳（mock module loader，加载真实 client.js）
docs/           产品、架构、兼容映射、验收表
scripts/        打包与开发脚本
```

## 要求

- Windows 10/11（当前版本仅支持 Windows）。
- 运行源码：Node ≥ 24.22.3（或 26.13.1+）。
- 官方 DSH：`engines.dsh = ">=0.3.0-rc.1 <0.4.0"`；推荐基线为 0.3.0-rc.4，放行整个 0.3 线（含 0.3.0 正式版）。区间内的旧版（如 rc.1）仍直接沿用，不强制升级。

## 安装（源码）

```powershell
$r = '<this repo>\packages'
dsh plugin --profile web add "$r\core" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\cardea" "$r\loop" "$r\memory" "$r\review" "$r\bundle"
```

子包必须显式添加（bundle 的 `link:` 依赖不会自动落到 profile 根）；子包不声明 `dsh.bundle`，因此只作为普通依赖安装，只有 bundle 成为 profile 层。

`web` 是浏览器版 `dsh web` 使用的 profile。AuraFolio 默认不再新建独立的 `aurafolio` profile，而是与浏览器共用同一用户层，保留已有的 pstack、模型与界面设置；装完后浏览器版 Host 重启也会加载 AuraFolio。旧 `aurafolio` profile 留在磁盘上但不再使用。

DSH home 也共用：Electron 与 Tauri 启动器优先使用 `~/.dsh`（或显式 `DSH_HOME`）；只有 `~/.dsh` 不存在、旧 Folo home 非空且确认没有其他 DSH Host 时，才会把旧 home 直接 rename 采用为 `~/.dsh`，迁移失败则保留旧 home。不会复制或留下两份可写的会话状态。

## 运行

```powershell
$env:AURAFOLIO_HOME = '<home>'      # 可选；省略时共用 ~/.dsh（也识别 DSH_HOME）
node scripts\prepare-cloudflared.cjs win32-x64   # 在仓库根目录运行；二进制不随源码提交
node scripts\prepare-caddy.cjs win32-x64         # 同上；缺失时手机远程无法启动
cd launcher
node_modules\electron\dist\electron.exe .
```

两个准备脚本在 `aura-folio/scripts/` 下，按平台目标下载并校验二进制；Electron 打包由 `scripts/package.ps1` 调用，Tauri 构建与 CI 也要求这两个文件（命令见 `launcher-tauri/README.md`，CI 自动准备）。

关窗 = 缩到托盘；要结束进程用托盘菜单的「退出」。

## 升级 DSH

1. `npm view @deepseek-ai/dsh dist-tags` 看版本；确认 Node 满足官方要求；
2. 读目标版本的 `docs/upgrade-guide/v<当前版本>/`，按 [`docs/compat.md`](docs/compat.md) 的插槽表筛条目；
3. 只改命中包；
4. 跑 [`docs/acceptance.md`](docs/acceptance.md) 全表；
5. 更新 `launcher/known-good.json`（推荐基线、Node、pnpm）与 `docs/compat.md`；若新版本超出 `engines.dsh`，同时更新相关包的 `engines.dsh`（启动器的支持区间取 bundle 的值）并复测。

## 已知限制

- 同一台机器同一时间只应运行一个 dsh Host：两个 Host 会让 `/api/session/create` 返回 403。AuraFolio 的 Electron 与 Tauri 外壳都会在启动前检测已有 Host，并停在带端口号的 busy 页；请不要在 AuraFolio 运行时再手动启动浏览器版 `dsh web`。
- 官方 `sidebar` 只向占位者提供 `{collapsed,width,drawer}`，替换会带走设置/搜索/会话行，因此采用**全局面板 + 侧栏入口**，不替换官方左栏。
- 便携包体积较大（Electron 运行时 + 随包 cloudflared + Caddy）。
- 托盘内更新只支持 Windows NSIS 安装版；便携 zip 仍需手动覆盖。Electron 与 Tauri 安装版都只在托盘手动触发更新，启动时不会后台检查；Tauri 使用独立的 `aurafolio-tauri-feed`，载荷额外带 minisign 签名（绑定版本），但这仍不是 Authenticode 签名，SmartScreen 会提示。

## 路线图

- 启动器迁移到 Tauri 2（Rust），先瘦身再换壳；Electron 版手机远程已把登录/设备管理交给 DSH 官方 token provider 与设备目录，folio 只保留 Caddy 反代与通路（IPv6 直连 / cloudflared 隧道 / 局域网探测）。Tauri 版已接入同一官方 token/cookie 会话、Caddy 反代与隧道/自动/局域网/IPv6 直连通路，以及首启 profile/插件 bootstrap、托盘、单实例、外部 Host 检测、文件桥（含 `open`/`read`/`write`/`stat`）、窗口状态记忆、崩溃退避与重连页、GUI 发布日志与更新器；IPv6 直连的自动化测试已覆盖检测、防火墙/UAC 计划、地址轮换与首扫判定，但真实 UAC/防火墙弹窗与真实手机尚未验证。2026-12-18 又接入 cloudflared 运行期下载回退、IPv6 DDNS hostname、Electron userData 一次性迁移、托盘开机自启、`aurafolio://` 深链、`extra-plugins.json` 与启动时 WebView2 选择性缓存清理；这些功能的自动化测试已通过，真实启动器中的迁移/自启/深链/缓存/下载效果尚未运行验证。仍缺 Electron 的 `--set-autostart=on|off` / `--self-check` headless 模式。
- 一键检查并安装更新：Electron 版已接入 `electron-updater` + NSIS，稳定更新源为 GitHub Release `aurafolio-feed`（以 `folio-v<version>` 标签或手动 `publish_feed=true` 发布；启动时不检查，托盘手动触发）；0.1.3 的 feed 发布与真实 `0.1.2 → 0.1.3` 升级已验证（见 [更新证据](docs/evidence/2026-12-17-folio-updater-0.1.3.md)）。Tauri 版已接入 `tauri-plugin-updater` + NSIS，更新源是独立的 `aurafolio-tauri-feed`（以 `folio-tauri-v<version>` 标签或手动 `publish_tauri_feed=true` 发布；启动时不检查）；安装前只停止本启动器拥有的 Host 与手机远程，安装器启动失败时恢复 Host；载荷签名绑定版本，只用于应用内更新校验。生产 feed 的 0.1.0 → 0.1.1 已实测通过（见[证据](docs/evidence/2026-12-18-tauri-updater.md)）。

## 许可

[MIT](LICENSE)。非官方项目；DSH 本身按其自身许可分发，本仓库不包含其代码。
