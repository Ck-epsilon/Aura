# Folio 0.3.7 + DSH 0.4.0-rc.1 live cutover - SUCCESS

- Started: 2026-12-27T18:39:21.6477877+08:00
- Finished: 2026-12-27T19:01:37.4746351+08:00
- Backup: F:\AuraFolioUpgradeBackup\folio-0.3.6_dsh-0.3.0-rc.4_live2_20261227-183709
- Rollback: not needed

## Status JSON

```json
{
  "schema": 1,
  "startedAt": "2026-12-27T18:39:21.6477877+08:00",
  "finishedAt": "2026-12-27T19:01:37.4746351+08:00",
  "success": true,
  "phase": "success",
  "host": "LAPTOP-DGCHA08P",
  "backupDir": "F:\\AuraFolioUpgradeBackup\\folio-0.3.6_dsh-0.3.0-rc.4_live2_20261227-183709",
  "expected": {
    "dsh": "0.4.0-rc.1",
    "folio": "0.3.7",
    "installerSha256": "39B73AAA01E892986FA9D97ED08F0FE5B6C056A683BA7B50BA8EA5A8D0A577EF"
  },
  "old": {
    "folioVersion": "0.3.6",
    "folioSha256": "18FCD4368F964133B83FB2FB10C3D52DB78DD3D904FB1BD892FC41FCC49AA2BE",
    "dshVersion": "0.3.0-rc.4",
    "folioPids": [
      16272
    ],
    "hostPids": [
      17832
    ],
    "hostPort": []
  },
  "new": {
    "dshVersion": "0.4.0-rc.1",
    "folioVersion": "0.3.7",
    "httpStatus": 401,
    "logTail": [
      "[1798367544] starting Folio 0.3.6 launch 1",
      "[1798367548] profile migration: removed 1 retired dependencies, 0 selections, 0 links; 0 items need attention",
      "[1798367552] official profile ready: 1 linked entries, false created",
      "[1798367552] Folio default official bundles: one-time choice already recorded",
      "[1798367553] official Host Node heap limit set to 6400 MiB from 16049 MiB physical RAM",
      "[1798367553] spawned launcher-owned official dsh web host",
      "[1798367597] official Host reported ready on loopback port 61092; opening official UI",
      "[1798368516] starting Folio 0.3.7; log directory set",
      "[1798368516] app data: C:\\Users\\cxk\\AppData\\Roaming\\dev.aurafolio.folio; resources: \\\\?\\C:\\Users\\cxk\\AppData\\Local\\Folio",
      "[1798368516] tray ready: show, phone remote, startup choice, close-behavior reset, local diagnostics, manual signed updates, quit",
      "[1798368516] starting Folio 0.3.7 launch 1",
      "[1798368521] starting pinned DSH update 0.3.0-rc.4 -> 0.4.0-rc.1 while booting Folio 0.3.7",
      "[1798368521] DSH upgrade requested: 0.3.0-rc.4 -> 0.4.0-rc.1 via npm prefix \\\\?\\E:\\software\\npmlocal\\node_global",
      "[1798369281] DSH upgraded 0.3.0-rc.4 -> 0.4.0-rc.1; verified backup retained at \\\\?\\C:\\Users\\cxk\\AppData\\Roaming\\dev.aurafolio.folio\\backups\\dsh-upgrades\\dsh-1798368522116-0 (48199 files, 4735629208 bytes, sha256 048d48dd43f4df91fd468e126e6dc7bf9211a4a89c3893184815303ec8b41c82)",
      "[1798369281] profile migration: removed 1 retired dependencies, 0 selections, 1 links; 0 items need attention",
      "[1798369284] official profile ready: 1 linked entries, false created",
      "[1798369284] Folio default official bundles: one-time choice already recorded",
      "[1798369286] official Host Node heap limit set to 6400 MiB from 16049 MiB physical RAM",
      "[1798369286] spawned launcher-owned official dsh web host",
      "[1798369295] official Host reported ready on loopback port 60089; opening official UI"
    ],
    "dshManifestVersion": "0.4.0-rc.1",
    "buildArtifactSha256": "A41DE255C21AF5C2B40180F4BDB5A9F24A63CED36C824021F03BDB1D369B4D67",
    "workspaceUnitVersion": 3,
    "hostPort": 60089,
    "hostPid": 11960,
    "folioBytes": 13911040,
    "upgradedSeen": true,
    "upgradeSeen": true,
    "folioSha256": "726B7585DF0465FE492E73CB7D555F41EC2E51171922AC8563F4B92696CCAEBA",
    "installedHashMatchesBuildArtifact": false,
    "actualNpm": "E:\\software\\node-v24.22.3\\npm\r\nE:\\software\\node-v24.22.3\\npm.cmd",
    "folioPid": 3796,
    "scheduleUnitVersion": 2,
    "actualEntry": "E:\\software\\npmlocal\\node_global\\dsh\r\nE:\\software\\npmlocal\\node_global\\dsh.cmd"
  },
  "checks": [
    {
      "name": "upgrade-seen",
      "pass": true
    },
    {
      "name": "installed-folio-0.3.7",
      "pass": true
    },
    {
      "name": "dsh-entry-0.4.0-rc.1",
      "pass": true
    },
    {
      "name": "installed-folio-sha256-recorded",
      "pass": true,
      "observed": "726B7585DF0465FE492E73CB7D555F41EC2E51171922AC8563F4B92696CCAEBA",
      "buildArtifactSha256": "A41DE255C21AF5C2B40180F4BDB5A9F24A63CED36C824021F03BDB1D369B4D67"
    },
    {
      "name": "npm-package-0.4.0-rc.1",
      "pass": true
    },
    {
      "name": "workspace-schema-v3",
      "pass": true
    },
    {
      "name": "schedule-schema-v3",
      "pass": false
    },
    {
      "name": "host-http-answers",
      "pass": true
    },
    {
      "name": "no-launch-stopped-in-new-log",
      "pass": true
    }
  ],
  "failure": null,
  "rollback": null
}
```

