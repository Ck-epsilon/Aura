# @aurafolio/context

给 agent 读写项目副档的 Host 插件。

## 工具

`aurafolio_project`，三个动作：

| action | 作用 |
|---|---|
| `read_dossier` | 读 `<workspace>/.aurafolio/dossier.md`（不存在返回空串） |
| `write_dossier` | 用 `text` 覆盖 dossier.md（自动建目录） |
| `read_state` | 读 `state.json` |

工作区取自会话 `header.cwd`，不是进程 cwd。

## 为什么需要它

桌面 UI 通过启动器文件桥读写同一批文件；这个插件让 **agent** 也能读写，二者共用“文件即事实来源”的约定，不存在第二份缓存。

## 启用方式

在 `packages/bundle/cordis.patch.yml` 的 insert 列表里加一行：

```yaml
    - id: aurafolio-context
      name: '@aurafolio/context'
```

然后重启应用（Host 插件在进程启动时装载）。未启用时不影响任何现有功能。

当前状态：该行已在 bundle patch 里，profile 也已链接 `@aurafolio/context`；只差一次重启。

## 边界

- 不写 `ledger.jsonl`（回执的写入通道尚未设计）；
- 不注入 prompt；记忆协议由工作区根 `AGENTS.md` 承担（见 `docs/MEMORY-LAYOUT.md`）；
- 注册失败只记录日志，不抛给 Host。
- 零外部 import：只用 `node:` 内置。`link:` 安装的 profile 包没有自己的 `node_modules`，`@deepseek-ai/*` 裸 import 在打包副本里解析不到。
- 工具定义走 `ctx.tools.register` 的裸形状，`output: { schema, render }` 必填（`defineTool` 在当前 dsh 版本同样要求它）。
