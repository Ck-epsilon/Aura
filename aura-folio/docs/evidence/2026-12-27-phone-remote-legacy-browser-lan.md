# 手机远程：旧浏览器兼容与局域网备用（2026-12-27）

状态：**未发布源码分支**上的定向实现与验证。工作树基于本机已安装 Folio 0.3.7 对应的源码基线 `34eef4d`，没有改版本号、没有生成安装包或更新源、没有做全量验证。现有 Cloudflare 进程未重启、未重建；当前正在运行的 Host 仍是启动时加载的旧插件。

## 改了什么

- 新增 `packages/core/compat.js`，由 `packages/core/index.js` 的 Host 半监听官方 `webserver/index-inject`，向每个页面 `<head>` 最前注入一段 ES5 兼容脚本（`placement: 'head'` 的 `script` 行），早于官方客户端脚本执行。补齐旧 Chromium 缺失的 `Promise.withResolvers`、`AbortSignal.any`/`timeout`/`throwIfAborted`、`Array.prototype.toSorted`/`toReversed`、`URL.canParse`、`String.prototype.isWellFormed`/`toWellFormed`、`Crypto.prototype.randomUUID`。
- 同一兼容层在 `localStorage` 为 `null` 或不可读写时，将其回退到可用的 `sessionStorage`；两者都不可用时使用仅在当前页面内存存活的对象。已有正常浏览器存储不受影响。
- 修复 `packages/rail/client.js` 中「运行中」会话卡仍在引用已随 Loop 移除的 `band.paused`，导致 `ReferenceError: band is not defined`、会话卡渲染崩溃的问题。
- 新增 Windows 局域网备用放行（`folio-desktop/src-tauri/src/remote/firewall.rs` 及 `remote.rs` 接线）：`lan`/`auto` 模式在存在局域网候选、启动 Caddy 前检查 `AuraFolio LAN <8 位路径哈希>` 防火墙规则；不存在时通过 UAC 添加仅允许当前 `caddy.exe`、TCP、`localsubnet`、任意本地端口的入站放行规则并复用。非 Windows 只给手动说明。`lan` 模式下 UAC 取消或失败则不启动；`auto` 模式失败仍启动隧道，并在快照中给出 `lanWarning`，但不会把 LAN 当作可用备用。
- `auto` 模式下隧道故障重连期间及重试耗尽后，只有在启动时防火墙步骤已成功（Windows 上为规则已存在或已成功添加）、Caddy 与 helper 仍可用且存在局域网候选时，才保留局域网监听、入口和二维码（包括首次隧道启动失败后的重连窗口），快照增加 `lanOnly`；rail 显示“已连接 · 仅局域网可用（公网隧道暂时不可用）”，并提供调用 `remote-retry` 的“重试公网隧道”按钮，隧道恢复会清除 `lanOnly`。防火墙未放行时，隧道重试耗尽后会断开、清二维码并关闭代理；随后点“重试”会重新走启动流程并再次执行防火墙检查/申请。`remote-retry` 在 `lanOnly` 状态下只重试隧道；断开后的重试才会重新申请防火墙。
- 测试：新增 `scripts/test-browser-compat.cjs` 并接入 `.github/workflows/aura-folio.yml` 与 `.github/workflows/folio-desktop-feed.yml`；扩展 `scripts/test-remote-popup.cjs` 与 `scripts/test-rail-actions.cjs`；在 `remote.rs` 与 `remote/firewall.rs` 增加 Rust 定向测试。

## 可复现验证

### 定向自动化

在 `aura-folio` 目录用 Node 24.22.3 执行：

```powershell
node scripts/test-browser-compat.cjs
node scripts/test-remote-popup.cjs
node scripts/test-rail-actions.cjs
node scripts/test-remote-single-entry.cjs
node scripts/test-core-time.cjs
```

结果：

