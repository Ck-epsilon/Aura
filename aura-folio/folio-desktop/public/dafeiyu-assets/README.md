# 大肥鱼图集来源与署名

本目录的大肥鱼角色图集来自 [YunYueSama/codex-deepseek-pet](https://github.com/YunYueSama/codex-deepseek-pet)，源提交为 `15aa825e16c832a049800797789506e639ddba09`（另见 `SOURCE_COMMIT.txt`）。

作者：YunYueSama

仓库：https://github.com/YunYueSama/codex-deepseek-pet

## 采用了哪些文件

- `idle-front-512.webp`、`dense-wave-512.webp`、`reactions-256.webp`、`relax-256.webp`、`work-think-256.webp`、`inbetween-jump-256.webp`、`dense-idle-256.webp`
- `dense-dance-256.webp`、`story-tail-256.webp`、`inbetween-sleep-256.webp`、`expressions-256.webp`、`actions-256.webp`
- `manifest.v4.json`（帧、行列表与动作时间）
- `LICENSE`、`ASSET_LICENSE.md`（完整原文）

只打包了原仓库图集的一份子集；没有打包原项目其余动作、设计图和参考图。Folio 的精灵播放器和录音界面为新写代码。

## 对素材的修改

Folio 只使用上列子集，并按 `manifest.v4.json` 的帧与 `times` 重排播放；待机期间按新编排显示 `shift`、`stretch`、`peek`、`tail-sway`、`dance`、`sleep`、`wake`、`wave`、`proud`、`curtsy`、`settle` 等动作，眨眼沿用原项目 `packages/core/motion.js` 的不等长节奏。未对图像文件做像素编辑。此段说明属于许可要求的“经修改”说明；不表示原作者或 DeepSeek 官方认可本作品。

## 许可与边界

本目录遵循原仓库的《大肥鱼项目署名许可 1.0》（自定义许可，非标准 MIT），全文见 `LICENSE`。它允许使用、修改、分发及商业使用，但必须保留两项署名、完整许可文本并说明修改。

`ASSET_LICENSE.md` 同时说明：作者只授权其有权授权的贡献。`design/` 与 `assets/whale/` 中的图片依据社区参考经 AI 生成、透明化和图集编译；该许可**不授予底层社区参考图、角色设计、标志等第三方内容的权利**。因此不能把本目录理解为“所有形象权利都已厘清”，也不代表 DeepSeek 官方授权。分发前请保留这两份许可全文及本说明。
