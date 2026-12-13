# AuraFolio · switch the machine to the next dsh baseline (global dsh + profile).
#
# Why this shape: on a machine where the Node installation directory is not writable
# by the current user (a machine-wide install with a read-only ACL), renaming or
# replacing that directory fails with "access denied" — and a rollback that guesses
# otherwise can start deleting the live Node tree. So this script never writes into
# the Node home. It stages a second Node, installs the new dsh into the (writable)
# npm global prefix, and pins the three `dsh` shims to the staged Node. Rollback is
# a shim restore plus one `npm i -g` of the previous dsh.
#
# Prerequisite: the AuraFolio window must be closed (its dsh child holds files and
# would be restarted mid-swap). Pass -Force to stop it here; -DelaySeconds lets a
# detached caller schedule the swap after its own turn has finished answering.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\upgrade-dsh.ps1 -DryRun
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\upgrade-dsh.ps1 -Force -Restart -DelaySeconds 120
#
# Rollback: shims are copied aside before they are rewritten; the previous dsh
# version is read from `dsh --version` (not from known-good.json, which may already
# name the target) and reinstalled on failure.
param(
  [string]$NodeVersion = '24.22.3',
  [string]$DshVersion = '0.3.0-rc.1',
  [string]$NodeStageRoot = '',
  [string]$StageRoot = '',
  [string]$DshHome = (Join-Path $env:USERPROFILE '.dsh'),
  [string]$Profile = 'aurafolio',
  [string]$Dist = '',
  [string]$AuraFolioCmd = '',
  [switch]$Force,
  [switch]$Restart,
  [switch]$SkipDist,
  [switch]$SkipBootCheck,
  [switch]$MigrateConfig,
  [int]$DelaySeconds = 0,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$log = [System.Collections.Generic.List[string]]::new()
function Say([string]$line) { $log.Add($line); Write-Host $line }
function Fail([string]$why) { throw $why }
function Restart-App {
  if (-not $Restart) { return }
  if (Test-Path $AuraFolioCmd) { Start-Process $AuraFolioCmd | Out-Null; Say "relaunched $AuraFolioCmd" }
  else { Say "not relaunched (missing): $AuraFolioCmd" }
}

$repoRoot = Split-Path $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Dist)) { $Dist = Join-Path $repoRoot 'dist\AuraFolio' }
if ([string]::IsNullOrWhiteSpace($AuraFolioCmd)) { $AuraFolioCmd = Join-Path $Dist 'AuraFolio.cmd' }
if ([string]::IsNullOrWhiteSpace($NodeStageRoot)) {
  # Normalize: `E:\software\nodejs\..` works but bakes a path through a directory
  # this script never touches; keep the shim readable.
  $NodeStageRoot = [System.IO.Path]::GetFullPath((Join-Path (Split-Path (Get-Command node).Source) '..'))
}
if ([string]::IsNullOrWhiteSpace($StageRoot)) { $StageRoot = Join-Path $NodeStageRoot '_dl' }

# --- 0. sanity ---------------------------------------------------------------
$dshShim = (Get-Command dsh -ErrorAction SilentlyContinue).Source
if (-not $dshShim) { Fail 'dsh is not on PATH' }
$prefix = Split-Path $dshShim
$knownGood = Get-Content (Join-Path $PSScriptRoot '..\launcher\known-good.json') -Raw | ConvertFrom-Json
$oldDsh = (& dsh --version 2>$null) -join ''
if ([string]::IsNullOrWhiteSpace($oldDsh)) { $oldDsh = $knownGood.dsh }
$oldDsh = $oldDsh.Trim()
$nodeExe = Join-Path $NodeStageRoot "node-v$NodeVersion\node.exe"

Say '== AuraFolio dsh upgrade (shim-pinned) =='
Say "npm prefix: $prefix"
Say "node stage: $NodeStageRoot\node-v$NodeVersion"
Say "from: dsh $oldDsh"
Say "to:   dsh $DshVersion (node $NodeVersion)"
Say "home: $DshHome  profile: $Profile"
Say "dist: $Dist"
if ($DryRun) { Say 'dry run: nothing will be changed' }

if ($DelaySeconds -gt 0 -and -not $DryRun) {
  Say "waiting $DelaySeconds s before touching the running app"
  Start-Sleep -Seconds $DelaySeconds
}

# --- 0b. stop the app and its dsh children -----------------------------------
$running = Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -in @('node.exe', 'electron.exe', 'AuraFolio.exe') -and
    $_.CommandLine -and ($_.CommandLine -match 'dsh' -or $_.CommandLine -match 'AuraFolio' -or $_.CommandLine -match 'aura-folio')
  } | Sort-Object { if ($_.Name -eq 'node.exe') { 1 } else { 0 } }
