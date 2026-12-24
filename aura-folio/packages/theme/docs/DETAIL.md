# AuraFolio 的三套阅读皮肤：朱砂动势 / 石序 / 北窗（第三轮原型）

`@aurafolio/theme` 0.1.4 随 Folio Desktop 0.3.3 发布，是官方 DSH Web 的客户端主题：**朱砂动势（Vermilion Drive）**为默认，**石序（Stone Order）**可在 AuraFolio 设置中切换。当前隔离工作树另加实验性第三研究 **北窗（North Light，`northlight`）**，它仍未发布，也没有替换默认值或修改前两者的样式。第一版北窗被指出只是低饱和灰绿、缺少视觉主体；第二轮换成由**暖瓷纸、冷蓝天光、暖金日晕、靛蓝墨、四格窗棂和 Noto Serif SC 长读**组成的阅读室。第三轮保留这个方向和 39rem 窄书页，精修冷暖色阶与纸卡/弹层/字段的层次，把衬线标题与短蓝窗闩延伸到主页面和设置弹层，并补齐已盘点子页面的主题细节。设计和本次证据见 [北窗原型说明](../../../docs/evidence/2026-12-24-northlight-prototype.md)。三套是原创的书页／材质语言，不复原政治符号、历史建筑、徽记、口号、旗帜、人物或宗教图案，也不替换官方聊天、权限、Cardea 折叠或工具记录逻辑。

## 三套语法

| 维度 | 朱砂动势 / Vermilion Drive | 石序 / Stone Order | 北窗 / North Light（原型） |
| --- | --- | --- | --- |
| 色彩与材质 | 暖纸 `#f5eee2` 的浅色、炭褐深色；墨字与暖白夹层。朱砂只用于主操作、焦点、选中、链接与少量小印记变体 | 浅石灰纸 `#e8e2d5` 与冷石墨；浅色侧栏用深石墨，深色为蓝灰炭纸。低对比岩层与顶光，两套配色各保留克制的朱砂印章 | 浅色主底 `#f3f0e8`、暖纸卡 `#fcfaf4`、冷蓝弹层 `#e6ecf3`、侧栏 `#e3eaf2`、选中行 `#dce7f3`、模块 `#eef3f8`；深色 `#0d1623`、`#142234`、`#1d2f46`、`#0a121c`、`#20344b`、`#1b2b3f`。墨字 `#152337`／`#e8ecf3`，靛蓝强调 `#2a5b91`／`#a4c3ee`；暖金 `#e6b56c`／`#ddb26f` 只留日晕、徽章和小印记。设置卡以暖纸浮在冷蓝弹层上，字段、模块和选中行各有独立表面；强调 C*=34.7 / 24.7，仍是彩色蓝色相而非灰绿统领全屏 |
| 欢迎构图 | 大面积仍是纸面，题头只多一记很轻的斜势纸影与朱砂下划；欢迎后进入干净的纯纸面 | 岩层顶光、宽字距石刻题头与纵向朱印细条；不使用红底或重影 | 暖纸池、右上冷蓝天空、暖金日晕与 `32rem × 17rem` 的四格窗棂组成五层背景；Noto Serif SC 64px/600 题头、上方蓝短线、暖金「预览版」徽章；无红斜带、重影或灰绿雾面 |
| 日常阅读 | 正文与过程详情是常规墨字与规整行距；边框、悬停与按下才给低强度材质反馈 | 冷灰文字、细岩层分隔与柔和浮雕阴影；边框和悬停仍克制 | Noto Serif SC 16px/1.92（30.72px 行高）、字重 450、0.012em 字距、0.8em 段距；列宽 39rem = 624px。主槽与弹层内的 h1–h6（含会话 Markdown 标题）统一衬线字、0.02em 字距，h1/h2 650、h3–h6 600；页面主标题前一枚 3px 短蓝窗闩，会话 Markdown 正文标题不加。插件管理器三类详情包裹内的 h3 主标题保留 600 并带窗闩，不命中市场或连接器中恰好同名的 `_detailTitle`。代码、键盘键名仍等宽 |
| 控件 | 方角纸卡、细边线、短距离反馈和朱砂焦点环；选中才加一层低调强调边 | 同一交互语法换为石灰/石墨材质；焦点环与动作色协调，不再是硬边偏移或旋转大色块 | 浅色钴蓝实心、深色长春花蓝的「新会话」按钮，蓝色焦点与选中细边、淡蓝用户气泡；焦点仍用 2px 可见轮廓。日晕、窗棂、暖金徽章和衬线题头形成可辨认的视觉主体 |
| 与官方浅／深色组合 | 两套取值都可与官方浅色或深色组合 | 同左；皮肤选择不更改官方外观设置 | 浅／深各有独立 token；仍可分别与官方浅色或深色组合，不改官方外观设置 |

