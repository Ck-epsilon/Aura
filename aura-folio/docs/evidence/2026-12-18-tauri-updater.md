# Tauri 更新器（T17）验证 — 2026-12-18

范围：Tauri 0.1.1 的安装版更新器（`tauri-plugin-updater` + minisign）。它只从托盘的手动「检查更新…」触发，下载和安装都要再次确认。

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
4. 同时运行的独立真实 DSH Host（`127.0.0.1:3080`）和 Electron 0.1.3 的 5 个进程均未中断；安装目录中用于测试的假 `powershell.exe` 也仍在，说明更新器没有按映像名误杀无关进程。
5. 更新器在临时目录留下 `AuraFolio Tauri-0.1.1-updater-*` 解压目录；当前版本不自动清理。

### 拒绝场景

| 场景 | 结果 |
|---|---|
| 清单版本 0.2.0，但下载地址指向签名的 0.1.1 安装器 | 下载阶段失败：`The update was signed for version 0.1.1 but the update endpoint announced version 0.2.0.` 应用保持 0.1.1，Host 未受影响 |
| 0.2.0 清单指向翻转一个字节的 0.1.1 安装器 | 下载阶段失败：`The signature verification failed`；应用保持 0.1.1，Host 未受影响 |
| 0.1.2 清单指向签名有效、但实际无法运行的 65,536 字节畸形载荷 | 安装器未启动（Windows 针对畸形载荷出现 16-bit 应用错误提示，ShellExecuteW 返回 `拒绝访问。 (os error 5)`）；更新流程报错，**恢复本启动器拥有的 Host**（日志出现 generation 3 与 `dsh ready`），应用保持 0.1.1；随后检查显示已是最新版本 |

最后一项验证的是**安装器启动失败**这一处回滚：更新器会在启动安装器失败后恢复 Host。安装器一旦开始执行，后续失败由 NSIS 自身处理，不再处于 Tauri 的自动回滚范围内。

实验环境中的检查/下载/安装错误都写入了 `launcher.log`；实验日志没有进入仓库。

## 边界与后续

- Tauri 的 minisign 签名只用于应用内更新校验，不是 Windows Authenticode；安装器仍可能触发 SmartScreen。签名范围见 [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)。
- 便携版没有应用内更新入口；更新方式是手动替换 zip。
- 生产 feed `aurafolio-tauri-feed` 的 0.1.0 → 0.1.1 实测结果将补记于此节：**待 0.1.1 发布后补记**。

## 生产 feed E2E

待 0.1.1 发布后补记。
