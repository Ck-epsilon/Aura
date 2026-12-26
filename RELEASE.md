# 发布记录：Folio Desktop

## 交付版本

- 版本号：0.3.6
- 交付范围：Folio Desktop 0.3.6 的 Windows x64 NSIS 签名安装包与 `folio-desktop-feed` 更新元数据（`latest.json`、`release-receipt.json`、`SHA256SUMS.txt`）。包含大肥鱼桌宠、构成主义单主题、手机远程单入口、更新红点、Loop 移除及既有增强更新；详见 `aura-folio/folio-desktop/RELEASE-0.3.6.md`。
- 交付给谁：公开 `folio-desktop-feed` 的既有 Folio Desktop 用户；用户仍需在托盘“检查更新…”后自行确认下载与安装。

## 命令

- 正式构建（计轮次的）：GitHub Actions `.github/workflows/folio-desktop-feed.yml` 的 `desktop` job（`pnpm desktop:build` 受控签名）；通过 `git push origin folio-desktop-v0.3.6` 触发 RC1，再用该 tag 的 `workflow_dispatch` 和 `publish=true` 触发 RC2 并发布。每次 workflow 运行计 1 轮；本版本最多 2 轮。
- 开发用（不计轮次）——检查：`node scripts/check-release.mjs`（在 `aura-folio/folio-desktop` 下）
- 开发用（不计轮次）——测试：`pnpm test`（`aura-folio/folio-desktop`，41/41）；`node --test packages/dafeiyu/test/dafeiyu.test.mjs`（25/25）；`cargo test --lib --locked`（`aura-folio/folio-desktop/src-tauri`，206 passed、1 ignored）；发布工作流列出的 11 个 `aura-folio/scripts/test-*.cjs` 插件回归全部通过。
- 开发用（不计轮次）——类型检查 / lint：无独立命令；构建与测试覆盖语法/类型检查。
- 开发用（不计轮次）——调试构建 / 本地运行：`pnpm tauri build --debug --no-bundle --features folio-test-harness`（版本与合并提交后执行）。
- 验收：tag 的 `desktop` job 版本校验、依赖锁定安装、桌面测试、插件回归、Rust 测试、签名构建、独立验签与 release assembly；`workflow_dispatch(publish=true)` 的 `publish` job 完成不可变上传与公开 URL 读回；另以 `gh release view` / `gh run view` 读取公开 `latest.json`、版本与收据。
- 冒烟：发布后在 `folio-desktop-feed` 读取 `latest.json` 的 `version`、签名 URL 和 `release-receipt.json`，确认 `sourceCommit` 与本次 tag commit 一致。

## 正式构建的输入

- 源码：`c087384bbd02e0d8eff4a6357c2476ac513c1620`（`release: Folio Desktop 0.3.6`）。随后只增加本 `RELEASE.md` 的发布记录提交，不改变源码、资源或依赖。
- 依赖锁文件哈希（SHA-256）：`aura-folio/pnpm-lock.yaml` = `7E7667AFF7B3DB27DFF9B0EBF106ACDE344735DB188914A276AFCA47EAB31D29`；`aura-folio/folio-desktop/src-tauri/Cargo.lock` = `9043BF35598E37D854A34FD72BB3D9063FA5D85FA2A789B77D569205A06857CE`。
- 工具链版本：GitHub Actions `windows-latest`；Node `24.22.3`、pnpm `11.22.0`、rustc/cargo `1.100.1`（Actions 使用工作流指定的 stable 工具链）。本地预检使用 pnpm `11.22.0`、Node `24.22.3`、rustc `1.100.1`。

## 回滚点

- 上一版产物：`folio-desktop-feed` 当前公开的 0.3.5 安装包与元数据（`folio-desktop-v0.3.5`）；更新源保留该版本作为回退点。
- 上一版源码：`fafdeac6d7312da7f0711b2e3356b0d782b2efa2`（tag `folio-desktop-v0.3.5`，peeled commit）。

## RC 计数

已用轮次：2 / 2

| 轮次 | 开始时间 | 构建命令 | 源码哈希 | 结果 | 产物与哈希 | 阻断缺陷 |
|---|---|---|---|---|---|---|
| RC1 | 2026-12-26T15:01:33Z | tag push `folio-desktop-v0.3.6` → `folio-desktop-feed.yml` `desktop`（publish=false） | `c087384`（tag commit `59ab727`） | 成功；run 51965034938，desktop 9m19s，publish skipped | artifact `folio-desktop-51965034938` id 17919510149，36,633,577 bytes，sha256:10b98e5eff494c74069e7af4660abaeeaf7bc11196da8aa34b70cee8f863a8c0 | 无 |
| RC2 | 2026-12-26T15:11:34Z | tag `folio-desktop-v0.3.6` → `workflow_dispatch` `publish=true` | `c087384`（tag commit `59ab727`） | 成功；run 51966241800，desktop + publish 均成功，publish 47s | artifact `folio-desktop-51966241800` id 17919027524，36,623,723 bytes，sha256:53a883a063cc3a0847c2426f90501cd89195ea74c5f0e2cfef15546e6895e05f；公开 `Folio_0.3.6_x64-setup.exe` 36,628,535 bytes，sha256:d0525456bae511af1b36ed573d313363894b9defe7cc18976464908484157208；`latest.json` sha256:4cbcaec193f40425b540b00033071a31b9cb39e25d06525fc20ac7dde32daeaa | 无 |

## 当前状态

已通过

说明：RC2 发布成功。公开 `folio-desktop-feed/latest.json` 已读回 version `0.3.6`，与 `release-receipt.json` 的 version、installer、sha256、signedVersion `0.3.6` 和 sourceCommit `59ab727832182856487c34f7d9ba5bb6e50de9b0` 一致；SHA256SUMS 与资产 digest 一致。同一交付版本用过 2 / 2 轮，不再发起第三轮。
