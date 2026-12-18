# Tauri 更新器（T17）验证 — 2026-12-18

范围：Tauri 0.1.1 的安装版更新器（`tauri-plugin-updater` + minisign）。它只从托盘的手动「检查更新…」触发，下载和安装都要再次确认。

> **时点说明**：本文记录 T17 的 0.1.1 验证，当时构建不会清理更新器临时目录。后续工作树已经加入启动时及安装器启动失败后的 best-effort 清理（当前 `cargo test --locked` 为 122 passed）；真实成功升级后的下一启动清理尚未端到端验证。变更细节见 [Tauri 桌面细节验证](2026-12-18-tauri-parity.md)。

## 构建产物

实验环境用 Tauri CLI **2.13.1** 和一把**临时** minisign 密钥（不是生产密钥，未入库）构建 `AuraFolio Tauri_0.1.1_x64-setup.exe`。Tauri 2.13.1 的 NSIS 更新签名直接签原始 Setup EXE，并在旁边生成 `.exe.sig`；没有 `.nsis.zip` 或单独的 updater 目录。

| 项 | 值 |
|---|---|
| 安装器 | `AuraFolio Tauri_0.1.1_x64-setup.exe` |
| 大小 | 32,160,556 字节 |
| SHA-256 | `D3D91565F25E3964A387F5A89DD3460F2BFE0D270A7AD82DD95475C3DC3B1626` |
| 签名 | 同目录 `.exe.sig`；trusted comment 含 `version:0.1.1` |
| 单元测试 | `cargo test --locked`：83 passed，0 failed |

实验 feed 使用与生产相同的发布文件名变换（`AuraFolio Tauri_<ver>_x64-setup.exe` → `AuraFolio-Tauri-Setup-<ver>.exe`）；改名后的文件仍通过签名校验。实验 feed 只监听本机 HTTP，且只用于隔离验证，**不能发布**。

## 验证结果

### 成功升级

在隔离的 dsh home、dsh Host 替身和安装版 0.1.0 中，通过托盘「检查更新…」从实验 feed 升级到 0.1.1：

1. 检查发现 0.1.1，确认后下载 32,160,556 字节，再确认安装。
2. 安装前日志出现 `updater: stopping launcher-owned dsh and phone remote before install`。
3. 旧 0.1.0 进程退出；Tauri 安装器完成安装；新的已安装 `aurafolio.exe` 为 0.1.1 并正常启动，生成 `tray ready`、`dsh ready; opening window`。
4. 同时运行的独立真实 DSH Host（`127.0.0.1:3080`）和 Electron 主进程均未中断；安装目录中用于测试的假 `powershell.exe` 也仍在，说明更新器没有按映像名误杀无关进程。
5. 当次 0.1.1 构建在临时目录留下 `AuraFolio Tauri-0.1.1-updater-*` 解压目录；当时构建不自动清理，后续已加入清理（见顶部时点说明）。

### 拒绝场景

| 场景 | 结果 |
|---|---|
| 清单版本 0.2.0，但下载地址指向签名的 0.1.1 安装器 | 下载阶段失败：`The update was signed for version 0.1.1 but the update endpoint announced version 0.2.0.` 应用保持 0.1.1，Host 未受影响 |
| 0.2.0 清单指向翻转一个字节的 0.1.1 安装器 | 下载阶段失败：`The signature verification failed`；应用保持 0.1.1，Host 未受影响 |
| 0.1.2 清单指向签名有效、但实际无法运行的 65,536 字节畸形载荷 | 安装器未启动（Windows 针对畸形载荷出现 16-bit 应用错误提示，ShellExecuteW 返回 `拒绝访问。 (os error 5)`）；更新流程报错，**恢复本启动器拥有的 Host**（日志出现 generation 3 与 `dsh ready`），应用保持 0.1.1；随后检查显示已是最新版本 |

最后一项验证的是**安装器启动失败**这一处回滚：更新器会在启动安装器失败后恢复 Host。安装器一旦开始执行，后续失败由 NSIS 自身处理，不再处于 Tauri 的自动回滚范围内。

实验环境中的检查/下载/安装错误都写入了 `launcher.log`；实验日志没有进入仓库。

## 生产发布（0.1.1）

