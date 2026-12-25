# IPv6 直连

手机远程有多种到达方式，共用二维码入口、官方 token 会话与 Caddy 本地反代。本文详细说明 IPv6 直连；当前 0.3.5 界面还提供局域网和 Cloudflare 隧道，三张可用卡之外的自建中继卡禁用。下文夹杂早期 Electron 与实验性 `launcher-tauri` 的移植转记；涉及当前 Folio Desktop 0.3.5 时，以文中标明的当前行为为准，历史测试数字与其他外壳的持久化、迁移或路径不能当作本版交付事实。

| | IPv6 直连（本文） | 隧道模式 |
|---|---|---|
| 链路 | 手机 → 公网 IPv6 → 本机 Caddy 反代 | 手机 → trycloudflare → 本机 Caddy 反代 |
| 外部依赖 | 无（不用 cloudflared、不用账号） | cloudflared（内置或下载）+ Cloudflare |
| 适用 | 本机有稳定的公网 IPv6、路由器允许入站 | 任何能上网的网络 |

IPv6 直连不经过任何账号或隧道：Caddy 在所选端口上监听全部地址（含 IPv6），二维码里是
`http://[<全局 IPv6>]:<端口>/__aura/smart?p=<配对码>`（扫码页选中可达线路后跳到
`/__aura/claim?p=<配对码>`）。两端都在公网 IPv6 上并不保证能连：还需两端路由可达及主机防火墙实际放行监听进程（见下文 Windows 规则缺口）；这也意味着
**任何拿到二维码的人都能操作这台机器**，不要转发截图。

0.3.5 保留历史旧链接的路径形状 `http://[<地址>]:<端口>/?p=<配对码>`：根路径
带当前配对码 `p` 时会重定向到 `/__aura/claim` 换官方 token 会话，旧的自定义 cookie 不再使用。但升级前已扫码的旧链接带的是旧进程的配对码；当前版本没有 Electron→Tauri 配对移交，旧码在根路径即被拒（403），把链接形状中的码换成当前码才可用。Folio Desktop 0.3.5 只在当前进程内存保留配对能力，不把配对密钥写入 `remote-state.json`；重启会生成新配对，不能把旧二维码／链接当作升级后仍可用。
只有历史 Electron 与实验性 `launcher-tauri` 的旧记录提到持久化配对，不适用于当前版本。

## 启动器支持

IPv6 直连存在于历史 Electron 外壳与 Rust 桌面线；当前维护的是 Folio Desktop 0.3.5，其 `folio-desktop` 用 Rust 重写地址检测、稳定地址选择、路由解析、防火墙计划和 60 秒首扫判定，并把 `direct6` 接入远程会话生命周期。本节及后文保留部分早期 `launcher-tauri` 移植的原文与测试转记，不用作当前验收记录：

