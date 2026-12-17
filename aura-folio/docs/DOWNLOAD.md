# Download AuraFolio

## What AuraFolio does

AuraFolio is a Windows desktop launcher and UI suite for DeepSeek Harness (DSH). It starts and manages the local DSH host, wraps its UI in a desktop window, and adds client plugins for project, turn, tool, theme, and settings views, plus a tray launcher, a local file bridge, optional phone access, and manual update checks. DSH itself and model credentials are not included; the [project README](https://github.com/Ck-epsilon/Aura#readme) has the feature summary.

## Downloads

All official Windows releases are published in the GitHub Releases of <https://github.com/Ck-epsilon/Aura>. The stable update feed is the `aurafolio-feed` release.

- **NSIS installer (recommended, supports tray updates):** `AuraFolio-Setup-<version>.exe`
- **Portable zip:** `AuraFolio-<version>-win.zip` (manual update)
- **Source:** install from a clone as described in the repository README.

The installer is per-user and does not require administrator rights. It installs under the current user profile and adds an uninstall entry in Windows Settings. The installed launcher can be quit from its tray menu; closing the window hides it to the tray. Data in the DSH home and AuraFolio app data is kept when the app is updated; removing the installer does not delete the DSH home.

## Code signing policy

AuraFolio's code signing policy: Free code signing provided by SignPath.io, certificate by SignPath Foundation. AuraFolio has applied to the SignPath Foundation program for free open-source Windows code signing. Current status: **application submitted on 2026-12-17 and pending review; published builds are not yet signed.**

Once the SignPath subscription is active, the NSIS installer will be signed by SignPath.io with a certificate issued to SignPath Foundation. See the [Code signing policy](CODE_SIGNING_POLICY.md) and [privacy policy](PRIVACY.md). Until signing is active, Windows SmartScreen may show a warning for the unsigned installer.

## Update feed

The Electron launcher only checks for updates when you choose **检查更新…** from its tray; it does not check at startup. The stable feed is the GitHub Release tagged `aurafolio-feed` and contains `latest.yml` plus the NSIS installer. Portable zip builds are updated manually.