if ($running -and -not $Force) {
  $running | ForEach-Object { Say ("running: pid {0} {1}" -f $_.ProcessId, ($_.CommandLine.Substring(0, [Math]::Min(140, $_.CommandLine.Length)))) }
  if (-not $DryRun) { Fail 'dsh is running. Close the AuraFolio window (or pass -Force) and run again.' }
  Say 'dry run: a real run would refuse until these processes are closed (or -Force).'
}
if ($running -and $Force) {
  Say "stopping $($running.Count) dsh/AuraFolio process(es) (-Force): shell first, then node"
  if (-not $DryRun) {
    $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 3
    $left = Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('node.exe', 'electron.exe', 'AuraFolio.exe') -and $_.CommandLine -and $_.CommandLine -match 'dsh|AuraFolio|aura-folio' }
    if ($left) { Fail ("still running after stop: " + (($left | ForEach-Object { $_.ProcessId }) -join ', ')) }
  }
}

# --- 0c. repack dist ---------------------------------------------------------
# 0.3.0 resolves a bundle row from the bundle's own package, so a dist built under
# 0.2.2 (bundle declares its siblings as `dependencies`) fails at boot.
if (-not $SkipDist -and (Test-Path $Dist)) {
  Say "repacking dist: $Dist"
  if (-not $DryRun) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'package.ps1') -Root $repoRoot -Dist $Dist
    if ($LASTEXITCODE -ne 0) { Fail "package.ps1 failed with $LASTEXITCODE" }
  }
} elseif (-not $SkipDist) {
  Say "dist not found at $Dist; skipping repack"
}