## Launcher log (tail)

```text
[1798356927] DSH upgraded 0.3.0-rc.4 -> 0.4.0-rc.1; verified backup retained at \\?\C:\Users\cxk\AppData\Roaming\dev.aurafolio.folio\backups\dsh-upgrades\dsh-1798356202339-0 (48196 files, 4735313016 bytes, sha256 0fa73b3b68f5b394060ea13d9e8188ce88a271f48cc20e7011029e7063270adb)
[1798356927] profile migration: removed 1 retired dependencies, 0 selections, 1 links; 0 items need attention
[1798356930] official profile ready: 1 linked entries, false created
[1798356930] Folio default official bundles: one-time choice already recorded
[1798356930] official Host Node heap limit set to 6400 MiB from 16049 MiB physical RAM
[1798356931] spawned launcher-owned official dsh web host
[1798356940] official Host reported ready on loopback port 22484; opening official UI
[1798367543] starting Folio 0.3.6; log directory set
[1798367543] app data: C:\Users\cxk\AppData\Roaming\dev.aurafolio.folio; resources: \\?\C:\Users\cxk\AppData\Local\Folio
[1798367544] tray ready: show, phone remote, startup choice, close-behavior reset, local diagnostics, manual signed updates, quit
[1798367544] starting Folio 0.3.6 launch 1
[1798367548] profile migration: removed 1 retired dependencies, 0 selections, 0 links; 0 items need attention
[1798367552] official profile ready: 1 linked entries, false created
[1798367552] Folio default official bundles: one-time choice already recorded
[1798367553] official Host Node heap limit set to 6400 MiB from 16049 MiB physical RAM
[1798367553] spawned launcher-owned official dsh web host
[1798367597] official Host reported ready on loopback port 61092; opening official UI
[1798368516] starting Folio 0.3.7; log directory set
[1798368516] app data: C:\Users\cxk\AppData\Roaming\dev.aurafolio.folio; resources: \\?\C:\Users\cxk\AppData\Local\Folio
[1798368516] tray ready: show, phone remote, startup choice, close-behavior reset, local diagnostics, manual signed updates, quit
[1798368516] starting Folio 0.3.7 launch 1
[1798368521] starting pinned DSH update 0.3.0-rc.4 -> 0.4.0-rc.1 while booting Folio 0.3.7
[1798368521] DSH upgrade requested: 0.3.0-rc.4 -> 0.4.0-rc.1 via npm prefix \\?\E:\software\npmlocal\node_global
[1798369281] DSH upgraded 0.3.0-rc.4 -> 0.4.0-rc.1; verified backup retained at \\?\C:\Users\cxk\AppData\Roaming\dev.aurafolio.folio\backups\dsh-upgrades\dsh-1798368522116-0 (48199 files, 4735629208 bytes, sha256 048d48dd43f4df91fd468e126e6dc7bf9211a4a89c3893184815303ec8b41c82)
[1798369281] profile migration: removed 1 retired dependencies, 0 selections, 1 links; 0 items need attention
[1798369284] official profile ready: 1 linked entries, false created
[1798369284] Folio default official bundles: one-time choice already recorded
[1798369286] official Host Node heap limit set to 6400 MiB from 16049 MiB physical RAM
[1798369286] spawned launcher-owned official dsh web host
[1798369295] official Host reported ready on loopback port 60089; opening official UI
```
