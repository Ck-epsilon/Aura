# Code signing policy

AuraFolio is applying to the **SignPath Foundation** program for free code signing of its open-source Windows releases. Once the subscription and signing policy are active, release artifacts will be signed by **SignPath.io** with a certificate issued to **SignPath Foundation**.

> Free code signing provided by SignPath.io, certificate by SignPath Foundation.

Current status: **application pending — published AuraFolio builds are not yet signed.** This page will be updated when SignPath signing is enabled.

## Project

- Project: AuraFolio / Aura
- Repository: <https://github.com/Ck-epsilon/Aura>
- License: MIT (OSI-approved; no commercial dual license)
- Download/release page: <https://github.com/Ck-epsilon/Aura/releases>
- Privacy policy: [PRIVACY.md](PRIVACY.md)
- Download and artifact guide: [DOWNLOAD.md](DOWNLOAD.md)

AuraFolio is actively maintained. The source, issue tracker, CI history, compatibility notes, and release artifacts are public. The repository contains no proprietary code for the signed product; the Windows installer bundles open-source Electron, cloudflared, and Caddy components, which are included under their own open-source licenses. Upstream binaries may be included unsigned; the SignPath certificate covers the AuraFolio-built package and its own binaries.

## Team and roles

The project currently has one maintainer. The same person holds all roles; the single-maintainer arrangement applies while there is only one maintainer. If additional maintainers join, the roles will be split so the release committer and signing approver are not the same person and each change is reviewed by a team member.

| Role | Member |
|---|---|
| Author / committer | [Ck-epsilon](https://github.com/Ck-epsilon) |
| Reviewer | [Ck-epsilon](https://github.com/Ck-epsilon) |
| Signing approver | [Ck-epsilon](https://github.com/Ck-epsilon) |

Maintainers must enable multi-factor authentication for their GitHub and SignPath accounts. External changes are handled through pull requests and reviewed before release.

## What is signed

- The Windows NSIS installer built by the repository's GitHub Actions workflow.
- AuraFolio-built executables and the installer payload produced from this repository.

The update feed (GitHub Release `aurafolio-feed`) carries the signed installer and its `latest.yml` manifest once signing is enabled.

## Release and signing process

1. A release is prepared from a reviewed commit on `main`.
2. GitHub Actions builds and tests the Windows NSIS installer and portable artifacts.
3. The installer artifact is submitted to SignPath for signing through the project's SignPath policy.
4. The signed installer, blockmap, and `latest.yml` are published to the update feed using `folio-v<version>` tags or an explicitly approved manual dispatch.
5. Signing approval is recorded separately from the build; a failed or rejected signing request does not publish a feed manifest.

AuraFolio does not auto-download or install updates without an explicit user action.
