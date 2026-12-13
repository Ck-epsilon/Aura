# AuraFolio 设置页

设置 → 「AuraFolio」一页，包含：

| 区块 | 内容 | 存储 |
|---|---|---|
| 外观 | 主题：跟随系统 / 浅色 / 深色 | 经 `ctx.theme.setTheme(id)` 写入 Host 设置作用域 |
| 项目栈 | 卡片层数（2/3/4）、动效开关 | 浏览器本地 `localStorage['aurafolio.prefs']`（core 服务） |
| 诊断 | AuraFolio 版本、当前主题 id、端口 | 只读 |

## 设计约束（已定）

- **显示偏好只存浏览器本地**：它改变的是“看起来怎样”，不是 Host 行为，因此不引入任何协议面。
- **主题偏好走 theme 服务**：主题是 Host 设置作用域里的用户偏好，由官方服务写入，重启后保留。
- 通过 `ctx.aurafolio.prefs`（core 提供）跨包共享：rail 读层数、settings 写层数，无需跨包 import。
