# Folio 原生更新：electron-updater + NSIS（2026-12-15）

状态：✅ 代码、配置、本地打包与单元检查通过；GitHub Release 发布与真实跨版本升级已在 2026-12-17 验证（见 [2026-12-17-folio-updater-0.1.3.md](2026-12-17-folio-updater-0.1.3.md)）。安装包仍未签名。

## 交付形态

- Windows Electron 版以 **NSIS 安装包**作为可更新产物，`electron-updater@6.8.11` 作为运行时依赖。
- 更新**只在托盘手动触发**：`检查更新…` → 发现新版确认下载 → 进度 → `立即重启并安装`。
  启动时后台不检查；DSH Web 设置页与手机/LAN 页面没有更新入口。
- 托盘入口只出现在**NSIS 安装版**：启动器用可执行文件旁的 `Uninstall <product>.exe`
  作为安装态判据；便携 zip/未安装的 `win-unpacked` 不显示入口（也避免 zip 承诺它做不到的原地更新）。
- `autoDownload=false`、`autoInstallOnAppQuit=false`、`allowPrerelease=false`、
  `disableWebInstaller=true`；NSIS 静默安装后重新启动应用。
- 安装交接顺序：停止手机远程 → 清定时器 → 结束 dsh 子树并等待退出 →
  `quitAndInstall(true, true)`。`before-quit` 在交接期间不再走 `app.exit(0)` 短路。
- 便携 zip 继续产出，作为手动回退产物；更新 feed 只发布 NSIS 安装包、blockmap 与 `latest.yml`。
- 稳定 feed：固定 tag `aurafolio-feed` 的 GitHub Release，使用 **generic** provider
  （`https://github.com/Ck-epsilon/Aura/releases/download/aurafolio-feed/`）。
  只在 `folio-v<version>` tag 或手动 `workflow_dispatch` 且 `publish_feed=true` 时更新；
  普通 main push 仍只发 `ci-win-<sha>` zip 预发布。

## 改动位置

- `launcher/update.js`：版本比较、offer 支持门、install guard、更新控制器与对话框。
- `launcher/main.js`：托盘入口/状态、任务栏进度、更新前停止 dsh、before-quit 守卫。
- `launcher/package.json` / `package-lock.json`：`electron-updater`、`nsis` + `zip` 目标、
  NSIS 命名、per-user/oneClick、generic publish 配置。
- `.github/workflows/aura-folio.yml`：feed 发布条件、tag/version 校验、NSIS/latest.yml 校验与
  exe → blockmap → manifest 上传顺序。
- 文档：`docs/PRODUCT.md`、`docs/INSTALL-windows.md`、`README.md`、`docs/acceptance.md`
  的更新入口与限制。

## 检查与构建

```powershell
node --check aura-folio/launcher/main.js
node --check aura-folio/launcher/update.js
node aura-folio/scripts/test-update.cjs
node aura-folio/scripts/test-bridge.cjs
node aura-folio/scripts/test-scope.cjs
node aura-folio/scripts/test-platform.cjs
node aura-folio/scripts/test-cloudflared-bundled.cjs
```

均通过；`scripts/test-update.cjs` 覆盖：

- semver 排序（含 prerelease）、offer 门、平台/打包支持门；
- NSIS 安装判据（`Uninstall <product>.exe`）与便携包关闭更新入口；
- `package.json` publish 配置与 feed 常量一致、NSIS/zip 目标、electron-updater 依赖；
- install guard：一次只允许一个交接，宿主未停机不能 `quitAndInstall`，失败可 reset 重试；
- 不支持的平台不会加载 electron-updater。

本地 `electron-builder` 构建成功（Windows x64，本地 Electron/NSIS 工具集；CI 使用正常下载）。
生成：

- `dist/installers/AuraFolio-Setup-0.1.2.exe`（SHA-256
  `F6788737942D4D9D23A8BEE4AD838978A7E9854A5DF6E289793CD4DEB11ACE61`）
- `dist/installers/latest.yml`（version 0.1.2；文件 SHA-512
  `lMwuZ1a9KLjIg+JEbeJi9MyXEE8YD8aIEFFmKhQEjo4yX3K5P464tjROL2PuIxIEfSypbPiuzLOzu2RPr39eyQ==`
  与 installer 一致）
- `dist/installers/AuraFolio-Setup-0.1.2.exe.blockmap`
- `dist/installers/AuraFolio-0.1.2-win.zip`（手动回退）
- `dist/installers/win-unpacked/resources/app-update.yml` 指向 generic
  `aurafolio-feed` feed，且包含 `electron-updater` 与 `update.js`。

## 仍未覆盖

- 安装包未签名（Authenticode `NotSigned`）；SmartScreen 流程未独立验证。当前更新完整性依赖
  HTTPS + electron-updater 的 SHA-512 校验，不提供发布者身份证明。签名状态见
  [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)。
- 便携 zip 不是自动更新目标，用户仍需手动安装一次 NSIS 版才能进入更新通道。
- Tauri 版尚未移植更新器（见 `launcher-tauri/README.md`）。

> 后续（2026-12-18）：Tauri 版更新器已在 0.1.1 实现并完成隔离验证，见
> [2026-12-18-tauri-updater.md](2026-12-18-tauri-updater.md)。本页保留当时 Electron 更新器的状态。
