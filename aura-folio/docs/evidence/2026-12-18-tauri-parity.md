# Tauri 桌面细节与迁移验证（2026-12-18）

状态：🟡 自动化测试与未启动应用的构建验证通过；真实启动器中的迁移、自启、深链、缓存和 cloudflared 下载尚未做端到端验证。安装包仍无 Authenticode 签名，见 [代码签名政策](../CODE_SIGNING_POLICY.md)。

本页覆盖 T22 手机远程之后的桌面补齐轮次：cloudflared 运行期下载回退、更新器临时目录清理、IPv6 DDNS hostname、Electron userData 一次性迁移、开机自启、`aurafolio://` 深链、`extra-plugins.json` 和启动时 WebView2 缓存清理。上一轮见 [Tauri 手机远程验证](2026-12-18-tauri-remote.md)，更新器见 [Tauri 更新器验证](2026-12-18-tauri-updater.md)。

## 验证边界

- 本轮没有启动 Tauri 或 Electron 应用、Folio、安装器或 GUI，也没有启动真实 dsh Host 或真实 cloudflared。没有访问真实 GitHub Release，没有执行 UAC、修改本机防火墙，也没有真实安装、卸载、升级或写入本机 HKCU Run/Classes。
- `cargo test --locked` 的既有远程测试会启动随包的 Caddy 与 Node 假 cloudflared；新增 cloudflared 下载测试只用本机 `tiny_http` mock，不联网。测试不执行新下载的 cloudflared。
- 没有运行构建出的 `aurafolio.exe`、`AuraFolio Tauri_0.1.1_x64-setup.exe` 或便携包；没有验证登录项随 Windows 启动、协议处理器被系统调用或 WebView2 缓存的实际清理效果。

## 接入内容

- **启动顺序**：日志 → Electron 迁移 → 清理更新器临时目录 → 注册深链 → 恢复窗口状态 → 解析 home → 启动 Host/远程/桥 → 建窗并安排缓存清理 → 托盘 → 启动 Host。迁移和更新目录清理因此发生在读取窗口状态、设置与远程状态之前。
- **Electron userData 一次性迁移**（`src/migration.rs`）：从 Electron 的 `%APPDATA%\aurafolio-launcher` 导入到 Tauri 的 `%APPDATA%\dev.aurafolio.desktop`。导入窗口几何、`remote6.hostname` 到 `settings.json`、远程偏好（`remotePref`/`remoteMode`/`direct6`/`remoteLanPort`）到 `remote-state.json`、`unread.json` 和 `extra-plugins.json`；Tauri 已有文件优先，不覆盖。有效配对只接受 36 位小写十六进制值；Electron 旧形态只有 `remotePref`+`direct6` 而没有 `remoteMode` 时导入为 `direct6`。Electron 的 `autoStart` 不导入，因为登录项指向 Electron exe。`host.json`、日志、WebView 缓存、cloudflared 缓存和安装目录不复制。源目录存在 `window-state.json`、`unread.json`、`extra-plugins.json` 中任一文件，且复制没有失败、窗口状态读取没有非“文件不存在”错误时写 `electron-migration.json`，之后不再导入；只有损坏窗口状态时也会写标记。损坏的窗口状态会记录并跳过，不阻断其它文件。非“文件不存在”的窗口状态读取错误会记为失败，仍导入 `unread.json`/`extra-plugins.json`，但不写标记，以便修复后重试；有对应测试。
- **设置与 DDNS**（`src/settings.rs`、`src/ipv6.rs`）：`settings.json` 的字段名与 Electron 相同，包含 `autoStart` 和嵌套的 `remote6.hostname`。非空主机名使 IPv6 入口和二维码使用 `http://<hostname>:<port>`；规范化去掉首尾空白、一个 `http://` 或 `https://` 前缀和尾部 `/`，主机名大小写保留。构造远程服务时读取并缓存该主机名；初始 IPv6 入口和 10 秒地址守护都使用这份缓存。地址轮换不改写 URL，也不更新外部 DDNS 记录。启动器没有设置 UI，手改文件后需重启；运行期不重读文件，也不跟随 Electron 的后续修改。
- **开机自启**（`src/autostart.rs`）：托盘复选项读取 `settings.json`。当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的值名为 `AuraFolio Tauri`，与 Electron 的登录项不同名；底层 `auto-launch` 开启时还会写 `StartupApproved\Run` 的同名审批值（若键存在）。Windows 直接以 `auto-launch` 的 `CurrentUser` 模式启用和停用，避免 `tauri-plugin-autostart` 默认的 `Dynamic` 模式在提权运行时先写 HKLM、之后非提权卸载无法清理；其它平台仍用插件。启动时不按注册表或任务管理器状态校正。OS 调用失败仍保存偏好并勾选，只写日志。更新安装待完成期间托盘菜单动作被忽略，若自启复选项已被原生点击改变则回退到已保存值。便携版移动后需重新切换。
- **`aurafolio://` 深链**（`src/main.rs`、`tauri.conf.json`）：scheme 配置在 `tauri.conf.json`。生成的 NSIS 安装器会在安装时写协议注册；Tauri 启动时再调用 deep-link 的 `register_all`。第二实例的参数先交给 deep-link 插件；冷启动只记录初始链接，运行中或第二实例的链接事件记录后聚焦窗口，不执行链接中的动作。注册失败只记日志。Electron 和 Tauri 共用同一 scheme，最后由安装器或启动注册写入的一方成为 handler。
- **`extra-plugins.json`**（`src/bootstrap.rs`）：按资源目录、再按 Tauri app data 读取 JSON 字符串数组；每项是插件包目录。相对路径相对声明它的文件目录解析（Electron 旧行为相对工作目录，这是有意差异）。随包插件优先，按包名和 canonical/词法路径去重；无效 JSON、非数组、非字符串项与无效包只记日志跳过。不随发布包提供静态文件。
- **WebView2 缓存清理**（`src/webview_cache.rs`，仅 Windows）：启动后为 Tauri 主窗口安排一次 `ICoreWebView2_13::Profile` → `ICoreWebView2Profile2::ClearBrowsingData`，掩码 `0x8112` 对应磁盘缓存、Cache Storage、IndexedDB 和 Service Workers；保留 Cookie、localStorage 等其它数据。清理异步执行，失败只记日志；首次 Host 导航最多等 3 秒，超时后照常导航，不阻塞 Host 启动。
- **cloudflared 下载回退**（`src/remote.rs`）：启动隧道时依次使用随包资源、`<app data>/tools/cloudflared[.exe]` 缓存和 GitHub 下载。Windows x64/arm64 与 macOS arm64/x64 使用与 Electron 相同的 Release 文件映射，其它平台明确报错。缓存要求文件至少 20 MiB，非 Windows 还要求可执行位。下载使用 `ureq` 的 TLS，20 秒连接、30 秒读写超时，最多 10 次重定向，只接受 HTTP 200。内容流式写入同目录临时文件，在下载前、每次 64 KiB 读取前和下载完成后检查取消；Windows 的 exe 校验后 rename 替换，macOS 的 tgz 由系统 `tar` 解包到缓存目录，Unix 设置可执行位。失败或取消会清理临时文件，不留下下载中的缓存名；`tunnel` 模式启动失败，`auto` 模式仍可回退局域网入口。
- **更新器临时目录清理**（`src/updater.rs`）：启动时以及更新安装器启动失败时，删除临时目录下名称以 `AuraFolio Tauri-` 开头且含 `-updater-` 的文件和目录。只匹配本应用，跳过符号链接与 Windows 重解析点；仍被安装器占用时记录并留待下次启动。更新器成功启动安装器后进程退出，成功升级后的下一启动清理未端到端验证。
- **DSH home 解析**：非空 `AURAFOLIO_HOME` → 存在的 `~/.dsh` → 非空 Tauri app-owned `dsh-home` → 存在的 Electron 旧 home `%APPDATA%\AuraFolio\dsh-home` → 新建 Tauri app-owned home。