- `test-browser-compat.cjs`：2 passed，覆盖 Host 注入行形状/顺序、补齐 API 的语义，以及 `localStorage` 不可用时的存储回退。
- `test-remote-popup.cjs`：93 PASS，新增 LAN-only 回退显示二维码、断开/重试按钮、`remote-retry` 与恢复后清除状态等断言，并断言“隧道已连接但局域网备用未就绪”时不显示“仅局域网可用”，以及已连接/断开后分别提示可执行的恢复动作；重连中不追加该恢复后缀且保留断开与重试按钮（由弹窗测试覆盖），启动中保持启动中提示、不显示操作按钮。
- `test-rail-actions.cjs`：88 PASS，新增会话卡源码不再引用 `band.paused` 的回归断言。
- `test-remote-single-entry.cjs`：31 PASS；`test-core-time.cjs`：通过。
- 对 `packages/core/index.js`、`packages/core/compat.js`、`packages/rail/client.js` 的 `node --check` 通过。

在 `aura-folio/folio-desktop/src-tauri` 目录（本机使用短路径 `CARGO_TARGET_DIR` 避开深层路径下 MSVC `ring` 编译 `c1.dll` 的 D8050 失败；并按仓库说明准备开发态 Caddy/cloudflared 资产后）执行：

```powershell
cargo test --locked --lib remote::firewall
cargo test --locked --lib remote::tests
```

结果：

- `remote::firewall`：5 passed，覆盖规则范围只含当前 Caddy/TCP/本地子网、已有规则跳过 UAC、首次添加一次并映射 UAC 取消、`netsh` 失败时保留 stdout 中的具体原因、非 Windows 保持手动。
- `remote::tests`：44 passed，0 failed。覆盖真实开发态 Caddy 的配对/登录链路、局域网与自动模式、防火墙取消时 `lan` 停止而 `auto` 保留隧道及告警、防火墙未放行时隧道重试耗尽如实断开且手动重试重新执行防火墙步骤、隧道失败后保留 LAN 二维码并经手动重试恢复等。

另外直接用 `netsh.exe advfirewall firewall show rule "name=AuraFolio LAN 760eac57"` 在本机复核了代码使用的存在性检查：已有规则退出码 0，不存在的规则名退出码 1。

### 真机：旧浏览器与页面功能

设备为 HUAWEI OCE-AN50（Android 12），无 SIM，连接家庭 Wi‑Fi；浏览器为 HuaweiBrowser/14.0.2.313，其渲染内核报告 `Chrome/99.0.4844.88`（系统 WebView 114）。

实测页面缺少 `Promise.withResolvers`、`AbortSignal.any`、`AbortSignal.throwIfAborted`、`Array.prototype.toSorted`、`URL.canParse`、`String.prototype.toWellFormed` 等函数。较早一次在明文 HTTP 页面的检查脚本中访问 `localStorage.setItem` 时出现过 `Cannot read properties of null` 的报错；但独立复审在旧手机无兼容脚本的明文 HTTP/LAN 页面（`http://192.168.3.2:14576/`）复测时 `window.localStorage` 为对象且读写成功，本次未能复现 `localStorage` 为 null 的条件。因此“null/不可写时回退”目前只有兼容层单元测试覆盖，不能算作已在该真机验证该分支。在这之前，手机能打开入口并完成配对登录，但页面停在“连接中断、正在重试”，工作区与会话为空，运行中会话卡还会触发 `band is not defined`。

通过 USB ADB 端口转发和 Chrome DevTools Protocol，在测试页加载前注入同一份兼容脚本（并临时拦截候选接口，避免健康状态下的自动迁回改写测试目标），旧手机浏览器成功显示工作区与完整会话列表，点击会话卡能打开会话正文；页面到回环 Caddy 入口的 WebSocket 持续 open 并双向收发消息。这是临时验证脚本，未留在仓库或交付中。

### 真机：真实 Host 注入

为不重启正在托管工作会话的 Host，使用独立的临时 DSH home（空测试 profile、端口 14600，复用现有 profile 的依赖链接但不读写其会话数据）启动第二个官方 Host，加载本工作树修订后的随包插件；该临时进程验证后已停止。

