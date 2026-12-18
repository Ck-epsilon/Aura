# Tauri 手机远程（T22）：隧道/自动/局域网与 IPv6 直连通路验证（2026-12-18）

状态：🟡 隧道、自动、局域网与 IPv6 直连核心通路已实现并通过自动化验证，也进入了 NSIS 与免安装包；真实手机扫码、真实公网 quick tunnel、真实 UAC/防火墙弹窗与真实 dsh Host 下的手机访问尚未验证。安装包仍未签名，签名状态见 [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)。

> 后续（2026-12-18 同日）：IPv6 DDNS hostname、Electron userData 一次性迁移与 cloudflared 运行期下载回退已在桌面细节轮次移植，本文“未覆盖 / 仍缺”中的对应条目保留为当次状态；见 [Tauri 桌面细节验证](2026-12-18-tauri-parity.md)。

## 本次接入

- 桥操作：`remote-status`、`remote-start`、`remote-stop`、`remote-retry`、`remote-ack`、`remote-revoke`、`ipv6-detect`、`ipv6-start`、`ipv6-status`、`ipv6-stop`、`ipv6-firewall-revoke`。`remote-start` 的 `mode: 'direct6'` 与独立的 `ipv6-start` 都可用。
- 模式：`tunnel`（随包 cloudflared）、`auto`（隧道优先，失败时保留局域网入口）、`lan`（局域网直连）与 `direct6`（IPv6 直连）。
- 反代：随包 Caddy 2.11.9 监听 loopback 或局域网，请求 Host/Origin 改写为 loopback；响应 `Set-Cookie` 去掉 Domain、`SameSite=Strict` 放宽为 `Lax`，loopback 绝对 `Location` 改写为站内路径；根路由保留 WebSocket Upgrade。
- helper：`/__aura/*` 与旧 `/?p=` 入口；配对码校验、smart 入口、二维码、DSH 官方启动 token 换取并复用官方 cookie、候选地址、未读/loop 数据，以及通过 Device Hub 请求其它手机设备登出。
- 守护与生命周期：隧道/Caddy 异常重连与重建，隧道失败后自动模式退回局域网并重试，重试耗尽后可手动重试；Host 停止/退出/重启时停止入口并保留偏好与配对，Host 就绪后自动恢复；用户停止关闭偏好，吊销清空配对。Host generation 防止过期的启动/停止事件误伤新会话。
- IPv6 直连：Windows 通过 `Get-NetIPAddress`/`Get-NetRoute` 的 PowerShell 查询取得地址元数据与默认路由，只选来源稳定的全局 IPv6（EUI-64/DHCP），拒绝 Random/临时地址与无默认路由的情况；数值型 `SuffixOrigin`/`AddressState` 先归一化再参与选择。启动时用一次 UAC 添加仅对当前程序生效的入站 TCP 规则（先删旧规则再加），macOS 仅给人工放行说明。代理起来时保存 `remotePref` 与 `remoteMode: 'direct6'`；60 秒内收到首个带正确配对码的 claim 即验证成功并保存 `direct6`，超时则停止代理、只清除 `remotePref`。10 秒地址守护在地址消失或变化时重新绑定并重新生成二维码，重连后继续运行；Host 重启后的自动恢复不重复 UAC。探测与 UAC 期间释放远程操作锁，Host 停止/重启可以立即完成，待 UAC 返回后该次启动取消。
- 托盘：新增“手机远程…”入口（只聚焦窗口，远程面板仍在 Web UI 的 rail 中）。
- 构建：NSIS 与免安装包都携带 `caddy/`、`cloudflared/` 与 `known-good.json`；Tauri CI job 在测试和打包前运行 Caddy/cloudflared 准备脚本。

## 自动验证

在 `aura-folio/launcher-tauri` 执行 `cargo test --locked`，Windows x64 上最终连续两次均为 **75 passed, 0 failed**（2026-12-18）。本轮相关的测试包括：

