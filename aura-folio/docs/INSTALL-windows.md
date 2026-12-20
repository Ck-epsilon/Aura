# Windows 安装与升级说明（Electron 版 NSIS / 便携 zip，未签名）

AuraFolio 以 **NSIS 安装包** 与 **便携 zip** 分发，均没有 Authenticode 代码签名。NSIS 版一键安装，并支持在托盘里检查/安装更新；便携 zip 解压即用，升级靠手动覆盖（见 §6）。
本文件以 Electron 版为准；实验性的 Tauri 外壳以 **AuraFolio Tauri** 单独安装，见 §9（仓库说明：<https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/launcher-tauri/README.md>）。两者的安装身份、数据目录和更新 feed 都不同。
产品定位与隐私边界见同目录的 [PRODUCT.md](PRODUCT.md)；macOS 见 [INSTALL-macOS.md](INSTALL-macOS.md)。

## 1 前置

- Windows 10 / 11 **x64**。
- **Node ≥ 24.22.3 或 ≥ 26.13.1**（dsh 0.3.0-rc.4 的运行要求；`node --version` 确认）。
- **dsh 已全局安装，且在当前用户 PATH 上**。AuraFolio 不自带 dsh：启动时调用 `dsh` 命令、做版本门禁，再由它提供会话、工具、权限与模型调用。

  ```powershell
  # 推荐基线取 resources\app\known-good.json 的 dsh；兼容范围取 resources\app\packages\bundle\package.json 的 engines.dsh
  npm install -g --prefix "<npm 全局前缀>" @deepseek-ai/dsh@<推荐基线>
  # 若 npm 11.19+ 警告 install-scripts 被跳过，再用同一前缀重建（列表取警告中的 --allow-scripts=...）
  npm rebuild --global --prefix "<npm 全局前缀>" --allow-scripts=<列表>
  dsh --version
  ```

  支持区间内的其他版本会直接沿用并只记日志，不弹窗、不催升级；区间外或读不出 `dsh --version` 时，启动器会弹出「DSH 版本不兼容」或「无法读取 DSH 版本」，并说明当前版本、支持范围和推荐基线。Tauri 版可一键重新安装推荐基线；Electron 版给出手动 npm 命令（用实际前缀，并处理 npm 11.19+ 的安装脚本警告）。**不要**用裸 npm 包升级到缺前端产物的 dsh 版本（装完是空白页，见仓库 `docs/DELIVERY.md` §4）。
- **pnpm 可用（首次启动必需）**。启动器首次初始化会让 dsh 把随包插件链接进浏览器版共用的 `web` profile，这条命令（`dsh plugin add`）由 dsh 转发给 pnpm；只有 Node 与 dsh、没有 pnpm 的机器会停在「初始化失败」。先确认：

  ```powershell
  npm install -g pnpm
  # 或者用 Node 自带的 corepack：
  corepack enable pnpm
  pnpm --version
  ```

  启动器遇到缺 pnpm（dsh 退出码 127）时，弹窗会直接给出上面的安装命令。
- 手机远程（可选）额外需要外网，见 §5。
- 默认共用 `%USERPROFILE%\.dsh`（也识别 `DSH_HOME` / `AURAFOLIO_HOME`）。若 `~/.dsh` 不存在、旧 Folo home `%APPDATA%\AuraFolio\dsh-home` 非空且确认没有其他 DSH Host，会把旧 home 直接 rename 采用为 `~/.dsh`；迁移失败则继续用旧 home。两者都存在时用 `~/.dsh`，不合并旧 home。`dsh` 程序本身仍必须安装。

## 2 解压到哪

CI 同时产出 `AuraFolio-Setup-<ver>.exe`（NSIS，当前用户安装，不需要管理员权限，支持 §6 的托盘更新）和便携 zip。NSIS 版直接双击安装包；以下步骤用于便携 zip。

