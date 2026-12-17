# Download AuraFolio

All official Windows releases are published in the GitHub Releases of <https://github.com/Ck-epsilon/Aura>.

- **NSIS installer (recommended, supports tray updates):** `AuraFolio-Setup-<version>.exe`
- **Portable zip:** `AuraFolio-<version>-win.zip` (manual update)
- **Source:** install from a clone as described in the repository README.

The installer is per-user and does not require administrator rights. It installs under the current user profile and adds an uninstall entry in Windows Settings. The installed launcher can be quit from its tray menu; closing the window hides it to the tray. Data in the DSH home and AuraFolio app data is kept when the app is updated; removing the installer does not delete the DSH home.

## Code signing

AuraFolio uses the SignPath Foundation program for free open-source code signing. Current status: **application pending; published builds are not yet signed.** Once the SignPath subscription is active, Windows artifacts will be signed by SignPath.io with a certificate issued to SignPath Foundation.

See the [code signing policy](CODE_SIGNING_POLICY.md) and [privacy policy](PRIVACY.md). Until signing is active, Windows SmartScreen may show a warning for the unsigned installer.

## Update feed

The Electron launcher only checks for updates when you choose **检查更新…** from its tray; it does not check at startup. The stable feed is the GitHub Release tagged `aurafolio-feed` and contains `latest.yml` plus the NSIS installer. Portable zip builds are updated manually.
