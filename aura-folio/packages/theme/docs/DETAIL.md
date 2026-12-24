# AuraFolio 唯一主题：北窗 / North Light

`@aurafolio/theme` 为官方 DSH Web 提供唯一 AuraFolio 阅读台主题 **北窗（North Light）**。它不再有 AuraFolio 自己的皮肤选择、选中态或切换服务：颜色只随官方「浅色 / 深色」切换，轻动效仍由 core 的显示偏好控制。该实现随 Folio Desktop 0.3.4 发布，包版本为 0.1.4；下面的源码与隔离浏览器验证不等同于安装版上的验收。第三轮的交互式北窗原型见[原型记录](../../../docs/evidence/2026-12-24-northlight-prototype.md)，那是历史，不是现在的交互契约；本轮证据见[单一主题实现记录](../../../docs/evidence/2026-12-24-northlight-single-theme.md)。

## 颜色与阅读角色

北窗用暖瓷纸、冷蓝天光、暖金日晕、靛蓝墨、四格窗棂和 Noto Serif SC 长读组成一套阅读室。以下值已在隔离 DSH Host 的真实浏览器计算样式中核对；完整 token 对与检查范围见本轮 JSON 证据。

| 角色 | 浅色 | 深色 |
| --- | --- | --- |
| 主底 `--dsw-alias-bg-base` | `#f3f0e8` | `#060b13` |
| 暖纸 / 卡面 layer 1、设置卡面 | `#fcfaf4` | `#0b1420` |
| 冷蓝弹层 layer 2 | `#e6ecf3` | `#142133` |
| layer 3 | `#f6f3ec` | `#0f1b2b` |
| overlay | `#fcfbf7` | `#0e1926` |
| 侧栏 `--dsw-specific-sidebar-fill` | `#e3eaf2` | `#04080e` |
| 抽屉 `--auraf-drawer` | `#e9eff6` | `#09131f` |
| 主墨 `--dsw-alias-label-primary` / `--auraf-ink` | `#152337` | `#e8ecf3` |
| 强调 `--auraf-accent` | `#2a5b91` | `#a4c3ee` |
| 日晕 `--nl-sun` | `#e6b56c` | `#d2a25e` |

第四轮把深色表面压得更深：主底 `#060b13`、卡片 layer 1 `#0b1420`、弹层 layer 2 `#142133`、侧栏 `#04080e`、抽屉 `#09131f`；深色 `--auraf-surface-2` 为 `#17283b`、`--auraf-surface-3` 为 `#20344d`，代码块底 `#060b13`、banner `#17283c`、inline code `#111f30`、tag `#172a3f`。文字层级、强调色角色、字号与 39rem 阅读量保持不变，是以没有提高动态范围的表面明度差来加深夜色。暖金只留日晕、徽章和小印记；不引入 emoji、红色斜带或额外装饰物。这套视觉是原创书页／材质语言，不复原政治符号、历史建筑、徽记、口号、旗帜、人物或宗教图案，也不替换官方聊天、权限、Cardea 折叠或工具记录逻辑。

- **阅读与标题。** 长读正文为 Noto Serif SC 16px / 1.92 行高、字重 450、0.012em 字距、0.8em 段距，列宽 39rem（624px）。欢迎题头、长读正文标题、主槽与对话框标题共享衬线角色；标题字距 0.02em，h1/h2 为 650，h3–h6 为 600（长读 Markdown 的 h3–h6 也显式保持 600）。页面主标题前是一枚 3px 的蓝色短窗闩，会话 Markdown 正文标题不加窗闩；插件管理器三类详情包裹内的 h3 主标题同样保留窗闩，但不扩到市场或连接器里同名的 `_detailTitle`。设置页的标题字重与分区层级、代码与键盘键名等宽字体均保留。
- **控件与动效。** 新会话、焦点、选中、链接与状态色随官方浅深色取对应模式；焦点为 2px 可见轮廓。主题没有 `@keyframes` 或 `animation`，只有有限的颜色、边框和阴影过渡；系统 `prefers-reduced-motion: reduce` 规则保留并独立生效。关闭 AuraFolio「轻动效」时主题只在根元素挂 `html[data-auraf-theme-motion="off"]`，作用域内关闭这些主题自有过渡；开启或服务缺失时移除属性，恢复默认过渡。它不覆盖官方动画选择器，也不改变 Cardea 的过程折叠逻辑。

## 实现与边界

