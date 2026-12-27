# 本机 Folio 更新并自动切换 DSH 的操作手册

2026-12-27。适用于这台 Windows 机器上的 Folio 0.3.6 → 0.3.7、DSH 0.3.0-rc.4 → 0.4.0-rc.1 升级。不是公开发布流程，也不适用于有签名和 `folio-desktop-feed` 的正式版发布。

## 前提和边界

- Folio：当前用户安装，`C:\Users\cxk\AppData\Local\Folio\folio-desktop.exe`。
- DSH：npm 全局安装，前缀 `E:\software\npmlocal\node_global`；`dsh` 是同一前缀下的 `.cmd` shim。
- `DSH_HOME`：`C:\Users\cxk\.dsh`。`profiles\web\node_modules\@aurafolio\*` 和 `dsh-bughunter-hackerone-mcp` 有 13 个 junction，备份时不能跟随、恢复时要重新建立。
- Node 24.22.3、npm 11.19.1、pnpm 11.22.0；不要用默认 PATH 上的另一份 Node。
- 本机没有 `TAURI_SIGNING_PRIVATE_KEY`，只能构建未签名 NSIS；不要把产物称为签名发行版。
- 本机同时是使用中的生产环境。停掉当前 Host 会切断当前对话，所以切换必须由一个 WMI 脱离当前 Host 的脚本完成。不要只在当前 `pwsh` 里 `Stop-Process` 然后等它继续。

## 0. 改代码前先记录

- 记录正在运行的 Folio 可执行文件、版本、哈希、PID；`dsh --version`；真实 Host PID 和监听端口；npm 前缀和 DSH shim。
- 找到并记录：`%APPDATA%\dev.aurafolio.folio`、`%LOCALAPPDATA%\dev.aurafolio.folio\EBWebView`、安装目录、全局 npm 包目录。
- 检查 `C:\Users\cxk\.dsh` 的 junction，而不只是文件大小。
- 检查 `%USERPROFILE%\.dsh\profiles\web\node_modules\.modules.yaml` 的 `storeDir`。DSH `plugin add` 实际启动的 pnpm 使用默认 `C:\Users\cxk\AppData\Local\pnpm\store\v11`；如果 profile 的现有 `node_modules` 来自另一个 store（例如 `E:\.pnpm-store\v11`），下一次 `plugin add` 会报 `ERR_PNPM_UNEXPECTED_STORE`。测试副本要么让 store 一致，要么删除**副本**里的 `node_modules` 重新链接；不要改生产 profile 的 store 设置来凑测试。
- 在 Host 仍写入会话时做整棵 `DSH_HOME` 的备份，最终计数会不一致：2026-12-27 的第一次 4.3GB 备份因此被判失败并标成 `INCOMPLETE_live_copy_do_not_restore_*`。这不代表备份成功；只在停 Host 后做可用的完整快照。

## 1. 在 worktree 里改代码并验证

本次分支：`folio-rc1-upgrade`，提交 `4f6c1ff20704b5d2b3d1464f28e98b0db2437725`。改动的重点：

- `engines.dsh` 10 个包统一改为 `>=0.4.0-rc.1 <0.4.0`；`known-good.json` 推荐值改为 rc.1。旧 rc.4 因此会走启动器升级分支。
- `launcher.rs`：在新 Folio 的 `Unsupported` 分支里，先用固定目标 `PINNED_DSH_TARGET`（`0.4.0-rc.1`）调用 `availability_for_target`，不必用户点确认；只有它不适用时才保留下面的旧 `latest` 浏览器 offer 分支。成功后进入既有 `continue_launch`。
- `dsh_upgrade.rs`：新增准确版本查询；安装后在 npm 11.19+ 给出 `--allow-scripts` 列表时执行一次 `npm rebuild --global --prefix <prefix> --allow-scripts=<解析列表>`，失败按安装失败处理。
- 兼容 rc.1 的客户端/配置修复：theme 的 `std:timer`、rail 的 `remote:remoteConnection`、三份官方 preset 移除已删除插件并加入 Folio 候选指令文件；handoff 在 rc.1 用 `resolveBySession` + `environments.mainDirectory`，旧 `list()/path` 留作 rc.4 回退。
- 文件桥 `workspace.rs` 读 v2 的 `workspaces.*.path`，同时读 v3 的 `workspaces.*.defaultEnvironmentId → environments.*.resources[kind=dir].path`。
- 版本 0.3.7：`folio-desktop/package.json`、Cargo.toml/Cargo.lock、tauri.conf.json、`src/launcher.js`、`packages/core/client.js` 一致。
- `dsh_upgrade.rs` 的递归复制原来在每层栈帧放 256KB 数组，真实 43k 文件 node_modules 上会 `0xc00000fd` 栈溢出。已改为每层只放堆 `Vec`，并加 `deep_directory_trees_do_not_overflow_the_backup_worker_stack` 回归。**这是本轮隔离测试才暴露的阻断 bug。**

