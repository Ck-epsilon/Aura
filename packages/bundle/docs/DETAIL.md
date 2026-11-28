# AuraFolio

AuraFolio 的唯一安装单元。装它等于装齐四件套（外加一个桥接行）：

| 包 | 作用 |
|---|---|
| `@aurafolio/theme` | 覆盖 14 个 alias 令牌，纸感配色 |
| `@aurafolio/core` | 提供 `aurafolio` 客户端服务（版本、相对时间、路径缩短） |
| `@aurafolio/rail` | 项目栈左栏（M3 前为占位回执） |
| `@aurafolio/tools` | 工具卡（当前 `read`） |

## 安装（一条命令，子包必须显式添加）

```powershell
$r = '<仓库>\packages'
dsh plugin --profile aurafolio add "$r\core" "$r\rail" "$r\tools" "$r\theme" "$r\bundle"
```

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

- 改动 profile 组合（增删包）需要重启 Host；改链接包源码则免刷新即时生效。
- 同一 DSH_HOME 下不要同时运行两个 Host（存储争用，第二个进程侧栏为空）。
