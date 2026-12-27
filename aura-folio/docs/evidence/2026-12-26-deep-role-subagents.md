# 四类角色化子智能体验证（DSH 0.3.0-rc.4）

范围：隔离 worktree `aura-folio` 的源码配置。验证期间没有安装到当前 Folio 或修改用户 profile。实际安装的 DSH 是 `0.3.0-rc.4`。

## 配置合成

用真实 Web profile 的配置层与四份修改后的 bundle patch 做只读 `--dump-config`（没有启动 Web host）：

```powershell
$dir = 'E:\workspaces\folio-role-subagents\aura-folio\packages\bundle\presets'
dsh --profile web `
  --patch "$dir\standard.patch.yml" `
  --patch "$dir\ptc.patch.yml" `
  --patch "$dir\cordis.patch.yml" `
  --patch "$dir\deep-roles.patch.yml" `
  --dump-config
```

退出码 0，stderr 0 字节，2049 行。结果中四个角色 id
`preset-deep-research`、`preset-deep-planning`、`preset-deep-execution`、
`preset-deep-independent-review` 各出现一次；`allowedAgentPresets:` 出现三次，对应 standard、ptc、cordis 的 spawn 子智能体配置。`agentPreset: deep-execution` 出现 0 次：没有强制省略默认，保留 DSH 原生继承。

## 隔离宿主的实际加载

另建了仅用于验证的临时 DSH_HOME，并用 `--from-default-profile headless` 创建 `probe` profile。测试 host plugin 在 loader 完成后枚举 `agentPresets.list()`、四个 role 的 `acquireScope(id)` 和其 `tools.getAll(lease.key)`，最后释放 scope。headless runner 被临时 patch 禁用，只由测试 plugin 退出。

四个 preset 均成功加载，没有 broken；`tools.getAll` 返回的真实工具名如下（名称按字母排序）：

| preset | 隔离宿主实际可取得的工具 |
|---|---|
| `deep-research` | `glob`, `grep`, `list_agents`, `read`, `read_image`, `send_message`, `skill` |
| `deep-planning` | `glob`, `grep`, `list_agents`, `read`, `read_image`, `send_message`, `skill` |
| `deep-execution` | `apply_patch`, `edit`, `glob`, `grep`, `job_kill`, `job_list`, `job_output`, `list_agents`, `pwsh`, `read`, `read_image`, `send_message`, `skill`, `write` |
| `deep-independent-review` | `glob`, `grep`, `list_agents`, `read`, `read_image`, `send_message`, `skill` |

这份实测证明宿主继承的工具也被角色 scope 的 `dsh-tool-registry-native` 白名单过滤（隔离宿主原本能看到更多工具），且执行角色在当前 Windows 只得到 `pwsh`。`send_message` / `list_agents` 来自官方 `dsh-tool-subagent-control`，对应 DSH 给每个 in-process 子智能体固定注入的通信指引；`interrupt_agent` 因 `interrupt: false` 未注册，`wait_agent` 被角色 allow 过滤。它**没有**列出 `web_search` / `web_fetch`：该临时宿主没有就绪的模型路由/Web 凭据。`dsh-tool-web/src/readiness.ts` 的注册逻辑按 Agent 的模型 provider 异步检查，只有 `searchReady` / `fetchReady` 成功才把对应工具加入该 Agent 的可见集。四个角色的配置和 allow 清单都包含这两项，但本次没有把新角色装入带凭据的运行中 host 实测；当前未修改的 live root 能看到 `web_search`、`web_fetch`，不能替代角色级证认。

## 父工具 schema

为验证 rc.4 的 `dsh-tool-subagent` 对该配置的模型接口，把本次修改后的 `standard.patch.yml` 临时转成 headless 能加载的 insert fixture，仅为绕开 headless 缺少 Inspector 服务而禁用无关的 `tool-cordis`（未改产品文件）。探针实际加载了 standard 和四个角色且均无 broken，`subagent` 参数新增：

```text
agent_preset.enum = deep-research, deep-planning, deep-execution, deep-independent-review
agent_preset.description = Agent preset for this child. Omit to inherit the parent agent's current preset.
```

`subagent_fork` 没有角色参数（fork provider 不支持独立 preset）。三份产品 preset 的配置结构由回归测试逐项核对；隔离 headless 不能直接加载完整官方 standard（缺 Inspector），故上面用禁用无关工具的临时探针检查 schema，未把它当成完整产品 preset 的加载测试。

## 自动回归

在 `E:\workspaces\folio-role-subagents\aura-folio` 下：

```powershell
$env:DSH_INSTALL_DIR = 'E:\software\npmlocal\node_global\node_modules\@deepseek-ai\dsh'
node scripts/test-handoff-presets.cjs
node scripts/test-deep-roles.cjs
```

两条命令退出码均为 0。前者逐行对照安装版官方 rc.4 的 standard/ptc/cordis：除 instruction candidates 和 spawn 子智能体 allowedAgentPresets 外一致，并检查 bundle patch 的五项顺序与打包清单。后者检查四个新角色声明、默认 patch 位置、职责说明、角色 persona、精确 native allow、只读文件开关/无 shell、执行角色写改/双平台条件 shell/jobs、官方通信工具与 `interrupt: false`、没有递归委派/界面工具。

## 独立复核与修正

另一个干净上下文、非 fork 的只读子代理先指出并隔离复现了两项问题，修正后再次复核确认消除：第一，曾给三个父 preset 设 `agentPreset: deep-execution`，会让所有未选 preset 的旧式 subagent 从继承父 preset 变成受限角色（隔离 standard 31 项可见工具对 execution 12 项）；已移除该默认，只保留四个可选 id。第二，四角色曾过滤掉 `send_message`/`list_agents`，但 rc.4 给每个 in-process child 无条件注入可互相发消息的上下文；已挂官方控制插件并只允许这两项，测试固定该配置。复核者在修正后的完整隔离 Web runtime 中实测 standard、cordis 等的 enum 和继承文案正确，9 个 preset 均无 broken，并复跑两条测试通过；最终未报告高/中严重度阻断。其未用真实 LLM/凭据端到端跑子 Agent turn，未在带模型路由时实证 web 工具从 allow 变为可见，也未在非 Windows 实跑 bash；这些仍列在下面的边界中。

## 已知边界

- 三个只读角色没有 shell，能静态审查但不能自行运行测试或复现运行时缺陷。rc.4 的权限为会话级，没有 preset 级只读 shell；本实现没有用提示词冒充“已强制只读地执行”。
- `web_search`、`web_fetch` 和 `read_image` 还受宿主服务/路由就绪条件控制，出现在 allow 清单不等于无条件下一定出现在 tools 表。
- spawn 可以显式选择角色，省略时沿用 DSH 原生父 preset 继承（不强制默认深度执行，以免收窄旧调用）；fork 没有角色选择，仍继承父 preset。角色没有独立指定模型或 reasoning effort，调用者在 spawn 时仍可选择模型路由。
- 自动回归检查静态声明与配置，不替代未来 DSH 版本对 root filtering 和真实载入的运行时检查；运行时探针是本次针对 rc.4 的一次性验证。`send_message` 还会唤醒/影响同一子智能体树中的其他 agent；“只读”描述的是没有文件写和 shell 工具，不是零对外副作用。
- 未安装、未热加载，因此运行中 Folio 的对话入口尚未得到这四个角色；本次改动是可审查的源码配置。

> 2026-12-27 更新：以上工具表和“只读/无 shell”描述属于当时的 rc.4 验证快照。后续修订为四个角色增加了随包角色技能与固定报告契约，`deep-research`、`deep-planning` 也增加了用于只读查询、临时副本检查的受控 shell/jobs（仍无文件写工具），`deep-execution` 增加了交付契约和独立复查交接。当前行为与实跑证据见 [三角色验证记录](2026-12-27-deep-roles-v2.md)。
