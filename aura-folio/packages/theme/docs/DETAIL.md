# AuraFolio 的两套阅读皮肤：朱砂动势 / 石序

`@aurafolio/theme` 0.1.4 随 Folio Desktop 0.3.3 发布，是官方 DSH Web 的客户端主题：**朱砂动势（Vermilion Drive）**为默认，**石序（Stone Order）**可在 AuraFolio 设置中切换。两者是原创的暖纸与石灰岩材质语言，不复原政治符号、历史建筑、徽记、口号、旗帜、人物或宗教图案，也不替换官方聊天、权限、Cardea 折叠或工具记录逻辑。

## 两套语法

| 维度 | 朱砂动势 / Vermilion Drive | 石序 / Stone Order |
| --- | --- | --- |
| 色彩与材质 | 暖纸 `#f5eee2` 的浅色、炭褐深色；墨字与暖白夹层。朱砂只用于主操作、焦点、选中、链接与少量小印记变体 | 浅石灰纸 `#e8e2d5` 与冷石墨；浅色侧栏用深石墨，深色为蓝灰炭纸。低对比岩层与顶光，两套配色各保留克制的朱砂印章 |
| 欢迎构图 | 大面积仍是纸面，题头只多一记很轻的斜势纸影与朱砂下划；欢迎后进入干净的纯纸面 | 岩层顶光、宽字距石刻题头与纵向朱印细条；不使用红底或重影 |
| 日常阅读 | 正文与过程详情是常规墨字与规整行距；边框、悬停与按下才给低强度材质反馈 | 冷灰文字、细岩层分隔与柔和浮雕阴影；边框和悬停仍克制 |
| 控件 | 方角纸卡、细边线、短距离反馈和朱砂焦点环；选中才加一层低调强调边 | 同一交互语法换为石灰/石墨材质；焦点环与动作色协调，不再是硬边偏移或旋转大色块 |
| 与官方浅／深色组合 | 两套取值都可与官方浅色或深色组合 | 同左；皮肤选择不更改官方外观设置 |

主题自身没有 `@keyframes` 或 `animation` 声明。两份皮肤样式各含有限的颜色、边框与阴影过渡（用于新会话按钮、输入卡片和发送按钮），并各有一个 `prefers-reduced-motion: reduce` 媒体块，将相关过渡及这些按钮的按压位移改为 `none`。AuraFolio 的「轻动效」偏好（core `ctx.aurafolio.prefs`，键 `motion: boolean`，持久化于 `localStorage['aurafolio.prefs']`）现在也控制这些主题自有过渡：`motion === false` 时主题只在根元素挂 `data-auraf-theme-motion="off"`，两份皮肤各自用该属性的作用域规则把上述三条主题过渡设为 `none`，并在偏好变化时即时切换；`motion === true`、核心服务缺失或服务未提供该偏好时移除／不挂该属性，恢复原有过渡（默认仍是原有轻动效）。OS 的 `prefers-reduced-motion: reduce` 规则始终保留且独立生效，主题没有规则能把它改回动画，也不覆盖 DSH 或 rail 的其他动画；Cardea 折叠状态仍归官方 `turnProcess.open` 与 `usePresentation`。

## 实现