zip 内没有顶层文件夹——`AuraFolio.exe` 和 `resources\` 就在压缩包根目录。

1. 新建一个专用目录，例如 `C:\Apps\AuraFolio`。
   - 不要解压到 `C:\Program Files`（写入受保护，且升级需要管理员权限）；
   - 不要在压缩包预览窗口里直接双击 `AuraFolio.exe`，必须先完整解压。
2. 右键 zip → **全部解压缩** → 选择该目录。
3. 确认：
   - `C:\Apps\AuraFolio\AuraFolio.exe` 存在；
   - `C:\Apps\AuraFolio\resources\cloudflared\win32-x64\cloudflared.exe` 存在（手机远程随包的隧道客户端）；
   - `C:\Apps\AuraFolio\resources\caddy\win32-x64\caddy.exe` 存在（手机远程随包的本机反向代理）；
   - `C:\Apps\AuraFolio\resources\docs\INSTALL-windows.md`（本文件）、`PRODUCT.md` 与 `THIRD-PARTY.md` 存在。

升级：先退出应用（托盘 → 退出），再把新 zip 覆盖解压到同一目录。应用文件在 `resources\app` 与 `resources\packages`，用户数据不在安装目录里（见 §7）。

## 3 首次启动

双击 `AuraFolio.exe`。

### SmartScreen

首次运行 Windows 会显示「Windows 已保护你的电脑」。这是**未获 Authenticode 签名应用**的正常提示，不是报错：

1. 点「**更多信息**」；
2. 点「**仍要运行**」。

如果按钮被公司策略禁用，需要管理员放行；这与 AuraFolio 本身无关。

随包启动的 `cloudflared.exe` 与 `caddy.exe` 都是 AuraFolio 的子进程，SmartScreen 只为应用本身弹一次提示；**不需要也不应该**单独为它们放行。

### 启动页的五步

启动页会依次显示，每一步都有状态（待机 / 进行中 / 完成 / 失败）：

`01 检查运行环境 → 02 检查 dsh 版本 → 03 准备插件与配置 → 04 启动 Host → 05 打开窗口`

- **dsh home**：默认复用 `%USERPROFILE%\.dsh`（会话历史、登录态都在里面）；也可用 `AURAFOLIO_HOME` 或 `DSH_HOME` 指定别的 home。只有 `~/.dsh` 不存在、旧 `%APPDATA%\AuraFolio\dsh-home` 非空且没有其他 Host 时，旧 home 才会在启动时 rename 采用为 `~/.dsh`（失败则继续用旧 home）；两者并存时不合并。
- **首次初始化**：沿用浏览器版共用的 `web` profile（不存在时由 `dsh plugin add` 按官方模板初始化），并把随包的客户端插件装进该 profile；不再创建独立的 `aurafolio` profile，已有 pstack、模型与界面设置会保留，之后的启动会跳过重复安装。
- **与浏览器版共用**：装好后浏览器版 `dsh web` 的 Host 下次启动也会加载 AuraFolio；旧 `aurafolio` profile 留在磁盘上但不再使用。
- **登录**：沿用 home 里已有的凭据；没有凭据时，在窗口内登录一次。
- **Host 端口**：默认 `127.0.0.1:1830`。端口被占用时改用临时端口，日志会有 `port 1830 busy`；主题、卡片层数等浏览器本地偏好会因此重置（预期行为）。
- **独占**：同一台机器同时只能跑一个 dsh Host。如果浏览器版 `dsh web` 正在运行，会显示「已有 dsh 在运行」页——先彻底退出那个 Host（只关浏览器窗口或标签页通常不够），再在托盘菜单选「重新检测并启动」，不用重启整个应用。

关闭窗口 = 收进托盘（进程仍在运行）。要真正退出：右键托盘图标 → **退出**。

## 4 日常使用

- 侧栏是 AuraFolio 的入口：**项目栈**、**手机远程**、**设置 → AuraFolio**（主题 / 卡片层数 / 动效 / 诊断）。
- 关窗缩到托盘；托盘菜单：显示 AuraFolio、重新检测并启动、手机远程、检查更新（仅 NSIS 安装版）、开机自启、退出。
- 有回合刚跑完时，任务栏闪烁并出现 ● 徽标，窗口标题也加 ●；窗口聚焦后清除。

## 5 手机远程需要什么网络

入口：侧栏「手机远程」→ 选「Cloudflare 隧道」或「IPv6 直连」。点击后弹窗出现二维码，手机扫码即可在浏览器里操作这台机器；关闭弹窗不会断开。

网络要求：

- 这台电脑能访问外网 **HTTPS 443** 到 `*.trycloudflare.com`；
- **包内已含 cloudflared**（`resources\cloudflared\win32-x64\cloudflared.exe`，Apache-2.0，见 `resources\docs\THIRD-PARTY.md`），首次开启手机访问**不需要下载**，日志是 `remote: using bundled cloudflared (path)`；
- **包内已含 Caddy**（`resources\caddy\win32-x64\caddy.exe`，Apache-2.0，见 `resources\docs\THIRD-PARTY.md`）：它是手机访问的本机反向代理，负责把请求转给 loopback 上的 dsh；没有运行时下载兜底，缺失时手机远程会明确报错；
- 只有包内副本缺失、过小或被安全软件隔离后不可执行时，才回退到从 **GitHub Releases** 下载（约 55 MB）到 `%APPDATA%\aurafolio-launcher\tools\`；日志先出现 `remote: downloading cloudflared`，被代理/防火墙拦截时这一步会失败；
- 手机能上网即可。**不需要**和电脑在同一局域网，也**不需要**开路由器端口或配置内网穿透。

**Windows 防火墙**：首次启动或首次开启手机访问时，系统可能弹窗询问是否允许 AuraFolio 访问网络（家庭/专用网络）。选「允许访问」即可；它只影响手机远程，不影响本机使用。若没有弹窗且手机仍打不开，可**手动**在管理员终端添加放行规则（启动器不会自动修改防火墙）：

```powershell
netsh advfirewall firewall add rule name="AuraFolio" dir=in action=allow program="C:\Apps\AuraFolio\AuraFolio.exe" enable=yes
```

把路径换成实际安装位置；需要撤销时：

```powershell
netsh advfirewall firewall delete rule name="AuraFolio"
```

链路：`手机 → Cloudflare 隧道 → AuraFolio 本地 Caddy 反代 → dsh`。隧道只在开启期间存在，退出应用即断开；随时可以点「断开手机访问」。

**授权边界**：任何拿到二维码/链接的人都能操作这台机器（二维码里是配对码，不是 dsh 启动 token）。扫码后手机用 DSH 官方 token 会话登录；设备可在 DSH 的「设置 → 远程连接」中查看并退出。请把它当作密码保管，不要转发；不用时立即断开。

## 6 升级（Electron 版）

### NSIS 安装版（推荐，支持托盘更新）

1. 托盘 → **检查更新…**；
2. 有新版本时确认「下载并更新」；
3. 下载完成后确认「立即重启并安装」。启动器会先退出 dsh 与手机远程，再静默运行 NSIS 安装器，完成后启动新版本。

更新源是 GitHub Release `aurafolio-feed` 的 `latest.yml` 与 `AuraFolio-Setup-<ver>.exe`；不点「检查更新…」时启动器不会请求更新源，也不会后台下载或安装。
DSH home（默认 `%USERPROFILE%\.dsh`，迁移失败时可能仍在旧 Folo home）、会话与设置不会被安装器删除。当前没有 Authenticode 签名，更新时按 §3 的 SmartScreen 步骤放行。
此前使用便携 zip 的用户没有自动更新入口，需要手动运行一次 `AuraFolio-Setup-<ver>.exe` 完成迁移；之后即可使用托盘更新。
下载或校验失败时当前版本保持运行；NSIS 安装失败通常不会自动回滚，可重新运行 feed 中保留的旧版本安装包，或再次从托盘检查更新。

### 便携 zip（手动升级）

1. 托盘 → 退出；
2. 用新版本 zip 覆盖解压到安装目录（`resources\app`、`resources\packages` 会被替换）；
3. 重新启动。

手机远程升级：启动器会复用已持久化的配对密钥；旧二维码/书签里的
`http://<地址>:<端口>/?p=<配对码>` 会重定向到新的官方会话入口，手机不需要重新配对。
旧的自定义 cookie 不再使用；在面板里重设配对码后则需要重新扫码。

