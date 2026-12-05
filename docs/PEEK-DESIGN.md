# 子智能体 peek：设计定稿（2026-12-05）

> 结论先说：**不要盲目接管 `subagent-catalog`**。上游 0.2.2 已经把 peek 的基础设施做完了，
> 缺的只是"默认动作"。这一页记清楚它给了什么、接管会掉什么、我们按哪个方案落。

## 一、上游已经给了什么（读 `@deepseek-ai/dsh-client-ui-subagent/lib/client.js` 得到）

1. **catalog 下拉本身**：`SubagentCatalogAction` → `RootCatalogAction` → `CatalogDropdown`，
   列表 + 嵌套分支（`toggleBranch`）+ 运行中 1 秒 tick + 加载/错误态 + 共享任务（`agentTeam`）
   + 页脚子槽 `conversation.session.header.actions.subagent.footer`。
2. **侧栏打开（真正的 peek）**：

   ```js
   const CATALOG = {
     openChild(address)      { ctx.uiWorkspace.openSession(address) },                 // 整页
     openChildAside(address) { ctx.sidebarRight.openResource(                          // 侧栏
       subagentChatAddress(address), { kind: 'subagentchat', preferNewPane: true }) },
   }
   ```

   `subagentChatAddress` 的格式（可直接自造，不必 import）：

   ```
   dsh-resource://subagentchat/session/<encodeURIComponent(childSessionId)>?parent=<parentSessionId>&mode=<mode>
   ```

   接收端已注册：`sidebarRightTabs.register({ id: '@deepseek-ai/dsh-client-ui-subagent',
   kind: 'subagentchat', patterns: ['dsh-resource://subagentchat/session/**'], canOpen, title })`，
   并把 `sidebar.chat.conversation` 作为一个 session 作用域的对话塞进侧栏。
3. 也就是说：**"点开子智能体不换整页"这件事上游能做**，只是 catalog 行默认走 `openChild`。

## 二、为什么不能简单接管

同 id（`subagent-catalog`, order 10）注册确实能占住那个座位，但要复制的东西比看上去多：

| 上游行为 | 我们接管后要自己实现 | 丢了会怎样 |
|---|---|---|
| 嵌套 catalog 展开（子智能体还有子智能体） | 递归 + 展开态 | 深的子智能体看不见 |
| `agentTeam` 任务列表与失败标记 | 任务投影渲染 | 团队任务直接消失 |
| `footer` 子槽（`conversation.session.header.actions.subagent.footer`） | 用 `children` 声明 + `renderSlot` | 其他插件挂在页脚的内容消失 |
| 加载中 / 迁移中 / 错误的行状态 | 三态渲染 | 失败静默 |
| 运行中 1s tick、每行耗时 | 自建计时 | 体感退化 |

结论：接管 = 重写一个我们刚说"不要在聊天渲染上竞争"的组件，而且会掉三块现有能力。

## 三、落地方案（按代价排序）

**方案 B（先做）：在"我们的"表面上给 aside 入口**

- 项目栈卡片 / 会话行：当会话有运行中的子智能体时，显示 `◈ N` 小标记；
- 点它 → `ctx.sidebarRight.openResource(自定义 subagentchat 地址, { kind:'subagentchat' })`，
  整页打开作为右键/长按的第二动作；
- 不改上游 catalog，零回归；手机上同样可用（手机首屏已经是项目栈）。

**方案 A（后做，等 B 验证过）：忠实接管**

- 用 `children` 声明同名 footer 子槽并用 `renderSlot` 透传；
- 递归渲染嵌套 catalog、渲染 `agentTeam` 任务与失败；
- 行默认 aside，行尾 `⤢` 整页；
- 验收清单见 §四。

**不做**：给 catalog 打 DOM 补丁（capture 点击劫持）——一次性、升级即碎。

## 四、验收（两种子智能体都要有）

| # | 场景 | 期望 |
|---|---|---|
| 1 | 父会话有一个 one-shot 子智能体在跑 | `◈1` 可见，点开在侧栏看到它的对话，主会话不动 |
| 2 | 同一个 one-shot 结束后 | 不显示 `◈`（或显示但不绿），列表里没有残留 |
| 3 | continuable 子智能体在等回答 | 行上有"待决策"，点开侧栏可直接回答 |
| 4 | 子智能体的子智能体（嵌套） | 列表能展开到第二层 |
| 5 | 老版本 dsh（无 `sidebarRight` 服务） | 自动退回整页打开，不报错 |
| 6 | 手机（S25，LAN 远程） | 同 1，侧栏以抽屉形式覆盖，不换页 |

## 4.1 已落地（2026-12-05 14:00，build 298）

- `packages/rail/client.js`：自造 subagentchat 地址 + `ctx.inject(['sidebarRight'])` 可选注入 +
  `openSubagentAside(child, parentId)`；项目栈卡片在有**运行中**子智能体时显示 `◈N`，
  点击在右侧栏打开；没有 sidebarRight 的组合退回整页打开。
- 运行时回执（桌面探针）：`__aurafOpenSubagentAside(parentId, 0)` → `true`，
  右侧栏出现 `审查 cardea` 标签，主会话不动（`evidence/subagent-aside.png`）。
- 关键前提（实测踩到）：`openResource` 作用于**屏幕上那个 Session**的 store；
  先切到项目栈面板再调用会失败（没有"on-screen session"）。所以入口必须在会话视图里，
  或者先把会话切回来。

## 五、还缺什么（写在这里免得忘）

- 侧栏在窄屏（<720）上的行为要真机确认：它是覆盖层还是挤压列；
- `openResource` 的 `preferNewPane` 在只有一栏时是否被忽略；
- 子智能体的"最后一条结果"目前拿不到（没有公开的 transcript 摘要），所以 peek 里
  只能给状态 + 进入；要显示结论得等上游或自己读 session 事件。