定向回归命令（worktree；Node 用 24.22.3）：

```powershell
cd E:\workspaces\Aura-repo\.agents\worktrees\folio-rc1-upgrade\aura-folio
$env:DSH_INSTALL_DIR='E:\workspaces\Aura-repo\.aurafolio\rc040-review\prefix\node_modules\@deepseek-ai\dsh'
$env:NODE_PATH='E:\workspaces\Aura-repo\aura-folio\launcher\node_modules'
node scripts/test-handoff-presets.cjs
node scripts/test-theme-prefs.cjs
node scripts/test-handoff-auto.cjs
node scripts/test-dsh-compat.cjs
# 其他相关回归：test-handoff.cjs、test-handoff-client.cjs、test-rail-actions.cjs、test-rail-unread.cjs、test-tools-cards.cjs、test-cardea.cjs
cd folio-desktop
pnpm test
cd src-tauri
$env:CARGO_TARGET_DIR='E:\workspaces\Aura-repo\aura-folio\folio-desktop\src-tauri\target'
cargo test --locked --release --lib
```

2026-12-27 的结果：`pnpm test` 40 passed / 1 skipped；F-01 修复后 `cargo test --release --lib` **210 passed / 1 ignored**（修复前 208；新增 npm 参数与 warning 解析两条测试）。JS 定向：handoff-auto 23、handoff 15、handoff-client 16、rail-actions 87、rail-unread 30、dsh-compat 8 通过；handoff-presets 三个 preset 全 PASS；theme prefs PASS；tools-cards、cardea PASS。不是在 `main` 上跑公开发布 CI。

## 2. 构建未签名 0.3.7 并登记哈希

```powershell
cd E:\workspaces\Aura-repo\.agents\worktrees\folio-rc1-upgrade\aura-folio\folio-desktop
$env:CARGO_TARGET_DIR='E:\workspaces\Aura-repo\aura-folio\folio-desktop\src-tauri\target'
node node_modules\@tauri-apps\cli\tauri.js build --no-bundle --config src-tauri\tauri.unsigned.conf.json -- --locked
node node_modules\@tauri-apps\cli\tauri.js bundle --config src-tauri\tauri.unsigned.conf.json --bundles nsis --ci
```