zip / NSIS 文件名里的 `<ver>` 就是产品版本，来自 `launcher/package.json` 的 `version`；应用内「设置 → AuraFolio → 诊断」也会显示 build 与版本信息。

## 7 卸载

NSIS 安装版有卸载项：Windows「设置 → 应用」→ AuraFolio → 卸载。便携 zip 版没有卸载器，删除安装目录即可。

1. 托盘 → 退出，确认任务管理器里没有 `AuraFolio.exe` 与它拉起的 `dsh`；
2. 删除安装目录（例如 `C:\Apps\AuraFolio`）。

可选清理（都不影响系统运行）：

- `%APPDATA%\aurafolio-launcher`：启动器日志、窗口状态、缓存、回退下载的 `cloudflared`（包内副本随安装目录一起删除）；
- `%APPDATA%\AuraFolio\dsh-home`：旧版回退 home；若启动时已成功 rename 采用到 `%USERPROFILE%\.dsh`，旧路径不再存在，只有迁移失败或显式覆盖时才继续使用它。删除前确认它不是正在使用的 home，否则会丢失该 home 的会话；
- 深链注册项（不再使用 `aurafolio://` 时）：`Remove-Item 'HKCU:\Software\Classes\aurafolio' -Recurse -Force`。

**不要**顺手删 `%USERPROFILE%\.dsh`：那里面是你的 DSH 会话、凭据和插件配置。

