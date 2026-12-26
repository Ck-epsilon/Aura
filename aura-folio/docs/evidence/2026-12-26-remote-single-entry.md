# 手机远程：单一二维码入口与跨网络恢复（2026-12-26）

状态：主路径（自动连接启动 Cloudflare Quick Tunnel 并作为统一入口）源码实现与受控验证完成；未使用真实手机、真实蜂窝网络或真实 Cloudflare 隧道验收。LAN-only 回退与 Quick Tunnel 换发新随机 URL 的结构性边界见末尾。

## 改了什么

- 点击官方侧栏「手机远程」会在原主视图之上打开 `shell.overlay` 的帧级二维码弹窗，不再注册 `auraf-remote` 主槽位，也不调用 `selectPanel`：入口图标在行按钮上以 capture 监听拦截点击（含 More 菜单项和键盘触发的 click），因此对话或项目栈不会被替换、卸载或重建。弹窗按真实 `remote-status` 决定初始状态：已有连接或重连中（即使 `qr` 为空）直接显示当前状态，不重启；`retryExhausted` 显示失败与重试；只有 `idle` 才自动发起 `remote-start auto`。关闭只清 UI store 且不发送 `remote-stop`；断开连接与重试仍是弹窗内的显式操作。direct6 的 `ipv6-status` 轮询与超时清理保留，`remote-status` 变为 idle 或 disconnected 时也会清掉过期二维码并保留重试。原局域网、IPv6 直连、固定 Cloudflare 隧道仍在弹窗内默认折叠的「高级：固定单条线路（排查用）」里；自建中继仍明确未接入。
- 复核后修正：`direct6` 超时清空 `live.qr` 并让二维码同步 effect 忽略 disconnected／idle，避免清码与旧码回填互相触发；`live.qr` 改变会替换弹窗当前码。超时后点“重试”直接 `ipv6-start`，`remote-retry` 返回带 phase 的错误也不再被吞。窄屏 drawer 在打开前通过 `ctx.layout.toggleSidebar()` 收起；More 菜单项先派发 `cancelable` Escape 关闭 portal 菜单再开弹窗（菜单的 `preventDefault()` 会阻止 drawer 的 useModalLayer 把抽屉重新打开）；`PhoneModal` 打开时把焦点移入 dialog、在 document capture 层 trapped Tab（含关闭/恢复焦点），Escape 仍关闭弹窗；dialog 经 `ReactDOM.createPortal` 挂到 `document.body`，zIndex 1300，高于右侧 z40 fullscreen／z60 floating 浮层，不受 `shell.overlay` z20 stacking context 限制。
- 入口页脚本 `folio-desktop/src-tauri/src/remote/smart-page.js` 用实际 `fetch('/__aura/ping')` 探测当前浏览器允许它访问的候选：跨网络可达的 `tunnel` 排在最前（固定 `direct6` 中为 `ipv6`），同层优先当前 origin，再按延迟与优先级排序。它不再把“局域网最快”当成首选，因此不会主动跳到离开 Wi-Fi 后无法加载的地址。
- 入口页没有可用线路时不会跳到死地址，会显示自动重试并在 `online`／`pageshow`／可见性变化时重试。
- 手机页看守（`packages/rail/client.js` 的 `installTransportFailover`）在加载后立即检测当前 origin，此后每 5 秒、`online`、`pageshow`、可见性和网络变化（可用时）时检查。当前 origin 可达时不会为了更快的局域网线路换 origin；连续失败（网络事件立即处理）才从加载时缓存的 `/__aura/candidates` 里选择可达的稳定候选。另有一种良性升级：当前 origin 仍是健康的 HTTP LAN，而稳定隧道可达时，会主动升级到隧道以取得跨网络连续性。仅当至少有两个候选时才读取官方 owner `loginUrl()`；该链接是原 failover 已经使用的 Host 级可重用到重启的登录 token，会按原官方 token-login 机制放到另一候选 origin 的导航 URL 里。它不是本轮新增的凭据类型，token 只在页面内存，不写存储或日志；本轮收紧了读取条件，并明确它会用于“连续失败后的迁移”和“健康 LAN 到稳定隧道的主动升级”两类迁移。
- 原 `loginUrl()` 读取失败或返回 `{ok:false}` 时，页面会在后续健康检查节拍重试，不会因为一次暂时失败永久失去迁移能力。
- 自动模式仍是原有的后端模式：同时起局域网监听和 Cloudflare Quick Tunnel，保持官方 token→cookie、CORS/Origin 校验、helper 的配对码校验、权限与设备吊销路径不变；没有更换公网中继，也没有放宽访问控制。

## 可复现验证

在 `aura-folio` 目录：

```powershell
node scripts/test-remote-single-entry.cjs
node scripts/test-remote-popup.cjs
node scripts/test-remote-single-entry-browser.cjs   # 本机有 Chrome 时；可用 CHROME_PATH 指定
```