- 最终 exe 13,911,040 bytes，version 0.3.7，sha256 `A41DE255C21AF5C2B40180F4BDB5A9F24A63CED36C824021F03BDB1D369B4D67`。
- **这是构建产物的 hash，不等于安装后的 hash。** NSIS 安装会把 exe 内三字节的 `TAURI_BUNDLE_TYPE_VAR` 标记从 `UNK` 改成 `NSS`：最终安装文件等长，SHA-256 为 `726B7585DF0465FE492E73CB7D555F41EC2E51171922AC8563F4B92696CCAEBA`。不要把它当损坏或篡改；验收用 FileVersion 0.3.7、真实启动日志和实际 Host 行为。
- 安装命令必须保留 npm 11.19 的 install-scripts 警告：传 `--loglevel=warn`，**不能传 `--loglevel=error`**，否则 `npm warn install-scripts ... --allow-scripts=<names>` 被吞掉，`skipped_install_scripts` 永远返回空，rebuild 分支静默不触发。交付前门禁 F-01 已实测并修复；回归测试覆盖警告文本→名单解析→无名单时失败。
- 验收 live 还要核对 `C:\Users\cxk\AppData\Local\Folio\packages` 相对该 commit 的资源清单/哈希。只查 exe 版本或 hash 不够：22:06 后另一个并发分支改写过 live packages，虽然进程仍是 0.3.7 + rc.1，但已不是冻结候选的精确产物。
- 最终 NSIS 36,652,303 bytes，version 0.3.7，sha256 `39B73AAA01E892986FA9D97ED08F0FE5B6C056A683BA7B50BA8EA5A8D0A577EF`。
- 工作树在 E: 的 `.aurafolio` 下有 Low integrity / `DENY DeleteChild` ACL：从那里直接执行安装器会 `EPERM`（npm cache、改备份名等）。**先复制安装器到 `C:\Users\cxk\AppData\Local\Temp` 的普通目录再运行**。构建产物已被去 `LA`。
- 改产品代码后要重新构建；改 `docs` 不重建，除非要让文档进随包资源。

## 3. 用隔离的 test-harness 验证（强烈建议）

1. 用 `cargo build --release --features folio-test-harness`（或 tauri build 同 features）得到 test-harness 二进制，复制到普通临时目录，不在 workspace 内运行。
2. 单独设 `FOLIO_TEST_APP_DATA_DIR`、`FOLIO_TEST_TEMP_DIR`、`FOLIO_TEST_WEBVIEW_DATA_DIR`、`DSH_HOME`、`FOLIO_TEST_ALLOW_CONCURRENT_HOST=1`；PATH 最前面放测试 dsh 前缀和 Node 24.22.3。测试副本的 profile store 要与 pnpm 默认一致，或先删副本的 `node_modules`。
3. 从隔离副本的 `0.3.0-rc.4` 启动 0.3.7 harness：日志应出现 `starting pinned DSH update 0.3.0-rc.4 -> 0.4.0-rc.1`、`DSH upgraded ...`，新 prefix 的 `package.json.version` 为 `0.4.0-rc.1`，然后 `official profile ready`、`spawned launcher-owned official dsh web host`、`official Host reported ready on loopback port ...`。
4. 核对备份：`.incoming-*` 只有在验证完成后才会被原子地改名；成功目录含有 `manifest.json`、`home`、`program`、`entry`。测试里 43,387 文件、675,393,805 bytes、manifest sha256 `d8d61496e1874ceb62773b15c98691ca5b198421a7ba604c84c9f6f7586219b9`。这是隔离 rc.4 prefix 的数字，不是 live 的。
5. 本轮隔离前两次实际失败并排除：`0xc00000fd`（栈溢出，已修）；workspace ACL 下 `fs::rename` 返回 access denied（换到普通临时目录后通过）；测试 profile 的 E-store 与默认 C-store 不匹配导致 `ERR_PNPM_UNEXPECTED_STORE`（是测试副本配置，不是 live；live `.modules.yaml` 为 C-store）。
6. 成功后用同一个隔离 home 直接以 rc.1 再启一次：`official profile ready`（10 linked entries）→ Host ready，证明 `continue_launch` 及 0.3.7 的实际 Host 可用。不要为了测试去写 live `.dsh`。

## 4. 正式切换（当前会话会被切断）

事先把安装器、切换脚本和恢复脚本复制到 `%TEMP%` 的普通目录；用 WMI `Win32_Process.Create` 起一个脱离 Host Job 的 PowerShell。不要用普通子进程：Host 停时会被一并终止。

脚本顺序：