## 8 故障排查

先看日志：

| 日志 | 位置 |
|---|---|
| 启动器 | `%APPDATA%\aurafolio-launcher\launcher.log`（超过 5 MB 轮转为 `launcher.log.1`） |
| dsh Host 启动日志 | `<dsh home>\logs\startup-*.log`；默认 `%USERPROFILE%\.dsh\logs\`，回退 home 时是 `%APPDATA%\AuraFolio\dsh-home\logs\` |

启动器也会把 dsh 的 stderr 抄进 `launcher.log`（行首 `dsh:`），排障时两个日志一起看。

| 现象 | 处理 |
|---|---|
| SmartScreen 拦下 | §3：更多信息 → 仍要运行。 |
| 弹「AuraFolio：DSH 版本不兼容」或「无法读取 DSH 版本」 | 按弹窗说明核对当前版本、支持区间与推荐基线。Electron 按弹窗给出的 `npm install -g --prefix "<前缀>" @deepseek-ai/dsh@<版本>` 手动重装；npm 11.19+ 若警告 install-scripts 被跳过，再用同一前缀执行 `npm rebuild --global --prefix "<前缀>" --allow-scripts=<警告给出的列表>`。Tauri 可直接确认一键降级/重装；完成后在托盘选「重新检测并启动」。 |
| 弹「初始化失败」并提示缺 pnpm（日志有 `pnpm was not found`，退出码 127） | 这台机器能跑 dsh 但不能跑 pnpm：`npm install -g pnpm`（或 `corepack enable pnpm`），确认 `pnpm --version` 有输出后重启 AuraFolio。 |
| 弹「初始化失败：无法准备 dsh 运行时」 | 在普通终端确认 `dsh --version` 能跑通、Node 满足 `^24.22.3 || >=26.13.1`、`pnpm --version` 能跑通；看 `launcher.log` 里 `profile bootstrap failed` / `package install failed` 行。 |
| 「已有 dsh 在运行」 | 退出浏览器版或其它 dsh Host → 托盘「重新检测并启动」。 |
| 卡在「正在重新连接 dsh…」 | 看 `launcher.log` 与 dsh 的 `startup-*.log`；托盘退出后重开；确认 `dsh --version` 仍可执行。 |
| 设置页空白 / 插件功能不见了 | 多半是 dsh 版本不符，插件被禁用；核对版本门禁后重启。 |
| 手机远程开不起来 | 在 `launcher.log` 搜 `remote:`：出现 `using bundled cloudflared` 说明用的是包内副本，检查外网 443 与 Windows 防火墙弹窗；出现 `downloading cloudflared` 说明包内副本不可用，检查 GitHub 可达性/代理与安全软件是否隔离了 `resources\cloudflared\`；若报找不到 Caddy，确认 `resources\caddy\win32-x64\caddy.exe` 存在。已登录设备可在 DSH「设置 → 远程连接」退出。 |
| 主题/卡片层数重置 | 1830 端口被占用后换了临时端口；日志里有 `port 1830 busy`。 |

反馈问题时请附上：`AuraFolio-<ver>-win-x64.zip` 的文件名、`launcher.log`、以及最近的 `startup-*.log`。

## 9 Tauri 实验版（AuraFolio Tauri）

> 这一版是独立安装的实验外壳，不是 Electron 升级包；与 Electron 版可并装。以下只列差异，其余产品边界以 [Product overview](PRODUCT.md) 和仓库中的 Tauri 说明为准。

1. **下载与安装**：安装包在预发布 `aurafolio-tauri-feed` 中，文件名 `AuraFolio-Tauri-Setup-<ver>.exe`；同目录还有 `.exe.sig`（minisign 更新签名）和 `latest.json`。安装后在 Windows「设置 → 应用」中显示为 **AuraFolio Tauri**，安装根含 `aurafolio.exe`、`uninstall.exe`、`packages/`、`docs/`、`known-good.json`、`caddy/` 与 `cloudflared/`。前置要求同 §1：Node 与 DSH 仍由用户自备（DSH 完全缺失时只给安装指引），Tauri 对已安装但版本不兼容或损坏的情况可一键重装推荐基线，并在 bootstrap 缺 pnpm 时按需补装；WebView2 Evergreen 一般已随 Windows 提供，安装器内嵌引导程序。
2. **更新**：只有安装版托盘的 **检查更新…** 会读取 `latest.json`；启动时不会检查。更新需要用户确认，下载阶段校验 minisign 签名并要求签名版本与清单一致。安装前只停止本启动器拥有的 dsh Host 与手机远程；安装器无法启动时恢复 Host、保留当前版本并显示错误。安装器启动后的失败由 NSIS 处理，不在 Tauri 的自动回滚范围内。Tauri 更新器会把安装器解压到 `%TEMP%` 的 `AuraFolio Tauri-<ver>-updater-*`；启动器启动时以及安装器启动失败后会清理这类目录（只匹配本应用前缀，跳过链接/重解析点）。仍被安装器占用的目录可能清理失败并记日志，下次启动再试；真实成功升级后的下一启动清理尚未端到端验证。
3. **签名**：该安装器没有 Authenticode 签名，SmartScreen 仍可能提示；`.exe.sig` 只用于应用内更新校验，不是 Authenticode。`aurafolio-tauri-feed` 与 Electron 的 `aurafolio-feed` 是两个不同 feed，不要混用。
4. **日志、数据与卸载**：Tauri 启动器日志在 `%APPDATA%\dev.aurafolio.desktop\launcher.log`；同一目录还保存 `window-state.json`、`settings.json`、`remote-state.json`、`unread.json`、`extra-plugins.json`（可选）、迁移标记 `electron-migration.json`，以及从 GitHub 下载的 `tools\cloudflared.exe`（可选）。卸载通过「设置 → 应用」里的 **AuraFolio Tauri** 项，或运行安装根目录的 `uninstall.exe`；不要卸载 Electron 版来升级它。常规卸载保留上面的数据目录，但会清理自启的 Run 值，并在深链仍指向本安装时移除深链注册；便携包没有卸载器，删除前需按第 5 条处理。
5. **开机自启与深链**：托盘「开机自启」会为当前用户写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `AuraFolio Tauri` 值并指向当前 exe；它与 Electron 自己的登录项不同名，可以并存。菜单勾选来自 `settings.json`，不会反向读取注册表或任务管理器的禁用状态；OS 调用失败时仍会保存并勾选，错误只写日志。便携版移动目录后需要重新切换该开关。`aurafolio://` 由 NSIS 安装器写入，Tauri 启动时也会注册；冷启动只记录初始链接，运行中或第二实例的链接事件记录后聚焦窗口，均不执行链接动作。它和 Electron 共用同一 scheme，**最后由安装器或启动注册写入的一方成为 handler**。Tauri NSIS 卸载器在非更新卸载时删除 Run 值，并且只在深链命令仍指向本安装的 `aurafolio.exe` 时才删除深链注册；如果 Electron 或其他路径已经接管则保留。`Explorer\StartupApproved\Run` 中的同名审批值不在卸载器清理范围内。便携版、旧版本或需要彻底清理时可用

   ```powershell
   Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'AuraFolio Tauri' -ErrorAction SilentlyContinue
   Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' -Name 'AuraFolio Tauri' -ErrorAction SilentlyContinue
   Remove-Item 'HKCU:\Software\Classes\aurafolio' -Recurse -Force -ErrorAction SilentlyContinue
   ```

   删除深链注册会同时暂时影响 Electron 版；Electron 下次启动会重新注册。
