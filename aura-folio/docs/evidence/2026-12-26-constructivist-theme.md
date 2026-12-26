# 构成主义唯一主题：真实实现与验证记录

日期：2026-12-26。范围：`folio-constructivist-theme` 工作树（原先从 main `0c1a107` 建立，交付前已 rebase 到当时的 main `6d6d71a`，纳入手机远程单入口等新提交）中的当前源码。本轮是本地源码实现和隔离真浏览器验收，**不是构建、签名、发布或安装记录**。验证后未改动其它工作树或用户已有 DSH home。

## 用户本轮验收点

1. 欢迎主标题缩小并压成一行。
2. 会话发送按钮采用朱砂红。
3. AuraFolio 只保留构成主义这一个主题，并覆盖真实主页面、设置弹层与递归子页面；旧主题（界面里没有「绿窗」，实现中旧主题叫北窗 / North Light）退出。

## 已实现

- **唯一主题。** `packages/theme/client.js` 的唯一样式从 `NORTHLIGHT_CSS` 换成 `CONSTRUCTIVIST_CSS = CONSTRUCTIVIST_FOUNDATION_CSS + …`。旧主题的 `--nl-*`、冷蓝天光/暖瓷纸色值、Noto Serif 标题、四格窗和日晕规则全部移除；没有新增主题选择器、选中态或 theme 服务。`auraf.aesthetic.study` 的 `redfield` / `stone` / `northlight` / 未知旧值仍只清不读。`localStorage` 中不再产生 study 状态。
- **构成主义色板。** 深色主底 `#0b0b09`、卡面 `#141310`、侧栏 `#070705`，骨白主墨 `#ebe1cc`；浅色主底 `#ece2cd`、卡面 `#f4ecdc`、侧栏 `#e0d4b9`，墨 `#19150f`。主命令和活动强调用朱砂红：深色 `#b13a28`、浅色 `#a33122`，分别配 `#f6ecd8` / `#fbf3e1` 骨白字。黄铜微标签 `#b69a62` 配 `#171107` 字。
- **直角、平面与版面。** AuraFolio 的三个半径令牌和官方 `--dsw-radius-xs/sm/md/lg/xl/panel` 都压为 `0px`；卡片无投影。主槽铺 4rem 细网格，欢迎页右上有一块 45° 暗红场；设置、欢迎、插件、自动化、项目栈、手机远程、交接与对话框共用这套令牌和新标题规则。
- **标题压成一行。** `[data-slot='main.conversation'] [class*='_titleGroup']` 改成 `clamp(32px, 3.25vw, 48px)`、800 字重、行高 0.98、负字距、`white-space: nowrap`；原来的 `clamp(38px, 4.45vw, 64px)` 已删除。1440×1000 的 computed 为 **46.8px / 800 / nowrap / 45.86px 单行高 / 1 个 client rect**。
- **朱砂红发送。** 会话 `.uV2eYG_primary` 在 composer 中命中 `[data-slot='conversation.composer'] button[class*='_primary']`，背景用 `var(--auraf-accent)`。隔离 Host 未登录模型，所以按钮实际处于 disabled（淡化色）；临时解除 `disabled` 后读 computed 背景为 `rgb(177, 58, 40)` = `#b13a28`，文字 `rgb(246, 236, 216)`，300ms 后恢复 disabled。没有发送消息。
- **设置身份卡。** 外观由旧「窗 / NORTH LIGHT」改为单张非交互的「构 / CONSTRUCTIVIST / 构成主义 / 工业黑、骨白与朱砂红，合成一座可操作的纪念碑。 / 唯一主题」卡；`role=group`、`aria-label="唯一主题：构成主义"`、`data-single-theme="constructivist"`，无 button/link/tab stop/handler。`AURAFOLIO · READER’S DESK` 也改成 `AURAFOLIO · CONSTRUCTIVIST DESK`。包描述、locale、图标和 `packages/terminologize/client.js` 的标题字体引用一起更新。
- **阅读。** `[data-chat-flow]` 保持 39rem；正文换成 Segoe UI 系无衬线、16px、1.76 行高、400 字重，标题用 Bahnschrift 窄体展示字。会话正文实测 16px、行高 28.16px、宽 624px。
- **桌面壳同主题。** `folio-desktop/src/launcher.css` 与 `updater.css` 原先是独立的暖纸 / 鼠尾草绿 / 衬线风格，现已改为同一构成主义系统：工业黑/骨白 / 朱砂/黄铜、Bahnschrift 展示字、4rem 网格与单块 45° 红场、方角；**两份**窗口控件样式——本地 React 壳的 `window-chrome.css` 与导航到官方 Host 后由 Rust `include_str!` 注入的 `src-tauri/src/window_chrome/chrome.css`——以及 `index.html` 的窗口主题色也都同步。它们仍是 Folio 自己的短命启动壳和更新窗，不改官方 Host、对话、工具或更新状态机。
- **复核后修补的实际配对。** 独立复核发现并修复：深色 `label-primary-inverted` 恢复深字 `#15110c`（官方附件移除钮、文件卡和版本 badge 的浅色对比填充需要它）；主题自有的朱砂按钮都改用 `--auraf-on-accent`；官方 `.primary` / `.chipActive` / 账户页 `a.primary` 在深色朱砂填充上改为显式 on-accent 文字（默认 `label-primary-foreground` 在深色是深字）；官方 checkbox 勾选后的背景同样是深色朱砂而图标原用深 foreground，现也改为 on-accent 图/横杠；`terminologize` 的 `.auraf-term-send` 从 inverted 改为 on-accent；handoff 主按钮和「回到最新」改字角色，旧冷蓝 fallback 全删；桌面启动壳 `.step-state` 移除 0.72 透明度（原会把等待文字降到 3.5–4.2:1）；身份卡斜分 swatch 小字改为浅铜 `#f0d9a3`（在朱砂上 5.02:1）。浏览器实测「添加插件」和交接页主按钮（本次 UI 为「交接到新会话」）均为背景 `rgb(177,58,40)`、文字 `rgb(246,236,216)`。
- **rebase main 后的交叉回归。** 交付前发现 main 已前进到 `6d6d71a`（手机远程单入口、Host 内存、handoff 警告），已把本分支 rebase 到该 main，保留全部新功能。新 main 的 handoff 堆内存警告 CTA `.auraf-heap-alert button.primary`（70% heap 时的「去交接」）仍用 `--auraf-paper` 作深色朱砂填充上的文字，实算 3.10:1；已改为 `--auraf-on-accent`（深色 5.11:1）并加源守卫。对 main 的 22 个改动文件逐一核对：17 个与 main byte-identical，其余 5 个只有主题相关改动，没有丢失 main 的新内容。