- 桥操作：`ipv6-detect`、`ipv6-start`、`ipv6-status`、`ipv6-stop`、`ipv6-firewall-revoke`；`remote-start` 也可直接指定 `mode: 'direct6'`。
- 自动化：早期 `launcher-tauri` 的转记称当时有 17 项 IPv6 单元测试与 13 项 remote 集成测试，覆盖检测/选路、路由解析、防火墙计划与 UAC 取消/失败、60 秒判定、地址轮换、重连后守护继续、启动超时、自动恢复、DDNS hostname 加载与初始/轮换保持，以及 Host 停止不被探测/UAC 阻塞。测试注入探测与防火墙 runner，不执行真实提权；这些是 2026-12-18 的历史实验数字，不是本轮对当前 Folio Desktop 的测试计数或实跑结果。
- 与 Electron 的刻意差异：
  - Tauri 的 `ipv6-start` 在探测与 UAC 前先要求 Host 就绪，UAC 后再检查一次；等待 UAC 时不持有远程操作锁，所以 Host 停止/重启可以立即完成，待 UAC 返回后该次启动会取消。
  - Tauri 的 `remote-start` 在 `mode: 'direct6'` 时只接受显式且合法的全局 IPv6 地址；未提供地址时先检测，空字符串与非全局地址直接拒绝。这样不会把空地址或通配地址写进二维码。
  - Windows 的数值型 `SuffixOrigin`/`AddressState` 在当前 Rust 中会先转换／归一化再参与选择。`SuffixOrigin` 数值表覆盖 0–5（other、manual、wellknown、dhcp、linklayeraddress、random）；未映射的数值 `6`（Windows 的 RandomDhcp）保留为字符串 `6` 并按来源未知处理，不作为稳定来源。Electron 旧实现也会先把数值后缀来源映射为名称再比较；Tauri 输出使用归一化后的状态/来源。
  - Tauri 的 `ipv6-start` 每次先取消并重置后端直连自测；只有地址检测、Host 检查与 Windows 防火墙/UAC 均通过并进入正常启动时，才会停止并重建已有直连代理；此前检测、Host 检查或 UAC/防火墙失败/取消不会停止现有代理。面板在已连接且快照的 `live.qr` 非空时不会重复发起，但同地址重连后 `connected` 而 `qr` 为空的边界例外（见下文），点卡仍会发 `ipv6-start`；直接调用桥也走同一流程，成功进入启动才重启代理。正常重建会复用内存中的配对与首选端口，地址、端口和配对不变时二维码内容也不变；端口冲突等情况下端口可能变化，显式吊销会清除配对，未配置 DDNS hostname 时地址变化也会改变 URL（配置 hostname 时 URL 不变），不能把每次调用都理解为必然换新码或吊销凭据。
- 早期 `launcher-tauri` 曾接入 IPv6 DDNS hostname、Electron 旧版 userData 偏好一次性迁移和运行期 cloudflared 下载回退。当前 Folio Desktop 0.3.5 可在自己的 `settings.json` 配置 `remote6.hostname`；随包／缓存不可用时，它只为 Windows x64 下载固定版本 `2026.11.2` 的 cloudflared，并在内建 SHA-256 校验通过后才执行，其它平台须有随包或缓存件（见[隐私政策](PRIVACY.md)）。它不导入 Electron 的 `window-state.json`，也不执行后文旧实验的 hostname 迁移。本文的静态校正不构成真实下载、防火墙或手机路径验收。
- Tauri 目前只发布 Windows；macOS 的检测与防火墙说明只有 Rust 单元测试，没有 macOS 分发。

## 要求

1. **本机有稳定的公网 IPv6 地址**：可用于公网直连的全局地址，不是 `fe80::` 链路本地、
   `fc00::/7` 私有 ULA、组播或未指定等不可用地址。0.3.5 的 Rust 选择器把 `SuffixOrigin` 为
   `LinkLayerAddress`、`Dhcp`、`Manual` 或 `WellKnown` 的地址计为稳定来源；字符串 `Random` 和 `RandomDhcp` 被按临时地址处理，但数值映射没有收录 RandomDhcp 的数值 `6`，它会保留为字符串 `6`、归为来源未知，同样不被当作稳定地址。只要候选有逐地址元数据，来源未知、`Deprecated` 或 `SkipAsSource` 的候选就不算可用稳定地址；但当前 Rust 对缺失元数据并非全部 fail-closed：macOS 不查询这些元数据，Windows 也只为匹配到的地址合并元数据，某个候选完全没有元数据时仍可按接口顺序被当作稳定项选中，`invalid`／`tentative`／`duplicate` 状态也只是扣分，不单独取消资格。只有元数据查询整体失败或没有返回可用行时才把全部候选标为不可用并报 `address-metadata-unavailable`；有候选但无可用稳定项时给出 `no-stable-address`，失败提示建议改用隧道。
   面板会显示最终选中的地址与来源；失败提示中的“EUI-64 或 DHCP”是较窄的提醒文案，不代表实际只接受这两类稳定来源。
2. **有 IPv6 默认路由**（`::/0`）。Windows 上等价于
   `Get-NetRoute -DestinationPrefix ::/0` 有输出；macOS 上等价于
   `netstat -rn -f inet6` 有 `default` 行。没有默认路由时，地址再漂亮也出不去。
3. **路由器 / 光猫允许入站**：IPv6 没有 NAT，不存在“端口映射”；需要路由器防火墙
   不拦截到本机的入站 TCP。防火墙规则放行的是**本程序**而不是固定端口。