6. **迁移、DDNS 与插件**：Tauri 首次启动时从 Electron 的 `%APPDATA%\aurafolio-launcher` 一次性导入窗口几何、远程偏好（含有效配对，36 位小写十六进制）、`unread.json`、`extra-plugins.json` 和 `remote6.hostname` 到 `%APPDATA%\dev.aurafolio.desktop`；Tauri 已有文件优先，导入无失败时写 `electron-migration.json`，不会再次导入。复制失败或窗口状态读取失败时不写标记，下次启动重试；损坏的窗口状态会记录并跳过，不阻断其它文件，且仍会写标记。Electron 的 `autoStart` 不导入，需要在 Tauri 托盘中重新开启；`host.json`、日志、WebView 缓存和 cloudflared 缓存不迁移。IPv6 直连的 DDNS 主机名写在 `%APPDATA%\dev.aurafolio.desktop\settings.json` 的 `remote6.hostname`；Tauri 没有设置界面，改完需重启，也不提供 DDNS 更新。可选 `extra-plugins.json`（JSON 字符串数组，列出插件包目录）可放在安装根或上述数据目录；相对路径相对声明文件解析，随包插件优先，无效项记日志后跳过。只有在随包 cloudflared 与数据目录缓存都不可用（缺失、过小，或非 Windows 无执行位）时，手机远程才会从 GitHub Release 下载到 `tools\cloudflared.exe`；下载失败时手机远程会记录失败，`auto` 模式若发现局域网地址仍保留局域网入口。启动时 Tauri 还会安排一次 WebView2 选择性缓存清理（磁盘缓存、Cache Storage、IndexedDB、Service Workers，保留 Cookie 与 localStorage），首次 Host 导航最多等待 3 秒。
7. **Tauri 版仍缺的东西**：Electron 的 `--set-autostart=on|off` 与 `--self-check` headless 命令行模式尚未移植。无其它 Host 时由 Tauri 启动真实 dsh Host、真实 Host 崩溃恢复、实体托盘点击、真实手机/公网隧道/UAC 与防火墙弹窗，以及本轮迁移/自启/深链/WebView2 缓存/真实 cloudflared 下载的运行期效果仍未实测；已有构建与自动化测试覆盖见 [Tauri 外壳说明](https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/launcher-tauri/README.md) 与 [桌面细节证据](evidence/2026-12-18-tauri-parity.md)。Tauri 安装包当前只在 Windows x64 构建和发布。