主题自身没有 `@keyframes` 或 `animation` 声明。三份皮肤样式都保留有限的颜色、边框与阴影过渡（用于新会话按钮、输入卡片和发送按钮）及 `prefers-reduced-motion: reduce` 媒体块，将相关过渡及这些按钮的按压位移改为 `none`。AuraFolio 的「轻动效」偏好（core `ctx.aurafolio.prefs`，键 `motion: boolean`，持久化于 `localStorage['aurafolio.prefs']`）现在也控制这些主题自有过渡：`motion === false` 时主题只在根元素挂 `data-auraf-theme-motion="off"`，三份皮肤各自用该属性的作用域规则把上述主题过渡设为 `none`，并在偏好变化时即时切换；`motion === true`、核心服务缺失或服务未提供该偏好时移除／不挂该属性，恢复原有过渡（默认仍是原有轻动效）。OS 的 `prefers-reduced-motion: reduce` 规则始终保留且独立生效，主题没有规则能把它改回动画，也不覆盖 DSH 或 rail 的其他动画；Cardea 折叠状态仍归官方 `turnProcess.open` 与 `usePresentation`。

## 实现

- **官方令牌与材质。** 通过 `ctx.theme.overrideTokens('@aurafolio/theme', TOKENS)` 注册基础令牌，81 个唯一键各有浅／深值；三套皮肤再以有作用域的 CSS 覆写阅读表面、强调、状态与动作色。浅色石序的强调、运行/待决策/新完成与次级/三级文字最低对比度为 **4.69:1**（三种阅读表面的实测计算，`contrast-audit.txt` 为作者侧证据）；禁用态故意降低不透明度，因此不宣称保持正文对比度。石序浅色侧栏特意把 HARNESS 品牌字的 `svg rect` 调成可读的 `#40504b`，不改变官方标记的 DOM 或含义。北窗另用从实际 CSS 提取的 80 对静态 token 计算（每模式 40 对，含设置卡面、模块底、导航选中项与 accent-soft 合成背景；主要文字阈值 7:1、其余 4.5:1，最低浅色 **5.06:1**、深色 **5.22:1**；主要文字最低 **12.63:1 / 10.71:1**，accent-text 在合成 accent-soft 上为 **7.61:1 / 8.83:1**）。测试还核对认真选择的色彩方向而非「全部降饱和」：强调落在蓝色相区且浅色 C* 34.7、深色 C* 24.7，浅色底面是暖纸相、侧栏是冷蓝相，记录侧栏/纸卡相对主底的 L* 明度差（浅色 2.4 / 3.5，深色 1.9 / 5.8），禁止重新引入上一版灰绿 token。不把这当成全站 WCAG 认证；细节见[北窗原型说明](../../../docs/evidence/2026-12-24-northlight-prototype.md)。
- **只应用所选皮肤。** `REDFIELD_CSS`、`STONE_CSS` 或 `NORTHLIGHT_CSS` 中只有一个进入主题拥有的 `<style id="auraf-aesthetic" data-owner="aurafolio-theme" data-study="…">`。CSS 以 `body`、`body[data-ds-dark-theme]` 和官方界面结构类/槽位匹配阅读表面、侧栏、输入区与按钮；它们是覆盖官方样式的实际规则，不只是变量表，依赖官方类名的部分必须随 DSH 更新复核。三份皮肤都只在 `html[data-auraf-theme-motion="off"]` 下关闭上述主题自有过渡，不改变官方动画选择器。
- **字体与标题角色。** `tagConversationFont` 只为符合的官方会话滚动容器加 `.aurafont-term`，字体 effect 匹配该作用域。通用标题角色为 `body h1, body h2` 700 字重、0.02em 字距，`body h3…h6` 600 字重、0.012em 字距；正文与过程详情不再被全局 800 字重覆盖。北窗另外把欢迎题头、长读正文（含会话 Markdown 的 `h1`–`h6`）和主槽与对话框内 `h1`–`h6` 收进 `--nl-serif`（Noto Serif SC → Source Han Serif SC → Songti SC → STSong → SimSun → serif）：标题 0.02em 字距、h1/h2 650、h3–h6 600（长读 Markdown 的 h3–h6 显式保持 600，不被更早的规则抬回 650）。页面主标题——主页面 h1、插件管理器 item/row/package 详情 h3、项目栈 h2、手机远程 h2、交接页 h1、设置标题/AuraFolio 设置标题与 Agent 说明标题——前用 3px × 0.82em 的 `--auraf-accent` 短蓝窗闩；插件管理器窗闩只在这些 `data-plugin-item-detail` / `data-plugin-row-detail` / `data-plugin-detail` 包裹内匹配，不以 `_detailTitle` 后缀扩到市场或连接器的同名标题。会话 Markdown 的正文标题不加这枚页面窗闩（`body [data-slot='main'] [data-chat-flow] h1::before { content: none; }`）。长读列宽仍为 39rem；代码、pre、kbd 与控件标签仍用各自字体。另两套不吃这条衬线规则。主题不调用官方 `ctx.theme.setFontFamily`，也不写官方字体偏好键。
- **服务与卸载。** `installAesthetic` 提供 `ctx.provide('aurafolioTheme', api)`，含 `studies` 的副本、`getStudy()`、`setStudy(id)`、`subscribe(listener)`；设置页注入同一服务。令牌注册绑定 `ctx.effect` 撤回；字体、标题、storage 监听、订阅集合与自有 style 都由对应的 effect 清理。轻动效通过可选的 `ctx.inject(['aurafolio'], …)` 读取并订阅 `ctx.aurafolio.prefs`，根元素属性与订阅都在该子作用域的 `ctx.effect` 中成对建立／撤回：每个挂载实例只保留一个订阅，卸载或 HMR 后先取消订阅并移除 `data-auraf-theme-motion`；核心服务缺失或没有 `inject` 能力时不订阅、不挂属性，保持主题默认过渡。

