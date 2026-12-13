# AuraFolio 工具卡

把 `tool.call.toolview` 的 keyed 视图换成 AuraFolio 纸卡。占用某个 key 即替换该工具的卡片；
未注册的 key 仍走官方通用行。

## 当前覆盖

| key | 卡片 | 状态 |
|---|---|---|
| `read` | 读取卡：路径 + 行数/耗时 + 可展开正文 | ✅ M2 |

## 两条必须遵守的槽位规则（实测）

1. **占用座位要降优先级**：官方 `read` 由 WC 在 `priority: 0` 注册；同优先级注册会抛
   `keyed slot ... already has an entry`。用 `priority: -1`（最低者渲染）才能覆盖。
2. **注册失败不得外溢**：`ctx.slots.register` 在 apply 期抛错会让整个 Client 启动失败
   （整页空白）。本包已包 try/catch，失败只退化到官方面板并打 console.error。

## 卡面规范

- 容器：`10px` 圆角、`--dsw-alias-bg-layer-1` 底、`--dsw-alias-border-l1` 边、`13px` 正文。
- 头部：状态点（运行=brand / 完成=success / 失败=error）+ 工具名 + 路径（相对 cwd，可点击
  `openFile`）+ 右对齐元信息（行数/耗时）+ 展开箭头。
- 正文：`pre`、等宽、`12px/18px`、最大高度 360px 内部滚动、`pre-wrap`；
  **超过 400 行只渲染前 400 行**并追加「…… 还有 N 行未显示」。
- 失败：边框转 error 色，正文显示错误文本。
- 崩溃隔离：每张卡自带 ErrorBoundary，渲染异常只影响本卡。

## 已知限制

- 只处理 `type: 'text'` 的结果块；图片/附件块留给官方 `tool.call.images` 子槽。
- 折叠态只显示头部（不显示摘要行）。
- 真实会话内的集成渲染待 M5 验证（预览壳已按声明 props 渲染四种状态）。
