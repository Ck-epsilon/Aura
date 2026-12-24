# 北窗单一主题：第四轮实现与验证记录

日期：2026-12-24。范围：`folio-low-fatigue-theme` 工作树中的第四轮源码，把已经确认的北窗方向正式落成 AuraFolio 的唯一主题：不再有皮肤选择、静态北窗身份卡只跟官方浅／深色、深色表面进一步压暗，并保留 main 的提示音及其它既有功能。**这是本地源码验证，不是构建、签名、发布、推送或安装记录。** 第三轮的[可切换北窗原型](2026-12-24-northlight-prototype.md)仍保留为历史，不再描述当前交互。机器可读结果见[本轮 JSON](2026-12-24-northlight-single-theme.json)。

## 实现了什么

- **唯一颜色来源。** `@aurafolio/theme` 只装一份 `NORTHLIGHT_CSS`：浅色暖瓷纸/冷蓝天光与批准的深色色块都在其中，由 `<style id="auraf-aesthetic" data-owner="aurafolio-theme">` 拥有，没有 `data-study`。通过 `ctx.theme.overrideTokens` 只注册七个非颜色令牌（`--auraf-space-1..4` 与 `--auraf-dur-1..3`）；颜色、边框、阴影与圆角只在北窗样式中声明一次。旧朱砂 `TOKENS` 调色板、`--rf-*` 旧装饰值及其已被北窗覆盖的规则已删除；字体、标题、动效标记仍随 effect 清理。不再提供 `aurafolioTheme`、`studies`、`getStudy`、`setStudy`、主题订阅或 theme 的 `storage` 监听。主题不调用官方 `setTheme`/`setFontFamily`，不写官方颜色或字体偏好。
- **更深夜色。** 深色主底 `#060b13`、暖纸卡 `#0b1420`、冷蓝弹层 `#142133`、侧栏 `#04080e`、抽屉 `#09131f`、模式中的 `--auraf-surface-2/3` 为 `#17283b`/`#20344d`；主墨、强调角色、字号、39rem 阅读量和日晕 `#d2a25e` 保持设计范围。浅色仍为批准的主底 `#f3f0e8`、卡 `#fcfaf4`、弹层 `#e6ecf3` 等。两套均由官方浅／深色决定，不能从 AuraFolio 设置另选。
- **静态外观。** 官方「设置 → AuraFolio → 外观」只显示一个带标签的 `role=group`，里面是一张普通 `div` 北窗身份卡（窗 / NORTH LIGHT、名称、说明、唯一主题徽章）。它不是按钮、链接、tab stop、单选或 `aria-pressed` 控件；没有点击/键盘 handler、hover/pressed/disabled 状态，也不注入主题服务。精确 lede 为「北窗是唯一主题。只随官方「浅色 / 深色」切换，不再挑选皮肤。」，诊断固定显示北窗且注明不写官方颜色或字体。声音与提示、轻动效、厚度、交接与规则及诊断仍在。
- **旧偏好只清不读。** 安装时仅 `localStorage.removeItem('auraf.aesthetic.study')`；旧值 `redfield`、`stone`、`northlight` 或未知值都一律落到北窗，不参与选样，也不回写。存储失败不妨碍样式安装。core 仍只保存 `motion`、`railLayers`、`sound`、`soundVolume`，提示音行为与 main 一致。

## 实际跑过的检查

以下均在独立冷复核后的最终源码上实际运行、退出码为 0；修订后重新执行了全部 Node 检查和完整隔离浏览器验收。

