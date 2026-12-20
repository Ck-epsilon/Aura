# Aura

[![license: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)

[English](README.md)

Aura 是 **AuraFolio** 的仓库：DSH（DeepSeek Harness）的 Windows 桌面外壳——一个接管 `dsh` 进程与窗口的启动器，加上一组把项目、回合、工具调用和主题做成一个产品的客户端插件。

AuraFolio 不重写聊天、工具、权限、会话存储：这些全部复用官方 DSH 实现，它只替换“怎么启动、怎么显示”。

---

## AuraFolio

- **外壳**：当前 Electron，迁移目标是 Tauri 2；仅支持 Windows。
- **插件**：项目栈（`rail`）、按类聚合的过程台账，接 DSH 工作步骤四模式（`cardea`）、工具卡（`tools`）、纸感主题（`theme`）、设置分节（`settings`）、输入框行为（`core`）。
- **宿主服务**：工作区记忆（append-only 原文 + 可重建索引）、会话内循环、独立审查（`/review` + `review_verdict`）。
- **前提**：用户机器上已有官方 DSH 及其依赖；AuraFolio 不打包 DSH。
- **兼容区间**：`engines.dsh = ">=0.3.0-rc.1 <0.4.0"`——放行整个 0.3 线（含 0.3.0 正式版）；推荐基线已在 0.3.0-rc.4 上核对，区间内的旧版（如 0.3.0-rc.1）仍直接沿用、不强制升级。

### 从克隆安装

```powershell
$r = '<本仓库>\aura-folio\packages'
dsh plugin --profile web add "$r\core" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\cardea" "$r\loop" "$r\memory" "$r\review" "$r\bundle"
```

子包必须显式添加：bundle 的 `link:` 依赖不会落到 profile 根，且只有 bundle 声明 `dsh.bundle`。

`web` 是浏览器版 `dsh web` 使用的 profile。AuraFolio 装进同一用户层，因此会话、凭据、pstack、模型与界面设置全部共享；旧 `aurafolio` profile 保留在磁盘上但不再使用，浏览器版的 Host 下次启动也会加载 AuraFolio。

### 代码签名策略（Code signing policy）

AuraFolio 已向 SignPath Foundation 提交免费开源 Windows 代码签名申请（2026-12-17），目前正在等待审核，当前构建仍未获得 Authenticode 签名。实验性 Tauri 更新 feed 另带 minisign 签名，只用于应用内更新校验，不是 Authenticode 签名。项目、角色、计划签名范围和发布流程见 [Code signing policy](aura-folio/docs/CODE_SIGNING_POLICY.md)。本地数据与网络行为见[隐私政策](aura-folio/docs/PRIVACY.md)，Electron 与实验性 Tauri 产物见[下载指南](aura-folio/docs/DOWNLOAD.md)。

### 产物

| 产物 | 做法 | 输出 |
|---|---|---|
| Tauri NSIS 安装器（实验） | 按 `launcher-tauri/README.md` 先准备 Caddy/cloudflared，再在 `aura-folio/launcher-tauri` 执行 `npx @tauri-apps/cli@2 build -- --locked` | `target/release/bundle/nsis/*-setup.exe` |
| Tauri 签名更新 feed（实验） | 工作流 tag `folio-tauri-v<version>` 或带 `publish_tauri_feed=true` 的手动触发；构建使用 `tauri.release.conf.json` 与仓库签名 secrets | 预发布 `aurafolio-tauri-feed`：`AuraFolio-Tauri-Setup-<version>.exe`、`.exe.sig`、`latest.json` |
| Tauri 免安装 zip | `aura-folio/scripts/package-tauri.ps1` | `aura-folio/release/*-win-x64.zip` |
| Electron NSIS 安装器（可更新） | 在 `aura-folio/launcher` 执行 `electron-builder --win --publish never`；CI 只从 `folio-v<version>` 发布稳定 feed | `aura-folio/dist/installers/AuraFolio-Setup-<version>.exe` |
| Electron 便携 dist/zip | 本地 `package.ps1` 或改动 `aura-folio/` 时 CI 构建 | `aura-folio/dist/AuraFolio` / GitHub 预发布 `ci-win-*` |

Tauri 安装器在安装根目录带 `packages/`、`docs/`、`known-good.json`、`caddy/` 与 `cloudflared/`，并内嵌 WebView2 引导程序。Tauri 外壳仍是实验性：隔离 Host 测试已覆盖启动、托盘显示/隐藏/重启/退出操作、单实例聚焦、关窗隐藏、崩溃退避与重连页、窗口状态保存/恢复；手机远程支持 cloudflared 隧道、隧道加局域网的自动模式、局域网模式与 IPv6 直连模式，官方 token/cookie 会话、Caddy helper、二维码配对、地址轮换、Windows 防火墙/UAC 计划、吊销与重连均有 Rust 集成测试覆盖，但真实 UAC/防火墙弹窗与真实手机尚未验证。NSIS 安装器已与 Electron 版并装/卸载验证；安装后的二进制在另一个 dsh Host 占用端口时显示 busy 页、未启动第二个 Host。无其它 Host 时由 Tauri 自己启动真实 dsh Host 仍待验证。功能完整度仍以 Electron 版为准。Electron NSIS 安装版的托盘有 **检查更新…**；Tauri 安装版另有面向独立实验 feed 的手动托盘更新；便携 zip 仍需手动覆盖。后续桌面补齐轮次已加入 cloudflared 运行期下载回退、IPv6 DDNS hostname 设置、Electron userData 一次性迁移、托盘开机自启、`aurafolio://` 深链注册、`extra-plugins.json` 与启动时 WebView2 选择性缓存清理；见 [Tauri 桌面细节验证](aura-folio/docs/evidence/2026-12-18-tauri-parity.md)。

### 源码结构

```
aura-folio/
  packages/        客户端插件 + 宿主插件（由 bundle 汇总）
  launcher/        Electron 启动器：拉起 dsh、窗口、托盘、手机远程（Caddy 反代）、文件桥
  launcher-tauri/  Tauri 2 外壳：NSIS 安装器、免安装 zip、源码构建
  preview/         工具卡与项目栈预览壳
  docs/            产品、架构、兼容映射、验收
  scripts/         打包与开发脚本
```

## 状态

- GitHub Actions 工作流 `aura-folio` 在改动时构建 Electron NSIS 安装器与便携 zip，并发布 `ci-win-*` 预发布。稳定更新 feed（`aurafolio-feed`）只在显式 `folio-v<version>` 标签或手动触发时发布；0.1.3 已发布到 feed，2026-12-17 完成了真实 `0.1.2 → 0.1.3` NSIS 升级验证（见[更新证据](aura-folio/docs/evidence/2026-12-17-folio-updater-0.1.3.md)）。
- 实验性 Tauri 更新 feed（`aurafolio-tauri-feed`）是独立的预发布。工作流只在显式 `folio-tauri-v<version>` 标签或带 `publish_tauri_feed=true` 的手动触发时发布 `AuraFolio-Tauri-Setup-<version>.exe`、对应的 `.exe.sig` 和 `latest.json`；minisign 签名只用于应用内更新校验，不是 Authenticode。该 feed 首次发布为 0.1.1（源 tag `folio-tauri-v0.1.1`），2026-12-18 已实测生产 feed 的 0.1.0 → 0.1.1 更新（见 [Tauri 更新器验证](aura-folio/docs/evidence/2026-12-18-tauri-updater.md)）。Tauri 安装版仅在用户从托盘选择 **检查更新…** 时访问该 feed。
- Tauri 三件套（安装器、免安装 zip、bare exe）已构建，安装器做过静默安装/卸载验证（含与 Electron 版并装）：`packages/` 与 `docs/` 落在安装根目录，Tauri 的安装身份与快捷方式独立于 Electron，卸载会删除安装目录。当前安装器与免安装 zip 还带有 `caddy/`、`cloudflared/` 与 `known-good.json`；这些资源的布局已核对，但尚未用带这些资源的新安装器重新做安装/卸载验证。
- Tauri 状态：首启 profile/插件 bootstrap、托盘、单实例、关窗到托盘、外部 Host 检测与 `host.json` 残留回收、窗口状态记忆、崩溃恢复与重连页、GUI 子系统发布日志、手动更新器，以及 Electron 文件桥的 op（`open`/`write` 按工作区范围校验，`read`/`stat` 与 Electron 版一样不检查范围）已进代码。更新器在安装前只停止本启动器拥有的 Host 与手机远程；安装器无法启动时恢复 Host；下载阶段校验与清单版本绑定的 minisign 签名，并在启动时与安装器启动失败后尽力清理匹配的过期更新临时目录。手机远程已支持 cloudflared 隧道、隧道加局域网的自动模式、局域网模式与 IPv6 直连模式，包含随包 Caddy helper 反代、DSH 官方 token/cookie 会话、二维码配对、Device Hub 吊销、重连、Host 生命周期钩子、稳定地址检测、地址轮换监视、按程序限定的 Windows 防火墙规则/UAC 流程与首扫判定；`ipv6-*` 桥 op 已接线，Caddy/helper/隧道/IPv6 集成测试均已通过。桌面补齐轮次已加入 cloudflared 运行期下载回退、IPv6 DDNS hostname、Electron userData 一次性迁移、托盘开机自启、`aurafolio://` 注册（收到的链接只记录并聚焦窗口）、`extra-plugins.json` 与启动时 WebView2 选择性缓存清理。NSIS 与免安装包也带上了所需二进制；`aura-folio` 工作流中的 Windows Tauri CI job 会先准备这些不提交的二进制，再测试启动器并构建、上传安装器；签名 feed 只在显式 tag 或手动触发时发布。隔离 Host 测试、崩溃/重连路径、窗口状态保存/恢复、真实 Host busy 路径以及上面的 NSIS 安装/卸载验证均已通过。尚未完成：无其它 Host 时由 Tauri 自己启动真实 dsh Host、在通知区域用鼠标实际点击托盘图标、真实 UAC/防火墙弹窗与真实手机验证，以及新迁移/自启/深链/DDNS/额外插件/WebView2 缓存清理/真实 cloudflared 下载/更新后临时目录清理的运行期验证。Electron 的 `--set-autostart=on|off` 与 `--self-check` headless 模式仍未移植。当前分工见 [launcher-tauri/README.md](aura-folio/launcher-tauri/README.md)。

## 许可

[MIT](LICENSE)。AuraFolio 不是 DeepSeek 官方项目；DSH 按其自身条款分发，本仓库不包含它。