- `remote::tests::caddy_helper_and_official_session_flow_end_to_end`：真实开发态 Caddy 2.11.9、真实 loopback helper 与 `tiny_http` 模拟 dsh 的完整链路，覆盖配对、官方 token 登录、cookie 清理与复用、根页面、绝对 `Location` 改写、候选地址、未读/loop 存储读写、吊销时 Device Hub 列表与登出请求，以及吊销后 Caddy 停止监听。
- `remote::tests::caddy_proxies_websocket_upgrade_and_echo_through_root_route`：经真实 Caddy 根路由发起 WebSocket Upgrade；上游校验 Host/Origin 已被改写，返回 101 后双向回显原始字节。
- `remote::tests::tunnel_guard_reconnects_and_rebuilds_after_caddy_exit`：以 PATH 上的 `node` 充当假 cloudflared，验证隧道 URL 发现、断线重连、Caddy 退出后的代理/helper/隧道重建与受保护会话保留。
- `remote::tests::failed_tunnel_uses_lan_then_exhausts_and_manual_retry_restarts`：隧道无法启动时自动模式提供局域网入口、重试耗尽后进入断开状态、手动重试重新建立代理/helper/隧道。
- `remote::tests::missing_caddy_reports_an_error_without_a_session`、`remote::tests::claim_maps_missing_token_and_official_login_failure`、`remote::tests::host_generations_fence_stale_launch_and_stop_events`：资源缺失、官方登录失败与过期 Host 生命周期事件。
- `remote::tests::caddy_config_has_all_three_routes_and_rewrites`、`remote::tests::cookie_rewrites_match_electron_patterns`、`remote::helper::tests::cookie_cleaning_removes_domains_and_relaxes_samesite`：配置、路由和 cookie 改写规则。
- `remote::tests::lan_scoring_and_order_match_electron`、`remote::tests::pairing_and_prefs_round_trip`、`remote::tests::output_reader_caps_the_buffer`、`remote::tests::reconnect_plan_matches_electron_delays`：局域网排序、偏好/配对、输出上限和重连计划。
- IPv6 单元测试（`ipv6::tests`，16 项）：Windows/macOS 检测与元数据合并、数值型来源/状态归一化、全局地址过滤、稳定地址选择与临时地址拒绝、元数据缺失 fail-closed、Windows/macOS 路由解析、地址轮换决策、防火墙计划与一次 UAC、程序范围规则、UAC 取消与 netsh 失败映射、macOS 手动放行、60 秒判定与三条失败提示。
- `remote::tests::direct6_start_serves_ipv6_phone_and_verifies_pairing`：真实开发态 Caddy 与模拟 dsh；从 `[::1]` 发起配对 claim，验证二维码入口、扁平成功响应（顶层与 `remote` 快照均为 `connected`/`direct6`）、IPv6 候选、首扫验证、`direct6`/`remotePref`/`remoteMode` 保存与停止清理。
- `remote::tests::direct6_address_watcher_rebinds_and_regenerates_entry`、`remote::tests::direct6_address_watcher_survives_a_reconnect`：地址变化后重新绑定并换二维码；地址消失、进入重连再恢复后，守护仍能在下一次变化时轮换地址。
- `remote::tests::direct6_auto_resume_reuses_the_verified_preference`、`remote::tests::direct6_auto_resume_reports_detection_failure`：非用户停止后自动恢复直连；无可选地址时报告 `resumeError` 且不启动代理。
- `remote::tests::direct6_test_timeout_stops_proxy_and_clears_saved_preference`、`remote::tests::ipv6_start_checks_host_then_stops_cleanly_on_uac_cancel`、`remote::tests::ipv6_start_host_stop_does_not_wait_for_detection`、`remote::tests::ipv6_start_host_stop_does_not_wait_for_uac`、`remote::tests::ipv6_detect_falls_back_to_the_first_address_for_diagnostics`：350ms 超时只清 `remotePref` 并报超时；Host 未就绪与 UAC 取消；被阻塞的探测/UAC 不会阻挡 Host 停止；无稳定地址时 `ipv6-detect` 仍以第一个地址提供诊断形状。
- `bridge::tests::bridge_dispatches_remote_ops_and_ipv6_ops`：桥分发 `remote-*` 与全部 `ipv6-*` 操作。