# --- 1. stage Node (never touches the installed one) -------------------------
if (-not (Test-Path $nodeExe)) {
  $zip = Join-Path $StageRoot "node-v$NodeVersion-win-x64.zip"
  $stage = Join-Path $StageRoot "node-v$NodeVersion-extract"
  New-Item -ItemType Directory -Force $StageRoot | Out-Null
  if (-not (Test-Path $zip) -or (Get-Item $zip).Length -lt 20MB) {
    Say "downloading node $NodeVersion"
    if (-not $DryRun) { Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-win-x64.zip" -OutFile $zip -UseBasicParsing }
  }
  if (-not $DryRun) {
    $sums = (Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" -UseBasicParsing).Content
    $want = ($sums -split "`n" | Where-Object { $_ -match [regex]::Escape("node-v$NodeVersion-win-x64.zip") }) -split '\s+' | Select-Object -First 1
    $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
    if ($want -and $got -ne $want.ToLower()) { Fail "sha256 mismatch for node zip" }
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    New-Item -ItemType Directory -Force $stage | Out-Null
    tar -xf $zip -C $stage --strip-components=1
    Move-Item -Path $stage -Destination (Join-Path $NodeStageRoot "node-v$NodeVersion")
  }
}
if (-not $DryRun) {
  $v = (& $nodeExe -v).Trim()
  if ($v -ne "v$NodeVersion") { Fail "staged node reports $v" }
  Say "staged node: $v"
}

# --- preflight: profile config keys that a newer dsh removed --------------------
# `--dump-config` composes patches but never validates plugin config, so it exits 0
# on a profile that then fails at boot with a ValidationError. These two removals
# are fatal in 0.3.0 and cost a manual repair when missed:
#   agent-loop      config.agents: []      -> schema now requires null
#   llm-deepseek    imageMaxBytes          -> imageTargetBytes
# A profile that still carries them boots into "1 required plugin did not
# activate" and the user sees a dead window.
function Get-RemovedConfigHits {
  $files = @(
    (Join-Path $DshHome "profiles\$Profile\cordis.patch.yml"),
    (Join-Path $DshHome "profiles\$Profile\cordis.yml")
  ) | Where-Object { Test-Path $_ }
  $hits = @()
  foreach ($f in $files) {
    $lines = Get-Content $f
    for ($i = 0; $i -lt $lines.Count; $i++) {
      $t = $lines[$i].Trim()
      if ($t -eq 'agents: []') { $hits += [pscustomobject]@{ file = $f; line = $i + 1; kind = 'agents'; text = $t } }
      elseif ($t -match '^imageMaxBytes:') { $hits += [pscustomobject]@{ file = $f; line = $i + 1; kind = 'imageMaxBytes'; text = $t } }
      elseif ($t -match '^frameEvents:') { $hits += [pscustomobject]@{ file = $f; line = $i + 1; kind = 'frameEvents'; text = $t } }
      elseif ($t -match 'sessionActivities:') { $hits += [pscustomobject]@{ file = $f; line = $i + 1; kind = 'sessionActivities'; text = $t } }
    }
  }
  , $hits
}
function Invoke-ConfigMigration($hits) {
  foreach ($group in ($hits | Group-Object file)) {
    $f = $group.Name
    Copy-Item $f "$f.bak-$stamp" -Force
    $lines = [System.Collections.Generic.List[string]](Get-Content $f)
    foreach ($h in ($group.Group | Sort-Object line -Descending)) {
      if ($h.kind -eq 'agents') {
        # drop the empty key; an empty `config:` map left behind is still valid YAML
        $lines.RemoveAt($h.line - 1)
      } elseif ($h.kind -eq 'imageMaxBytes') {
        $value = ($h.text -replace '^imageMaxBytes:\s*', '')
        $lines[$h.line - 1] = ($lines[$h.line - 1] -replace '^(\s*)imageMaxBytes:', "`$1imageTargetBytes:") + ''
      }
    }
    Set-Content -Path $f -Value $lines -Encoding UTF8
    Say "migrated $f (backup $f.bak-$stamp)"
  }
}

# --- 0d. profile config preflight --------------------------------------------
$hits = Get-RemovedConfigHits
if ($hits.Count -gt 0) {
  $hits | ForEach-Object { Say ("removed-key: {0}:{1}  {2}" -f $_.file, $_.line, $_.text) }
  if ($MigrateConfig) {
    if (-not $DryRun) { Invoke-ConfigMigration $hits } else { Say 'dry run: would migrate these keys' }
  } else {
    Fail 'profile config still carries keys this dsh removed (agents: [] / imageMaxBytes / frameEvents / sessionActivities). Re-run with -MigrateConfig.'
  }
} else {
  Say 'profile config: no removed keys'
}

# --- 2. back up the shims, install dsh --------------------------------------
$backup = Join-Path $StageRoot "shim-backup-$stamp"
if (-not $DryRun) {
  New-Item -ItemType Directory -Force $backup | Out-Null
  foreach ($n in 'dsh.cmd', 'dsh.ps1', 'dsh') {
    if (Test-Path (Join-Path $prefix $n)) { Copy-Item (Join-Path $prefix $n) (Join-Path $backup $n) -Force }
  }
  Say "shims backed up: $backup"
}
$manifest = [ordered]@{ startedAt = (Get-Date).ToString('s'); oldDsh = $oldDsh; target = $DshVersion; shimBackup = $backup; steps = @() }
$done = [System.Collections.Generic.List[string]]::new()
try {
  if ($DryRun) {
    Say 'dry run: would npm i -g the new dsh, rewrite shims, relink the profile, verify, relaunch.'
    Say 'done (dry run)'
    return
  }

  $npmCli = Join-Path $NodeStageRoot "node-v$NodeVersion\node_modules\npm\bin\npm-cli.js"
  & $nodeExe $npmCli install -g "@deepseek-ai/dsh@$DshVersion" --no-audit --no-fund --loglevel=error --engine-strict=false
  if ($LASTEXITCODE -ne 0) { Fail "npm install -g dsh@$DshVersion failed with $LASTEXITCODE" }
  $done.Add('dsh-installed')
  $pkgVersion = (Get-Content (Join-Path $prefix 'node_modules\@deepseek-ai\dsh\package.json') -Raw | ConvertFrom-Json).version
  if ($pkgVersion -ne $DshVersion) { Fail "installed dsh package reports $pkgVersion" }
  Say "installed dsh package: $pkgVersion"

  # Pin the three shims to the staged Node. `dsh` is launched by the Electron
  # launcher through the .cmd shim on PATH.
  $cmdShim = @"
@ECHO off
"$nodeExe" "%~dp0node_modules\@deepseek-ai\dsh\lib\bin.js" %*
"@
  Set-Content -Path (Join-Path $prefix 'dsh.cmd') -Value $cmdShim -Encoding ASCII
  $ps1Shim = @"
#!/usr/bin/env pwsh
& "$nodeExe" "`$PSScriptRoot/node_modules/@deepseek-ai/dsh/lib/bin.js" @args
exit `$LASTEXITCODE
"@
  Set-Content -Path (Join-Path $prefix 'dsh.ps1') -Value $ps1Shim -Encoding UTF8
  $shShim = "#!/bin/sh`nexec `"$($nodeExe -replace '\\','/')`" `"`$(dirname `"`$0`")/node_modules/@deepseek-ai/dsh/lib/bin.js`" `"`$@`"`n"
  Set-Content -Path (Join-Path $prefix 'dsh') -Value $shShim -Encoding ASCII -NoNewline
  $done.Add('shims-pinned')
  Say 'shims pinned to the staged node'

  $ver = (& (Join-Path $prefix 'dsh.cmd') --version) -join ''
  if ($ver -notmatch [regex]::Escape($DshVersion)) { Fail "dsh --version reports '$ver'" }
  Say "dsh now: $ver"

  # --- 3. relink the profile against the new dsh ---------------------------
  $profileDir = Join-Path $DshHome "profiles\$Profile"
  if (-not (Test-Path (Join-Path $profileDir 'package.json'))) { Fail "profile not found: $profileDir" }
  Push-Location $profileDir
  try { & pnpm install --reporter=silent } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { Fail "pnpm install in $profileDir failed with $LASTEXITCODE" }
  $done.Add('profile-relinked')
  Say 'profile relinked'

  # --- 4. verify ------------------------------------------------------------
  $dump = & (Join-Path $prefix 'dsh.cmd') --profile $Profile --dump-config 2>&1
  if ($LASTEXITCODE -ne 0) { Fail "dump-config failed with $LASTEXITCODE" }
  $rows = ($dump | Select-String '@aurafolio/').Count
  if ($rows -lt 9) { Fail "dump-config lists only $rows @aurafolio rows (expected 9+)" }
  $skipped = ($dump | Select-String 'skipping profile bundle').Count
  if ($skipped -gt 0) { Fail "dump-config reports $skipped skipped bundle(s)" }
  $done.Add('verified')
  Say "verified: $rows @aurafolio rows, 0 skipped bundles"

  # --- 5. boot check --------------------------------------------------------
  # `--dump-config` composes the tree but does NOT validate plugin config, so it
  # exits 0 on a profile that then dies with "required plugin did not activate".
  # Boot the profile for real, on its own loopback address, and require the web
  # URL line. The app is still stopped at this point, so nothing competes.
  if (-not $SkipBootCheck) {
    $oldHome = $env:DSH_HOME
    $env:DSH_HOME = $DshHome
    $bout = Join-Path $StageRoot "bootcheck-$stamp.out.log"
    $berr = Join-Path $StageRoot "bootcheck-$stamp.err.log"
    Remove-Item $bout, $berr -Force -ErrorAction SilentlyContinue
    $binJs = Join-Path $prefix 'node_modules\@deepseek-ai\dsh\lib\bin.js'
    $bp = Start-Process -FilePath $nodeExe -ArgumentList @($binJs, '--profile', $Profile, '--host', '127.0.0.4', '--port', '0', '--no-open') `
      -RedirectStandardOutput $bout -RedirectStandardError $berr -PassThru -WindowStyle Hidden
    $bootOk = $false
    for ($i = 0; $i -lt 90; $i++) {
      Start-Sleep -Seconds 1
      if ((Get-Content $bout -Raw -ErrorAction SilentlyContinue) -match 'dsh web: ') { $bootOk = $true; break }
      if ($bp.HasExited) { break }
    }
    if (-not $bp.HasExited) { Stop-Process -Id $bp.Id -Force -ErrorAction SilentlyContinue }
    $env:DSH_HOME = $oldHome
    if (-not $bootOk) {
      $newest = Get-ChildItem (Join-Path $DshHome 'logs') -Filter 'startup-*.log' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
      $detail = ''
      if ($newest) {
        $raw = Get-Content $newest.FullName -Raw
        $idx = $raw.IndexOf('Failed plugins')
        $detail = if ($idx -ge 0) { $raw.Substring($idx, [Math]::Min(1500, $raw.Length - $idx)) } else { $raw.Substring(0, [Math]::Min(1500, $raw.Length)) }
      } else {
        $detail = (Get-Content $berr -Raw -ErrorAction SilentlyContinue)
      }
      Fail ("profile boot check failed (the app would open a dead window).`n" + $detail)
    }
    $done.Add('boot-checked')
    Say 'boot check: profile served a web URL with no failed plugin'
  }
} catch {
  Say "FAILED: $($_.Exception.Message)"
  Say "rolling back: restore shims + reinstall dsh $oldDsh"
  if (Test-Path $backup) { foreach ($n in 'dsh.cmd', 'dsh.ps1', 'dsh') { if (Test-Path (Join-Path $backup $n)) { Copy-Item (Join-Path $backup $n) (Join-Path $prefix $n) -Force } } }
  $npmCli = Join-Path $NodeStageRoot "node-v$NodeVersion\node_modules\npm\bin\npm-cli.js"
  $oldNodeExe = (Split-Path (Get-Command node).Source)
  if ((Test-Path $npmCli) -and (Test-Path $oldNodeExe)) {
    & $oldNodeExe $npmCli install -g "@deepseek-ai/dsh@$oldDsh" --no-audit --no-fund --loglevel=error --engine-strict=false
    Say "reinstalled dsh $oldDsh"
  }
  Restart-App
  throw
} finally {
  $manifest.steps = $done
  $manifest.finishedAt = (Get-Date).ToString('s')
  $manifest | ConvertTo-Json | Set-Content (Join-Path $StageRoot "upgrade-dsh-$stamp.json") -Encoding UTF8
}

Say "done: dsh $DshVersion pinned to node $NodeVersion"
Restart-App
