# AuraFolio 唯一主题：构成主义 / Constructivist

`@aurafolio/theme` 为官方 DSH Web 提供唯一 AuraFolio 主题 **构成主义（Constructivist）**。它不再有 AuraFolio 自己的皮肤选择、选中态或切换服务：颜色只随官方「浅色 / 深色」切换，轻动效仍由 core 的显示偏好控制。此前北窗（North Light）的暖瓷纸、冷蓝天光、四格窗、衬线标题与 `--nl-*` 调色板已经从实现中移除。

## 颜色与形状角色

构成主义用工业黑、骨白、朱砂红主命令、铜色微标签、直角厚板和硬边分面。浅色是同一套硬几何的暖骨白纸版，深色是工业钢板版；两种极性共享朱砂红、骨白字与方形几何。

| 角色 | 浅色 | 深色 |
| --- | --- | --- |
| 主底 `--dsw-alias-bg-base` | `#ece2cd` | `#0b0b09` |
| layer 1 / 卡面 / 设置卡 | `#f4ecdc` | `#141310` |
| layer 2 / 弹层表面 | `#e0d4bc` | `#1b1712` |
| layer 3 | `#f1e8d5` | `#1e1913` |
| overlay | `#f7f0e2` | `#16130e` |
| 侧栏 `--dsw-specific-sidebar-fill` | `#e0d4b9` | `#070705` |
| 主墨 `--dsw-alias-label-primary` / `--auraf-ink` | `#19150f` | `#ebe1cc` |
| 次级墨 `--dsw-alias-label-secondary` | `#4c4335` | `#c9bea5` |
| 弱化墨 `--dsw-alias-label-tertiary` | `#5b5141` | `#a59a84` |
| 主命令 / 强调 `--auraf-accent`（朱砂红） | `#a33122` | `#b13a28` |
| 链接与文字强调 `--auraf-accent-text` | `#8f2b1e` | `#e79a82` |
| 朱砂面上的字 `--auraf-on-accent` | `#fbf3e1` | `#f6ecd8` |
| 铜标 / 微标签底 `--ct-label-bg` | `#b69a62` | `#b69a62` |
| 铜标上的字 `--ct-label-ink` | `#171107` | `#171107` |

- **朱砂红主命令。** 主操作（新会话、发送等）使用 `--auraf-accent`；深色为 `#b13a28`，浅色为 `#a33122`。文字用 `--auraf-on-accent`，实测对比度均超过 4.5:1。普通文字链接、活动标签与 file mention 用独立的 `--auraf-accent-text`，不拿低对比红字充当正文；所有对比度护栏见成功运行的 `scripts/test-constructivist.cjs`。
- **直角与平面。** `--auraf-r-card`、`--auraf-r-control`、`--auraf-r-pill` 以及官方 `--dsw-radius-xs/sm/md/lg/xl/panel` 全部为 `0px`；卡片无投影，只有平面、边线和左侧状态轨。模态仍可使用深而宽的黑色阴影。
- **主槽、子页与弹层。** 所有 `[data-slot='main']` 表面铺 4rem 方格的细线；欢迎页使用单一 45° 斜向暗红分面（不放在文字后当发光滤镜）。`[role='dialog']` 也有方格和低对比暗红角场。登录提示、设置弹层、插件页、自动化任务、项目栈、手机远程、交接与插件详情都继承这些令牌和规则。
- **欢迎题头压成一行。** `[data-slot='main.conversation'] [class*='_titleGroup']` 使用窄体展示字 `clamp(32px, 3.25vw, 48px)`、800 字重、行高 0.98、负字距和 `white-space: nowrap`；1440×1000 实测为一行，最大宽度未被撑破。原来的 `clamp(38px, 4.45vw, 64px)` 多行题头不再存在。上方只有一段短朱砂红横线，没有窗闩、圆形日晕或四格窗。
- **阅读。** 长读列保持 39rem、16px；正文改为 `--auraf-body-font`（Segoe UI 系无衬线，带微软雅黑等回退），400 字重、1.76 行高、0.004em 字距。Markdown 标题用窄体展示字：h1/h2 为 800，h3–h6 为 700；引用用朱砂红 3px 左轨、layer-1 底，行内 code 与代码块为直角。
- **子页标题。** 主页面与 `[role='dialog']` 的 h1/h2 统一 800 字重、窄体展示字、负字距；主页面、交接、设置与插件详情的标题前是一块实心朱砂红竖块。消息 Markdown 的 h1 不加块；插件详情的标记只作用于三类详情包裹内的 `_detailTitle`，不外溢。
- **设置身份卡。** 「设置 → AuraFolio → 外观」仍是一张不接收事件的普通 `div` 身份证；卡面现在为「构 / CONSTRUCTIVIST / 构成主义 / 工业黑、骨白与朱砂红，合成一座可操作的纪念碑。 / 唯一主题」，左侧图样是黑底、朱砂红斜分面、骨白「构」字与小号铜色 `CONSTRUCTIVIST`。`aria-label="唯一主题：构成主义"`、`data-single-theme="constructivist"`，无按钮、链接、tab stop、`aria-pressed` 或事件 handler。
- **字形与动态。** 标题使用 `Bahnschrift` → `Arial Narrow` → 微软雅黑等；正文使用 `Segoe UI Variable Text` → `Segoe UI` → 微软雅黑等；所有字体都在本机。没有 `@keyframes` 或主题动画；仅保留短颜色/边框过渡与既有的 `prefers-reduced-motion` 保护。AuraFolio 「轻动效」关闭时 `html[data-auraf-theme-motion='off']` 只关闭这些主题自有过渡。
- **风格边界。** 这是构成主义的尺度、字体、色块与工业排版语言，不含任何政治符号、口号、旗帜、人物或宗教图案，也不替换官方聊天、权限、Cardea、工具记录或模型选择逻辑。

