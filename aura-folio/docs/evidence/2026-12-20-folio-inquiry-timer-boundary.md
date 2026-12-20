# Folio 高层 inquiry 的计时预算边界：一个残留缺陷的实际复现与修正

2026-12-20。第 15 轮针对第 14 轮定向复审指出的残留问题：底层客户端与 `runMission` 已共用 Node 计时器的安全上界，但高层 inquiry 入口及 CLI 仍只要求“正安全整数”。在隔离账本副本上，一条最终被拒绝的 `inquiry run --timeout-ms 2147483648` 已经留下新 mission、新周期和一个尚未运行的 framework 计划任务。本轮把同一范围校验前移到所有接受 `timeoutMs` 的运行与 inquiry 入口；没有重调官方模型，也没有提升业务结论。

## 1. 实际复现：命令退出 1，却已写下三条记录

实验者只在内部工作区复制了第 14 轮已停到人决定之前的冷启动隔离 home，原 home、原账本和原官方输出保持不变。副本最初有 1 个 mission、15 条外层事件、4 个 run、130 条回执。对该副本执行真实的最终 CLI：

```text
node aura-folio/folio/bin/folio.mjs inquiry run --home <隔离副本> \
  --goal <仅用于拒绝探测的固定文字> --max-inquiries 1 \
  --timeout-ms 2147483648 --json
```

命令退出 1，stdout 为空，stderr 实际为 310 字节：先出现 `[总体定性] 总体定性` 进度，随后是第 14 轮加入的底层拒绝 `Folio 错误 [INVALID_ARGUMENT]：timeoutMs must be an integer from 1 to 2147483647`，并伴随 Node 的 `TimeoutOverflowWarning`，明确说计时被设为 1 毫秒。也就是说，传入的预算在 JS 中是正安全整数，却超出有符号 32 位计时范围；上层放行并先计划了任务，最后才在更深处失败。

只读查询副本的账本显示：1 个 mission 增至 2 个，15 条外层事件增至 18 条，run 仍为 4，回执仍为 130。新增 mission 的三条事件为 `mission/opened`、`inquiry/cycle-opened` 和给 framework 的 `inquiry/task-planned`。没有新 run，也没有新官方回执；但失败的命令留下了需要操作的未完成周期。这不是模型错误、假传输返回或账本迁移，而是最终 CLI 在一个无效参数上的真实部分写入。

根因是同一约束没有贯穿调用层：第 14 轮的 `OfficialDshClient.start` 与 `runMission` 已经拒绝越界值，CLI 主入口和三个高层 inquiry 运行入口却仍接受正安全整数。高层 inquiry 在预约前先 `planInquiryTask`，之后调用 `AbortSignal.timeout(timeoutMs)` 才产生溢出警告，再把值交给 `runMission` 拒绝。只修最底层，保证不了无效请求零副作用。

## 2. 修正：一个共享范围，四个 CLI 入口，三个高层 API 入口

- 新增无状态的 `src/timer-budget.js`，只定义有符号 32 位毫秒上界 `2147483647`、闭区间 `1..2147483647` 的整数检查，以及命令行十进制文本解析。没有新命令、选项、默认值、账本字段、事件或状态机分支。
- `src/sdk-client.js` 与 `src/runner.js` 删除各自重复的常量和手写判断，改用同一共享检查；已有调用范围、错误文案和计时语义不变。`runMission` 仍在加载配置或创建 run 之前检查，`start` 仍在创建子进程之前检查。
- `src/cli.js` 的 `run` 改为在安装计时器之前用共享解析器读取 `--timeout-ms`。`src/meta-cli.js` 的 `inquiry run`、`inquiry retry`、`inquiry recover` 同样在调用运行器之前解析预算；不接受越界十进制数、零、负数、小数、科学计数法、空白填充或非数字。范围内普通十进制整数的写法、原有合法预算和默认 300000 毫秒保持不变；过去 inquiry CLI 对 `1e3` 一类写法的宽松转换被收紧为文档所说的整数拼写。
- `src/meta-runner.js` 的三个公开运行函数在读取配置、打开账本、准备来源或追加事件之前，统一检查同一范围并报 `INVALID_ARGUMENT`：`timeoutMs must be an integer from 1 to 2147483647`。内部 `executeTask` 在预约任务或构造计时信号之前也调用同一检查，避免以后新增调用路径重新绕过边界。CLI 参数错误仍是普通 `Folio 错误：--timeout-ms must be an integer from 1 to 2147483647`，不冒充带账本错误码的异常。

