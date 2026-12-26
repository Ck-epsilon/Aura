# 已移除的写入范围协议

工作区记忆已从 Folio 移除，包括它的账本采集、嵌入、检索／召回、记忆工具、页边注面板和 `AGENTS.md` 自动写入协议。

## 现在有哪些文件访问

- **工作区交接文档**：`@aurafolio/handoff` 读取和保存当前已注册工作区根目录的 `HANDOFF.md`、`AGENTS.md`。服务端只解析官方工作区注册表返回的目录，不接受页面传入路径；只允许这两个文件名，使用 raw-byte revision 检测冲突。`AGENTS.md` 仅在用户显式保存时写入。当前源码分支的 `HANDOFF.md` 还会在每个合格的本机普通顶层会话轮次进入 `agent/turn-stopping` 收尾时自动更新：它使用当前会话模型路由发起额外请求，只写入这个文件；已有有效自动区块时只替换该经正文和元数据 SHA-256 校验的区块文字内容（没有有效区块时在文末追加或新建），区块外文字保留。纯 CRLF 写回仍为 CRLF，混合或裸 CR 换行则按共享保存器统一为 LF，所以文字内容保留不等于混合行尾逐字节不变。用户手改正文会保留并在下次文末追加新区块，生成期间磁盘发生修改则放弃候选。排除 subagent／side、未登记当前工作目录、官方 `workingDirectory.host` 选择非本机执行的会话，以及取消或出错的轮次。它不经过旧 Electron/Tauri 文件桥，不建立账本或旁注文件。细节见 [交接文档说明](../packages/handoff/docs/DETAIL.md)。
- **旧外壳的只读桥**：`launcher/bridge.js` 仅保留 `read` / `stat`，`ALLOWED_OPS` 不含 `write`。这两项沿用旧的读取进程可访问文件和 stat 的语义，**不按注册工作区限制路径**；它们不是本次新增的读取能力。旧 Electron 的 `launcher/workspace-scope.js` 只用于 `openRefusal`，旧 Tauri 的 `workspace.rs` 由 `load_roots` / `within_root` / `check_open` 负责打开已有文件的注册根及可执行扩展名限制。当前 `folio-desktop` 的只读桥另有 `check_read` 根检查。旧桥不再授权记忆、资产或工作区规则写入。
- **其他写入者**：官方 DSH 的会话／设置写入、Folio 自己的日志与手机远程配置、更新器不属于上述工作区文档协议。交接文档接口也不替它们授权。

## 旧外壳的打开限制

`loadRoots` 读取官方 `workspace` storage-json（`unit.name = workspace`, `unit.version = 2`）的注册根；Electron 的 `withinRoot` 和旧 Tauri 的 `within_root` 做词法边界检查，打开时另拒绝可执行扩展名。旧外壳这套检查只保护 `open`，不是完整沙箱，不约束它的 `read` / `stat`，也不构成交接文档写入授权。当前 `folio-desktop` 的打开与只读桥约束另见其实现与说明。

## 旧数据

过去版本的 `.aurafolio/memory`、配置根、`memory.json`、调试日志和 DSH 会话中已生成的内容不在这次源码迁移的清理范围。Folio 不再读取、检索或召回它们，也不自动删除；需要移除历史本地副本时先备份并关闭 Folio，确认目录归属后自行处理。
