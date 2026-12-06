# Windows 安装说明（未签名 zip）

AuraFolio 以**便携 zip** 分发：没有安装器、没有代码签名。解压即用，卸载就是删除目录。
产品定位与隐私边界见同目录的 [PRODUCT.md](PRODUCT.md)；macOS 见 [INSTALL-macOS.md](INSTALL-macOS.md)。

## 1 前置

- Windows 10 / 11 **x64**。
- **Node ≥ 24.9.0**（dsh 0.2.2 系列的运行要求；`node --version` 确认）。
- **dsh 已全局安装，且在当前用户 PATH 上**。AuraFolio 不自带 dsh：启动时调用 `dsh` 命令、做版本门禁，再由它提供会话、工具、权限与模型调用。

  ```powershell
  # 先看包内基线版本（zip 里的 resources\app\known-good.json 的 dsh 字段）
  npm install -g @deepseek-ai/dsh@<known-good 里的 dsh 版本>
  dsh --version
  ```

  装错版本时启动器会弹「AuraFolio 版本不匹配」并给出确切的安装命令。**不要**用裸 npm 包升级到缺前端产物的 dsh 版本（装完是空白页，见仓库 `docs/DELIVERY.md` §4）。
- **pnpm 可用（首次启动必需）**。启动器首次初始化会让 dsh 把随包插件链接进 `aurafolio` profile，这条命令（`dsh plugin add`）由 dsh 转发给 pnpm；只有 Node 与 dsh、没有 pnpm 的机器会停在「初始化失败」。先确认：

  ```powershell
  npm install -g pnpm
  # 或者用 Node 自带的 corepack：
  corepack enable pnpm
  pnpm --version
  ```

  启动器遇到缺 pnpm（dsh 退出码 127）时，弹窗会直接给出上面的安装命令。
- 手机远程（可选）额外需要外网，见 §5。
- 机器上没有现成的 `%USERPROFILE%\.dsh` 时也能启动：启动器会创建自带 home `%APPDATA%\AuraFolio\dsh-home`；但 `dsh` 程序本身仍必须安装。

## 2 解压到哪