## 自动化验证

在本工作树的 `aura-folio` 目录运行：

| 检查 | 结果 |
| --- | --- |
| `node --check packages/theme/client.js`、`packages/settings/client.js`、`packages/terminologize/client.js` 及 4 个相关测试脚本 | 全部语法通过 |
| `node scripts/test-constructivist.cjs` | **PASS**；从最终浅/深真实令牌做 **96** 对标度和设计护栏检查；最低受检文字对浅 **4.58:1** / 深 **5.11:1**；新增 inverted-label / contrast-fill、官方 primary CTA、handoff 与 rail 配对断言。见[对比度 JSON](2026-12-26-constructivist-theme-contrast.json) |
| `node scripts/test-desktop-constructivist.cjs` | **PASS**；启动壳与更新窗的浅/深 palette 做 **32** 对真实对比度检查；守卫两者共用的 4rem 网格、45° 红场、展示字、方角，且已删除旧纸面/绿/衬线值 |
| `node scripts/test-theme-prefs.cjs` | **PASS**；唯一 1 个主题样式、旧 study 值清理、只注册 7 个非颜色令牌、motion 开关与卸载、缺失 core/storage 降级 |
| `node scripts/test-rail-contrast.cjs` | **PASS**；浅/深 rail 调色板共 **36** 对对比度，旧卡样式不复活，标题字重守卫已改为 800/700 |
| `node scripts/test-single-theme-ui.cjs` | **PASS**；在 Node VM 中真实渲染设置页，检查一张非交互 identity card、新文案/aria/diagnostic、其它设置控件仍在 |
| `node scripts/test-sound.cjs` | **PASS**；未改提示音状态机，原有用例无回归 |

