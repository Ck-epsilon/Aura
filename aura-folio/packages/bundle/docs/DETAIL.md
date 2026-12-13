# AuraFolio

AuraFolio 的唯一安装单元。装它等于装齐九个包（`cordis.patch.yml` 插九行，两者必须一致）：

| 包 | 作用 |
|---|---|
| `@aurafolio/theme` | 两套主题令牌（浅 Apple / 深 xAI）、形状令牌与字体偏好 |
| `@aurafolio/core` | 提供 `aurafolio` 客户端服务（版本、相对时间、偏好存储） |
| `@aurafolio/cardea` | Chat 轮次折叠（`turn-process` 渲染位） |
| `@aurafolio/rail` | 项目栈左栏 + 会话头状态胶囊 + 收件箱 |
| `@aurafolio/tools` | 六张工具卡（read / bash / pwsh / edit / write / apply_patch） |
| `@aurafolio/settings` | 设置页「AuraFolio」分区 |
| `@aurafolio/loop` | 会话内循环：`/loop` 命令，回合同隙投递，任务表与运行记录 |
| `@aurafolio/memory` | 工作区记忆：append-only 原文块（brotli + sha256 去重）+ 分片 FTS5 索引（可重建）；`memory_search` / `memory_fetch` / `memory_status`；存储位置可用 `AURAFOLIO_MEMORY_ROOT` 或 `<DSH_HOME>/aurafolio/memory.json` 指定，默认跟随工作区 |
| `@aurafolio/review` | 独立审查：`/review` 启动只读子代理，复跑验收并把结论交给 `review_verdict`（pass 必须有 checkedArtifacts，fail 必须有 gaps，blocked 必须列 ≥2 条路线）；`/review on\|off` 开关，结论落 `<DSH_HOME>/aurafolio/reviews.jsonl` |

## 安装（一条命令，子包必须显式添加）

```powershell
$r = '<仓库>\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\cardea" "$r\rail" "$r\tools" "$r\theme" "$r\settings" "$r\loop" "$r\memory" "$r\review" "$r\bundle"
```

> 仓库里另有 `packages/context`，它是已下线的记忆工具包：**不在**本 patch 里、也不随
> `dist/` 发布。不要把它加进 profile——它会注册一个没有任何入口的 agent 工具。

为什么必须显式加子包：bundle 对子包使用 `link:` 依赖，pnpm 不会把它们落到 profile 根，
只装 bundle 会在加载期报 `ERR_MODULE_NOT_FOUND`。子包**不声明** `dsh.bundle`，因此它们只作
普通依赖安装（CLI 会提示 "installed as a plain dependency"），**只有本 bundle 成为 profile 层**
——所以不会出现同一个 row id 被插入两次的问题。

## 卸载（回滚）

```powershell
dsh plugin --profile aurafolio remove '@aurafolio/bundle'
```

行由本 bundle 的 `cordis.patch.yml` 汇总；卸载后 profile 恢复官方 UI。

## 已知限制

- **改链接包源码不会自动热替换**：`dsh-hmr` 在 `dsh --profile ...` 这种启动方式下 `root: []`
  （实测改包文件不触发重载），所以流程是 `scripts/package.ps1` 重打 → 在「插件」页把 AuraFolio
  关掉再打开（Plugin Manager 会重组 profile）→ 或重启 Host。
- **profile 组合变更不必整机重启**：Plugin Manager 的开关实测能重组本 bundle；
  但新装的包仍要重启 Host 才会被加载。
- **launcher 侧改动必须重启应用**（Electron 主进程代码只在启动时读一次）。
- 同一 DSH_HOME 下不要同时运行两个 Host（存储争用，第二个进程侧栏为空）。
