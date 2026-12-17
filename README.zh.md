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
- **兼容区间**：`engines.dsh = ">=0.3.0-rc.1 <0.4.0"`——放行整个 0.3 线（含 0.3.0 正式版）；基线已在 0.3.0-rc.1 上核对。

### 从克隆安装

```powershell
$r = '<本仓库>\aura-folio\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\cardea" "$r\loop" "$r\memory" "$r\review" "$r\bundle"
```

子包必须显式添加：bundle 的 `link:` 依赖不会落到 profile 根，且只有 bundle 声明 `dsh.bundle`。

### 代码签名策略（Code signing policy）

AuraFolio 已向 SignPath Foundation 提交免费开源 Windows 代码签名申请（2026-12-17），目前正在等待审核，当前构建仍未签名。项目、角色、计划签名范围和发布流程见 [Code signing policy](aura-folio/docs/CODE_SIGNING_POLICY.md)。本地数据与网络行为见[隐私政策](aura-folio/docs/PRIVACY.md)，NSIS 安装包、便携产物与功能说明见[下载指南](aura-folio/docs/DOWNLOAD.md)。

### 产物

| 产物 | 做法 | 输出 |
|---|---|---|
| Tauri NSIS 安装器（实验） | 在 `aura-folio/launcher-tauri` 执行 `npx @tauri-apps/cli@2 build` | `target/release/bundle/nsis/*-setup.exe` |
| Tauri 免安装 zip | `aura-folio/scripts/package-tauri.ps1` | `aura-folio/release/*-win-x64.zip` |
| Electron NSIS 安装器（可更新） | 在 `aura-folio/launcher` 执行 `electron-builder --win --publish never`；CI 只从 `folio-v<version>` 发布稳定 feed | `aura-folio/dist/installers/AuraFolio-Setup-<version>.exe` |
| Electron 便携 dist/zip | 本地 `package.ps1` 或改动 `aura-folio/` 时 CI 构建 | `aura-folio/dist/AuraFolio` / GitHub 预发布 `ci-win-*` |

Tauri 安装器在安装根目录带 `packages/` 与 `docs/`，并内嵌 WebView2 引导程序。部分隔离 GUI 冒烟已通过（窗口启动、托盘、单实例聚焦、关窗隐藏）；真实 Host 与安装态冒烟尚未做，Tauri 外壳仍是实验性。功能完整度仍以 Electron 版为准。Electron NSIS 安装版的托盘有 **检查更新…**；便携 zip 仍需手动覆盖。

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
- Tauri 三件套（安装器、免安装 zip、bare exe）已构建，安装器做过静默安装验证：`packages/` 与 `docs/` 落在安装根目录、卸载可清干净。
- Tauri 状态：首启 profile/插件 bootstrap、托盘、单实例、关窗到托盘与首批文件桥 op 已进代码；隔离 stub-dsh 冒烟验证了窗口启动、托盘创建、单实例聚焦与关窗隐藏。尚未验证：外部 Host 防护、托盘菜单点击、真实 dsh Host、真实 dsh 上的首启 bootstrap、更新器、手机通路、其余文件桥 op，以及 NSIS 安装态的 GUI 冒烟。在补齐外部 Host 检测前，只应在隔离的 `AURAFOLIO_HOME` 下运行。当前分工见 [launcher-tauri/README.md](aura-folio/launcher-tauri/README.md)。

## 许可

[MIT](LICENSE)。AuraFolio 不是 DeepSeek 官方项目；DSH 按其自身条款分发，本仓库不包含它。