`scripts/test-northlight.cjs` 已由 `scripts/test-constructivist.cjs` 替代。原四个主题相关测试中关于旧主题名、色值和 700/650 标题字重的断言已同步改掉。桌面端 `pnpm test` 为 **30 pass / 0 fail / 1 skipped**（`src-tauri` 的 ignored 测试）；本地 `pnpm build`（Vite）也通过。这些都是开发期验证，不是发布构建。

## 隔离 DSH Host + Chrome 真实浏览器验收

环境：当前源码通过 `dsh plugin --profile web add` 接到隔离 `DSH_HOME` 的 `web` profile；Host 由本工作树源码启动。Chrome `159.0.8154.113` 经 CDP 操作，页面是真实的 DSH Web，不是静态 mock。在全新浏览器上下文中从真实页面入口选择默认工作区，先用官方外观按钮真实切换浅/深，再测试页面。

**49/49 条浏览器检查通过**，机器可读明细见[浏览器报告](2026-12-26-constructivist-theme-browser.json)。主要结果：

- 页面只有 **1** 个 `<style id="auraf-aesthetic" data-owner="aurafolio-theme">`，其中不含 `North Light`、`--nl-`、`#2a5b91` 或 `Noto Serif SC`；初始和切换后的 token 分别等于上述浅/深值。`--dsw-radius-*` 与三个 `--auraf-r-*` computed 全为 `0px`。
- **官方外观点击**：点击「浅色」后 `data-ds-dark-theme` 移除，主底 `#ece2cd`、主墨 `#19150f`、accent `#a33122`；点击「深色」后恢复 `#0b0b09`、`#ebe1cc`、`#b13a28`。这是官方设置里的真实按钮（CDP 鼠标），不是脚本直接改 body 属性。
- **题头单行**：1440 下 `46.8px`、1 个 client rect、宽 328.98、高 45.86，父宽 758.39，页面无横向溢出；在 1280/960/390/320 下 `document.scrollWidth == innerWidth`，≥960 时仍为单行（960 时为 32px）。窄视口只做了题头/外层溢出和截图，不是整个窄屏界面的逐项验收。
- **设置页**：浅和深各截一张；1440 下身份卡 521×124、swatch 190×122、radius `0px`、group 内交互/可聚焦后代 0；`AURAFOLIO · CONSTRUCTIVIST DESK` 在弹窗标题区。560×900 下身份卡单列（cols 483px）、无页面横向溢出，截图为 06。设置弹窗可用 Esc / 关闭按钮关闭。
- **递归子页**：真实点开并等到内容加载的「插件」「自动化任务」「项目栈」「手机远程」「交接」各一张，仍只有 1 个 style，背景和 accent 令牌为深色构成主义值。
- **实际 CTA 对比**：修复后「添加插件」主按钮为 `rgb(177,58,40)` 底 / `rgb(246,236,216)` 字；「创建 HANDOFF.md」同色（disabled）；`label-primary-inverted` computed 在深色为 `#15110c`、浅色为 `#fbf3e1`。
- **会话页**：在隔离 home 里复制了一个小型历史会话文件仅作 UI 样本，从会话树点击后进入真实对话视图；正文 16px / 28.16px / 624px，无旧主题名与旧 token。发送按钮 disabled 是隔离 Host 未选模型所致；临时解除 disabled 300ms 的 computed 朱砂红情况如上，随后恢复，没有实际发送。
- **异常**：`Runtime.exceptionThrown` / uncaught 页面异常 0；另有 10 条未认证隔离 Host 发出的资源 404 console 日志（不是未捕获异常，未归属到主题代码；不宣称整个控制台零报错）。