- **官方令牌与材质。** 通过 `ctx.theme.overrideTokens('@aurafolio/theme', TOKENS)` 注册基础令牌，81 个唯一键各有浅／深值；两套皮肤再以有作用域的 CSS 覆写阅读表面、强调、状态与动作色。浅色石序的强调、运行/待决策/新完成与次级/三级文字最低对比度为 **4.69:1**（三种阅读表面的实测计算，`contrast-audit.txt` 为作者侧证据）；禁用态故意降低不透明度，因此不宣称保持正文对比度。石序浅色侧栏特意把 HARNESS 品牌字的 `svg rect` 调成可读的 `#40504b`，不改变官方标记的 DOM 或含义。
- **只应用所选皮肤。** `REDFIELD_CSS` 或 `STONE_CSS` 中只有一个进入主题拥有的 `<style id="auraf-aesthetic" data-owner="aurafolio-theme" data-study="…">`。CSS 以 `body`、`body[data-ds-dark-theme]` 和官方界面结构类/槽位匹配阅读表面、侧栏、输入区与按钮；它们是覆盖官方样式的实际规则，不只是变量表，依赖官方类名的部分必须随 DSH 更新复核。两份皮肤都只在 `html[data-auraf-theme-motion="off"]` 下关闭上述三条自有过渡，不改变官方动画选择器。
- **字体与标题角色。** `tagConversationFont` 只为符合的官方会话滚动容器加 `.aurafont-term`，字体 effect 匹配该作用域。通用标题角色为 `body h1, body h2` 700 字重、0.02em 字距，`body h3…h6` 600 字重、0.012em 字距；正文与过程详情不再被全局 800 字重覆盖。主题不调用官方 `ctx.theme.setFontFamily`，也不写官方字体偏好键。
- **服务与卸载。** `installAesthetic` 提供 `ctx.provide('aurafolioTheme', api)`，含 `studies` 的副本、`getStudy()`、`setStudy(id)`、`subscribe(listener)`；设置页注入同一服务。令牌注册绑定 `ctx.effect` 撤回；字体、标题、storage 监听、订阅集合与自有 style 都由对应的 effect 清理。轻动效通过可选的 `ctx.inject(['aurafolio'], …)` 读取并订阅 `ctx.aurafolio.prefs`，根元素属性与订阅都在该子作用域的 `ctx.effect` 中成对建立／撤回：每个挂载实例只保留一个订阅，卸载或 HMR 后先取消订阅并移除 `data-auraf-theme-motion`；核心服务缺失或没有 `inject` 能力时不订阅、不挂属性，保持主题默认过渡。

## 选择、保存与回退

官方账号菜单 → 设置 → AuraFolio →「外观」：点击可见预览卡即调用 `setStudy(id)`。本机键 `auraf.aesthetic.study` 只接受 `redfield` 与 `stone`，与官方浅／深色设置独立；默认值与读取失败都回到 `redfield`，启动时只有精确的 `stone` 才应用石序。

`setStudy` 拒绝非法值；合法值先尽力写 `localStorage['auraf.aesthetic.study']` 再应用并通知。这是主题唯一会写的本机偏好键，不是官方颜色主题设置：官方 `theme.setTheme` 的偏好仍只由官方入口和 Host 设置写入，主题不写官方颜色或字体偏好。存储只读等写入失败时内存选择仍可切换，但不保证刷新保留；单个订阅者抛错不妨碍其余通知。其他同源标签的合法 `storage` 事件即时应用，非法或删除回退默认；同标签直接改键不会触发该事件。订阅各自返回取消函数，卸载清空。选择不进行账号同步或跨设备传播。

## 验证范围

源码以 Node 语法检查（`node --check`）与主题相邻回归核对；`scripts/test-theme-prefs.cjs` 在 Node VM 中用最小 DOM 桩执行真实的 core 偏好服务与 theme 客户端，断言两套皮肤在 `motion=false` 时挂上 opt-out、`motion=true`／卸载后移除、OS `prefers-reduced-motion` 规则仍留在两份皮肤 CSS 中、订阅只有一个且卸载／HMR 释放、核心服务缺失时退化为默认过渡；`scripts/test-rail-contrast.cjs` 继续核对主题与 rail 的调色板约定。这些是确定性的源码／VM 行为检查，不是浏览器渲染或计算样式验证，不能替代真实 WebView 中的过渡时长与视觉检查。作者侧此前在隔离 DSH Web Host 中用 Chromium 真实渲染了浅/深 × 两种皮肤的欢迎态和长对话，核对计算颜色/字重、无横向溢出、正文可读性、石序浅色品牌可读性与通用标题规则；另在隔离设置入口真实点击/键盘切换并刷新验证持久化，验证禁用态与 reduced-motion 相关样式。**本次新增的「轻动效 → 主题过渡」接入尚未在真实浏览器或已安装 0.3.3 中做计算样式／视觉实测。** 既有截图和日志是作者侧源码验收，不是第三方认证或已安装 0.3.3 的实机验收；真实系统辅助技术、所有 DSH 页面以及每一档 Windows 缩放下主观阅读效果仍需按具体交付证据判断。
