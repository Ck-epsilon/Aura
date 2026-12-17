# Code signing policy

AuraFolio has applied to the **SignPath Foundation** program for free code signing of its open-source Windows releases. The application was submitted on 2026-12-17 and is pending review; once the subscription and signing policy are active, release artifacts will be signed by **SignPath.io** with a certificate issued to **SignPath Foundation**.

> Free code signing provided by SignPath.io, certificate by SignPath Foundation.

Current status: **application submitted on 2026-12-17 and pending review — published AuraFolio builds are not yet Authenticode-signed.** The experimental Tauri update feed carries a separate minisign signature for in-app update verification; that signature is not issued by SignPath and is not Authenticode. This page will be updated when SignPath signing is enabled.

## Project

- Project: AuraFolio / Aura
- Repository: <https://github.com/Ck-epsilon/Aura>
- License: MIT (OSI-approved; no commercial dual license)
- Home page: <https://github.com/Ck-epsilon/Aura>
- Download/release page: <https://github.com/Ck-epsilon/Aura/releases>
- Privacy policy: [PRIVACY.md](PRIVACY.md)
- Download and artifact guide: [DOWNLOAD.md](DOWNLOAD.md)

AuraFolio is actively maintained. The source, issue tracker, CI history, compatibility notes, and release artifacts are public. The project contains only open-source code and has no proprietary components or commercial dual licensing for the signed product. The Electron Windows installer bundles the open-source Electron runtime, cloudflared, Caddy, and other open-source dependencies under their own open-source licenses; the experimental Tauri installer bundles Tauri, WebView2, and the same remote-access resources. Upstream binaries are included unsigned; the SignPath Foundation certificate is planned for the Electron NSIS installer only, as described below.

## Team and roles

The project currently has one maintainer. The same person holds the roles below while there is only one maintainer. The CI build user submits signing requests; a project maintainer reviews the source and build and manually approves each signing request. If additional maintainers join, roles will be split and each change will be reviewed by a team member before release.

| Role | Member |
|---|---|
| Author / committer | [Ck-epsilon](https://github.com/Ck-epsilon) |
| Reviewer | [Ck-epsilon](https://github.com/Ck-epsilon) |
| Signing approver | [Ck-epsilon](https://github.com/Ck-epsilon) |

All maintainers must enable multi-factor authentication for their GitHub and SignPath accounts. External changes are handled through pull requests and reviewed before merge. Reviews cover the full change, including CI and build scripts; a release is built only from a reviewed commit on `main`.

## What is signed

The planned signing scope is the Windows NSIS installer produced by the repository's GitHub Actions workflow:

- `AuraFolio-Setup-<version>.exe`, built from a reviewed commit on `main`.

The following are outside the current SignPath Foundation signing scope:

- The application executables inside the installers (the Electron-based `AuraFolio.exe` and the experimental Tauri `aurafolio.exe`), which are currently unsigned for Authenticode.
- The bundled upstream Electron runtime, Caddy, cloudflared, and other third-party binaries. These are included under their own open-source licenses and are not signed with the SignPath Foundation certificate.
- Portable `.zip` archives, which contain the unsigned application executable, and source archives. Neither is Authenticode-signed.
- Non-PE update metadata (`latest.yml`, `.blockmap`, and Tauri's `latest.json`), which SignPath does not Authenticode-sign.
- The experimental Tauri 2 installer (`AuraFolio-Tauri-Setup-<version>.exe`) and its pre-release feed, `aurafolio-tauri-feed`. It is signed only with a minisign key for in-app update verification; that is neither an Authenticode signature nor a SignPath Foundation certificate, and the Tauri installer is outside the current SignPath signing scope.

Once signing is enabled, the stable update feed (GitHub Release `aurafolio-feed`) will carry the signed installer and its `latest.yml` manifest. Because signing changes the installer bytes, the feed manifest and differential blockmap will be regenerated and verified from the signed installer before publication; after signing is enabled, the feed will not reference an unsigned or mismatched installer.

The Tauri feed is separate and does not participate in the SignPath flow. Its in-app minisign signature is generated in GitHub Actions from the repository's signing secret and verified by the installed Tauri app.

## Release and signing process

Once the SignPath subscription is active, the signing process is:

1. A release is prepared from a reviewed commit on `main`.
2. GitHub Actions builds and tests the Windows NSIS installer and portable artifacts. The installer is uploaded as a GitHub Actions workflow artifact for signing; SignPath verifies the repository, commit, allowed ref, workflow, and build job.
3. The CI build user submits a signing request to SignPath for the installer, using the project's signing policy and artifact configuration.
4. A project maintainer manually approves the signing request.
5. After signing, the workflow regenerates the differential blockmap and `latest.yml` hashes from the signed installer and verifies them. The signed installer, blockmap, and `latest.yml` are published to `aurafolio-feed` using a `folio-v<version>` tag or an explicitly approved manual dispatch.
6. Signing approval is recorded separately from the build; a failed or rejected signing request does not publish a feed manifest.

AuraFolio does not auto-download or install updates without an explicit user action.

The experimental Tauri feed follows a separate release path: a `folio-tauri-v<version>` tag or an explicit dispatch with `publish_tauri_feed=true` builds the Setup EXE with `tauri.release.conf.json`, signs it with the repository's minisign key for in-app updates, and publishes the Setup EXE, its `.exe.sig`, and `latest.json` to the `aurafolio-tauri-feed` pre-release. This minisign signature does not establish a Windows publisher identity and is not part of the SignPath process above.

## Certificate and publisher identity

SignPath Foundation certificates are issued in the name of **SignPath Foundation**, not AuraFolio. A signed release will show SignPath Foundation as the publisher. AuraFolio does not control the certificate or its revocation. The project will follow the [SignPath Foundation terms](https://signpath.org/terms) and code of conduct.