旧手机浏览器直接打开该 Host 页面，**没有任何按页 DevTools 注入**：页面 `<head>` 已含兼容层（`headHasCompat=true`），全部目标 API 已为 function，页面正常启动到“工作区 / 项目栈 / default-workspace”。事件中的 9 条 404 来自空测试 profile 缺少的普通资源，不是兼容层或连接失败。这验证了官方 `webserver/index-inject` 到真实 DSH 页面、再到旧手机浏览器的注入链路。

进一步验证组合路径：同一个隔离 Host 通过 `--public-url http://192.168.3.2:14575 --trusted-host 192.168.3.2:14575` 暴露真实局域网地址，前面加一个临时 Caddy（使用同一个随包 `caddy.exe`，只监听 14575 并反代到该临时 Host，关闭 admin，不接触现有 Caddy 或端口 14574）。手机 Chrome/99 直接打开 `http://192.168.3.2:14575/?token=…` 时**没有按页注入任何脚本**：`firstScriptHasCompat=true`（兼容脚本是页面第一个 script）、`headHasCompat=true`、全部目标 API 为 function；真实 LAN HTTP 来源下 `secure:false`，`localStorage.setItem/getItem` 与 `sessionStorage` 均返回 `1`，页面正常启动到 default-workspace。Network 事件观测到 `ws://192.168.3.2:14575/api/remote.mux` 完成 101 握手、收发 11/14 帧且未关闭。临时 Host 与临时 Caddy 验证后均已停止。这说明新 Host 的自动注入与旧手机在真实局域网非安全来源下可同时成立。

### 真机：真实局域网入口与防火墙

在实际 Windows 防火墙中添加规则（经用户同意后提权执行）并读取确认：

- 规则名：`AuraFolio LAN 760eac57`（与源码对当前 `C:\Users\cxk\AppData\Local\Folio\caddy\win32-x64\caddy.exe` 计算出的名称一致）。
- Enabled=True，Direction=Inbound，Action=Allow，Profile=Any，Program 为该 `caddy.exe`，Protocol=TCP，RemoteAddress=LocalSubnet，LocalPort=Any。
- 管理员回退：`netsh advfirewall firewall delete rule name="AuraFolio LAN 760eac57"`，或在“Windows Defender 防火墙高级设置”中删除同名规则。

随后在手机上通过真实局域网地址（主机 `192.168.3.2:14574`，非回环、非 HTTPS、`secure:false`）打开 `/__aura/claim` 入口。由于正在运行的 Host 尚未重载修订插件，这次通过 CDP 注入了同一份工作树兼容脚本以验证旧浏览器在真实 LAN 来源下的行为：页面成功显示 34 个会话，到 `ws://192.168.3.2:14574/api/remote.mux` 的 WebSocket 保持 open 并收发消息（发送 17、接收 81）。这证明旧手机在真实局域网 HTTP 来源（非安全上下文；该页通过 CDP 注入了兼容脚本，真机原生 `localStorage` 在这个来源也可用，回退分支未由此触发）下可用。

### 独立审查后的修复与真实提权探针

独立审查复现了 `auto` 在防火墙未放行时仍宣称 LAN-only 的问题。修复后：`State::lan_fallback_ready()` 要求启动时防火墙步骤成功（`lan_warning` 为空）才保留 LAN 备用；`netsh` 失败消息会合并 stderr/stdout 并保留退出码；补充了对应 Rust 与弹窗回归测试，并修正了证据/产品文档中的条件和链接锚点。第二轮复查指出首次隧道启动失败的重连窗口仍会独立生成 LAN 二维码、新增回归测试存在清理竞态，以及断线后的告警提示了当时不存在的“断开”按钮。现已让 `start_locked` 的隧道失败分支统一交给重连调度器（不再自行 `refresh_entry`/生成二维码），让重连耗尽分支先关闭代理再发布 `disconnected` 状态，并把恢复提示按已连接/断开后分别渲染为“断开手机远程后重新开启可重试”/“点击重试会重新开启并再次申请防火墙”（重连中与启动中不追加恢复后缀）。回归测试新增初始快照 `qr`/`url` 为空断言；该测试单独连续运行 10 次全部通过（0 失败）。