4. **手机蜂窝网络有 IPv6**：用手机流量（关闭 Wi-Fi）扫码。运营商的 APN 必须是
   IPv6 或 IPv4v6；部分套餐/地区只有 IPv4，这时只能用隧道模式。

## 工作原理

1. **检测（只读）**：枚举网卡（Electron 用 `os.networkInterfaces()`；当前 Rust 桌面线用系统接口枚举）筛出候选 IPv6；Windows
   再读 `Get-NetIPAddress` 的 `SuffixOrigin`/`AddressState`/`SkipAsSource`；当前 Rust 将 `LinkLayerAddress`、`Dhcp`、`Manual`、`WellKnown` 视为稳定来源，字符串 `Random`、`RandomDhcp` 按临时地址处理，数值 `6` 未映射而成为未知来源；只要候选有逐地址元数据，这些临时或未知来源都不计稳定，已弃用或 `SkipAsSource` 的候选也被排除。但缺逐地址元数据的候选不走这一规则：macOS 不查询这些字段；Windows 的地址查询在有可用行时只合并匹配到的行，未匹配候选的元数据为空，这些候选仍可按接口顺序作为稳定项参与选择，`invalid`／`tentative`／`duplicate` 也只扣分；只有查询整体失败或未返回可用行才将全部候选标为元数据不可用，有候选但无稳定项时检测原因为 `no-stable-address`，无候选时为 `no-global-address`。
   然后按平台跑
   一次路由探测（Windows `Get-NetRoute -DestinationPrefix '::/0'`；macOS
   `netstat -rn -f inet6`）。失败文案包括「无 IPv6 默认路由」「本机没有全局 IPv6
   地址」或「只有临时 IPv6 地址，没有稳定地址」；元数据整体不可用时报「无法读取 IPv6 地址元数据」，其他情况兜底「IPv6 直连不可用」。
2. **放行（授权对象与监听进程不一致）**：Windows 通过一次 UAC 提权添加一条以 Folio 主程序为 `program=` 对象的入站规则：

   ```
   netsh advfirewall firewall add rule name="AuraFolio IPv6" dir=in action=allow program="<应用 exe>" protocol=TCP
   ```

   规则只对 `program=` 指定的主程序（`RemoteOptions.app_path` 或 `current_exe()`）生效，不按端口全局开放。direct6 实际由独立的随包 `caddy.exe` 子进程监听 `:<端口>`；这条规则授权的是 Folio 主程序，不是 Caddy。若 Windows 默认阻止入站且未另行为 Caddy 放行，添加该规则本身不能保证手机可达；此结论为静态核对，未实机验证防火墙或连通性。
   重复启用时先按同一名称删除旧规则再加，保证幂等。

   macOS 不自动修改防火墙：系统防火墙只接受用户在「系统设置 → 网络 → 防火墙」
   里操作。若防火墙已开启，请允许 AuraFolio 接受传入连接。
3. **起反代**：Electron 的 `remote.start({ port, token, mode: 'direct6', address })`
   或 Tauri 的 `ipv6-start`/`remote-start` 跳过 cloudflared，Caddy 在该端口上监听
   全部地址（含 IPv6），二维码默认生成 `http://[<地址>]:<端口>/__aura/smart?p=<配对码>`
   并指向选定的稳定 IPv6 地址；配置了 DDNS hostname 时改用 `http://<hostname>:<端口>`。
   扫码入口、官方 token 会话、反代和停止清理都与隧道模式共用同一份代码。
4. **自测**：helper 收到**首个带正确配对码的 claim 请求**就立即记录 `pairedAt`；`lastRequestAt` 只在该 claim 带有效既有上游 cookie、token 登录成功，或后续已认证的 helper 辅助路径 `/__aura/unread`、`/__aura/loop`、`/__aura/candidates` 请求时更新；普通官方页面、API、WebSocket、`/__aura/ping` 与 `/__aura/smart` 不刷新它。
   后端直连自测阶段转 `verified`、记录 `verifiedAt` 并保存 `direct6` 偏好。这个 `verified` 只是后端成功判据，不是独立的已验证徽标或连接阶段切换：rail 在正常代理启动、返回 `connected` 时已显示「已连接」，早于手机请求；首扫成功后状态仍是「已连接」，但正常登录成功会更新 `lastRequestAt`，连接卡的「最近活动」会在之后一次轮询从「暂无」变为「刚刚」等时间文案（登录失败可能只记 `pairedAt`，该时间不更新）。
   代理起来时即保存 `remotePref` 与 `remoteMode: 'direct6'`，60 秒没有请求则失败、停止反代并清除
   `remotePref`（保留先前已验证的 `direct6`）。成功判据只证明“手机到达了本机反代”，不证明前端页面一定可用（见下文）。