## 桌面启动壳 / 更新窗的本地渲染验收

`folio-desktop` 的 `pnpm build` 生成真实 Vite 前端（用项目锁文件、未改源码），再由本机 Chrome 载入该构建产物。Tauri 的 `invoke`/事件桥用类型化 fixture 接到真实的 React/UpdateApp 状态机（`existingHost` 启动态、`available` 更新态），**不是**真实 Tauri WebView 或安装版流程。报告见[桌面预览报告](2026-12-26-constructivist-desktop-preview.json)：**7/7 PASS**，0 未捕获异常。1440×1000 启动壳与 600×700 更新窗的浅/深截图均呈现同一构造：暖骨白/工业墨网格底、45° 暗红场、压缩展示字 800、方角（computed `border-radius: 0px`），更新窗主按钮仍可操作；Tauri 状态/按钮逻辑的 Node 测试另见上表。未把它当作原生窗口、文件签名、更新下载或安装的验收。

## 截图

| 场景 | 文件 |
| --- | --- |
| 深色欢迎（1440×1000） | ![深色欢迎](assets/constructivist-theme/2026-12-26-constructivist-dark-welcome.png) |
| 浅色欢迎（1440×1000，官方浅色后全新加载） | ![浅色欢迎](assets/constructivist-theme/2026-12-26-constructivist-light-welcome.png) |
| AuraFolio 设置暗色 | ![暗色设置](assets/constructivist-theme/2026-12-26-constructivist-dark-settings-aurafolio.png) |
| AuraFolio 设置浅色 | ![浅色设置](assets/constructivist-theme/2026-12-26-constructivist-light-settings-aurafolio.png) |
| 560px 设置单列 | ![560 设置](assets/constructivist-theme/2026-12-26-constructivist-light-settings-aurafolio-560.png) |
| 插件 | ![插件](assets/constructivist-theme/2026-12-26-constructivist-dark-plugins.png) |
| 自动化任务 | ![自动化](assets/constructivist-theme/2026-12-26-constructivist-dark-automation.png) |
| 项目栈 | ![项目栈](assets/constructivist-theme/2026-12-26-constructivist-dark-projects.png) |
| 手机远程 | ![手机远程](assets/constructivist-theme/2026-12-26-constructivist-dark-remote.png) |
| 交接与规则 | ![交接](assets/constructivist-theme/2026-12-26-constructivist-dark-handoff.png) |
| 960px / 390px / 320px 题头 | 同目录 `2026-12-26-constructivist-dark-welcome-{960,390,320}.png` |
| 桌面启动壳（1440）浅 / 深 | 同目录 `2026-12-26-constructivist-desktop-launcher-{light,dark}.png` |
| Folio 更新窗（600）浅 / 深 | 同目录 `2026-12-26-constructivist-desktop-updater-{light,dark}.png` |

## 边界与未验

- 没有运行正式构建、打包、签名、发布或安装；没有改用户正在用的安装版 / live DSH home。隔离 host 中的会话副本不进入交付，只为 UI 渲染。
- 未登录模型或 DeepSeek 账号，未发送消息、未验真实模型返回；发送按钮朱砂红是 computed + 临时解除 disabled 的实测，而不是实际发送回执。
- 未测屏幕阅读器、键盘全路径、所有可能的第三方插件详情弹层，也未做完整 WCAG 认证；源码的 96 对对比度是主题令牌数学，不是对任意内容的对比证明。窄视口仅核对题头/外层溢出与设置卡单列。
- 桌面壳只在 Vite 构建 + Chrome + 类型化 Tauri fixture 下看过；未打开真实 Tauri 窗、未运行真实更新事件/下载/验签，故不能把这 7 条当作原生窗口或更新流程的验收。
- 没有安装版截图或发布签名。之前北窗的历史证据和 release notes 保留为历史，不改写；描述当前状态的文档已改为构成主义。