## 实现与边界

- **唯一注册与样式。** `ctx.theme.overrideTokens('@aurafolio/theme', TOKENS)` 只注册 `--auraf-space-1..4` 与 `--auraf-dur-1..3` 七个非颜色令牌；颜色、边框、阴影和圆角只在 `CONSTRUCTIVIST_CSS = CONSTRUCTIVIST_FOUNDATION_CSS + 构成主义浅深色块` 中声明一次，写入 `<style id="auraf-aesthetic" data-owner="aurafolio-theme">`，没有 `data-study`。`auraf.aesthetic.study` 的旧值（redfield / stone / northlight / unknown）在安装时只清不读；旧的 `NORTHLIGHT_CSS`、`--nl-*` 变量与所有旧主题服务均已删除。
- **不另造偏好。** 主题不调用官方 `theme.setTheme` 或 `ctx.theme.setFontFamily`，不写官方颜色或字体偏好；颜色只跟随官方浅／深色。设置页 inject 与 slot payload 仍只有 `prefs`、`sounds`、`version`，没有主题服务或主题选择状态。
- **作用域与卸载。** 字体、标题角色、会话 `.aurafont-term`、主题 `<style>`、动效订阅都在各自 `ctx.effect` 中建立并撤回。卸载或 HMR 只移除自己的节点与 `data-auraf-theme-motion`。
- **复核改动。** `packages/terminologize/client.js` 的标题字体改用 `--auraf-heading-font`，不再引用已删除的 `--nl-serif`。`packages/settings/client.js` 的旧 `.auraf-study-north` 卡样与文案改为 `.auraf-study-constructivist`；主题/设置包的 locale、描述与图标同步到新的身份。
- **复核后的对比度修补。** 深色 `--dsw-alias-label-primary-inverted` 恢复为深字 `#15110c`（官方附件移除钮、文件卡与版本 badge 用它配浅色 `button-contrast-fill` / `label-primary`）；主题自己的朱砂按钮一律用 `--auraf-on-accent`，不再借用 inverted token。官方 `.primary` / `.primaryButton` / `.chipActive` 与账户页 `a.primary` 的深色填充文字用显式 `button[class*='_primary'], a[class*='_primary'], button[class*='_chipActive'] { color: var(--auraf-on-accent) !important; }` 覆盖，因为其默认 `label-primary-foreground` 在深色是深字，适合官方浅色 brand 填充但不适合深色朱砂；官方 checked checkbox 的勾选标记/横杠（背景同样是 `button-primary-fill`）也改为 on-accent。`handoff` 主按钮（含主分支新增的 `.auraf-heap-alert button.primary` 「去交接」）文字改用 on-accent，kicker 与项目栈「回到最新」改用 accent-text；`terminologize` 的发送按钮改用 on-accent，旧冷蓝 fallback 全部删除。设置身份卡斜分 swatch 小字的固定颜色由 #b69a62 改为浅铜 #f0d9a3（在朱砂上 5.02:1）。

## 验证范围

本轮记录由实际运行的结果填充，见 [构成主义主题实现与验证记录](../../../docs/evidence/2026-12-26-constructivist-theme.md) 与机器可读的 `verification` 结果。当前源码检查至少包含：

- `node --check` theme / settings / terminologize / 相关脚本。
- `node aura-folio/scripts/test-constructivist.cjs`：从最终 `CONSTRUCTIVIST_CSS` 的浅／深真实令牌检查 **96** 对标度与多个源码设计护栏；最低受检文字对为浅 **4.58:1** / 深 **5.11:1**（正文、强调、状态、设置表面、官方 inverted-label 以及真实 primary-chip 配对等），还检查方角、展示字、朱砂红、单行欢迎题头、设置身份卡与 handoff/rail/terminologize 的配对修复。
- `node aura-folio/scripts/test-desktop-constructivist.cjs`：桌面启动壳与更新窗的浅／深 palette 共 **32** 对真实对比度检查，并守卫二者共用的 4rem 网格、45° 红场、压缩展示字、方角、无旧纸面/鼠尾草绿/衬线值。
- `node aura-folio/scripts/test-theme-prefs.cjs`：唯一 owner 样式、旧 study 值清理、动效切换/卸载/HMR、缺失 core 或存储的安全降级；仍只注册七个非颜色令牌。
- `node aura-folio/scripts/test-rail-contrast.cjs`、`test-single-theme-ui.cjs`、`test-sound.cjs`：rail 调色板、设置单卡、其它设置与声音状态保持。
- 真实 Chrome 的隔离 DSH Host 验证见专门记录；源码测试不等于安装版、真实辅助技术、长时间使用或全站 WCAG 认证。
