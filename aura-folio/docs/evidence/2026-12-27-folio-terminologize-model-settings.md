# 2026-12-27 术语化：独立模型与推理强度设置

## 结论

术语化插件现在有自己的模型与推理强度设置，入口是 **设置 → 术语化**，也会作为术语化插件行的配置页出现。设置保存在该插件行自己的 `config.model` / `config.reasoningEffort` 中；未配置专属模型时仍跟随共享默认模型，未覆盖推理强度时仍跟随共享默认强度。主对话、当前会话与新建会话的默认模型不受影响。

在隔离的真实 DSH 0.4.0-rc.1（全新 `DSH_HOME`、新 web profile、本地 loopback 模型）上验证了完整链路：设置页加载与保存、`configEditor` 写回 profile 并在插件行热重载后回读、后续术语化两阶段请求实际收到所选模型与 `reasoning_effort: max`。同一天测试套件共 40 项通过。

## 配置契约

`GET /auraf-terminologize/settings` 返回：

- `saved`：该插件行保存的 `{ model: { provider, model } | null, reasoningEffort: string | null }`。
- `configError`：保存的配置格式无效时的中文原因；无效配置在术语化请求和设置页都按失败处理，不会静默回退。
- `default`：共享默认 `{ provider, model, reasoningEffort }` 或 `null`。
- `effective`：当前真正会用于术语化的选择，或 `null`。
- `writable`：当前 Host 能否把配置写回插件行（需要 `ctx.fiber.entry` 与 `ctx.get('configEditor')`）。
- `groups` / `failures`：来自当前 `ctx.llm.listProviders()` / `listModels()` / `resolveModelInfo()` 的提供方、模型、可用推理强度与读取失败项。

`POST /auraf-terminologize/settings` 只接受 `{ model, reasoningEffort }`（整个请求上限 64 KiB），校验后通过 `ctx.configEditor.edit()` 写入当前插件行。成功返回 `{ saved, default, effective }`；模型不存在、推理强度不在该模型公布的列表里、配置被更高层覆盖或没有配置编辑器时返回错误，不写 profile。保存专属模型时 `reasoningEffort: null` 表示使用模型默认强度；保存“跟随共享默认”时删除 `config.model`；只覆盖推理强度时仍使用共享默认模型的 provider/model。

`effectiveSelection()` 的回退顺序：

1. `config.model` 存在 → 使用该精确 provider/model 路由。
2. 否则使用 `ctx.agentDefaultModel.currentSelection()` 的 provider/model（若存在）。
3. 若 `config.reasoningEffort` 存在 → 使用该强度；否则，跟随默认模型时沿用共享默认的推理强度，使用专属模型时传 `null`（由提供方决定模型默认）。

术语化请求在每个请求开始时读取一次当前插件行的配置，并在需要时（专属模型、显式推理强度或带图片）通过 `ctx.llm.resolveModelInfo()` 预检路由、推理强度与图片输入模态。默认无配置的纯文本路径保持原有行为，不额外查询模型目录。带图片时仍走 `ctx.attachments.admitPromptContent()`，两阶段复用同一组图片块；错误文案从“当前默认模型”改为“当前术语化模型”。

## 界面

插件在 `settings.section` 注册自己的页面（id `aurafolio-terminologize`，order 42，标签“术语化”）。页面提供“术语化模型”和“推理强度”两个下拉框：

- 模型列表按 provider 分组，第一项是“跟随共享默认 · 当前默认模型 · 提供方”；保存的模型若已不在当前目录中，会显示为 disabled 的“不可用”选项。
- 选择专属模型后，推理强度可选“模型默认”或该模型公布的强度；切换模型会清空旧模型不支持的强度。选择“跟随共享默认”时，推理强度另有“跟随共享默认”，也允许只覆盖强度。
- 页面顶部显示当前生效的模型、提供方与推理强度；保存成功后显示“已保存；后续术语化请求会使用这里的模型与推理强度。”，保存按钮回到 disabled。错误通过 `role=alert` 显示；不可写的环境隐藏保存按钮为只读状态；读取失败可重试；`configError` 时允许重新保存以清掉无效字段。

