# Download AuraFolio

## What AuraFolio does

AuraFolio is a Windows desktop launcher and UI suite for DeepSeek Harness (DSH). It starts and manages the local DSH host, wraps its UI in a desktop window, and adds client plugins for project, turn, tool, theme, and settings views, plus a tray launcher, a local file bridge, optional phone access, and manual update checks. DSH itself and model credentials are not included; the [project README](https://github.com/Ck-epsilon/Aura#readme) has the feature summary.

## Downloads

All official Windows releases are published in the GitHub Releases of <https://github.com/Ck-epsilon/Aura>. The stable Electron update feed is the `aurafolio-feed` release; the experimental Tauri shell uses the separate pre-release `aurafolio-tauri-feed`.

- **NSIS installer (recommended, supports tray updates):** `AuraFolio-Setup-<version>.exe`
- **Portable zip:** `AuraFolio-<version>-win.zip` (manual update)
- **Tauri 2 experimental installer:** `AuraFolio-Tauri-Setup-<version>.exe` in the `aurafolio-tauri-feed` pre-release, with its `.exe.sig` and `latest.json`. It installs as **AuraFolio Tauri** and can coexist with the Electron launcher; see the [Tauri shell README](https://github.com/Ck-epsilon/Aura/blob/main/aura-folio/launcher-tauri/README.md) for current parity, the remaining headless-mode differences, and runtime verification gaps. The Tauri shell remains experimental.
- **Source:** install from a clone as described in the repository README.

The installers are per-user and do not require administrator rights. They install under the current user profile and add an uninstall entry in Windows Settings. The installed launcher can be quit from its tray menu; closing the window hides it to the tray. Data in the DSH home and AuraFolio app data is kept when the app is updated; removing the installer does not delete the DSH home.

## Code signing policy

AuraFolio's code signing policy: Free code signing provided by SignPath.io, certificate by SignPath Foundation. AuraFolio has applied to the SignPath Foundation program for free open-source Windows code signing. Current status: **application submitted on 2026-12-17 and pending review; published builds are not yet Authenticode-signed.**

Once the SignPath subscription is active, the Electron NSIS installer will be signed by SignPath.io with a certificate issued to SignPath Foundation. The experimental Tauri installer's `.exe.sig` is a **minisign** signature used only by AuraFolio's in-app updater; it is not an Authenticode signature, and it does not change the SmartScreen warning. See the [Code signing policy](CODE_SIGNING_POLICY.md) and [privacy policy](PRIVACY.md).

## Update feed

Neither launcher checks for updates at startup. Choose **检查更新…** from the tray to check, then confirm the download and the restart/install step. Portable zip builds are updated manually in both cases.

### Electron launcher (stable)

The stable feed is the GitHub Release tagged `aurafolio-feed` and contains `latest.yml` plus the NSIS installer. The installer name is `AuraFolio-Setup-<version>.exe`; the installed app verifies the downloaded installer against the manifest before running it. The feed is published only from a `folio-v<version>` tag or an explicit manual dispatch.

### Tauri shell (experimental)

The separate pre-release `aurafolio-tauri-feed` contains:

- `AuraFolio-Tauri-Setup-<version>.exe` — the installer; the same file is the in-app update payload;
- `AuraFolio-Tauri-Setup-<version>.exe.sig` — the minisign signature over that installer;
- `latest.json` — the update manifest with the version, download URL, and signature.

Installed Tauri builds check `latest.json` only when you choose the tray entry. Before offering an install the updater verifies the minisign signature and requires the signed version to match the manifest version; a tampered payload or a manifest pointing at an installer for another version is rejected. The update flow stops only the dsh Host and phone remote that this launcher started; if another process owns the Host, it is left alone. If Windows cannot start the downloaded installer, the current version keeps running and restarts the Host it stopped. Once the NSIS installer has actually started, its own failure handling applies and Tauri's automatic rollback no longer covers it. Tauri's updater extracts the installer into a `AuraFolio Tauri-<version>-updater-*` folder under `%TEMP%`; the launcher cleans matching stale updater folders at startup and after a failed installer launch (best effort, skipping links, only this app's prefix). A folder still in use may remain and be retried on the next startup; cleanup after a successful update has not been verified end to end.

The Tauri installer is not Authenticode-signed. The feed's minisign signature protects in-app update downloads but does not establish a Windows publisher identity. The feed is published only from a `folio-tauri-v<version>` tag or an explicit manual dispatch with `publish_tauri_feed=true`.
