# AuraFolio 文件整理

可选功能插件：把一个**已注册工作区**根目录里的普通文件，按类型移入 `<root>/文档/`、`<root>/图片/` 等子目录。

## 安全边界（launcher/bridge.js 强制执行）

- **只移动，不删除**；目标已存在时自动加 ` (1)`、` (2)`……，绝不覆盖。
- 只作用于 dsh 工作区注册表（`<DSH_HOME>/storages/workspace.json`）里的根；根外路径拒绝。拿不到 roots 时 fail-closed。
- 只处理根目录**第一层**的普通文件，不递归。
- 扫描/整理都跳过：`.git`、`.aurafolio`、`node_modules`、点开头的隐藏项、符号链接、普通目录。
- 单次上限 200 个文件 / 200 条 move。
- 每次成功整理写 `<root>/.aurafolio/organize/<ts>.json`，内容为 `[{from,to}]`（绝对路径，`to` 是实际落点，含重名后缀）。
- 撤销按 manifest 逆序移回；遇到原位置已有同名文件、待移回文件消失、符号链接等情况停在冲突项并报告。未撤销的条目会另写一条 remainder manifest，处理冲突后可继续撤销。

## 桥操作

| op | 请求 | 成功返回 |
|---|---|---|
| `organize-scan` | `{ root }` | `{ groups:[{key,label,files:[{name,size,ext}]}], skipped:[{name,reason}], capped, skippedCapped }` |
| `organize-apply` | `{ root, moves:[{from,to}] }` | `{ moved:[{from,to}], manifest }` |
| `organize-undo` | `{ root, manifest }` | `{ ok:true, restored:[{from,to}], remaining:0 }` 或 `{ ok:false, conflicts:[{from,to,reason}], restored, remaining, remainingManifest }` |

`manifest` 传 manifest 文件路径（正常路径），也接受直接传条目数组（测试/内存调用）。

## 生效方式（重要）

- **设置页开关**：由 `packages/rail` 的功能注册表声明（默认关闭），页面 reload 后即可看到「文件整理」。
- **面板与新桥操作**：需要**下一次启动 AuraFolio**。当前运行中的 Electron 主进程仍是旧 `main.js`/`bridge.js`；新插件行也要 Host 启动时才会装进 profile。在此之前打开面板会得到可读的“桌面文件桥不可用/需要重启”错误态，而不是假装成功。

## 接线

- `packages/bundle/cordis.patch.yml` 插入 `aurafolio-organizer`；
- `packages/bundle/package.json` 链接 `@aurafolio/organizer`；
- `launcher/main.js` 的 `PACKAGE_NAMES` 与 `scripts/package.ps1` 的包列表都包含 `organizer`；
- 面板通过 `window.__aurafBridge.enqueue` 走 rail 已经建立的同一条文件桥队列。

## 测试

```powershell
node scripts/test-organize.cjs
node scripts/test-bridge.cjs
```

测试在临时目录上覆盖：分类、跳过规则、根外拒绝、重名后缀、apply→undo 往返、manifest 结构、撤销冲突、200 上限。

## 已知限制

- 分类按扩展名，不看文件内容；未知扩展名进入「其他」。
- 不递归整理子目录里的文件。
- 同一工作区的撤销记录保存在浏览器 `localStorage`（最近 20 条）；清除站点数据会丢失入口，但 manifest 文件仍在磁盘上。