## 面板流程

从左栏独立的「手机远程」主面板入口打开（不能从「项目栈」面板进入）；在面板里选「IPv6 直连」：

1. 点击后立即弹窗：准备阶段显示占位文案「二维码准备中…」（失败则「未生成二维码」）、必要说明和关闭按钮；检测/UAC 与启动完成后后端返回二维码，弹窗内才替换为大二维码图像。检测结果/失败原因在弹窗
   下方一行显示。关闭弹窗只关 UI，不会断开连接。
2. Windows 每次显式启用都会弹一次 UAC；取消则不启动代理也不生成二维码，弹窗停在「未生成二维码」，下方显示「失败：UAC 提权被取消，防火墙规则没有添加」。后端失败数据虽带重试提示，rail 的失败分支不显示它；成功返回后二维码才出现。
   本进程拥有的 Host 就绪后（例如 Host 重启，或正常退出 Folio 后重开并再次由它启动自有 Host），自动恢复不重复弹 UAC，而是沿用上一次显式启用时已有的防火墙规则（若规则已被删除，需要重新启用并再次授权）。
3. 面板在正常启动响应后即显示「已连接」，可能早于任何手机请求；60 秒内手机请求到达只把后端自测判据转为 `verified`，不切换已连接阶段，也没有单独的已验证徽标，但正常登录成功会在下一次轮询更新连接卡片的「最近活动」时间；超时则后端停止代理并记录原因，但 rail 有轮询竞态：若常规 `remote-status` 先返回 `idle`，它会清掉 `live.mode`、取消 IPv6 轮询，旧二维码弹窗可以留着，启动说明行又遮住 `resumeError`，超时原因未必可见；若 IPv6 轮询先处理响应，才清掉旧码并显示失败行。
4. 启用成功即保存 `remotePref: true` 与 `remoteMode: 'direct6'`；后端自测转 `verified` 后保存 `direct6: true`（不是单独的已验证徽标或已连接阶段切换；「最近活动」仍会随正常登录更新）。自动恢复的闸门是 `remotePref: true` 与 `remoteMode: 'direct6'`，不读取 `direct6: true`：正常退出 Folio 不清 `remotePref`，重开并再次拥有就绪的自有 Host 时会尝试按保存的偏好恢复（新进程重新生成内存配对）；60 秒超时清除 `remotePref` 后则不会自动恢复。
5. 守护每 10 秒检查选中的稳定地址。后端在另一个可用稳定地址替换当前项（`rebind`）时更新地址、重生成后端二维码并设置 `addressChanged`；但 rail 正常启用后会保留非空的启动说明行，状态提示和弹窗说明都优先显示它，所以自动变化提示在正常路径下不会显示。
   候选为空（`vanished`）或仅有不稳定候选（`unavailable`）时，后端清空内部 `public_url` 与 `qr` 并进入重连，重试耗尽可断开；在重连重试尚未耗尽期间，`remote-status` 的 `url`／`smart` 仍返回旧入口，耗尽后进入 `disconnected`、关闭代理并清空这些入口；已经打开且已有二维码的弹窗不会自动清空或换成新码，关闭前仍显示旧图。
   候选列表非空且全部被标为元数据整体不可用（即使旧地址已不在本轮候选中）：守护返回 `keep`，保留后端当前地址、内部 URL／qr 与 `connected`，设置 `addressWarning` 而不重连；这个警告同样会被 rail 的启动说明行遮住，点击已连接卡还会确认并清除该 flag。若重连只选回同一地址且 Caddy/helper 仍可用，当前实现不恢复已清空的 `qr`，却把 `phase` 设回 `connected`，这是恢复边界，不能只凭 `connected` 认为码已恢复。
   即使后端 `addressChanged` 已更新 `qr`，重开已连接卡会重新读取 `live.qr`，却会在同一点击中清除该 flag 并发送 `remote-ack`，不展示变化提示；未关闭的旧弹窗也不会自动刷新成新码。未配置 DDNS hostname 时 `rebind` 后旧链接可能失效，不保证仍能使用，应重新扫码；只有旧地址已移除或不可达时才必然失效，实际可用性仍需真机验证。配置后二维码 URL 不变，但同样不能依赖上述自动提示，旧链接是否可用取决于 DDNS 记录是否已指向新地址。
