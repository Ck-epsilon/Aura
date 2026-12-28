# Aura

Aura is the umbrella repository for several independent subprojects. Its root only holds this overview and submodule references; each subproject keeps its own commits, tags, CI, releases, and update channels in its own repository.

## Subprojects

- [aura-folio](https://github.com/Ck-epsilon/aura-folio) — AuraFolio / Folio Desktop: a Windows desktop shell and official plugin enhancements for DeepSeek Harness (DSH). The `aura-folio/` directory is a git submodule.

## Working copy

Clone with submodules:

```powershell
git clone --recurse-submodules https://github.com/Ck-epsilon/Aura.git
```

Commit and push changes inside the owning subproject repository (`aura-folio/` for Folio).