- `test-remote-single-entry.cjs`：31 PASS。覆盖稳定隧道优先于更快的局域网；在隧道 origin 且局域网不可达时仍从同一 origin 进入 claim；从局域网首访升级到隧道（含健康 LAN 主动升级的 rail 看守场景）；隧道不可用而页面由局域网进入时回退；无线路时自动重试并在 `online` 后恢复；健康隧道不会被主动换走（含 helper 暂未列出隧道候选、以及单候选页面不读取 owner 登录链接）；`loginUrl()` 一次失败后由健康节拍重试恢复；切网后由 `online`、`pageshow` 或连续两次 interval 失败触发时，用缓存候选与官方登录链接迁到隧道；在新隧道 origin 的初始检查为 online，无需再次扫码。
- `test-remote-popup.cjs`：81 PASS。用无 DOM 的最小 React hook 状态机驱动真实 `RemotePanel` 与 `RemotePopupHost`：用假侧栏行按钮验证 capture 监听阻止原 selectPanel 导航、弹窗 store 开关、卸载清理、窄屏 drawer 与 More 菜单处理、dialog 焦点陷阱及 body portal；空闲打开即请求 `remote-start auto` 并显示二维码；已有连接复用原二维码、不发新 `remote-start`；重连中（qr 为空）和重试耗尽重开均不发 `remote-start`；关闭（含 stop 未决时关闭）不停止连接且晚到 ack 不重复 onClose；显式断开、失败后重试、重试成功、direct6 的 `ipv6-status` 超时在反复 render 后仍稳定清码、超时及 idle 重试、重试错误可见、二维码更新替换、高级区折叠及旧独立页面标记消失均被断言。
- `test-remote-single-entry-browser.cjs`：2 PASS。无头 Chrome 执行真实 `smart-page.js`，本地两个 HTTP origin 充当局域网与隧道；初次加载从 `/__aura/smart` 选到隧道，经 `/__aura/claim` 的 303 + `Set-Cookie` 到达带会话 cookie 的 `/` 应用页；停掉局域网服务器后，在同一浏览器 profile 重新加载隧道应用的 `/` 根地址，仍带 cookie 到达 `app via tunnel`。它验证了二维码入口选择、claim 和同地址重载，但仍不是实际 HTTPS 隧道、真实手机或完整 DSH 页面；两个候选都使用本地 HTTP，不验证混合内容边界。

在 `aura-folio/folio-desktop/src-tauri` 目录：

```powershell
cargo test --lib remote:: --offline -j 2 -- --test-threads=1
cargo test --lib --offline -j 2 -- --test-threads=1
```

- 若当前工作树尚未按仓库 README 暂存开发态 Caddy／cloudflared，先回到 `aura-folio` 运行 `node scripts/prepare-caddy.cjs win32-x64` 与 `node scripts/prepare-cloudflared.cjs win32-x64`。
- `remote::`：47 passed，0 failed。使用真实开发态 Caddy、模拟 dsh Host 和假 cloudflared，覆盖原 pairing/claim、token/cookie 登录与复用、helper 路由、局域网与 IPv6 直连、自动模式、隧道重连和错误回退。
- 全量 Rust 库测试：175 passed，0 failed，1 ignored。当前环境需要把 `TEMP`／`TMP` 指向可写工作目录并设置 `CARGO_PROFILE_DEV_DEBUG=0` 才能避开此机 C: 临时目录权限及 MSVC 调试记录问题；这是本地构建环境设置，不是产品改动。

在 `aura-folio/folio-desktop` 的 Node 测试（不依赖真实 DSH）：

```powershell
node --test tests/launcher.test.mjs tests/window-actions.test.mjs tests/updater.test.mjs tests/release.test.mjs
```

结果：30 passed，0 failed，1 skipped（原有本地签名资产条件用例）。

## 边界与阻塞点

- 真实手机 Wi-Fi↔蜂窝切换、真实公网 Quick Tunnel、Windows UAC／防火墙及真实 dsh Host 的完整页面仍未实机验收；上述测试是浏览器逻辑、Node VM、模拟网络可达性、本地 Chrome 与真实开发态 Caddy 的证据。
- 为避免跳到不可达的仅局域网地址，Wi-Fi 下也优先使用隧道，局域网直连不再自动作为“最快路线”；需要固定单线路的用户仍可在弹窗内高级区手动选。主验收场景成立的前提是：统一自动入口成功启动并持有 Cloudflare Quick Tunnel，即单二维码本身是跨网络可达的隧道 origin。
- HTTPS 入口能否探测明文 HTTP 局域网依赖浏览器的混合内容／本地网络访问策略，旧实现也已有该限制。本机 Chrome 159 的一次临时 HTTPS 自签测试（不是提交的测试）在允许本地网络后可以请求私有 IP；这不能推出移动 Safari 等也允许。因此本实现对主 HTTPS 路径不承诺 LAN 回退；LAN 回退只适用于页面本来由 HTTP 局域网地址进入的情况，属于结构性限制，不能仅靠页面脚本绕过。
- 如果自动模式启动时隧道不可用，只能先得到 LAN-only 二维码。手机离开该局域网后旧页面既不能加载，也不能取得后来才生成的新隧道 URL；即使桌面端隧道之后恢复，也必须先回到该局域网重新加载页面，或从电脑重新取得当前入口地址。可选替代方案：配置固定域名的命名 Cloudflare Tunnel 或稳定公网 IPv6 DDNS，或为局域网入口配置受信任的 HTTPS 证书，避免把唯一入口绑在私有 IP。当前没有配置这些外部资源，不能宣称覆盖这种故障分支。
- Cloudflare Quick Tunnel 在重连后可能换发新的随机 URL，旧 URL 也会失效；要跨越这一场景同样需要固定域名的命名隧道或其它稳定公网地址。