这没有改变合法预算如何传播给官方会话、如何取消或如何终态，也没有新增自动恢复。它只让无效范围在副作用之前被同一个契约拒绝。

## 3. 核对：真实本地 CLI 的前后差异与自动回归

**真实本地 CLI 探测，不是模型调用。** 修复后，实验者从仍未变的第 14 轮原 home 再复制一份新副本，分别实际调用 `run`、`inquiry run`、`inquiry retry`、`inquiry recover`，均带 `--timeout-ms 2147483648`。四条命令全部退出 1、stdout 0 字节、stderr 都只有 69 字节的纯参数错误，无 `TimeoutOverflowWarning`、无角色进度、无带码内部错误；探针结束后副本仍为 1 个 mission、15 条事件、4 个 run、130 条回执。retry／recover 探针用不存在的目标 id，证明的是参数在任何账本查找之前被拒绝，不是重试或接管成功；修复后的高层 API 越界检查也先于目标是否存在。没有用长到最大值的真实预算等待，也没有新官方会话、模型输出、快照或决定。

**自动回归新增两项，最终元测试 44/44、runner 12/12、八文件全包 92/92，其余计数均为零。** 一项验证共享解析器的边界和类型：1、300000、2147483647 以及对应合法十进制文本被接受；0、负数、小数、NaN、Infinity、2147483648、正安全整数最大值被拒，空串、科学计数法、带空白和超范围文本也被拒。它还在本地假传输夹具上分别调用 `runInquiryCycle`、`retryInquiryCycle`、`recoverInquiryCycle`，对 2147483648 和 `Number.MAX_SAFE_INTEGER` 断言同一 `INVALID_ARGUMENT` 文案，并确认没有 prompt、子进程、mission、周期或计划任务。另一项真正启动四个本地 CLI 子进程，各加 `--json`，断言退出 1、空 stdout、仅参数错误且无溢出警告，最终账本仍无 mission。夹具替代官方传输；这些测试不声称模型理解、计时精度或真实运行成效。

| 最终核对 | 通过／总数 | 失败 | 取消 | 跳过 | 待处理 | 套件报告时长 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `test/meta.test.mjs` 聚焦 | 44／44 | 0 | 0 | 0 | 0 | 27972.9464 ms |
| `test/runner.test.mjs` 聚焦 | 12／12 | 0 | 0 | 0 | 0 | 1271.2804 ms |
| 八文件全包 | 92／92 | 0 | 0 | 0 | 0 | 27034.9759 ms |

两项新测试之外的既有回归没有修改。聚焦日志和全包日志里没有 `TimeoutOverflowWarning`、`ERR_OUT_OF_RANGE` 或失败项。自动回归自报通过只说明这些输入和状态转换按断言被拒绝，不是技术正确性或总体目标完成。

## 4. 可以说、不能说及仍缺什么

- **可以说**：第 14 轮修复留下了一个真实的越界参数副作用，已在实际最终 CLI 的隔离账本副本上复现，并以最小的一致性修正关闭了客户端、`runMission`、主 `run`、inquiry `run`／`retry`／`recover` 及其内部预约点的同一范围缺口。修复后的四个真实本地 CLI 入口在触碰账本前拒绝，且没有溢出警告。
- **不能说**：这是一轮新的官方模型复测、独立业务验收或团队成果。没有新的授权数据、复算结果、说法被模型反驳、启动延迟样本或人工决定；第 14 轮两条真实官方运行及其产物没有重跑或变化。参数域正确不等于计时精确，也不证明超时容错或长任务成功率高。
- **本轮范围外**：`OfficialDshClient.close({ graceMs })` 另有一个可调用方指定、此前就未校验的清理宽限期，直接传极端值也可触发同类 Node 溢出；`runMission` 仅无参调用它，它不在 CLI／inquiry 的 `timeoutMs` 传播链上，不创建账本记录、run 或模型调用。本轮没有改它，它的校验和清理语义应另行处理，不能读成所有 Node 计时参数均已统一。
- **仍没有**：真实慢启动超过 30 秒后成功的测量、通用原始数据到可复算数值的能力、角色实际使用输入的证明、语义依赖失效传播、证据分级、自动取得授权业务数据、自动重试／续轮或界面接线。下一项应继续处理这些真实缺口，而不是把本轮参数加固当作系统完成。

代码入口是包内 `src/timer-budget.js` 及上述调用方；可复跑的命令是包目录的 `node --test test/meta.test.mjs`、`node --test test/runner.test.mjs` 和八个测试文件的显式全包命令。证明边界只限本机隔离夹具与副本，不包含原始会话、凭据或内部路径。