zip 内没有顶层文件夹——`AuraFolio.exe` 和 `resources\` 就在压缩包根目录。

1. 新建一个专用目录，例如 `C:\Apps\AuraFolio`。
   - 不要解压到 `C:\Program Files`（写入受保护，且升级需要管理员权限）；
   - 不要在压缩包预览窗口里直接双击 `AuraFolio.exe`，必须先完整解压。
2. 右键 zip → **全部解压缩** → 选择该目录。
3. 确认：
   - `C:\Apps\AuraFolio\AuraFolio.exe` 存在；
   - `C:\Apps\AuraFolio\resources\cloudflared\win32-x64\cloudflared.exe` 存在（手机远程随包的隧道客户端）；
   - `C:\Apps\AuraFolio\resources\docs\INSTALL-windows.md`（本文件）、`PRODUCT.md` 与 `THIRD-PARTY.md` 存在。

升级：先退出应用（托盘 → 退出），再把新 zip 覆盖解压到同一目录。应用文件在 `resources\app` 与 `resources\packages`，用户数据不在安装目录里（见 §7）。

## 3 首次启动

双击 `AuraFolio.exe`。

### SmartScreen

首次运行 Windows 会显示「Windows 已保护你的电脑」。这是**未签名应用**的正常提示，不是报错：

1. 点「**更多信息**」；
2. 点「**仍要运行**」。

如果按钮被公司策略禁用，需要管理员放行；这与 AuraFolio 本身无关。

随包启动的 `cloudflared.exe` 是 AuraFolio 的子进程，SmartScreen 只为应用本身弹一次提示；**不需要也不应该**单独为 `cloudflared.exe` 放行。

### 启动页的五步

启动页会依次显示，每一步都有状态（待机 / 进行中 / 完成 / 失败）：

`01 检查运行环境 → 02 检查 dsh 版本 → 03 准备插件与配置 → 04 启动 Host → 05 打开窗口`

- **dsh home**：若 `%USERPROFILE%\.dsh` 已存在，直接复用它（会话历史、登录态都在里面）；否则用 `%APPDATA%\AuraFolio\dsh-home`。也可以用环境变量 `AURAFOLIO_HOME` 指定别的 home。
- **首次初始化**：自动创建 `aurafolio` profile，并把随包的客户端插件装进该 profile；之后的启动会跳过重复安装。
- **登录**：沿用 home 里已有的凭据；没有凭据时，在窗口内登录一次。
- **Host 端口**：默认 `127.0.0.1:1830`。端口被占用时改用临时端口，日志会有 `port 1830 busy`；主题、卡片层数等浏览器本地偏好会因此重置（预期行为）。
- **独占**：同一台机器同时只能跑一个 dsh Host。如果浏览器版 `dsh web` 正在运行，会显示「已有 dsh 在运行」页——先退出它，再在托盘菜单选「重新检测并启动」，不用重启整个应用。

关闭窗口 = 收进托盘（进程仍在运行）。要真正退出：右键托盘图标 → **退出**。

## 4 日常使用

- 侧栏是 AuraFolio 的入口：**项目栈**、**手机远程**、**设置 → AuraFolio**（主题 / 卡片层数 / 动效 / 诊断）。
- 关窗缩到托盘；托盘菜单：显示 AuraFolio、重新检测并启动、手机远程、开机自启、退出。
- 有回合刚跑完时，任务栏闪烁并出现 ● 徽标，窗口标题也加 ●；窗口聚焦后清除。

## 5 手机远程需要什么网络

入口：侧栏「手机远程」→ 选「Cloudflare 隧道」或「IPv6 直连」。点击后弹窗出现二维码，手机扫码即可在浏览器里操作这台机器；关闭弹窗不会断开。

网络要求：

- 这台电脑能访问外网 **HTTPS 443** 到 `*.trycloudflare.com`；
- **包内已含 cloudflared**（`resources\cloudflared\win32-x64\cloudflared.exe`，Apache-2.0，见 `resources\docs\THIRD-PARTY.md`），首次开启手机访问**不需要下载**，日志是 `remote: using bundled cloudflared (path)`；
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

链路：`手机 → Cloudflare 隧道 → AuraFolio 本地代理(127.0.0.1) → dsh`。隧道只在开启期间存在，退出应用即断开；随时可以点「断开手机访问」。

**授权边界**：任何拿到二维码/链接的人都能操作这台机器（链接里含配对密钥，配对成功后手机持有 cookie）。请把它当作密码保管，不要转发；不用时立即断开。

## 6 升级

1. 托盘 → 退出；
2. 用新版本 zip 覆盖解压到安装目录（`resources\app`、`resources\packages` 会被替换）；
3. 重新启动。

zip 文件名里的 `<ver>` 就是产品版本，来自 `launcher/package.json` 的 `version`；应用内「设置 → AuraFolio → 诊断」也会显示 build 与版本信息。

## 7 卸载

1. 托盘 → 退出，确认任务管理器里没有 `AuraFolio.exe` 与它拉起的 `dsh`；
2. 删除安装目录（例如 `C:\Apps\AuraFolio`）。

可选清理（都不影响系统运行）：

- `%APPDATA%\aurafolio-launcher`：启动器日志、窗口状态、缓存、回退下载的 `cloudflared`（包内副本随安装目录一起删除）；
- `%APPDATA%\AuraFolio\dsh-home`：**只有**在没用过 `%USERPROFILE%\.dsh` 的回退 home 时才存在，删掉会丢失该 home 的会话；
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
| 弹「AuraFolio 版本不匹配」 | 按弹窗给出的 `npm install -g @deepseek-ai/dsh@<版本>` 安装，再重启。 |
| 弹「初始化失败」并提示缺 pnpm（日志有 `pnpm was not found`，退出码 127） | 这台机器能跑 dsh 但不能跑 pnpm：`npm install -g pnpm`（或 `corepack enable pnpm`），确认 `pnpm --version` 有输出后重启 AuraFolio。 |
| 弹「初始化失败：无法准备 dsh 运行时」 | 在普通终端确认 `dsh --version` 能跑通、Node ≥ 24.9.0、`pnpm --version` 能跑通；看 `launcher.log` 里 `profile bootstrap failed` / `package install failed` 行。 |
| 「已有 dsh 在运行」 | 退出浏览器版或其它 dsh Host → 托盘「重新检测并启动」。 |
| 卡在「正在重新连接 dsh…」 | 看 `launcher.log` 与 dsh 的 `startup-*.log`；托盘退出后重开；确认 `dsh --version` 仍可执行。 |
| 设置页空白 / 插件功能不见了 | 多半是 dsh 版本不符，插件被禁用；核对版本门禁后重启。 |
| 手机远程开不起来 | 在 `launcher.log` 搜 `remote:`：出现 `using bundled cloudflared` 说明用的是包内副本，检查外网 443 与 Windows 防火墙弹窗；出现 `downloading cloudflared` 说明包内副本不可用，检查 GitHub 可达性/代理与安全软件是否隔离了 `resources\cloudflared\`。 |
| 主题/卡片层数重置 | 1830 端口被占用后换了临时端口；日志里有 `port 1830 busy`。 |

反馈问题时请附上：`AuraFolio-<ver>-win-x64.zip` 的文件名、`launcher.log`、以及最近的 `startup-*.log`。