生产 feed 为固定的预发布 `aurafolio-tauri-feed`。0.1.1 的源 tag 是 `folio-tauri-v0.1.1`，main [run 50137911511](https://github.com/Ck-epsilon/Aura/actions/runs/50137911511) 在提交 `b17fd34` 上整体成功；tag [run 50139363564](https://github.com/Ck-epsilon/Aura/actions/runs/50139363564) 整体成功，Windows Tauri job 用时 6m46s，`cargo test --locked` 为 **83 passed，0 failed**，并发布 [release](https://github.com/Ck-epsilon/Aura/releases/tag/aurafolio-tauri-feed)（`prerelease=true`、`draft=false`，发布时间 `2026-12-17T19:39:31Z`）。tag run 的 package job 按配置跳过。

| 资产 | 大小（字节） | SHA-256 |
|---|---:|---|
| `AuraFolio-Tauri-Setup-0.1.1.exe` | 32,291,644 | `aaaa06c8e0ca3eaaea8310d59c22c4daaa9a8e632c488a9bc63e1f81931bf229` |
| `AuraFolio-Tauri-Setup-0.1.1.exe.sig` | 448 | `3e4d4b3956cf04e57a75a872735fef41c07c41a14f746a7e8e25ddf0544c2d72` |
| `latest.json` | 1,697 | `ea6a9726c838c17ca08cb5d75d668143c05bd3ab81932a735a10d0339962c25e` |

- 下载的三个资产 SHA-256 与 GitHub asset digest 一致。`latest.json` 的版本为 0.1.1，`windows-x86_64-nsis` 与 `windows-x86_64` 指向同一 URL 和签名，签名与 `.exe.sig` 一致；trusted comment 含 `file:AuraFolio Tauri_0.1.1_x64-setup.exe` 与 `version:0.1.1`，minisign 密钥 ID 与内置生产公钥一致。
- 安装器与安装后的 `aurafolio.exe` 都没有 Authenticode 签名（`NotSigned`）。这是与 minisign 不同的签名层。

## 生产 feed E2E

基线是本地以生产配置（生产 feed URL 与生产 minisign 公钥）构建的 0.1.0 安装版，不是 GitHub feed 的资产；该 feed 首次发布只包含 0.1.1，所以 0.1.0 基线来自本地构建。验证在隔离的 dsh home 和受控 Host 替身中进行，安装目录放入测试用假 `powershell.exe`；同时保持真实 `:3080` Host 与 Electron 运行。没有用实体鼠标点击通知区域托盘图标：菜单中存在且启用的「检查更新…」通过向托盘窗口投递与菜单项相同的 `WM_COMMAND`（命令 ID 1003）触发。

结果：

1. 检查更新：日志出现 `updater: checking for updates` 和 `updater: v0.1.1 available (running v0.1.0)`；对话框显示当前 v0.1.0、可用 v0.1.1。
2. 点「下载更新」后，日志记录下载并完成 32,291,644 字节；第二个对话框说明 v0.1.1 已下载完成并通过签名校验。
3. 点「立即重启并安装」后，日志出现 `updater: installer launch starting` 与 `updater: stopping launcher-owned dsh and phone remote before install`；旧 0.1.0 进程及其 Host 替身退出，安装器从更新器临时目录运行，随后出现新 0.1.1 进程的 `tray ready` 与 `dsh ready; opening window`。
4. 安装后的 `aurafolio.exe` 版本为 0.1.1；二进制含生产 feed 端点与生产公钥，不含实验用的本地端点。`host.json` 指向更新后的启动器所属 Host，隔离 home 的标记文件哈希未变，`profiles/` 仍在。
5. 真实 `:3080` Host 与 Electron 主进程在更新前后保持同一 PID，4 个 Electron 进程都没有重启；假 `powershell.exe` 也仍在，说明更新器没有按映像名误杀无关进程或安装目录里的其它文件。
6. 更新后再次触发检查，对话框显示「当前已是最新版本（v0.1.1）」，日志出现 `updater: already up to date`。
7. 当次 0.1.1 构建在临时目录留下 `AuraFolio Tauri-0.1.1-updater-*`，其中仍有安装器；当时构建不自动清理，后续已加入清理（见顶部时点说明）。

## 边界与后续

- minisign 只用于应用内更新校验，不是 Windows Authenticode；安装器和安装后的 exe 都没有 Authenticode 签名，SmartScreen 可能提示。SignPath 仍未接入。签名范围见 [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)。
- 安装器一旦开始执行，后续失败由 NSIS 自身处理，不在 Tauri 的自动回滚范围内；已验证的回滚点是安装器无法启动。
- 当次 0.1.1 构建会在临时目录留下 `AuraFolio Tauri-<ver>-updater-*`（本次包含安装器），当时不自动清理；后续工作树在启动时以及安装器启动失败后清理匹配的过期目录，仍被占用时留待下次启动重试，成功升级后的下一启动清理尚未端到端验证。
- 便携版没有应用内更新入口；更新方式仍是手动替换 zip。
- 生产 feed 是固定预发布，且公开 feed 的第一个 Tauri 资产就是 0.1.1。0.1.0 → 0.1.1 的验证使用了本地生产配置构建的 0.1.0 基线，不能据此声称公开渠道存在过 0.1.0 资产。
- 本次实测不覆盖实体托盘鼠标点击、真实 dsh Host（由受控替身驱动）、真实 UAC/SmartScreen，以及无其它 Host 时由 Tauri 启动真实 Host；这些仍属其它验证缺口。