## 自动化验证

2026-12-27 在 worktree `dsh-f2ee6028-e0cc` 执行：

```text
node --check aura-folio/packages/terminologize/index.js   通过
node --check aura-folio/packages/terminologize/client.js  通过
node --check aura-folio/packages/terminologize/prompts.js 通过

node --test \
  aura-folio/packages/terminologize/test/pipeline.test.mjs \
  aura-folio/packages/terminologize/test/protocol.test.mjs \
  aura-folio/packages/terminologize/test/client.test.mjs \
  aura-folio/packages/terminologize/test/image.test.mjs \
  aura-folio/packages/terminologize/test/settings.test.mjs
# tests 40 / pass 40 / fail 0

node aura-folio/scripts/test-constructivist.cjs
# PASS constructivist: 96 real-token contrast checks; light/dark lowest checked text pair 4.58:1 / 5.11:1

git diff --check
# 无输出，exit 0
```

新增的 `test/settings.test.mjs` 覆盖：设置读取、默认回退、专属模型保存与清空、只覆盖推理强度、模型/强度校验失败、无效保存配置 fail-closed、无编辑器时只读与 503、专属图片模型的图片/推理预检，以及设置请求的 GET/POST 契约。`test/client.test.mjs` 新增模型 key/元数据 helper、GET/POST 请求格式测试，以及设置页渲染测试：当 Host 返回 6 条 `failures` 时，页面渲染失败项提示、前 5 条的具体原因和“另有 1 项未显示”。该渲染测试使用最小 React hook 运行时（fake React），不是真实浏览器。`test/pipeline.test.mjs`、`protocol.test.mjs`、`image.test.mjs` 的 fake webServer 改为按路径保存处理器，以适配插件现在注册两条路由。

## 隔离真实 DSH 验证

环境（临时，结束后清理）：`DSH_HOME=E:\temp\dsh-term-settings-20261227\home`、新 web profile、`dsh plugin add` 链接到本 worktree 的 `@aurafolio/terminologize`；DSH 0.4.0-rc.1；Host 在 `127.0.0.1:16992`；本地 OpenAI 兼容 mock 模型在 `127.0.0.1:36995`，只记录请求、不调用任何真实账号。mock provider 提供：

- `default-chat`（名称 Default Chat，支持 low/high）：共享默认模型，默认强度 `high`；
- `deepseek-flash`（名称 DeepSeek-V4.1-Flash，支持 low/high/max）。

实际观察：

1. 首次 `GET /auraf-terminologize/settings` 返回 200：`saved` 为 `{ model: null, reasoningEffort: null }`，`effective` 等于共享默认 `mock-provider/default-chat/high`，`writable: true`，`groups` 列出两个模型与各自 strength。
2. `POST` 保存 `{ model: { provider: "mock-provider", model: "deepseek-flash" }, reasoningEffort: "max" }` 返回 200。profile 的 `cordis.patch.yml` 增加该插件行的 `config: { model: { provider: mock-provider, model: deepseek-flash }, reasoningEffort: max }`。插件行热重载后再次 GET，`saved` 与 `effective` 均为该值。
3. 保存后 `POST /auraf-terminologize`（纯文本）返回 200 和 `phase(reframe) → phase(sharpen) → result`；mock 记录到两条模型请求，阶段分别为 `REFRAME`、`SHARPEN`，二者都是 `model: "deepseek-flash"`、`reasoning_effort: "max"`。原始请求体中的 `reasoning_effort` 字段即 OpenAI 兼容协议用于推理强度的字段。
4. 无头 Chrome 通过 CDP 打开隔离 Host 的真实界面：账号菜单 → 设置，左侧出现“术语化”；点开后页面标题、当前生效摘要、两个下拉框与保存按钮均正常。通过真实 UI 将模型改为 `Default Chat`、强度改为 `high` 并保存成功（profile 写回）；再通过 UI 选择 `DeepSeek-V4.1-Flash`、`Max` 并保存成功，最终 profile 为目标配置，页面显示“当前生效：DeepSeek-V4.1-Flash · Mock Provider · 推理强度 max”，保存按钮 disabled。
5. 设置页的当前状态（来自 CDP，随证据 JSON 保存）：`modelLabel: DeepSeek-V4.1-Flash`、`reasoningValue: max`、`effective: 当前生效：DeepSeek-V4.1-Flash · Mock Provider · 推理强度 max`。设置接口返回与证据见 [2026-12-27-model-settings.json](assets/terminologize/2026-12-27-model-settings.json)。
6. 已确认的失败路径：当插件行由命令行 `--patch` 覆盖时，`POST` 返回 400 `Configuration for "…" is overridden by a home patch or command-line overlay`，profile 未被改写；因此隔离验证改用可编辑的 profile patch。没有配置编辑器的 fake 环境为只读（设置页只读、POST 503），无效保存配置会 fail-closed。

