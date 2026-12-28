# 2026-12-27 三角色深度子智能体实跑验证

范围：本次修订的 `deep-research`、`deep-planning`、`deep-execution`。`deep-independent-review` 的前一轮修订记录见其技能目录中的 `review-state/EVALUATION.md`。验证环境使用当前 DSH 0.4.0-rc.1 live profile，模型为既有 DeepSeek 路由的 `high` 档；本轮按用户要求以常规档位控制时延，没有使用 `max`，也没有再展开计时基准。

## 修订内容

- 三个角色分别加载随包技能 `deep-research`、`deep-planning`、`deep-execution`，各有执行手册和固定报告模板。
- `deep-research`/`deep-planning` 保留只读文件工具，新增只读查询/临时副本检查用的平台 shell 与 jobs；不授予 `write`/`edit`/`apply_patch`。`deep-execution` 保留写改与 shell/jobs。三个角色都无递归委派工具。与审查角色一样，shell 不是 OS 级只读沙箱，规则明确禁止修改目标并要求记录边界。
- 研究契约 `aura-deep-research-v1`：结论先行、证据台账、反证/矛盾/检索边界、实际执行、未知项、范围版本。规划契约 `aura-deep-planning-v1`：目标与验收、已核实事实、实施步骤、边界/失败/回滚、验证、待决策、执行交接。执行契约 `aura-deep-execution-v1`：交付摘要与需求映射、变更、验证证据、边界/失败、残余风险、独立复查交接。
- 共用结构校验器 `packages/bundle/scripts/validate-deep-role-report.cjs`，对三个契约检查必需章节、状态和完成条件。研究/规划类预算约 5/10/15 分钟、≤15/30/45 条命令；执行类约 10/20/30 分钟、≤25/45/70 条；常规 `high`、高风险才 `max`。达到预算仍有关键缺口时用 `PARTIAL`/`BLOCKED`/`NEEDS_DECISION`，不虚报完成。

## 真实冷启动调用

三个角色用独立非 fork 子智能体实跑，均先加载对应技能：

| 角色 | 任务 | 实际结果 | 报告契约 |
|---|---|---|---|
| `deep-research` | 核对提交 `804558d` 的 `selectRelevantHistory` 是否会在合法长会话丢失相关旧轮，以及文档/工作区历史定性 | 实际复现默认预算下只选 `[1,2]`、相关旧轮 `[0]` 被丢弃；继续验证 `maxTurns=6` 也会丢弃第 7 个合格旧轮，并区分 IDF 门槛与预算原因；指出“最近 2 轮总会纳入”只对默认预算成立。只读，目标哈希不变 | `PASS` v1；`sources_checked=9`、`checks_run=6`、`unknowns=2`；[原始报告](assets/deep-roles/2026-12-27-deep-research-smoke.md) |
| `deep-planning` | 为上述预算公平性问题制定最小修复计划，不实现 | 给出 `READY`、无待决策项的完整计划：先写失败用例再改为近期/合格旧轮交替获得机会的容量感知选择算法，保留 `maxTurns`、字符/单消息限制、门槛、顺序、图片/事件协议和回滚；实际运行只读基线（历史 13/13、六文件 54/54）。目标 `git status` 仍干净 | `PASS` v1；`verification_steps=5`、`open_decisions=0`；[原始报告](assets/deep-roles/2026-12-27-deep-planning-smoke.md) |
| `deep-execution` | 在独立临时夹具 `E:\temp\deep-execution-smoke` 修复区间合并：校验输入、合并重叠/相邻、保持输入不变，使测试通过 | 改动前 `npm test` 为 2 通过/2 失败；只改 `src/merge.js` 与追加必要回归，最终 6/6 通过、`git diff --check` exit 0；父代理独立复跑 6/6 并检查 diff 仅 2 文件。未提交、未推送、未越出夹具 | `PASS` v1；`changed_files=2`、`verification_checks=5`、`real_entry_checks=1`、`open_issues=0`；[原始报告](assets/deep-roles/2026-12-27-deep-execution-smoke.md) |

以上三份报告均通过 `validate-deep-role-report.cjs`。计划未实施、研究/规划未改动目标，所以独立审查通过不等于计划本身已执行或通过验收。研究/规划类工具面从“无 shell”调整为“无写工具但有受控 shell”，强隔离仍依赖运行环境；这是已披露的能力边界，不是强制沙箱。

## 自动回归与部署

- `node scripts/test-deep-roles.cjs`：通过。四角色都选中正确 native allowlist、需要读取的官方/随包技能目录、各自无写工具/执行工具边界和四套随包技能；`deep-research`/`deep-planning` 的命令数从 9 明确更新为 14，文件写为 false；`deep-execution` 为 17 个允许项、文件写 true。
- `node scripts/test-deep-role-contracts.cjs`：通过。研究/规划/执行三套有效样本通过；错误状态、缺失标题、未解决决策、完成但无真实入口、执行声明完成但有未解决项等反例被拒。
- `node scripts/test-deep-review-contract.cjs`：通过，审查角色原有规则和预算语料回归未退化；`git diff --check` 通过。
- live bundle 已同步更新的 `presets/deep-roles.patch.yml`、三个角色技能、三角色文档和角色报告校验器；三个 preset 行均完成 `set_plugin ... enabled: true`，返回 `application: applied`。`package.json` 的发布清单包含新技能和校验器，live 的 `engines.dsh` 仍为 `>=0.4.0-rc.1 <0.4.0`。

## 边界与剩余风险

- 本轮三个实跑都用 `high`，是配置和契约的冒烟，不是多轮质量基准；不能从这个样本量化未来漏检率。
- 研究/规划没有 OS 强隔离，shell 在恶意提示下有写文件能力；它们通过无写工具、提示词、只读查询/临时副本、冻结/前后哈希控制。需要硬隔离时应由宿主/容器提供。
- 仅在实际暴露 `@aurafolio/bundle` 新版本的 live 环境验证；已安装副本与源码副本仍可能存在部署漂移，后续升级需重新冷启动冒烟和核对 skill provider。
- 计划目标中的修复尚未执行；它需要实现、运行真实入口与测试、再由 `deep-independent-review` 独立审查。研究和规划本身不会改变产品行为。