6. 「撤销 IPv6 防火墙放行」只删除规则，不断开现有会话（再次 UAC）。连接中且快照仍有二维码时，直接点「IPv6 直连」卡只会重开现有二维码，不重新添加规则；要重新放行须先点面板的「断开连接」，再选卡重新启用。例外是上述同地址重连后 `connected` 但 `qr` 为空的边界：`alreadyOn` 因 `qr` 为空不成立，点卡会再次发 `ipv6-start`，在 Windows 上重新申请 UAC 并添加规则：

   ```
   netsh advfirewall firewall delete rule name="AuraFolio IPv6"
   ```

## 失败排查

| 现象 | 先查什么 |
|---|---|
| 面板显示「无 IPv6 默认路由」 | 路由器/运营商是否下发 IPv6 前缀；`ipconfig /all` 是否只有 `fe80::` |
| 面板显示「本机没有全局 IPv6 地址」 | 系统是否启用 IPv6；VPN/虚拟网卡是否抢走了默认路由 |
| 点启用后没有 UAC 弹窗 | 检查是否被组策略禁止提权，或提权窗口被安全软件拦截；Host 自动恢复按设计不会弹 UAC |
| 二维码扫得开但超时 | 手机是否关 Wi-Fi；APN 是否 IPv6；路由器是否禁入站；本机防火墙规则是否存在 |
| 手机能连、页面打不开/功能缺失 | 先确认地址与连接状态：后端换到另一个可用稳定地址会更新二维码并设置 `addressChanged`，但正常启用后的启动说明行会遮住自动提示，重开卡又会确认并清除该 flag；已打开的旧二维码弹窗不会自动换新码。候选为空或仅剩不稳定候选时会重连；重试尚未耗尽期间状态快照仍带旧 URL，耗尽断开后入口才清空，旧弹窗不自动清码。仍不行改用隧道模式 |
| 地址第二天变了 | 守护每 10 秒检测：换到另一个可用稳定地址时后端重新绑定并重生成二维码、设置 `addressChanged`；但正常启用留下的启动说明行在 rail 中优先显示，重开已连接卡也会清除该 flag 并确认，故不要依赖自动变化提示，已打开的旧弹窗也不会自动替换成新码。候选为空或仅有不稳定候选时先重连并清空后端内部 `public_url`／`qr`；重试尚未耗尽时状态快照的 `url`／`smart` 仍是旧入口，耗尽断开后才清空，已打开弹窗仍保留旧码；重连成功且 Caddy/helper 仍在时，只有选到不同地址的分支会刷新入口并重生成码。候选列表非空且全被标为元数据不可用则返回 `keep`：保留旧地址、内部 URL／qr 与 `connected`，设置 `addressWarning` 而不重连，该警告同样被正常启动说明行遮住。重连若只选回同一地址且 Caddy/helper 仍在，`phase` 会回到 `connected` 但 `qr` 不恢复。未配置 DDNS hostname 时 `rebind` 后旧链接可能失效、应重新扫码（只有旧地址已移除或不可达时才必然失效），配置后需自行更新 DDNS 记录（二维码 URL 不变）。已识别临时来源不计为稳定，但缺逐地址元数据的候选仍可能被选中，不能保证所选地址绝非临时地址 |

## 与隧道模式的取舍

- **IPv6 直连**：零外部依赖、零账号、延迟最低；代价是必须有稳定的公网 IPv6 与
  入站放行。适合自己控制的固定网络和“先确认能不能直连”的场景。