## 选择、保存与回退

官方账号菜单 → 设置 → AuraFolio →「外观」：点击可见预览卡即调用 `setStudy(id)`。本机键 `auraf.aesthetic.study` 只接受 `redfield`、`stone` 与 `northlight`，与官方浅／深色设置独立；默认值与读取失败都回到 `redfield`，启动时只有精确的合法 id 才应用对应研究。

`setStudy` 拒绝非法值；合法值先尽力写 `localStorage['auraf.aesthetic.study']` 再应用并通知。这是主题唯一会写的本机偏好键，不是官方颜色主题设置：官方 `theme.setTheme` 的偏好仍只由官方入口和 Host 设置写入，主题不写官方颜色或字体偏好。存储只读等写入失败时内存选择仍可切换，但不保证刷新保留；单个订阅者抛错不妨碍其余通知。其他同源标签的合法 `storage` 事件即时应用，非法或删除回退默认；同标签直接改键不会触发该事件。订阅各自返回取消函数，卸载清空。选择不进行账号同步或跨设备传播。

## 验证范围

源码以 Node 语法检查（`node --check`）与主题相邻回归核对；`scripts/test-theme-prefs.cjs` 在 Node VM 中用最小 DOM 桩执行真实的 core 偏好服务与 theme 客户端，断言三套皮肤在 `motion=false` 时挂上 opt-out、`motion=true`／卸载后移除、OS `prefers-reduced-motion` 规则仍留在皮肤 CSS 中、订阅只有一个且卸载／HMR 释放、核心服务缺失时退化为默认过渡；`scripts/test-rail-contrast.cjs` 继续核对主题与 rail 的调色板约定。`scripts/test-northlight.cjs` 从最终北窗 CSS 提取浅／深 token，算术核对 80 对对比度、冷暖方向、蓝色强调与旧灰绿防回退，以及标题角色与窗闩（包括长读 Markdown 的 h3–h6 600、正文 h1 无窗闩、插件管理器详情包裹内 h3 窗闩及不得外溢到同名 `_detailTitle` 的断言）、表面层次、39rem/16px/1.92 的衬线长读和四格窗欢迎规则。这些是确定性的源码／VM 行为检查，不是辅助技术认证。作者侧在隔离 DSH Web Host 中用 Chromium 真实渲染了第三轮北窗在 1440×1000 下的浅/深欢迎、长对话、主页面子页、设置各页签及展开弹层，复跑持久化、失效值回退、点击及 Tab/Enter 切换、可见焦点；长读容器另以两种模式的临时 h1–h6 DOM 探针核对字重与正文无窗闩；插件管理器「子智能体」详情实测位于 `data-plugin-item-detail` 包裹，h3 主标题窗闩为 3px/600。另用浅色检查了 1024×768 与 768×900 的欢迎、长读和设置布局。169 个浏览器断言全部通过；深色没有在这两个窄视口复测，其它子页只在 1440 宽实测，插件管理器另两种详情、需可选插件才会出现的市场/连接器详情没有逐一渲染验收，富文本也没有逐项做像素验收。此前 0.3.3 的验证范围以发行说明为准，本轮北窗的实测范围和未覆盖限制见北窗原型说明。真实系统辅助技术、所有 DSH 页面以及每一档 Windows 缩放下的主观阅读效果仍需按具体交付证据判断。
