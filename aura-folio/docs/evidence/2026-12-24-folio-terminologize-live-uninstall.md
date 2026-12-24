# 2026-12-24 live pstack 卸载记录（后续授权）

这是[预注册评测记录](2026-12-24-folio-terminologize-real-eval.md)与[隔离 UI 复核](2026-12-24-folio-terminologize-ui.md)之后的**用户授权后续动作**。它不改变那两份记录的评测结果与效度限制：评分 rubric 与候选提示同源仍是未解决的独立效度缺口，实际卸载是用户知情认可后的环境操作，不是术语化效果或独立有效性的新证明。

## 授权和对象

用户在本会话中明确表示：“可以我认可了，卸载PStack技能，并且做本地提交。同时将folio-sound-cues分支合入main”。卸载前 live Host 为 PID 3236（启动于 2026-12-24 19:53:05 +08:00），监听 `http://127.0.0.1:23688`；本次未重启它。

对象是真实 profile `C:\Users\cxk\.dsh\profiles\web`。卸载前，`package.json` 的依赖含 `dsh-pstack: ^0.6.0`，`dsh.profile.bundles` 选中 `dsh-pstack`，已安装的 `node_modules\dsh-pstack\package.json` 为 0.6.0；`plugin_manager list_bundles` 共列出 32 项，其中 `dsh-pstack` 有 12 条运行时 rows。此前对 `C:\Users\cxk\.dsh\skills` 按 `pstack`、`reframe`、`sharpen` 搜索无匹配；pstack 随 profile bundle 提供的技能位于该 bundle 的 `node_modules\dsh-pstack` 中，没有另行安装的 pstack 技能目录。

## 回滚点

用 `Copy-Item -Recurse` 完整复制了卸载前的 live profile 内容到：

`E:\workspaces\Aura-repo\.aurafolio\terminologize-runtime\pstack-uninstall-backup-20261224-200322`

备份的 `backup-manifest.json`（SHA-256 `56c8feb07e79c1cce0e3871fb8c1e38118e97b16fc6be7cf2764368da80eaef`）记录了卸载前 `package.json` 和 `pnpm-lock.yaml` 的哈希：`a33eab00b7b4d59b03c937bd16960fc8cea9e5191292b7973398db58fc465291`、`47ff4d71ee3a02f257861e891e6c7b84a17e4e1f400f3828769f7f66f1aecf90`。复制后逐文件核对了 live 当时的 1587 个普通源文件及 SHA-256，全部存在于备份且哈希一致；备份有 1658 个文件，多出的 71 个来自 `Copy-Item` 将链接的安装包目录展开为普通目录。**因此这是内容可读的备份，不是保留符号链接和 ACL 的布局快照；本轮没有执行回滚演练。** 备份里保留了旧 pstack 文件，不应把备份或 `~/.dsh/skills` 以外未改动区域里的历史内容算作已加载的运行时。

## 实际卸载与验证

在用户授权后，调用官方 `plugin_manager` 的 `remove_bundle`，目标 `dsh-pstack`。返回：`stage: "remove"`、`changed: true`、`application: "applied"`、`warnings: []`、`packageResult.exitCode: 0`、未截断；包管理输出为 pnpm v11.22.0，移除了 `dsh-pstack ^0.6.0`。

卸载后（2026-12-24T12:12:14Z 复验）：

- `package.json` 的依赖不含 `dsh-pstack`，`dsh.profile.bundles` 不含 `dsh-pstack`；`pnpm-lock.yaml` 中也没有该名称；`node_modules\dsh-pstack` 已不存在。
- `plugin_manager list_bundles` 的总数由 32 降为 31；返回后的技能目录不再列出 pstack 的 `setup-pstack`。`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@aurafolio/bundle`、`dsh-bughunter-hackerone-mcp` 等其它 bundle 保留。
- 卸载后的 `package.json` SHA-256 为 `6b9f098c8135acc320852f3c2d6068a739d378818421f16274f4c36bb24df764`，`pnpm-lock.yaml` 为 `f42877f420d38db59816443ab43bc0fc16b5abedc4df5c5bd8ed6ab9aab48740`。
- 同一 Host PID 3236 仍在 `127.0.0.1:23688` 监听；`application: "applied"` 与持续可用的 Host 表明卸载已实时生效，无需为卸载重启或再次操作。没有杀进程、改写 `AGENTS.md`、推送或发布。

## 范围

本次只卸载 live `dsh-pstack`。本机已安装的 `@aurafolio/bundle` 仍是 0.1.4，未安装工作树中的 `@aurafolio/terminologize`；本轮未构建、签名、发布或安装该新功能，当时也未把 `terminologize-folio` 分支合入 main。**后续状态：** 用户随后明确要求“先合入main”，main 于 2026-12-24 20:34:41 +08:00 通过合并提交 `6917cfa6aadbfdfd9e8930e35ca19b6213ccb09b` 合入 `terminologize-folio`（并保留此前 `folio-sound-cues` 的合并）；合入不是安装或发布。因此卸载后本机 live 不会自动获得新的术语化发送开关或按钮。