- **隧道模式**：能穿透 NAT、手机端最省心；代价是依赖 cloudflared 与 Cloudflare，
  链路更长；cloudflared 已随包提供。冻结 0.3.1 的 Rust 与 Electron 旧实现在副本缺失、过小或（非 Windows）不可执行时会回退到从 GitHub 下载（冻结 Rust 的 URL 选择覆盖 Windows x64/arm64 与 macOS x64/arm64）。
  当前 0.3.5 的 Rust 运行时只允许 Windows x64 自动下载，并固定版本 `2026.11.2` 与 SHA-256；其他平台须有随包或缓存件，否则报错而不下载。随包或缓存件只按普通文件与至少 20 MiB 接受，不重算摘要。

两者共用 Caddy 反代的安全边界：二维码里是 AuraFolio 配对码，不是 dsh 启动 token；
手机用官方 token provider 换取 DSH 的 `HttpOnly` 会话 cookie。Caddy 按模式监听
（隧道仅 loopback，直连/LAN/自动监听当前端口）并把 Host/Origin 改写到 loopback；设备管理使用 DSH 官方设备目录。

## DDNS（可选；当前 Folio Desktop 0.3.5 与历史 Electron）

在启动器状态文件里加 `remote6.hostname`：

- Electron：`%APPDATA%\aurafolio-launcher\window-state.json`；
- 当前 Folio Desktop 0.3.5（`folio-desktop`）：`%APPDATA%\dev.aurafolio.folio\settings.json`。早期实验性 `launcher-tauri` 使用 `%APPDATA%\dev.aurafolio.desktop\settings.json`，那不是当前版本的数据目录。

```json
{ "remote6": { "hostname": "phone.example.com" } }
```

非空 hostname 会让 IPv6 直连的二维码与 `state().url` 改用
`http://<hostname>:<port>/__aura/smart?p=…`，不再内嵌 IPv6 字面量；规范化与
Electron 相同（去首尾空白、忽略大小写去掉一个 `http://`/`https://` 前缀、去掉尾部
`/`），不校验它是合法主机名。AuraFolio **不内置、也不调用任何 DDNS 提供方**；
hostname 需要用户自己维护，地址变化后要在 DDNS 服务侧更新记录。字段在启动器启动时读取，
改完需重启启动器；Tauri 目前没有设置界面，需要在应用关闭时编辑文件。

当前 Folio Desktop 0.3.5 首次启动不会把 Electron `window-state.json` 里的 `remote6.hostname`
复制到自己的 `settings.json`；要使用 DDNS hostname，须把字段配置在上面的 `dev.aurafolio.folio\settings.json`。
只有历史实验性 `launcher-tauri` 的转记声称做过一次性迁移，当前版本没有这项迁移。该早期实验记录还说 10 秒地址守护在地址变化后会重新绑定并提示地址已变化，而二维码中的 hostname 保持不变；本轮没有运行验证这些历史网络行为。

## 必须在用户机器上实测的部分

自动化测试不会真的执行 netsh，也不会证明下面这些事情：

- Electron：`scripts/test-ipv6.cjs` 断言检测解析、URL 格式、放行命令与失败原因。
- Tauri：2026-12-18 在 `launcher-tauri` 运行 `cargo test --locked` 为
  122 passed（含 17 项 IPv6 单元测试与 13 项 remote 集成测试）。测试同样注入探测与
  防火墙 runner，不执行真实提权、netsh 或修改本机防火墙。

下面这些必须在用户机器上实测：

1. UAC 弹窗真的出现，规则真的写进 Windows 防火墙（以及撤销真的删掉）。
2. 路由器真的放行到本机的入站 TCP；运营商真的给了可入站的 IPv6。
3. 手机蜂窝网络真的有 IPv6，扫码后能到达本机代理（60 秒内）。
4. 路由器换前缀/系统轮换地址后，守护是否按预期重新绑定；未配置 DDNS hostname 时旧二维码是否失效，以及面板是否真的显示变化提示、已打开的二维码弹窗是否更新。
5. macOS 系统防火墙开启时，手动放行后是否能连。
