# AuraFolio 主题

把 14 个官方 alias 令牌覆盖为一套纸感配色（浅色纸白 / 深色暗纸），并在输入框停靠区（`conversation.composer.dock`）渲染一枚状态徽标。

## 它做什么

- 令牌层：`theme.overrideTokens('@aurafolio/theme', tokens)`，每层都可独立移除、不修改底层主题；同名 source 再次调用会整体替换并重新置顶。
- 可见回执：`conversation.composer.dock` 里的一枚徽标，用来证明客户端 bundle 加载链路成立（S0.2 验收）。

## 验证状态

- 结构：待（`cordis_inspect_query` 槽位 occupants + 令牌快照）
- 视觉：待（浅/暗两张截图）

## 已知限制

- 徽标文案暂为硬编码英文，S1 接入 `ctx.locale`。
- 只覆盖 alias 层，不新增主题 id；不改变字体角色尺寸。