| 检查 | 实际结果 |
|---|---|
| `node --check`：theme、settings 与五个相关测试，共 7 个文件 | PASS |
| `node aura-folio/scripts/test-northlight.cjs` | PASS；从最终 `NORTHLIGHT_CSS` 的 80 对真实 token（每模式 40）计算，最低文本对比度 **浅 5.06:1 / 深 6.6:1**；主文字最低 **12.63:1 / 13.55:1**；`accent-text` 在合成 `accent-soft` 上 **7.61:1 / 10.0:1**。暖纸/冷蓝方向、蓝色强调、深色取值、39rem/16px/1.92 长读、衬线标题与窗闩、设置单卡源守卫均 PASS |
| `node aura-folio/scripts/test-theme-prefs.cjs` | PASS；Node VM 中真实 core 偏好服务 + theme 客户端：四类旧键值被清除、无主题服务或订阅、唯一 owner style、动效属性即时切换/卸载、HMR/核心或存储缺失安全；实际传给 `overrideTokens` 的只有七个非颜色令牌且样式不含 `--rf-` 旧装饰 |
| `node aura-folio/scripts/test-rail-contrast.cjs` | PASS；36 项最终 token 对比、单卡无交互及无动效/禁用边界守卫 |
| `node aura-folio/scripts/test-sound.cjs` | PASS；提示音偏好、合成参数、手势解锁与触发状态机保持 |
| `node aura-folio/scripts/test-single-theme-ui.cjs` | PASS；用 Node VM 与最小 hook 替身运行真实 `SettingsPage(payload)`：inject/payload 无 theme 或 studio 字段，一张非交互 `div`，精确文案/aria/诊断，其它控件保留 |

`test-northlight.cjs` 的最终 token 报告另保存为作者侧 lab 的 `northlight-contrast-report.json`；本轮 JSON 记录了每模式的关键数字、强调/日晕色相和 L* 层次差（浅色侧栏/卡面 2.4/3.5，深色 0.8/3.2）。这些是静态对比度与方向护栏，**不是低疲劳的临床证明，也不是全站 WCAG 认证**；禁用态故意低不透明度，未纳入正文对比度承诺。

## 真实隔离浏览器验收：72/72

作者侧在 `2026-12-24` 用一次全新的临时 `DSH_HOME` 与 `web` profile，仅链接当前 worktree 的 bundle 与 peer 包，启动 `127.0.0.1:18437` 的独立 DSH Web Host；Windows Playwright Chromium 以普通桌面视口无头运行。**没有操作 live GUI／Host，也没有动已安装副本。** 脚本先通过官方「通用设置 → 外观」选回「跟随系统」，再开始浅/深用例；真实入口是页面加载后关闭首次启动弹层 → 账号菜单 →「设置」→「AuraFolio」页签。

- 结果：**72/72 pass，0 fail，48.3s**；每个相关 context 的未捕获 page error 为 0。完整 72 条 name/pass 清单已写入 [JSON](2026-12-24-northlight-single-theme.json) 的 `browser.checks`。
- **官方外观，真切换。** 深色 context 预置 `redfield`、浅色 context 预置 `stone`：加载后仍都只有一个北窗 style，旧键被清除。浅色核对 **15** 个、深色核对 **21** 个已批准运行中 token（深色多核对 6 个表面/代码/标记值）；浅/深共用的角色也对应设置卡 layer 1、弹层 layer 2 与正文 base。实际点击官方「深色」后 `body[data-ds-dark-theme]` 出现、21 项变深，再点官方「浅色」回 15 项浅色值；主题 style 始终只有一份。
- **单卡是真的静态。** 每轮均为 1 个带 `aria-label="唯一主题：北窗"` 的 `role=group`，其唯一子卡为 `DIV.auraf-study.auraf-study-north.auraf-single-theme`；没有 `role`、tab stop、`aria-pressed`、`href` 或旧 study 属性，`appearance` 区的交互元素与可聚焦后代均为 0。精确文本为 `窗NORTH LIGHT北窗NORTH LIGHT暖纸、分层与冷蓝天光，合成一套阅读室。唯一主题`，lede 精确，卡 cursor 为 `auto`。1440×1000 下网格为 `190px 334px`、卡/窗格/文案不裁切，设置弹层无页面级横向溢出；560×900 下同一张卡为单列，窗格在文案上方、宽 `488px`，卡与页面均无横向溢出。
- **其它功能在。** 真实设置页显示 `v0.3.3 · build 301`，声音与提示、提示音总开关/`提示音音量` slider、轻动效、纸叠厚度步进器、交接与规则、诊断与版本均在；真实的 `--nl-sun` 为 `#d2a25e`、衬线首选 Noto Serif SC。深色页面主体为 `rgb(6,11,19)`、侧栏 `rgb(4,8,14)`、accent `rgb(164,195,238)`，浅色主体为 `rgb(243,240,232)`。
- **其它旧值及不写回。** 另两个仅带旧值的真实 context 预置 `northlight` 与 `not-a-skin`：也都被清除并挂上唯一北窗。操作过官方浅/深切换后再开一个 fresh context：浏览器里没有新的 study key，单份 style 仍自动挂载。没有任何测试向 `auraf.aesthetic.study` 写新值。

