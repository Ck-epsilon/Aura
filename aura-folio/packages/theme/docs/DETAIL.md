# AuraFolio 的两套阅读皮肤：朱砂动势 / 石序

`@aurafolio/theme` 是 DSH Web 的纯视觉层。0.3.1 提供两套原创的阅读台方向，默认是 **朱砂动势（Vermilion Drive）**，可在 AuraFolio 设置中即时切换到 **石序（Stone Order）**。它们不是政治符号、历史建筑或任何意识形态的复原，也不使用徽记、口号、旗帜、人物或宗教图案。

## 两套语法

| 维度 | 朱砂动势 / Vermilion Drive | 石序 / Stone Order |
| --- | --- | --- |
| 意象 | 朱砂印章、温纸、铅字与套印边缘 | 层积石灰岩、石墨细线、安静的纸面 |
| 色彩 | 朱红、暖米白、碳黑；暗色为炭纸、较深的朱红与骨白 | 石灰灰、石墨、骨白与少量氧化暗红；暗色更冷、更静 |
| 构图 | 偏置、斜向与尺度反差；大标题像第二块印版 | 正交、居中、宽字距；细竖线和横向纸阶 |
| 控件 | 方角、实色、硬边偏移；反馈利落 | 方角、克制描边、短距离反馈；更安静 |
| 官方浅/深色 | 各自完整取值，可自由组合 | 各自完整取值，可自由组合 |

两套皮肤共用正文与过程的可读性基线。正文不做逐块浮现或逐词动画；Cardea 过程台账始终跟随官方 `turnProcess.open` 和 `usePresentation`，不会由皮肤另行折叠。工具卡、过程台账与 rail 共用同一组官方语义令牌；主题只改变外观，不删除功能。

## 实现

| 层 | 资源 | 作用 |
| --- | --- | --- |
| 官方令牌 | `theme.overrideTokens('@aurafolio/theme', TOKENS)` | 默认朱砂动势的浅/暗取值，覆盖背景、文字、边框、主操作、侧栏、代码块、状态色与 AuraFolio 材质/形状令牌。 |
| 官方语义色 | 各研究的 `#auraf-aesthetic` | 在官方浅色与 `body[data-ds-dark-theme]` 下各提供一套完整色板。只写官方向外暴露的 CSS 变量。 |
| 主题服务 | `ctx.provide('aurafolioTheme', …)` | `studies`、`getStudy()`、`setStudy(id)`、`subscribe(listener)`；设置页用同一服务立即切换。 |
| 独立持久化 | `localStorage['auraf.aesthetic.study']` | 仅 `redfield` / `stone`；与官方浅/深色相互独立，其他标签页经浏览器 `storage` 事件同步。 |
| AuraFolio 字体范围 | `#aurafolio-fonts`、`#auraf-type-roles` | 只作用于 AuraFolio 的阅读与标题样式。0.3.1 不再调用官方 `ctx.theme.setFontFamily`，不写官方字体偏好键。 |
| 卸载 | `ctx.effect` | 撤回自有 `<style>` 与监听器；只有 `data-owner="aurafolio-theme"` 的节点由它替换或移除。 |

旧字体偏好写入、独立审查面板、通用功能开关、正文逐块浮现均已移除。产品自带的评审/授权界面、Cardea 官方折叠和工具调用记录没有被删除或替换。

## 选择与恢复

官方账号菜单 → 设置 → AuraFolio：在「外观」下点击两张主题卡即生效；也可在 AuraFolio 设置中切换轻动效、纸叠厚度、打开记忆页边注并查看诊断。`redfield` 是默认值。删除本机 `auraf.aesthetic.study` 键或换一个全新浏览器 profile 会回到默认；非法的存储值会被拒绝并保留当前有效值。

## 验证范围

真实隔离 DSH 0.3.0-rc.4 Web 中已通过主题状态、即时切换、官方浅/深色组合、刷新持久化、跨标签同步、无官方字体偏好写入、无重复自有 style、reduced-motion 与主界面可读性检查。截图、状态与校验值见本地验收证据；它们不是公开发布包，也不证明已经安装或发布。0.3.1 的实际验证状态以当轮最终证据和发布说明为准。
