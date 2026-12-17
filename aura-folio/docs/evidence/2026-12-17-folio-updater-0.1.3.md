# Folio 更新器：0.1.3 feed 与真实 0.1.2 → 0.1.3 NSIS 升级（2026-12-17）

状态：✅ GitHub Release feed 发布与真实跨版本 NSIS 升级通过。安装包仍为 Authenticode `NotSigned`；签名状态见 [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)。

## 发布与 CI

- 发布提交：`bcd81636e566b5a86228d8fc8f10786a98d63baa`（`release(aura-folio): 0.1.3`），tag `folio-v0.1.3`。
- `aura-folio` workflow 成功：
  - main：run `50063731961`，commit `bcd8163`；
  - tag：run `50063740883`，ref `folio-v0.1.3`。
- 稳定 feed `aurafolio-feed` 的 0.1.3 资产：
  - `AuraFolio-Setup-0.1.3.exe`：115,599,740 bytes，SHA-256 `e14be55289c3c4aa8dd26f6612cb0934c203c45e9ec4237d1ef5064f194a967b`；
  - `latest.yml`：version `0.1.3`，releaseDate `2026-12-17T13:29:54.921Z`，SHA-512 `Z0HjDKbqeoNVK0EmwebH+bkY9CuECgr3/UBUR64G+vPs8jY2TlggQuLkCncOuyIaLCQws1Ez+zUDIcp6lSBkcA==`；
  - 同一 release 仍保留 0.1.2 installer（115,599,706 bytes，SHA-256 `8f74d344af5833f353267eb99095517eb010a9e9432159016438314e164ce069`），作为差分下载的旧版本。
  - 资源列表：<https://github.com/Ck-epsilon/Aura/releases/tag/aurafolio-feed>。

## 测试条件

- Windows 11（build 26300），AuraFolio Electron 33.4.11，NSIS per-user 安装态。
- 更新前：ProductVersion `0.1.2.0`、FileVersion `0.1.2`。环境里已有一个独立的 DSH Host 监听 `:3080`（不是 AuraFolio 的子进程），AuraFolio 因检测到它而显示 busy 页。更新交接必须只停止自己的 dsh 子进程，不能中断这个 Host。
- 更新只由托盘手动触发；`autoDownload=false`、`autoInstallOnAppQuit=false`。

## 实测时间线

日志时间戳为 UTC；括号中为本地 UTC+8。

| 本地时间（日志 UTC） | 动作与结果 |
|---|---|
| 21:37:22–24（13:37:22–24） | 托盘 `检查更新…`；日志 `Checking for update`、`Found version 0.1.3 (url: AuraFolio-Setup-0.1.3.exe)`。 |
| 21:37:24 | 原生对话框 `发现新版本 0.1.3`，当前版本 `0.1.2`；按钮 `下载并更新` / `稍后`。 |
| 21:38:41（13:38:41） | 选择下载。日志 `Downloading update from AuraFolio-Setup-0.1.3.exe`；尝试差分下载（旧 0.1.2 blockmap → 新 0.1.3 blockmap），计算 25 个 changed blocks，预计只需下载约 533.74 KB。多段 Range 预检收到 HTTP 501，日志 `Cannot download differentially, fallback to full download`，随后整包下载。 |
| 21:39:25（13:39:25） | 下载完成：日志 `New version 0.1.3 has been downloaded`、`downloaded 0.1.3`。缓存中的 `AuraFolio-Setup-0.1.3.exe` 为 115,599,740 bytes，SHA-256 与 GitHub 资产一致；Authenticode 为 `NotSigned`。 |
| 21:39:25 后 | 原生对话框标题 `AuraFolio 更新`，正文 `更新 0.1.3 已下载完成`；按钮 `立即重启并安装` / `稍后`。 |
| 21:41:01（13:41:01） | 选择 `立即重启并安装`。日志 `Install on explicit quitAndInstall`、`isSilent: true, isForceRunAfter: true`、`Executing: <cached installer> --updated,/S,--force-run`。 |
| 21:41:26–32（13:41:26–32） | NSIS 静默安装后新进程启动；日志 `platform: win32 · electron 33.4.11`、`tray ready`、`another dsh host is running on port(s) 3080; not starting a second one`。 |

验证后的状态：

- 安装 exe：ProductVersion `0.1.3.0`、FileVersion `0.1.3`，大小 188,784,128 bytes；卸载项 `AuraFolio 0.1.3`（DisplayVersion `0.1.3`）。
- 0.1.2 的 AuraFolio 进程已全部退出；0.1.3 重新启动了一套进程，主窗口重新出现。
- 独立的 `:3080` DSH Host 在更新前、安装中和重启后始终由同一个 node.exe 进程持有，DSH Web 会话没有中断；新 AuraFolio 启动时检测到它，未启动第二个 Host，继续停在 busy 页。
- 安装后的 `resources/app-update.yml` 仍指向 generic provider `https://github.com/Ck-epsilon/Aura/releases/download/aurafolio-feed/`。
- 安装包仍是 Authenticode `NotSigned`；本次没有覆盖 SmartScreen 提示流程或安装包签名校验。

## 结论

- 真实 NSIS 覆盖升级链路（发布 feed → 托盘检查 → 下载 → electron-updater 的 SHA-512 校验 → 安装交接 → NSIS 静默安装 → 重新启动）已通过；更新期间没有中断独立 Host。
- GitHub Release CDN 对多段 Range 预检返回 HTTP 501 时，electron-updater 自动回退到整包下载；当前 feed 会走这条兼容路径，不影响最终的 SHA-512 校验。
- 仍未覆盖：Authenticode 签名与 SmartScreen（见 [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)），以及 Tauri 版更新器。

> 后续（2026-12-18）：Tauri 版更新器已在 0.1.1 实现并完成隔离验证，见
> [2026-12-18-tauri-updater.md](2026-12-18-tauri-updater.md)。本页保留 Electron 0.1.3 升级验证的当时结论。

## 相关

- 更新器实现与本地构建：[2026-12-15-folio-updater.md](2026-12-15-folio-updater.md)
- 验收表：[../acceptance.md](../acceptance.md)