完整浏览器验证由 gitignored 作者侧 lab 的 `verify_production.py` 从真实隔离 Host 重放；它在运行时读一次性临时认证地址，未把带令牌 URL、Host log、profile、Cookie 或密钥写进任何提交文件。新 Host 验收后已停止，临时 home/profile 与带令牌日志已清理。

### 截图（已脱敏、1440×1000、提交在仓库内）

| 浅色欢迎 | 深色欢迎 |
|---|---|
| ![浅色欢迎：暖瓷纸、冷蓝天空、暖金日晕与衬线题头](assets/northlight-single-theme/2026-12-24-northlight-light-welcome.png) | ![深色欢迎：更深夜色，保留同一北窗构图](assets/northlight-single-theme/2026-12-24-northlight-dark-welcome.png) |
| **浅色设置与唯一静态身份卡** | **深色设置与唯一静态身份卡** |
| ![浅色设置：单张不可交互北窗卡](assets/northlight-single-theme/2026-12-24-northlight-light-settings.png) | ![深色设置：更深夜间层次与单张北窗卡](assets/northlight-single-theme/2026-12-24-northlight-dark-settings.png) |

截图只显示隔离验证 Host 的默认工作区与插件界面，无账号名、令牌或对话数据；SHA-256、字节数与说明在 [JSON](2026-12-24-northlight-single-theme.json) 的 `committedScreenshots`。另两张本地验证截图是官方深色按钮后的同一设置页与 560×900 窄视口，只留在作者侧；后者发现的是官方设置弹层顶部页签在窄宽的裁剪，而不是北窗卡溢出，本轮未改官方外壳，也不宣称完整窄屏设置界面已完美。

## 未验证范围与状态

- 没有真实系统辅助技术认证、屏幕读者流程、校准显示器、真人阅读/眼疲劳实验或长期效果证据；不能把对比度/色相检查说成这些结论。
- 浏览器证据是 Windows 的无头 Chromium；本轮只对欢迎/设置、浅/深、官方切换、旧值、1440×1000 和 560×900 卡片堆叠做上述验收，没有逐页重新截图其它 DSH 子页面或每一档 Windows 缩放。第三轮原型的 169 条断言是历史范围，不继承为本轮通过数。
- 设置单主题 UI 的 Node 渲染使用最小 React hook 替身，不是完整 React/真实插槽生命周期的替代；浏览器入口才是本轮真实页面结论。**本轮 72 条只确认提示音开关、两个试听按钮和音量 slider 仍在，未点击它们，也没有 AudioContext／解锁手势断言**；当前声音手势边界由 Node 状态机测试覆盖。人耳听感、等响与移动端仍未验，设计和历史证据在[提示音设计](../SOUND.md#验证与未验范围)。
- 没有执行构建、签名、发布、推送或本机安装；已发布 0.3.3 的安装包与已安装副本仍是此前版本，不应把本记录的源码数字当作它们的验证。独立复核结论（若记录）由交付会话单独给出，不混入作者自测。
