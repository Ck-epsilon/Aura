# IPv6 直连

手机远程有两种走法，同一套二维码入口、官方 token 会话与 Caddy 本地反代：

| | IPv6 直连（本文） | 隧道模式 |
|---|---|---|
| 链路 | 手机 → 公网 IPv6 → 本机 Caddy 反代 | 手机 → trycloudflare → 本机 Caddy 反代 |
| 外部依赖 | 无（不用 cloudflared、不用账号） | cloudflared（内置或下载）+ Cloudflare |
| 适用 | 本机有稳定的公网 IPv6、路由器允许入站 | 任何能上网的网络 |

IPv6 直连不经过任何账号或隧道：Caddy 在所选端口上监听全部地址（含 IPv6），二维码里是
`http://[<全局 IPv6>]:<端口>/__aura/smart?p=<配对码>`（扫码页选中可达线路后跳到
`/__aura/claim?p=<配对码>`）。首尾两端都在公网 IPv6 上，所以能连；这也意味着
**任何拿到二维码的人都能操作这台机器**，不要转发截图。

升级前已经扫码的旧链接 `http://[<地址>]:<端口>/?p=<配对码>` 仍然可用：根路径
带 `p` 时会重定向到 `/__aura/claim`，用同一份配对密钥换官方 token 会话；旧的
自定义 cookie 不再使用。配对密钥由启动器状态持久化，所以旧二维码不需要重新生成。

## 启动器支持

Electron 与 Tauri 两个启动器都已支持 IPv6 直连。Tauri 用 Rust 重写了地址检测、稳定地址选择、路由解析、防火墙计划和 60 秒首扫判定，并把 `direct6` 接入远程会话生命周期：

- 桥操作：`ipv6-detect`、`ipv6-start`、`ipv6-status`、`ipv6-stop`、`ipv6-firewall-revoke`；`remote-start` 也可直接指定 `mode: 'direct6'`。
- 自动化：Tauri 有 17 项 IPv6 单元测试与 13 项 remote 集成测试，覆盖检测/选路、路由解析、防火墙计划与 UAC 取消/失败、60 秒判定、地址轮换、重连后守护继续、启动超时、自动恢复、DDNS hostname 加载与初始/轮换保持，以及 Host 停止不被探测/UAC 阻塞。测试注入探测与防火墙 runner，不执行真实提权。
- 与 Electron 的刻意差异：
  - Tauri 的 `ipv6-start` 在探测与 UAC 前先要求 Host 就绪，UAC 后再检查一次；等待 UAC 时不持有远程操作锁，所以 Host 停止/重启可以立即完成，待 UAC 返回后该次启动会取消。
  - Tauri 的 `remote-start` 在 `mode: 'direct6'` 时只接受显式且合法的全局 IPv6 地址；未提供地址时先检测，空字符串与非全局地址直接拒绝。这样不会把空地址或通配地址写进二维码。
  - Windows 的数值型 `SuffixOrigin`/`AddressState` 在 Tauri 中会先归一化为字符串再参与选择（Electron 的评分逻辑只认字符串）。Tauri 的输出因此使用归一化后的状态/来源。
  - Tauri 的 `ipv6-start` 每次都会重建已连接的直连会话；面板在已连接时不会重复发起，但直接调用桥会重启一次并换二维码。
- Tauri 也已接入 IPv6 DDNS hostname、Electron 旧版 userData 偏好一次性迁移和运行期 cloudflared 下载回退（真实下载与迁移尚未以真实启动器运行验证）。真实 UAC/防火墙弹窗与真实手机路径仍未验证，见文末。
- Tauri 目前只发布 Windows；macOS 的检测与防火墙说明只有 Rust 单元测试，没有 macOS 分发。

## 要求

1. **本机有稳定的公网 IPv6 地址**：`2000::/3` 的全局地址，不是 `fe80::` 链路本地，
   也不是 `fc00::/7` 私网（ULA）。Windows 上 `SuffixOrigin` 为 `LinkLayerAddress`
   或 `Dhcp` 才算稳定；只有 `Random` 临时地址时不启用直连，面板会给出
   `no-stable-address` 并建议改用隧道。面板会显示最终选中的地址与来源。
2. **有 IPv6 默认路由**（`::/0`）。Windows 上等价于
   `Get-NetRoute -DestinationPrefix ::/0` 有输出；macOS 上等价于
   `netstat -rn -f inet6` 有 `default` 行。没有默认路由时，地址再漂亮也出不去。
3. **路由器 / 光猫允许入站**：IPv6 没有 NAT，不存在“端口映射”；需要路由器防火墙
   不拦截到本机的入站 TCP。防火墙规则放行的是**本程序**而不是固定端口。
4. **手机蜂窝网络有 IPv6**：用手机流量（关闭 Wi-Fi）扫码。运营商的 APN 必须是
   IPv6 或 IPv4v6；部分套餐/地区只有 IPv4，这时只能用隧道模式。

## 工作原理

1. **检测（只读）**：枚举网卡（Electron 用 `os.networkInterfaces()`；Tauri 用等价的系统接口枚举）筛出全局 IPv6；Windows
   再读 `Get-NetIPAddress` 的 `SuffixOrigin`/`AddressState`/`SkipAsSource`，优先
   稳定来源（EUI-64 / DHCP），从不把 `Random` 临时地址当直连地址。然后按平台跑
   一次路由探测（Windows `Get-NetRoute -DestinationPrefix '::/0'`；macOS
   `netstat -rn -f inet6`）。失败文案是「无 IPv6 默认路由」「本机没有全局 IPv6
   地址」或「只有临时 IPv6 地址，没有稳定地址」。