为验证编译后的真实防火墙调用路径，临时副本中增加了一个仅手动运行的探针，直接调用 `firewall::ensure` 与 `ipv6::run_command`，规则程序指向临时复制的 `E:\temp\folio-uac-probe\caddy-probe.exe`（不触碰 `760eac57`）：

- 添加：返回 `Ok(LanFirewallOutcome { mode: "auto", rule: "AuraFolio LAN 322fa511", added: true, note: "" })`；`Get-NetFirewallRule` 回读 Enabled=True、Inbound、Allow、Profile=Any、Program 为该临时 caddy、Protocol=TCP、RemoteAddress=LocalSubnet、LocalPort=Any。
- 清理：提权执行 `netsh advfirewall firewall delete rule name="AuraFolio LAN 322fa511"`，退出码 0；`netsh show` 该规则退出码 1（不存在），`760eac57` 与 `AuraFolio IPv6` 仍存在。
- 取消：本机 `ConsentPromptBehaviorAdmin=0`；两次期望取消的探针运行仍返回 `added:true`（提权没有可拒绝的交互），随后都删除了临时规则。因此“用户在 UAC 点否”的真实分支未在本机复现，`UAC_CANCELLED` 映射与 `lan`/`auto` 的取消语义仍只有注入 runner 的自动化测试覆盖。
- 临时规则最终不存在；只剩原有 `AuraFolio LAN 760eac57` 与 `AuraFolio IPv6`。

## 边界与未验证部分

- 现有 Cloudflare Quick Tunnel 进程（PID 10608，自 19:31 起运行）全程未停止、重启或重建，未改隧道 URL。本轮验证未依赖它，也未重新验证公网/蜂窝链路。
- 当前运行的 Folio/Host 未重启。修订后的 `core/index.js`、`core/compat.js`、`core/package.json`、`rail/client.js` 已复制到本机安装目录，需下次重启 Folio 后由官方 Host 重新加载才生效；本机安装的原生 `folio-desktop.exe` 仍是 0.3.7 二进制，不包含本轮 Rust 防火墙/回退逻辑。
- 真实 Host 自动注入、真实局域网非安全来源，以及两者组合（隔离 Host + 临时 Caddy 监听 `192.168.3.2:14575`）均在旧手机上验证。但新 Host 的完整手机远程配对流程（`/__aura/claim`、二维码、自动选路与新的 LAN-only 弹窗）没有在新 Host 上从头走一遍；真实 LAN 的 `/__aura/claim` 验证使用的是正在运行的旧 Host 加 CDP 兼容脚本，现有 Cloudflare 也未重新验证。
- 防火墙规则是本轮按源码同格式手工添加并经回读确认的。独立审查后，又用临时副本中的实际 `firewall::ensure` + `ipv6::run_command` 对临时路径成功添加并清理规则（见上），该探针不写入产品仓库。当前本机提权策略没有可拒绝的 UAC 交互，取消分支的真实交互未复现，仍由自动化测试覆盖；新构建的 Tauri 窗口/安装包也未做真实产品入口验证。
- 新二进制、安装器、更新源、签名与发布均未构建；全量验证未执行。未验证其他 Windows 用户机器、其他旧浏览器、非 Windows 平台、卸载后防火墙规则的自动清理（当前产品不会自动删除该规则）。
- 手机端的自动回退/重试 UI 状态转换、WebSocket 清理与真实蜂窝切换未在真机上验证；后端的 LAN-only 保留与手动重试由 Rust 测试覆盖。旧手机首次打开时“运行中”会话卡的渲染修复已随兼容层在真机验证，但该修复的源码级回归由 rail 测试守护。
- 用户 profile 中实验性 inspector 插件会对 `127.0.0.1:9230` 发起连接并得到拒绝，属本轮之外的既有噪声；未改动该插件。