测试条件：

- 每个用例使用独立的临时 home/app-data 与临时端口；上游校验经过 Caddy 后的 Host 与 Origin。测试不读取也不修改真实用户 profile、Host 状态或端口，不停止任何已有 dsh Host。
- 测试中的 Caddy 是开发态准备脚本下载的真实二进制；仓库不提交该文件。cloudflared 由 Node 假进程代替（打印固定 `https://*.trycloudflare.com` URL，或按用例退出 1），**没有创建真实公网隧道**。
- 测试压缩了超时与退避（例如隧道超时、重试延迟、稳定窗口和 guard 轮询）；生产默认值为 45 秒隧道超时、5/15/45 秒重试、30 秒稳定清零和 500 毫秒 guard 轮询。
- IPv6 测试注入检测器、探测器与防火墙 runner；**不执行真实 PowerShell 探测、UAC、netsh 或防火墙修改**。直连集成测试使用真实 Caddy 与 `[::1]`，只验证 IPv6 监听与代理链路，不验证路由器入站或手机蜂窝网络；测试地址使用文档前缀 `2001:db8::`。

## 构建与资源

- 2026-12-18 本机最终构建：`npx --yes @tauri-apps/cli@2 build -- --locked` 成功（release 编译 1m44s，NSIS 29.70 MiB），随后执行 `scripts/package-tauri.ps1 -SkipBuild` 生成免安装 zip。最终 `target/release/aurafolio.exe` 为 7,592,448 bytes，NSIS 安装器为 31,142,764 bytes，便携 zip 为 39,708,245 bytes；安装包仍为 0.1.0，未签名。
- 通过列出 NSIS 安装器与免安装 zip 核对布局：两者都在应用根目录包含 `aurafolio.exe`、`caddy/win32-x64/caddy.exe`、`cloudflared/win32-x64/cloudflared.exe`、`known-good.json`、`packages/bundle/package.json`、`docs/evidence/2026-12-18-tauri-remote.md`，Caddy 的 `LICENSE`/`README.md` 也随包；根目录没有额外的 `resources/` 前缀，与 Windows 上安装态的 exe 目录布局一致。
- `scripts/package-tauri.ps1` 要求 Caddy/cloudflared 已准备，缺失即失败；CI 的 `aura-folio` workflow Tauri job 在跑测试与构建前调用两个准备脚本，仅上传 workflow artifact，不发布 Release 或更新 feed。

## CI

