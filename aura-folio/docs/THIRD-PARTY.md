# 第三方组件与许可证

AuraFolio 的发行 zip 除 Electron 运行时外，还携带两个第三方可执行文件：`cloudflared`（公网隧道）和 `Caddy`（手机访问的本机反向代理）。源码仓库**不提交**这两个二进制（`launcher/assets/cloudflared/` 与 `launcher/assets/caddy/` 均在 `.gitignore` 中）；它们由准备脚本在打包前下载并校验。实验性的 Tauri 构建（`launcher-tauri/`）使用同一准备脚本与版本，把两个二进制放在应用根目录（`caddy/win32-x64/caddy.exe`、`cloudflared/win32-x64/cloudflared.exe`）。

## cloudflared

| 项 | 值 |
|---|---|
| 名称 | cloudflared（Cloudflare Tunnel 客户端） |
| 用途 | 手机远程：建立 `*.trycloudflare.com` 快速隧道（`手机 → Cloudflare → 本机 Caddy → dsh`） |
| 包内位置 | Windows：`resources/cloudflared/win32-x64/cloudflared.exe`；macOS：`AuraFolio.app/Contents/Resources/cloudflared/darwin-arm64/cloudflared` 或 `.../darwin-x64/cloudflared` |
| 版本 | 打包时取 GitHub Releases 的 `latest`。本仓库 2026-11-29 的打包产物为 **2026.11.2**（2026-11-23T03:41 UTC 构建）；精确版本以构建日志里的 `cloudflared --version` 为准 |
| 版本与校验值的获取方式 | 打包前运行 `node scripts/prepare-cloudflared.cjs <platform>-<arch>`：从 `https://github.com/cloudflare/cloudflared/releases/latest/download/` 下载，打印 `version`、`bytes`、`sha256`；CI 在打包前执行同一脚本，下载失败或文件小于 20 MB 即 job 失败。macOS 副本随后会做 ad-hoc 重签名，签名后的字节数与哈希会与下载时打印的略有差异；Windows 副本原样分发 |
| 运行时选择 | 两版都优先使用包内副本（启动器日志：`remote: using bundled cloudflared (path)`），再尝试用户数据目录下的 `tools/cloudflared.exe` 缓存；只有两者都不可用（缺失、大小不足或非 Windows 不可执行）时才回退到从同一个 GitHub Release URL 下载到该缓存（日志前缀：`remote: downloading cloudflared`）。Tauri 的下载由 `ureq` 执行，要求 HTTP 200、至少 20 MiB，先写同目录临时文件并在成功后替换；失败或取消会清理临时文件。真实运行期下载尚未在真实启动器中运行验证 |
| 许可证 | **Apache License 2.0** |
| 上游源码 | <https://github.com/cloudflare/cloudflared> |
| 上游发布页 | <https://github.com/cloudflare/cloudflared/releases> |
| 许可证全文 | <https://github.com/cloudflare/cloudflared/blob/master/LICENSE> |
| 修改 | 二进制内容未修改。macOS 构建在 CI 中对包内副本做 ad-hoc 重签名（`codesign --force --sign -`），以便未签名的 AuraFolio.app 能执行该子进程；这不会改变上游代码或版本 |

Apache-2.0 要求分发时保留版权与许可证声明；本文件随发行包的文档一起分发（Electron zip 中位于 `resources/docs/THIRD-PARTY.md`，Tauri 安装包/免安装包中位于 `docs/THIRD-PARTY.md`）。若移除包内 `cloudflared` 或改用其他隧道客户端，请同步更新本文件。

## Caddy