## 限制

- 隔离验证使用的是本地 loopback mock 模型，只证明了模型/强度选择会传到提供方请求，以及保存、重载与界面链路成立；**没有调用真实的 `deepseek-account / deepseek-flash`**，因此没有重新评估真实模型上的改写质量、延迟或账户用量。此前冻结的盲评结论仍只适用于较早的提示词版本。
- 设置写回使用 DSH 的 `configEditor`；它只会编辑 profile patch。由 Home patch 或命令行 overlay 固定的插件行在设置页中不可保存，这是 DSH 的配置层级规则，不是本插件的回退。
- 设置页的“跟随共享默认”只读取 `ctx.agentDefaultModel.currentSelection()`；共享默认模型没有选择时，必须保存一个明确的术语化模型才能发起术语化。
- 目录读取失败提示的可见性由 `client.test.mjs` 的 hook 渲染测试验证（6 条失败显示前 5 条并提示“另有 1 项未显示”）；没有在真实浏览器中模拟提供方目录失败。

## live 部署与配置

2026-12-27 20:11 起把本 worktree 的术语化实现部署到当前 Folio 使用的 live 安装，并把当前环境配置成目标值。部署前已先备份并验证还原：

- live 安装：`C:\Users\cxk\AppData\Local\Folio\packages\terminologize`（profile 的 `C:\Users\cxk\.dsh\profiles\web\node_modules\@aurafolio\terminologize` 是指向它的 junction）；live DSH 为 `0.4.0-rc.1`。
- 备份：`E:\temp\folio-terminologize-backup-20261227-201128`，含 live 安装的 11 个文件与 `cordis.patch.yml`；`SHA256SUMS.txt` 记录全部哈希。备份已复制到临时目录逐文件比对哈希通过（还原路径可用），本记录结束时备份保留以便回滚。
- 部署文件：`index.js`、`client.js`、`prompts.js`、`locale/zh.json`、`locale/en.json`、`docs/DETAIL.md` 与测试；逐文件哈希与源码一致。`package.json` 保留 live 的 `version: 0.1.4` 与 `engines.dsh: ">=0.4.0-rc.1 <0.4.0"`，仅同步 description。live 安装目录内测试重跑通过（初版 39/39；加入目录读取失败提示后重新部署 `client.js`、`test/client.test.mjs`、`docs/DETAIL.md`，重跑 **40/40 通过**）。
- profile patch 追加了与 `configEditor.edit()` 写回格式一致的插件行：

```yaml
- id: aurafolio-terminologize
  name: "@aurafolio/terminologize"
  config:
    model:
      provider: deepseek-account
      model: deepseek-flash
    reasoningEffort: max
```