2. **放行**：Windows 通过一次 UAC 提权添加一条**仅本应用**的入站规则：

   ```
   netsh advfirewall firewall add rule name="AuraFolio IPv6" dir=in action=allow program="<应用 exe>" protocol=TCP
   ```

   规则只对 `program=` 指定的 AuraFolio 可执行文件生效，不按端口全局开放。
   重复启用时先按同一名称删除旧规则再加，保证幂等。

   macOS 不自动修改防火墙：系统防火墙只接受用户在「系统设置 → 网络 → 防火墙」
   里操作。若防火墙已开启，请允许 AuraFolio 接受传入连接。
3. **起反代**：Electron 的 `remote.start({ port, token, mode: 'direct6', address })`
   或 Tauri 的 `ipv6-start`/`remote-start` 跳过 cloudflared，Caddy 在该端口上监听
   全部地址（含 IPv6），二维码默认生成 `http://[<地址>]:<端口>/__aura/smart?p=<配对码>`
   并指向选定的稳定 IPv6 地址；配置了 DDNS hostname 时改用 `http://<hostname>:<端口>`。
   扫码入口、官方 token 会话、反代和停止清理都与隧道模式共用同一份代码。
4. **自测**：helper 收到**首个带正确配对码的 claim 请求**即成功（`pairedAt` /
   `lastRequestAt`），面板转「已验证」并保存 `direct6` 偏好。代理起来时即保存
   `remotePref` 与 `remoteMode: 'direct6'`，60 秒没有请求则失败、停止反代并清除
   `remotePref`（保留先前已验证的 `direct6`）。成功判据只证明“手机到达了本机反代”，不证明前端页面一定可用（见下文）。

## 面板流程

左栏只有「手机远程」一个入口；面板里选「IPv6 直连」：

1. 点击后立即弹窗：大二维码 + 一行必要说明 + 关闭按钮；检测结果/失败原因在弹窗
   下方一行显示。关闭弹窗只关 UI，不会断开连接。
2. Windows 每次显式启用都会弹一次 UAC（取消则提示重试，不启动代理）→ 二维码出现。
   Host 重启后的自动恢复不会重复弹 UAC，而是沿用上一次启用时已有的防火墙规则（若规则已被删除，需要重新启用并再次授权）。
3. 60 秒内手机请求到达即「已验证」；超时则停止代理并给出一行原因。
4. 启用成功即保存 `remotePref: true` 与 `remoteMode: 'direct6'`，手机首次配对成功后保存 `direct6: true`；宿主重启后自动恢复。
5. 守护每 10 秒检查选中的稳定地址：地址消失或换成另一个稳定地址时重新绑定、
   重新生成二维码，并提示「IPv6 地址已变化，请重新扫码」。未配置 DDNS hostname 时旧链接
   确实失效；配置后二维码 URL 不变，提示仍会出现（与 Electron 行为一致），旧链接是否可用
   取决于 DDNS 记录是否已指向新地址。
6. 「撤销防火墙放行」用同一名称删除规则（再次 UAC）：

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
| 手机能连、页面打不开/功能缺失 | 先确认地址未变化（面板会提示重新扫码）；仍不行改用隧道模式 |
| 地址第二天变了 | 守护每 10 秒检测稳定地址并自动重新绑定；未配置 DDNS hostname 时按面板提示重新扫码，配置后需自行更新 DDNS 记录（二维码 URL 不变）。临时地址不会被选为直连地址 |

## 与隧道模式的取舍

- **IPv6 直连**：零外部依赖、零账号、延迟最低；代价是必须有稳定的公网 IPv6 与
  入站放行。适合自己控制的固定网络和“先确认能不能直连”的场景。
- **隧道模式**：能穿透 NAT、手机端最省心；代价是依赖 cloudflared 与 Cloudflare，
  链路更长；cloudflared 已随包提供，Electron 与 Tauri 在副本缺失、过小或（非 Windows）不可执行时
  都会回退到从 GitHub 下载。

两者共用 Caddy 反代的安全边界：二维码里是 AuraFolio 配对码，不是 dsh 启动 token；
手机用官方 token provider 换取 DSH 的 `HttpOnly` 会话 cookie。Caddy 按模式监听
（隧道仅 loopback，直连/LAN/自动监听当前端口）并把 Host/Origin 改写到 loopback；设备管理使用 DSH 官方设备目录。

## DDNS（可选，两版均支持）

在启动器状态文件里加 `remote6.hostname`：

- Electron：`%APPDATA%\aurafolio-launcher\window-state.json`；
- Tauri：`%APPDATA%\dev.aurafolio.desktop\settings.json`。

```json
{ "remote6": { "hostname": "phone.example.com" } }
```

非空 hostname 会让 IPv6 直连的二维码与 `state().url` 改用
`http://<hostname>:<port>/__aura/smart?p=…`，不再内嵌 IPv6 字面量；规范化与
Electron 相同（去首尾空白、忽略大小写去掉一个 `http://`/`https://` 前缀、去掉尾部
`/`），不校验它是合法主机名。AuraFolio **不内置、也不调用任何 DDNS 提供方**；
hostname 需要用户自己维护，地址变化后要在 DDNS 服务侧更新记录。字段在启动器启动时读取，
改完需重启启动器；Tauri 目前没有设置界面，需要在应用关闭时编辑文件。

Tauri 首次启动时会把 Electron `window-state.json` 里的 `remote6.hostname` 复制到
自己的 `settings.json`（只复制一次，之后两边不再同步）。Tauri 的 10 秒地址守护在地址
变化后仍会重新绑定并提示地址已变化，但二维码中的 hostname 保持不变。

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
4. 路由器换前缀/系统轮换地址后，守护是否按预期重新绑定并让旧二维码失效。
5. macOS 系统防火墙开启时，手动放行后是否能连。
