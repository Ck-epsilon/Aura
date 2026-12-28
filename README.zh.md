# Aura

Aura 是多个独立子项目的总入口仓库。根目录只保留总览与子模块引用；每个子项目在自己的仓库里维护提交、标签、CI、发布与更新通道。

## 子项目

- [aura-folio](https://github.com/Ck-epsilon/aura-folio) — AuraFolio / Folio Desktop：Windows 上官方 DeepSeek Harness (DSH) Web 的桌面壳与官方插件增强。`aura-folio/` 目录是 git 子模块。

## 工作副本

连同子模块克隆：

```powershell
git clone --recurse-submodules https://github.com/Ck-epsilon/Aura.git
```

修改某个子项目时，在该子项目自己的仓库里提交和推送（Folio 在 `aura-folio/`）。
