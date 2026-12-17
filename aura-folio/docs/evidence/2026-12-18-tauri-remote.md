# Tauri 手机远程（T22）：隧道/自动/局域网通路验证（2026-12-18）

状态：🟡 隧道、自动与局域网核心通路已实现并通过自动化验证，也进入了 NSIS 与免安装包；IPv6 直连/防火墙尚未移植，真实手机扫码与真实公网 quick tunnel 尚未验证。安装包仍未签名，签名状态见 [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)。

## 本次接入

- 桥操作：`remote-status`、`remote-start`、`remote-stop`、`remote-retry`、`remote-ack`、`remote-revoke`；`ipv6-*` 仍以显式的未移植错误响应。
- 模式：`tunnel`（随包 cloudflared）、`auto`（隧道优先，失败时保留局域网入口）与 `lan`（局域网直连）；`direct6` 未移植。
- 反代：随包 Caddy 2.11.9 监听 loopback 或局域网，请求 Host/Origin 改写为 loopback；响应 `Set-Cookie` 去掉 Domain、`SameSite=Strict` 放宽为 `Lax`，loopback 绝对 `Location` 改写为站内路径；根路由保留 WebSocket Upgrade。
- helper：`/__aura/*` 与旧 `/?p=` 入口；配对码校验、smart 入口、二维码、DSH 官方启动 token 换取并复用官方 cookie、候选地址、未读/loop 数据，以及通过 Device Hub 请求其它手机设备登出。
- 守护与生命周期：隧道/Caddy 异常重连与重建，隧道失败后自动模式退回局域网并重试，重试耗尽后可手动重试；Host 停止/退出/重启时停止入口并保留偏好与配对，Host 就绪后自动恢复；用户停止关闭偏好，吊销清空配对。Host generation 防止过期的启动/停止事件误伤新会话。
- 托盘：新增“手机远程…”入口（只聚焦窗口，远程面板仍在 Web UI 的 rail 中）。
- 构建：NSIS 与免安装包都携带 `caddy/`、`cloudflared/` 与 `known-good.json`；Tauri CI job 在测试和打包前运行 Caddy/cloudflared 准备脚本。

## 自动验证

在 `aura-folio/launcher-tauri` 执行 `cargo test --locked`，Windows x64 上连续两次均为 **49 passed, 0 failed**（2026-12-18）。本轮相关的测试包括：

- `remote::tests::caddy_helper_and_official_session_flow_end_to_end`：真实开发态 Caddy 2.11.9、真实 loopback helper 与 `tiny_http` 模拟 dsh 的完整链路，覆盖配对、官方 token 登录、cookie 清理与复用、根页面、绝对 `Location` 改写、候选地址、未读/loop 存储读写、吊销时 Device Hub 列表与登出请求，以及吊销后 Caddy 停止监听。
- `remote::tests::caddy_proxies_websocket_upgrade_and_echo_through_root_route`：经真实 Caddy 根路由发起 WebSocket Upgrade；上游校验 Host/Origin 已被改写，返回 101 后双向回显原始字节。
- `remote::tests::tunnel_guard_reconnects_and_rebuilds_after_caddy_exit`：以 PATH 上的 `node` 充当假 cloudflared，验证隧道 URL 发现、断线重连、Caddy 退出后的代理/helper/隧道重建与受保护会话保留。
- `remote::tests::failed_tunnel_uses_lan_then_exhausts_and_manual_retry_restarts`：隧道无法启动时自动模式提供局域网入口、重试耗尽后进入断开状态、手动重试重新建立代理/helper/隧道。
- `remote::tests::missing_caddy_reports_an_error_without_a_session`、`remote::tests::claim_maps_missing_token_and_official_login_failure`、`remote::tests::host_generations_fence_stale_launch_and_stop_events`：资源缺失、官方登录失败与过期 Host 生命周期事件。
- `remote::tests::caddy_config_has_all_three_routes_and_rewrites`、`remote::tests::cookie_rewrites_match_electron_patterns`、`remote::helper::tests::cookie_cleaning_removes_domains_and_relaxes_samesite`：配置、路由和 cookie 改写规则。
- `remote::tests::lan_scoring_and_order_match_electron`、`remote::tests::pairing_and_prefs_round_trip`、`remote::tests::output_reader_caps_the_buffer`、`remote::tests::reconnect_plan_matches_electron_delays`：局域网排序、偏好/配对、输出上限和重连计划。
- `bridge::tests::bridge_dispatches_remote_ops_and_ipv6_answers_as_not_ported`：桥的 remote 操作与 IPv6 未移植响应。

测试条件：

- 每个用例使用独立的临时 home/app-data 与临时端口；上游校验经过 Caddy 后的 Host 与 Origin。测试不读取也不修改真实用户 profile、Host 状态或端口，不停止任何已有 dsh Host。
- 测试中的 Caddy 是开发态准备脚本下载的真实二进制；仓库不提交该文件。cloudflared 由 Node 假进程代替（打印固定 `https://*.trycloudflare.com` URL，或按用例退出 1），**没有创建真实公网隧道**。
- 测试压缩了超时与退避（例如隧道超时、重试延迟、稳定窗口和 guard 轮询）；生产默认值为 45 秒隧道超时、5/15/45 秒重试、30 秒稳定清零和 500 毫秒 guard 轮询。

## 构建与资源

- `npx --yes @tauri-apps/cli@2 build -- --locked` 成功；安装包仍为 0.1.0，未签名。
- 通过解包 NSIS 安装器与列出免安装 zip 核对：两者都在应用根目录包含 `caddy/win32-x64/caddy.exe`、`cloudflared/win32-x64/cloudflared.exe`、`known-good.json`、`packages/` 与 `docs/`；根目录没有额外的 `resources/` 前缀，与 Windows 上安装态的 exe 目录布局一致。
- `scripts/package-tauri.ps1` 要求 Caddy/cloudflared 已准备，缺失即失败；CI 的 `aura-folio` workflow Tauri job 在跑测试与构建前调用两个准备脚本，仅上传 workflow artifact，不发布 Release 或更新 feed。

## 未覆盖 / 仍缺

- IPv6 直连、IPv6 地址检测/监视、Windows 防火墙规则/UAC 均未移植；`direct6` 与 `ipv6-*` 明确返回未移植错误。本次没有改动防火墙或探测系统 IPv6 状态。
- 未做真实手机扫码与真实 DSH 官方登录/设备登出；未建立真实公网 cloudflared quick tunnel；未在安装态用真实 dsh Host 驱动 Tauri 手机访问。WebSocket 测试验证的是真实 Caddy 的 Upgrade 与双向字节转发，不是真实 dsh 的完整 WebSocket 会话。
- 没有 Electron 的运行期 cloudflared 下载回退：缺失随包副本或缓存副本时直接报错，需要重新准备资源或重装（Caddy 仍无运行时下载兜底）。
- 安装包未签名；没有覆盖 SmartScreen 或签名校验流程。

## 相关

- [launcher-tauri/README.md](../../launcher-tauri/README.md)
- [acceptance.md](../acceptance.md)