## 自动化验证

测试前置与命令：

```powershell
$env:TMP = '<可写的临时目录>'
$env:TEMP = $env:TMP
cd aura-folio\launcher-tauri
cargo test --locked
cargo check --locked --tests
cargo fmt --check
node ..\scripts\test-tauri-updater-manifest.cjs
```

结果（本机，2026-12-18）：

- `cargo test --locked`：**122 passed，0 failed**；`cargo fmt --check`、`cargo check --locked --tests` 和 Node 清单测试均通过。本轮本机需将 `TMP`/`TEMP` 指向工作区内可写目录；这不是代码行为，CI 使用正常临时目录。
- 新增测试覆盖：迁移 11 项；开机自启 4 项；设置 2 项；WebView2 缓存 4 项；IPv6 17 项，其中 remote 中直连/DDNS 集成 13 项；cloudflared 下载与 URL 9 项；更新器临时目录清理 2 项。另补充了 home 解析与额外插件读取测试。Windows 自启模式测试只比较 `AutoLaunch` 构造参数，不写注册表。
- cloudflared 测试覆盖 bundled/cache 选择、Windows/macOS URL 映射、缺失平台、创建缓存、替换过小缓存、重定向、HTTP 404、不完整文件、下载前取消和临时文件清理。取消检查在下载前、每次 64 KiB 读取前和下载完成后；没有测试下载开始后或读取阻塞时的取消，阻塞的 connect/read 不会立即中断，每次 connect/read 受 20 秒连接和 30 秒读写超时约束。测试使用本地 mock，不覆盖真实 TLS、GitHub Release 可用性或代理环境。
- 测试仍包含既有 T22 远程集成项：真实随包 Caddy、loopback helper、Node 假 cloudflared、证书/会话模拟与桥调用；本轮没有用真实手机、真实公网 quick tunnel 或真实 Host 复验。

本次没有新增或删除测试框架，也没有把 cloudflared 版本固定到某次 Release；CI 仍按工作流下载当时的 `latest` 资源。

## 本地构建与产物核对