| 项 | 值 |
|---|---|
| 名称 | Caddy（HTTP 服务器与本机反向代理） |
| 用途 | 手机远程：监听局域网/IPv6/隧道入口，把请求转给 loopback 上的 dsh，并把 Host/Origin 改写到 dsh 的 loopback 地址；响应中去掉 `Set-Cookie` 的 Domain、把官方 cookie 的 `SameSite=Strict` 改为 `Lax`，并改写 loopback 绝对 `Location`。不负责认证，认证由 dsh 官方 token provider 完成 |
| 包内位置 | Windows：`resources/caddy/win32-x64/caddy.exe`；macOS：`AuraFolio.app/Contents/Resources/caddy/darwin-arm64/caddy` 或 `.../darwin-x64/caddy` |
| 版本 | 固定 **v2.11.9**（`launcher/remote.js` 的 `CADDY_VERSION`；Windows x64 可执行文件 52,010,496 字节，上游 zip 18,384,117 字节） |
| 版本与校验值的获取方式 | 打包前运行 `node scripts/prepare-caddy.cjs <platform>-<arch>`：下载对应 release 资产，并用官方 `caddy_2.11.9_checksums.txt` 的 SHA-512 校验；CI 在打包前执行同一脚本，校验或大小（≥10 MB）失败即 job 失败。macOS 副本随后做 ad-hoc 重签名 |
| 运行时选择 | Electron 版只使用包内副本（`resolveCaddy`：`resources/caddy/<platform>-<arch>/`，开发态回退到 `launcher/assets/caddy/...`）；Tauri 版只使用随包副本（Windows 为应用根目录的 `caddy/win32-x64/caddy.exe`）或开发/测试覆盖。两版都**没有运行时下载兜底**；缺少 Caddy 时手机远程启动会明确报错，打包脚本也会失败。Caddy 以 `admin off` 启动，访问日志关闭，配置由启动器按当前模式生成 |
| 许可证 | **Apache License 2.0** |
| 上游源码 | <https://github.com/caddyserver/caddy> |
| 上游发布页 | <https://github.com/caddyserver/caddy/releases> |
| 许可证全文 | <https://github.com/caddyserver/caddy/blob/master/LICENSE>；打包资源目录内同时复制上游 `LICENSE` 与 `README.md` |
| 修改 | 二进制内容未修改。macOS 构建在 CI 中对包内副本做 ad-hoc 重签名，以匹配未签名的 AuraFolio.app；不改变上游代码或版本 |

## 为什么要随包携带

首次开启手机远程时再下载会让「能不能用」依赖 GitHub 的可达性。随包携带后，打开开关即可建立本地反代和隧道；两版的 cloudflared 缺失时都仍保留下载兜底，两版的 Caddy 都没有下载兜底，缺失则直接报错并阻止打包。代价是安装体积增加：cloudflared 约 39.6–55.5 MB，Caddy v2.11.9 Windows x64 约 52 MB。详见 [PRODUCT.md](PRODUCT.md)。

## Tauri 运行时与更新插件

实验性 Tauri 外壳会把这些开源 Rust 组件编译进 `aurafolio.exe`（不单独随包放置可执行文件）：

| 项 | 值 |
|---|---|
| 名称 | Tauri 2 及其官方插件（包括 `tauri-plugin-updater`、`tauri-plugin-dialog`、`tauri-plugin-single-instance`、`tauri-plugin-deep-link`、`tauri-plugin-autostart` 与托盘插件） |
| 用途 | Tauri 窗口/托盘/单实例/深链注册/开机自启，以及安装版的更新检查、下载、对话框与 minisign 签名校验 |
| 版本 | 由 `launcher-tauri/Cargo.lock` 固定；直接依赖见 `launcher-tauri/Cargo.toml` |
| 许可证 | MIT 或 Apache License 2.0（以各 crate 的 `license` 元数据和随附许可证为准） |
| 上游源码 | <https://github.com/tauri-apps/tauri>、<https://github.com/tauri-apps/plugins-workspace> |
| 修改 | 未修改上游源代码；Tauri 的 `createUpdaterArtifacts` 在发布构建中为 Setup EXE 生成 minisign 签名 |

Windows 开机自启直接使用 `auto-launch` 0.6 的 `CurrentUser` 模式（MIT，<https://github.com/zzzgydi/auto-launch>）；`tauri-plugin-autostart` 只用于其它平台。

更新签名只用于 AuraFolio 应用内更新校验，**不是** Windows Authenticode 签名；SignPath 签名范围见 [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)。