- 通过 `plugin_manager` `set_plugin`（`target: include:aurafolio-terminologize`, `enabled: true`）热重载插件行：结果为 `application: applied`、`changed: true`、`warnings: []`。重载后 `list_plugins` 中该行 `enabled: true`、`fiberPhase: active`。
- `dsh --profile web --dump-config`（exit 0）中该行标注 `# == @aurafolio/bundle, patched by C:\Users\cxk\.dsh\profiles\web\cordis.patch.yml`，并显示上述 `config`，说明 profile override 与 bundle 行组合为生效配置。
- 部署前未认证 `GET http://127.0.0.1:60089/auraf-terminologize/settings` 返回 404（旧代码没有该路由）；热重载后返回 401，与隔离环境中已注册但需认证的同一路由行为一致（隔离中旧/新路由未认证均为 401）。`POST /auraf-terminologize` 同样为 401（路由存在、认证保护中）。
- live 进程本身没有重启（Host PID 11960 仍是原进程）；上面 404→401 的变化与新路由注册只能由运行中的 Host 加载新 `index.js` 产生，说明插件行热重载已把新代码装进该进程。随后补目录读取失败提示时再次同步 `client.js`、`test/client.test.mjs`、`docs/DETAIL.md` 并调用同一 `set_plugin`（结果仍为 `application: applied`、`warnings: []`，`changed: false` 表示 profile 文件本身没有新的磁盘改动），live 安装内测试重跑 40/40。

没有在 live 上进行需要登录的操作：未用浏览器会话调用 live 设置接口的 GET/POST，也没有在 live 上发起真实 `deepseek-account` 术语化请求；`deepseek-account` 接受的最大强度/模型可用性由同一 profile 的共享默认设置（`provider: deepseek-account`、`model: deepseek-flash`、`reasoningEffort: max`）佐证，并由隔离 mock 目录验证了设置接口的校验语义。live 设置页需要页面加载新的 `client.js` 后才会出现，因此用户侧刷新或重开 Folio 后可在「设置 → 术语化」看到已保存的目标配置。

## 独立复核与处理

干净上下文的只读复核（未修改文件，未再委派）逐段检查了设置读写、默认回退、图片预检与文档，并运行 5 个术语化测试文件（复核当时 39/39 通过）。它没有确认持久化/回退逻辑缺陷，确认了两项需要处理的问题：

1. Host 的 `settingsView` 已返回模型目录读取失败项 `failures`，但设置页没有渲染它们，提供方或模型目录失败时下拉框只会缺少选项而没有解释。已修复：`client.js` 在生效选择下方显示“部分提供方或模型的目录读取失败，下拉列表可能不完整：”，列出最多 5 条 `provider / model：message`，超过时显示“另有 N 项未显示”；`test/client.test.mjs` 新增 hook 渲染测试，用 6 条失败断言提示、具体原因和条数上限。修复后 40/40 测试通过，并已重新部署到 live（live 安装内同样 40/40）。
2. 图片记录仍写“live Folio 未包含本修复”，与本轮 20:11 后的 live 状态矛盾；该记录已改为指向本节并说明图片修复已随运行时文件部署。复核还指出没有看到设置功能的真实 UI 证据：本文件“隔离真实 DSH 验证”第 4–5 项确实是在 DSH 0.4.0-rc.1 的真实界面用无头 Chrome 操作并捕获的设置页状态（保存 `Default Chat/high`、再保存 `DeepSeek-V4.1-Flash/max`，页面与 profile 同步变化，原始状态在 [2026-12-27-model-settings.json](assets/terminologize/2026-12-27-model-settings.json)）；该验证在隔离 profile 上进行，不在 live 页面上。live 上只确认了路由注册、插件行 active 与配置组合，未登录 live 页面点验收，原因见上一节。

收尾复查确认 `failures` 提示及其 hook 渲染测试已实质解决第一条；第二条中图片记录残留的旧 live 状态句（第 6 行）也已同步改为“图片验证当时未更新，20:11 后已部署”。复查独立运行 5 个术语化测试文件为 40/40 通过。