在 `aura-folio\launcher-tauri` 使用固定 Tauri CLI 构建：

```powershell
npx --yes @tauri-apps/cli@2.13.1 build -- --locked
```

构建成功：

- `target\release\aurafolio.exe`：11,019,264 字节。
- `target\release\bundle\nsis\AuraFolio Tauri_0.1.1_x64-setup.exe`：约 30.79 MiB，未签名。
- 使用 `scripts\package-tauri.ps1 -SkipBuild` 另生成 `release\AuraFolio-tauri-0.1.1-win-x64.zip`：约 39.3 MiB。核对 zip 根含 `aurafolio.exe`、`known-good.json`、`packages/`、`docs/`（含本证据页）、`caddy\win32-x64\caddy.exe` 与 `cloudflared\win32-x64\cloudflared.exe`；没有随包 `extra-plugins.json`。
- 生成脚本和产物都在被忽略的 `target/` 或 `release/` 下，未入库。构建期间没有执行生成的 exe、安装器或便携包。

### 生成脚本中的安装/卸载行为

核对 `target\release\nsis\x64\installer.nsi`（构建产物）得到：

- 安装 Section 写 `HKCU\Software\Classes\aurafolio`（`URL Protocol`、DefaultIcon 与 shell open command，命令指向安装目录的 `aurafolio.exe`）。因此协议注册不只发生在 Tauri 运行时。
- 卸载 Section 先读取 `HKCU\Software\Classes\aurafolio\shell\open\command`，仅当它仍严格等于本安装的 `"$INSTDIR\aurafolio.exe" "%1"` 时才删除该协议键；若 Electron 或其它路径已接管则保留。
- 卸载（非更新模式）会删除 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `AuraFolio Tauri` 值。更新模式保留。生成的卸载逻辑不删除 `Explorer\StartupApproved\Run` 的同名值。
- 常规卸载不删除 `%APPDATA%\dev.aurafolio.desktop`；脚本只有收到 `/DELETEAPPDATA` 参数时才清理 app data。本轮没有运行卸载器验证这些分支。

因此文档中的清理边界以生成脚本为准：NSIS 会清理自己的 Run 值与仍归自己的深链注册；用户数据默认保留，`StartupApproved` 可能残留，便携包没有卸载器，仍需手动清理。手动删除 `aurafolio://` 会暂时影响共用该 scheme 的 Electron，Electron 下次启动会重新注册。

## CI

提交 `a5707e2` 触发的 [aura-folio run 50317362414](https://github.com/Ck-epsilon/Aura/actions/runs/50317362414) 整体 success：

- Windows Tauri job [`155210847868`](https://github.com/Ck-epsilon/Aura/actions/runs/50317362414/job/155210847868)：9分42秒。`cargo test --locked` 的 CI 日志为 **122 passed, 0 failed**（测试执行 2.40s），NSIS 构建成功；普通 main 推送下，签名更新产物的暂存、上传与发布步骤按预期跳过。
- 上传 workflow artifact [`aurafolio-tauri-win-x64`](https://github.com/Ck-epsilon/Aura/actions/runs/50317362414/artifacts/17235508578)：36,450,462 字节，含裸 exe 与 NSIS Setup EXE。未发布 `aurafolio-tauri-feed`。
- Electron package job [`155210848308`](https://github.com/Ck-epsilon/Aura/actions/runs/50317362414/job/155210848308)：2分50秒，成功；Electron 打包与 zip 内文档校验通过。
- CI 下载的 cloudflared 为 2026.12.2，本机最终产物使用 2026.11.2；cloudflared 版本仍未固定。

## 未验证

- 真实启动时的 Electron userData 迁移、已有 Tauri 文件优先和损坏输入的运行期结果。
- 真实托盘切换后的 Run/审批注册表状态、Windows 登录时自启，以及安装/卸载后自启项的实际状态。
- 真实安装器写入的协议注册、Windows 对 `aurafolio://` 的调用、冷启动/运行中/第二实例的聚焦行为，以及并装时 Electron 接管后的卸载保留分支。
- 真实 WebView2 `ClearBrowsingData` 的成功/失败/超时和首次 Host 导航等待；测试只覆盖掩码常量、等待/完成原语和只调度一次，没有执行 COM 调用。
- 真实 GitHub cloudflared 下载、TLS/代理/取消、真实解包和后续隧道启动。
- 仍被安装器占用的更新残留目录、成功升级后的下一启动清理，以及真实升级失败后的恢复。
- 真实 UI 中加载 `extra-plugins.json`、真实 DDNS 解析与手机入口、真实 Host 从配置的主机名连通。
- Electron 的 `--set-autostart=on|off` 与 `--self-check` 仍未移植。Caddy 没有运行期下载兜底，两版一致。

## 相关记录

- [Tauri 移动端远程与 IPv6 验证](2026-12-18-tauri-remote.md)
- [Tauri 更新器验证](2026-12-18-tauri-updater.md)
- [Tauri README](../../launcher-tauri/README.md)
- [Windows 安装说明](../INSTALL-windows.md)