1. 确认旧 `folio-desktop.exe` 唯一，记下旧 Host PID 和端口；停止旧 Folio（其 owned Host 是该进程的 Job 子进程）。等待退出和 3060 端口释放。
2. 此时才是静止快照：运行 `backup.ps1 -Destination F:\AuraFolioUpgradeBackup\<new>`；`dsh-home`、`folio-appdata`、安装目录、全局 dsh 包、shim、注册表启动项、junction 清单和关键 hash 都必须写入 manifest。任何必需项文件数/字节数不等都失败。
3. `/S` 静默安装 0.3.7 NSIS；检查安装目录 exe 的 FileVersion 是 0.3.7，并记 SHA。
4. 启动新的 0.3.7 exe（普通环境，`DSH_HOME=C:\Users\cxk\.dsh`、PATH 带 Node 24.22.3 和 npm 全局前缀）。**不要**在它的环境里设临时的 `DSH_PROFILE_DIR`/`DSH_WEB_URL`/`DSH_SESSION_ID`。
5. 读新启动的 `folio-launcher.log` 增量：应当先有 `starting pinned DSH update 0.3.0-rc.4 -> 0.4.0-rc.1`，再 `DSH upgraded ...`，再 `official profile ready`、`spawned ... host`、`official Host reported ready on loopback port ...`。第一次等 20–30 分钟（备份 4.3GB + 43k 文件逐个 hash；`sync_all` 较慢）。
6. 核对：安装 exe 0.3.7（安装后 hash 是 726B…）、`dsh --version` == `0.4.0-rc.1`、npm 全局 package manifest 同版本；新 Folio PID 与 Hash；新 Host PID/端口、Loopback 连接存在；`storages\workspace.json` 的 unit.version 从 2 变 3。`schedule.json` 在 rc.1 仍可为 v2：rc.1 `dsh-schedule` 的 domain 是 `version: 3, compatibleVersions: [1,2]`，能读就不必强求变 3（`schedule_list` 成功即是）。launcher 日志没有 `launch stopped`。将结果写进 `.aurafolio\folio-rc1-rollout\LIVE-CUTOVER-STATUS.json` / `LIVE-CUTOVER-REPORT.md`。
7. 仅当上述全部满足才算完成。若发生 `launch stopped` 或 20–30 分钟没有 `official Host reported ready`：停新 Folio/Host → 还原旧安装目录、全局 dsh 包与 shim、DSH home（含 junction）和 appdata → 启动 0.3.6 → 核对 `dsh --version` 回到 rc.4。不要把失败留成“新 Folio + 不兼容旧 DSH”。

不要做的：

- 不要用 `npm install -g` 的手工命令替代新 Folio 的 pinned 自动升级来掩盖 `dsh_upgrade` 的真实路径；若需手工替代必须明确记为偏差并保留前一步静止快照。
- 不要清 live profile 的 `node_modules`；只对隔离副本做。
- 不要把 `.dsh` 的 junction 指向的目标复制进备份；只记录 target，恢复时用 `mklink /J` 重建，或在本机 PowerShell 7.7 用 `New-Item -ItemType Junction -Path <destination> -Value <target>`。**不要用 `-Target`**（PS 7.7 会报参数集无法解析）；`Split-Path -LiteralPath ... -Parent` 同样参数集冲突，用 `[IO.Path]::GetDirectoryName()`。删除旧 home 绝不能用 robocopy `/MIR`（实测会连 junction 目标一起删）：先重命名整个 `.dsh`，再 `/E /XJ` 复制快照、重建 13 个 junction。
- 不要改 `HKCU\...\Run\Folio Desktop` 或删除用户会话、模型设置、凭据。
- 不要在切换前改当前 `main` 分支；改动留在 worktree 分支并写明提交和未合并状态。

## 5. 恢复点和验证产物

- 静止快照：`F:\AuraFolioUpgradeBackup\folio-0.3.6_dsh-0.3.0-rc.4_20261227-<stamp>\`（目录名以最终 `LIVE-CUTOVER-STATUS.json` 为准）。
- 快照里的 `dsh-home-links.json` 是恢复 junction 的依据；`manifest.json` 和 `critical-sha256.json` 是复核依据。
- 隔离测试原始日志与结果摘要在 `.aurafolio\folio-rc1-rollout\`；成品在 `.aurafolio\folio-rc1-rollout\artifacts\`。它们不是公开发行物。
- 本轮完整实录：`aura-folio/docs/evidence/2026-12-27-folio-0.3.7-dsh-0.4.0-rc.1.md`。
