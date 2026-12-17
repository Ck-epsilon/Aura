# IPv6 直连

手机远程有两种走法，同一套二维码入口、官方 token 会话与 Caddy 本地反代：

| | IPv6 直连（本文） | 隧道模式 |
|---|---|---|
| 链路 | 手机 → 公网 IPv6 → 本机 Caddy 反代 | 手机 → trycloudflare → 本机 Caddy 反代 |
| 外部依赖 | 无（不用 cloudflared、不用账号） | cloudflared（内置或下载）+ Cloudflare |
| 适用 | 本机有稳定的公网 IPv6、路由器允许入站 | 任何能上网的网络 |

IPv6 直连不经过任何账号或隧道：Caddy 监听本机需要的地址，二维码里是
`http://[<全局 IPv6>]:<端口>/__aura/smart?p=<配对码>`（扫码页选中可达线路后跳到
`/__aura/claim?p=<配对码>`）。首尾两端都在公网 IPv6 上，所以能连；这也意味着
**任何拿到二维码的人都能操作这台机器**，不要转发截图。

升级前已经扫码的旧链接 `http://[<地址>]:<端口>/?p=<配对码>` 仍然可用：根路径
带 `p` 时会重定向到 `/__aura/claim`，用同一份配对密钥换官方 token 会话；旧的
自定义 cookie 不再使用。配对密钥由启动器状态持久化，所以旧二维码不需要重新生成。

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

1. **检测（只读）**：枚举网卡（`os.networkInterfaces()`）筛出全局 IPv6；Windows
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
3. **起反代**：`remote.start({ port, token, mode: 'direct6' })` 跳过 cloudflared，
   Caddy 监听本机需要的地址，生成 `http://[<地址>]:<端口>/__aura/smart?p=<配对码>`
   与二维码。扫码入口、官方 token 会话、反代和停止清理都与隧道模式共用同一份代码。
4. **自测**：helper 收到**首个带正确配对码的 claim 请求**即成功（`pairedAt` /
   `lastRequestAt`），面板转「已验证」并保存 `direct6` 偏好；60 秒没有请求则失败、
   停止反代、不保存偏好。成功判据只证明“手机到达了本机反代”，不证明前端页面一定
   可用（见下文）。

## 面板流程

左栏只有「手机远程」一个入口；面板里选「IPv6 直连」：

1. 点击后立即弹窗：大二维码 + 一行必要说明 + 关闭按钮；检测结果/失败原因在弹窗
   下方一行显示。关闭弹窗只关 UI，不会断开连接。
2. Windows 首次启用会弹一次 UAC（取消则提示重试，不启动代理）→ 二维码出现。
3. 60 秒内手机请求到达即「已验证」；超时则停止代理并给出一行原因。
4. 成功后保存 `remotePref: true` 与 `remoteMode: 'direct6'`；宿主重启后自动恢复。
5. 守护每 10 秒检查选中的稳定地址：地址消失或换成另一个稳定地址时重新绑定、
   重新生成二维码，并提示「IPv6 地址已变化，请重新扫码」；不假装旧链接仍可用。
6. 「撤销防火墙放行」用同一名称删除规则（再次 UAC）：

   ```
   netsh advfirewall firewall delete rule name="AuraFolio IPv6"
   ```

## 失败排查

| 现象 | 先查什么 |
|---|---|
| 面板显示「无 IPv6 默认路由」 | 路由器/运营商是否下发 IPv6 前缀；`ipconfig /all` 是否只有 `fe80::` |
| 面板显示「本机没有全局 IPv6 地址」 | 系统是否启用 IPv6；VPN/虚拟网卡是否抢走了默认路由 |
| 点启用后没有 UAC 弹窗 | 上次已加过规则（幂等先删后加）；或策略禁止提权 |
| 二维码扫得开但超时 | 手机是否关 Wi-Fi；APN 是否 IPv6；路由器是否禁入站；本机防火墙规则是否存在 |
| 手机能连、页面打不开/功能缺失 | 先确认地址未变化（面板会提示重新扫码）；仍不行改用隧道模式 |
| 地址第二天变了 | 守护每 30 秒检测稳定地址并自动重新绑定；按面板提示重新扫码。临时地址不会被选为直连地址 |

## 与隧道模式的取舍

- **IPv6 直连**：零外部依赖、零账号、延迟最低；代价是必须有稳定的公网 IPv6 与
  入站放行。适合自己控制的固定网络和“先确认能不能直连”的场景。
- **隧道模式**：能穿透 NAT、手机端最省心；代价是依赖 cloudflared 与 Cloudflare，
  链路更长；cloudflared 已随包提供，缺失时才回退下载。

两者共用 Caddy 反代的安全边界：二维码里是 AuraFolio 配对码，不是 dsh 启动 token；
手机用官方 token provider 换取 DSH 的 `HttpOnly` 会话 cookie。Caddy 只监听当前模式
需要的地址并把 Host/Origin 改写到 loopback；设备管理使用 DSH 官方设备目录。

## DDNS（可选）

在启动器状态文件 `window-state.json` 里加：

```json
{ "remote6": { "hostname": "phone.example.com" } }
```

IPv6 直连的二维码与 `state().url` 会改用 `http://<hostname>:<port>/__aura/smart?p=…`，
不再内嵌 IPv6 字面量。AuraFolio **不内置、也不调用任何 DDNS 提供方**；hostname
需要用户自己维护。
该字段在启动器启动时读取，改完需重启启动器。

## 必须在用户机器上实测的部分

自动化测试（`scripts/test-ipv6.cjs`）只断言检测解析、URL 格式、放行命令与失败原因，
不会真的执行 netsh，也不会证明下面这些事情：

1. UAC 弹窗真的出现，规则真的写进 Windows 防火墙（以及撤销真的删掉）。
2. 路由器真的放行到本机的入站 TCP；运营商真的给了可入站的 IPv6。
3. 手机蜂窝网络真的有 IPv6，扫码后能到达本机代理（60 秒内）。
4. 路由器换前缀/系统轮换地址后，守护是否按预期重新绑定并让旧二维码失效。
5. macOS 系统防火墙开启时，手动放行后是否能连。