- 提交 `49338c4` 的 `aura-folio` workflow [run 50123417077](https://github.com/Ck-epsilon/Aura/actions/runs/50123417077) 于 2026-12-18 整体 success。Tauri job [154551317961](https://github.com/Ck-epsilon/Aura/actions/runs/50123417077/job/154551317961) 耗时 5m48s：准备随包二进制、`cargo test --locked` **75 passed**（2.11s）、`--locked` NSIS 构建与 workflow artifact 上传均通过。Electron package job [154551317196](https://github.com/Ck-epsilon/Aura/actions/runs/50123417077/job/154551317196) 耗时 3m15s，也通过。
- CI 的 cloudflared 由 `latest` 下载为 2026.12.2（56,006,800 bytes），本机最终产物用的是 2026.11.2（55,470,800 bytes）。工作流没有固定 cloudflared 版本，所以不同日期构建的包内版本和哈希可能不同；测试使用 Node 假 cloudflared，未创建真实公网隧道。

## 与 Electron 的差异

- `ipv6-start` 在探测和 UAC 前先检查 Host 就绪，UAC 后再检查一次；Electron 只在 UAC 后检查。Tauri 在探测/UAC 期间释放远程操作锁，Host 停止/重启可以立即完成，UAC 返回后该次启动取消；Electron 的单线程事件循环没有等价的阻塞面。
- `remote-start` 的 `direct6` 只接受显式且合法的全局 IPv6 地址；未提供地址时先检测，空字符串与非全局地址直接拒绝。Electron 会接受调用方传入的任意地址（为空时可能生成通配入口）。面板本身走 `ipv6-start`，不受此差异影响。
- Windows 数值型 `SuffixOrigin`/`AddressState` 在 Tauri 中先归一化为字符串再参与选择，Electron 的评分逻辑只看字符串。这是为了避免 PowerShell 返回数值时评分失效，属于有意的正确性修正；Tauri 输出中的状态/来源也使用归一化值。
- `ipv6-start` 成功响应以 remote 快照为底，顶层补 `ok`/`platform`/`detection`/`failure`/`firewall`/`pref`/`deadline`，并保留 `remote` 副本；顶层 `phase` 为 `connected`。Electron 的 `{ok, phase:'waiting', ...info}` 因 `info.phase` 覆盖也是顶层 `connected`；rail 对两种形态都兼容，但 Tauri 额外保留 `remote` 给旧调用方。
- 已知小差异：Tauri 的 `ipv6-start` 每次都会重建已在运行的 direct6 代理；Electron 的 `remote.start` 在模式与地址相同时复用现有会话。rail 的 `alreadyOn` 判断会在已连接时重新打开二维码而不发起启动，所以常规 UI 路径不会触发；仅直接调用桥时可能多重启一次并换二维码。

## 未覆盖 / 仍缺

- IPv6 的真实 UAC/防火墙弹窗未执行：自动化测试注入 runner，不调用 netsh、不修改本机防火墙。因此规则是否真正写入/撤销、程序路径匹配、组策略或安全软件拦截、macOS 防火墙手动放行，都没有真实验证。
- 未做真实手机扫码与真实 DSH 官方登录/设备登出；未建立真实公网 cloudflared quick tunnel；未在安装态用真实 dsh Host 驱动 Tauri 手机访问。IPv6 方面也没有验证路由器入站、手机蜂窝 IPv6 或真实地址轮换后的手机重扫。WebSocket 测试验证的是真实 Caddy 的 Upgrade 与双向字节转发，不是真实 dsh 的完整 WebSocket 会话。
- 未移植 Electron 的 IPv6 DDNS hostname（`window-state.json` 的 `remote6.hostname`）：Tauri 的二维码始终内嵌所选 IPv6 字面量。Electron 的 userData/偏好迁移与旧式“只有 direct6/remotePref、没有 remoteMode”的自动恢复回退也未移植；Tauri 的新状态不会写出该旧形态。
- 没有 Electron 的运行期 cloudflared 下载回退：缺失随包副本或缓存副本时直接报错，需要重新准备资源或重装（Caddy 仍无运行时下载兜底）。
- Tauri 目前只发布 Windows 产物；macOS 的 IPv6 检测/防火墙计划只有 Rust 单元测试，没有 macOS 分发或真机验证。
- 安装包未签名；没有覆盖 SmartScreen 或签名校验流程。

## 相关

- [launcher-tauri/README.md](../../launcher-tauri/README.md)
- [acceptance.md](../acceptance.md)

## 后续（2026-12-18）

T17 更新器合入后，`cargo test --locked` 全量为 83 passed（T22 的测试仍在其中，见 [Tauri 更新器验证](2026-12-18-tauri-updater.md)）。Tauri 构建默认仍上传 workflow artifact；只有显式 `folio-tauri-v<version>` tag 或 `publish_tauri_feed=true` 手动触发时，才会发布带 minisign 签名的 `aurafolio-tauri-feed`。安装包仍无 Authenticode 签名。
