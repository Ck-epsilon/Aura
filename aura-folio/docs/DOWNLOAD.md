# Download Folio Desktop

## Current app: 0.3.1

**Folio Desktop 0.3.1** is the current Tauri 2 + React + Rust Windows x64 desktop launcher for the official DeepSeek Harness (DSH) Web Host. It provides a frameless window, native tray, phone remote, and manual signed updates while the separately installed official Host remains authoritative for chats, tools, permissions, sessions, models and plugins. See the [current README](https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/folio-desktop/README.md) and [0.3.1 release notes](https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/folio-desktop/RELEASE-0.3.1.md).

The intended signed update channel is the GitHub Release tagged **`folio-desktop-feed`** in <https://github.com/Ck-epsilon/Aura/releases>. Its assets, once published, are:

| Asset | Purpose |
|---|---|
| `Folio_<version>_x64-setup.exe` | Per-user NSIS installer and the in-app update payload |
| `Folio_<version>_x64-setup.exe.sig` | Detached minisign signature verified by the installed app's embedded public key |
| `latest.json` | Tauri updater manifest with version, notes, signed target and download URL for `folio-desktop-feed` |
| `SHA256SUMS.txt` | Transport checksums for inspection; not a replacement for the minisign signature |

The public release page is the authority for public availability. The 0.3.1 installer was staged, signed and verified locally in this pass; it was not uploaded to the public feed, so do not treat this source page as a public download announcement. The older Electron feeds (`aurafolio-feed`), experimental feeds (`aurafolio-tauri-feed`), portable `AuraFolio-*` archives and `AuraFolio-Setup-*.exe` names are historical and are not the Folio 0.3.1 download or update path. Do not feed an old Tauri installer to the new updater.

## Install and remove

The NSIS package is per-user and does not normally require administrator rights. The default installed product is **Folio** (`folio-desktop.exe`), with an uninstall entry in Windows Settings. It needs WebView2 and a separately installed compatible official DSH CLI; see the [Folio Desktop README](../folio-desktop/README.md). Official DSH/model credentials are not included. Normal closing ends Folio and stops only a Host it started; it is not a background hide-to-tray launcher. The old shells' hide-on-close behavior is not part of 0.3.1. Uninstall removes the app, not the official DSH home, old 0.2.0 ledger, or the user's sessions.

## Updates and signatures

Only an installed NSIS build exposes the tray's manual check-update entry. Startup does not check. A check contacts the configured `folio-desktop-feed` manifest only after you choose it; download and install each require confirmation. The updater checks the minisign signature against the embedded public key and requires the signed version to match the manifest. This protects the update channel; it does **not** Authenticode-sign the installer or remove an unknown-publisher SmartScreen warning.

Before installer handoff, only the Host and phone-remote processes owned by this Folio are stopped. If Windows cannot launch the installer, the launcher restores the Host it stopped. Once NSIS actually starts, its own failure behavior applies and the launcher cannot roll that back. Successful update, failed-launch restoration, and public-feed publication each require their own evidence; tests of an old feed do not prove a 0.3.1 signing or publication event.

The intended publisher workflow is `.github/workflows/folio-desktop-feed.yml`: it uses repository Actions secrets for the Tauri minisign private key, invokes `pnpm desktop:build` with `tauri.release.conf.json`, and `scripts/prepare-release.mjs` assembles the installer, detached signature, manifest and checksums. Uploading them is a separate explicit action. A local build without that private signing key can produce an unsigned installer for testing but cannot produce a valid signed updater payload.

## Build from source

Use the Windows x64 toolchain described in the [Folio Desktop README](../folio-desktop/README.md). For a local unsigned test package, build the frontend and invoke Tauri without the signed-release overlay; for the signed release command use `pnpm desktop:build` with the signing environment supplied privately on the build machine. Never put a minisign private key or its password into this repository, a command line, or a bug report. The [0.3.0 evidence report](evidence/2026-12-20-folio-desktop-0.3.0.md) is historical. In the 0.3.1 pass, Tauri produced the NSIS installer but its final signing step exited 1 because the private signing environment was not loaded; the official Tauri signer signed the already-built installer offline, and a separate verifier accepted it. The 0.3.1 artifact hashes and acceptance receipts are kept in the local release working evidence, not in this public download guide.

See the [code signing policy](CODE_SIGNING_POLICY.md) and [privacy policy](PRIVACY.md).