- **唯一注册与样式。** `ctx.theme.overrideTokens('@aurafolio/theme', TOKENS)` 通过 `ctx.effect` 只注册 `--auraf-space-1..4` 与 `--auraf-dur-1..3` 七个非颜色令牌；颜色、边框、阴影与圆角只在 `NORTHLIGHT_CSS = NORTHLIGHT_FOUNDATION_CSS + 北窗浅深色块` 中声明一次，写入主题拥有的 `<style id="auraf-aesthetic" data-owner="aurafolio-theme">`，没有 `data-study`。样式通过 `body`、`body[data-ds-dark-theme]` 和官方界面槽位/结构类同时覆盖阅读表面、侧栏、输入与按钮，也覆盖设置弹层的冷蓝底、纸卡、标题与主页面子页。依赖官方结构类和槽位的规则仍需随 DSH 更新复核。此前三套皮肤的 `REDFIELD_CSS`、`STONE_CSS`、`aurafolioTheme` 服务、`studies`、`getStudy()`、`setStudy(id)`、`subscribe(listener)` 与 theme 的 `storage` 监听均已删除；旧朱砂调色板、`--rf-*` 旧装饰值及其已被北窗覆盖的规则也不在样式中，设置页不再注入或调用旧服务。
- **不自建颜色或字体偏好。** 主题不调用官方 `theme.setTheme` 或 `ctx.theme.setFontFamily`，不写官方颜色或字体偏好；颜色完全跟官方浅色／深色。唯一的旧键清理是安装时 `try localStorage.removeItem('auraf.aesthetic.study')`：不读取其值，不写回，不把 `redfield`、`stone`、`northlight` 或未知值当作可选皮肤；存储不可用时只是清理失败，主题样式仍会安装。清理到的旧键值不参与任何显示决定。主题不会创建新的皮肤偏好，也不把选择同步到账号或其它设备。
- **作用域与卸载。** 令牌注册、字体与标题角色、会话滚动容器的 `.aurafont-term`、主题 `<style>`、以及可选的轻动效订阅都在各自 `ctx.effect` 中建立并撤回；卸载或 HMR 时只清掉自己的元素与 `data-auraf-theme-motion`，不留下监听或订阅。轻动效通过可选 `ctx.inject(['aurafolio'], …)` 读取 `ctx.aurafolio.prefs` 并在子作用域内订阅，核心服务缺失或没有 `inject` 时保持主题默认过渡；不成为 core 的偏好的一部分。设置页现在只有一张不接收事件的静态北窗身份卡，详见[设置页说明](../../settings/docs/DETAIL.md)。

## 验证范围

本轮记录对应 2026-12-24 的第四轮源码状态。`node --check` 通过 theme、settings 与五个相关测试文件共七项；以下都是在本地实际跑过的检查：

- `scripts/test-northlight.cjs`：PASS，从最终 `NORTHLIGHT_CSS` 的真实浅／深 token 计算 **80 对**对比度（每模式 40 对），最低文本对比度 **5.06:1 / 6.6:1**，主文字最低 **12.63:1 / 13.55:1**，`accent-text` 在合成 `accent-soft` 上 **7.61:1 / 10.0:1**；冷暖色相方向、蓝色强调、深色更夜取值、39rem/16px/1.92 阅读规则、衬线标题与窗闩仍通过。浅／深侧栏与卡面相对主底的 L* 差分别为 **2.4 / 3.5**（浅）与 **0.8 / 3.2**（深）；这是设计方向护栏，不是「低疲劳被科学证明」的证据。
- `scripts/test-theme-prefs.cjs`：PASS，真实 core 偏好服务与 theme 客户端在 Node VM 中验证四类旧键值被清除且仍为北窗、没有 `aurafolioTheme` 服务或主题订阅、只留一个 `<style data-owner>`、轻动效 `data-auraf-theme-motion` 即时切换与卸载清理、核心／存储缺失仍能安装和保持默认过渡。`scripts/test-rail-contrast.cjs`：PASS，从最终 token 计算的 **36** 项 rail 对调色板检查通过；单一主题卡无 hover/pointer/pressed/disabled 交互，真实控件的禁用状态与无动效边界仍受守卫。
- `scripts/test-sound.cjs`：PASS，main 的提示音偏好、Web Audio 合成与触发状态机无回归；`scripts/test-single-theme-ui.cjs`：PASS，真实设置组件的 Node VM 渲染只有一张普通 `div` 身份卡、分组语义和精确文案正确、诊断固定、无 studio 服务依赖，并且声音／动效／厚度等控件仍在。
- **真实隔离浏览器：72/72 条检查通过。** 在全新的临时 `DSH_HOME` 与 `web` profile 中只链接当前 worktree 包，启动独立 Host，使用 Windows Chromium 无头模式；没有操作 live GUI／Host。先关闭首次启动弹层，再从真实「账号菜单 → 设置 → AuraFolio」进入。浅色核对 **15** 个、深色核对 **21** 个运行中计算的已批准 palette token（设置卡和弹层实际为 layer 1/2、正文为 base 等），真实点击官方「深色」「浅色」后 `body[data-ds-dark-theme]` 与 token 一起切换，官方「跟随系统」也仍可用。单卡是一个 `role=group` 组内唯一 `DIV`，`appearance` 区交互后代为 **0**，无 tab stop／href／pressed 状态或事件 handler；文案、badge、lede、190/334px 宽屏布局与 560px 下的单列堆叠都符合预期，无页面错误。预置的 `redfield`、`stone`、`northlight` 与未知值都在真实加载后被清掉且仍显示北窗。证据、命令摘要和截图说明见[单一主题实现记录](../../../docs/evidence/2026-12-24-northlight-single-theme.md)。
- **未验证边界。** 这是 Windows 上无头 Chromium 的桌面／窄视口检查，不是系统辅助技术认证、真实设备屏幕或每个人的视觉疲劳实验；本轮没有逐页重新截图全部 DSH 页面或每个 Windows 缩放比例。第三轮原型的 169 条交互断言及其页面覆盖是当时的历史范围，本轮的 72 条断言不继承它们。这些检查发生在发布前的源码与隔离浏览器中；签名构建和公开由精确标签工作流完成，未做本机安装验收，不能把源码记录当作签名安装版的实测。
