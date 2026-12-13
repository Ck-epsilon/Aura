# AuraFolio · switch the machine to the next dsh baseline (Node + global dsh + profile).
#
# Why a script: the swap touches three coupled things (Node runtime, global dsh,
# profile links). Doing it by hand leaves partial states that only show up at the
# next launch. Every step below verifies before it continues and rolls back the
# whole chain on failure.
#
# Prerequisite: no dsh process may be running — Windows keeps node.exe locked while
# it runs, and the AuraFolio window holds a dsh child. Close the app first, or pass
# -Force to have this script close it (it only stops; it does not save anything).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\upgrade-dsh.ps1 -DryRun
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\upgrade-dsh.ps1 -Restart
#
# Rollback: the previous Node directory is renamed aside (never deleted), the old
# dsh version is reinstalled from known-good.json, and the profile is relinked.
param(
  [string]$NodeVersion = '24.22.3',
  [string]$DshVersion = '0.3.0-rc.1',
  [string]$NodeHome = '',
  [string]$StageRoot = '',
  [string]$DshHome = (Join-Path $env:USERPROFILE '.dsh'),
  [string]$Profile = 'aurafolio',
  [string]$AuraFolioCmd = '',
  [string]$Dist = '',
  [switch]$Force,
  [switch]$Restart,
  [switch]$SkipDist,
  [int]$DelaySeconds = 0,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
# Defaults are derived, not hard-coded: the machine that runs this only has to
# have `node` on PATH and the launcher on disk next to this script.
if ([string]::IsNullOrWhiteSpace($NodeHome)) { $NodeHome = Split-Path (Get-Command node).Source }
if ([string]::IsNullOrWhiteSpace($StageRoot)) { $StageRoot = Join-Path (Split-Path $NodeHome) '_dl' }
if ([string]::IsNullOrWhiteSpace($AuraFolioCmd)) { $AuraFolioCmd = Join-Path $PSScriptRoot '..\dist\AuraFolio\AuraFolio.cmd' }
$repoRoot = Split-Path $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Dist)) { $Dist = Join-Path $repoRoot 'dist\AuraFolio' }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$log = [System.Collections.Generic.List[string]]::new()
function Say([string]$line) { $log.Add($line); Write-Host $line }
function Fail([string]$why) { throw $why }
function Restart-App {
  if (-not $Restart) { return }
  if (Test-Path $AuraFolioCmd) { Start-Process $AuraFolioCmd | Out-Null; Say "relaunched $AuraFolioCmd" }
  else { Say "not relaunched: $AuraFolioCmd not found" }
}

# A detached caller may schedule the swap: wait out the delay before touching the
# running processes, so the turn that launched this script can finish answering.
if ($DelaySeconds -gt 0 -and -not $DryRun) {
  Say "waiting $DelaySeconds s before touching the running app"
  Start-Sleep -Seconds $DelaySeconds
}

# --- 0. sanity ---------------------------------------------------------------
$knownGood = Get-Content (Join-Path $PSScriptRoot '..\launcher\known-good.json') -Raw | ConvertFrom-Json
# What is installed now (not what the repo expects): known-good.json may already
# name the target while the machine still runs the previous release.
$oldDsh = (& dsh --version 2>$null) -join ''
if ([string]::IsNullOrWhiteSpace($oldDsh)) { $oldDsh = $knownGood.dsh }
$oldDsh = $oldDsh.Trim()
Say "== AuraFolio dsh upgrade =="
Say "node:  $NodeHome"
Say "from:  dsh $oldDsh"
Say "to:    dsh $DshVersion (node $NodeVersion)"
Say "home:  $DshHome  profile: $Profile"
if ($DryRun) { Say 'dry run: nothing will be changed' }

# Refuse a path we did not mean to touch (deleting/renaming the wrong directory is
# the one unrecoverable mistake here).
$nodeHomeFull = [System.IO.Path]::GetFullPath($NodeHome).TrimEnd('\')
if ((Split-Path $nodeHomeFull -Leaf) -ne 'nodejs') { Fail "unexpected NodeHome: $nodeHomeFull (it must be the directory npm installed under, named 'nodejs')" }
if (-not (Test-Path (Join-Path $nodeHomeFull 'node.exe'))) { Fail "no node.exe under $nodeHomeFull" }

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -and ($_.CommandLine -match 'dsh' -or $_.CommandLine -match 'AuraFolio') }
if ($running -and -not $Force) {
  $running | ForEach-Object { Say ("running: pid {0} {1}" -f $_.ProcessId, ($_.CommandLine.Substring(0, [Math]::Min(140, $_.CommandLine.Length)))) }
  if (-not $DryRun) { Fail 'dsh is running. Close the AuraFolio window (or pass -Force) and run again.' }
  Say 'dry run: a real run would refuse until these processes are closed (or -Force).'
}
if ($running -and $Force) {
  Say "stopping $($running.Count) dsh/AuraFolio process(es) (-Force)"
  if (-not $DryRun) { $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } ; Start-Sleep -Seconds 3 }
}

# --- 0b. repack dist first ---------------------------------------------------
# The 0.3.0 loader resolves a bundle row from the bundle's own package, so a dist
# built under 0.2.2 (bundle declares its siblings as `dependencies`) fails with
# "N entries did not activate" on 0.3.0. Rebuilding before the swap keeps the
# launcher's package bytes and the loader's rule in step.
if (-not $SkipDist -and (Test-Path $Dist)) {
  Say "repacking dist: $Dist"
  if (-not $DryRun) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'package.ps1') -Root $repoRoot -Dist $Dist
    if ($LASTEXITCODE -ne 0) { Fail "package.ps1 failed with $LASTEXITCODE" }
  }
} elseif (-not $SkipDist) {
  Say "dist not found at $Dist; skipping repack (packages/ is still the source of truth)"
}

# --- 1. stage Node -----------------------------------------------------------
$zip = Join-Path $StageRoot "node-v$NodeVersion-win-x64.zip"
$stage = Join-Path $StageRoot "node-v$NodeVersion-extract"
if (-not (Test-Path $StageRoot)) { New-Item -ItemType Directory -Force $StageRoot | Out-Null }
if (-not (Test-Path $zip) -or (Get-Item $zip).Length -lt 20MB) {
  Say "downloading node $NodeVersion"
  if (-not $DryRun) { Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-win-x64.zip" -OutFile $zip -UseBasicParsing }
}
if (-not $DryRun) {
  $sums = (Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" -UseBasicParsing).Content
  $want = ($sums -split "`n" | Where-Object { $_ -match [regex]::Escape("node-v$NodeVersion-win-x64.zip") }) -split '\s+' | Select-Object -First 1
  $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($want -and $got -ne $want.ToLower()) { Fail "sha256 mismatch for node zip (want $want, got $got)" }
  if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
  New-Item -ItemType Directory -Force $stage | Out-Null
  tar -xf $zip -C $stage --strip-components=1
  $stagedNode = Join-Path $stage 'node.exe'
  if (-not (Test-Path $stagedNode)) { Fail 'staged node.exe missing' }
  $v = (& $stagedNode -v).Trim()
  if ($v -ne "v$NodeVersion") { Fail "staged node reports $v" }
  Say "staged node: $v"
}

# --- 2. state to roll back to ------------------------------------------------
$oldNodeDir = "$nodeHomeFull.bak-$stamp"
$manifest = [ordered]@{
  startedAt = (Get-Date).ToString('s')
  oldNode   = (& (Join-Path $nodeHomeFull 'node.exe') -v).Trim()
  oldDsh    = $oldDsh
  backupDir = $oldNodeDir
  steps     = @()
}

if ($DryRun) {
  Say 'dry run: would rename the current Node aside, install the staged one, npm i -g the new dsh, relink the profile, verify dump-config.'
  Say 'done (dry run)'
  return
}

$done = [System.Collections.Generic.List[string]]::new()
try {
  # --- 3. swap Node ---------------------------------------------------------
  Rename-Item -Path $nodeHomeFull -NewName (Split-Path $oldNodeDir -Leaf)
  $done.Add('node-renamed')
  Say "old node kept at $oldNodeDir"
  Move-Item -Path $stage -Destination $nodeHomeFull
  $done.Add('node-installed')
  $nodeExe = Join-Path $nodeHomeFull 'node.exe'
  $nowNode = (& $nodeExe -v).Trim()
  if ($nowNode -ne "v$NodeVersion") { Fail "installed node reports $nowNode" }
  Say "node now: $nowNode  (rollback: rename $oldNodeDir back to nodejs)"

  # --- 4. global dsh --------------------------------------------------------
  $npm = Join-Path $nodeHomeFull 'node_modules\npm\bin\npm-cli.js'
  $env:PATH = "$nodeHomeFull;" + $env:PATH
  & $nodeExe $npm install -g "@deepseek-ai/dsh@$DshVersion" --no-audit --no-fund --loglevel=error
  if ($LASTEXITCODE -ne 0) { Fail "npm install -g dsh@$DshVersion failed with $LASTEXITCODE" }
  $done.Add('dsh-installed')
  $ver = (& dsh --version) -join ''
  if ($ver -notmatch [regex]::Escape($DshVersion)) { Fail "dsh --version reports '$ver'" }
  Say "dsh now: $ver"

  # --- 5. relink the profile against the new dsh ----------------------------
  $profileDir = Join-Path $DshHome "profiles\$Profile"
  if (-not (Test-Path (Join-Path $profileDir 'package.json'))) { Fail "profile not found: $profileDir" }
  Push-Location $profileDir
  try { & pnpm install --reporter=silent } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { Fail "pnpm install in $profileDir failed with $LASTEXITCODE" }
  $done.Add('profile-relinked')
  Say 'profile relinked'

  # --- 6. verify ------------------------------------------------------------
  $dump = & dsh --profile $Profile --dump-config 2>&1
  if ($LASTEXITCODE -ne 0) { Fail "dsh --profile $Profile --dump-config failed with $LASTEXITCODE" }
  $rows = ($dump | Select-String '@aurafolio/').Count
  if ($rows -lt 9) { Fail "dump-config lists only $rows @aurafolio rows (expected 9+)" }
  $skipped = ($dump | Select-String 'skipping profile bundle').Count
  if ($skipped -gt 0) { Fail "dump-config reports $skipped skipped bundle(s)" }
  $done.Add('verified')
  Say "verified: $rows @aurafolio rows, 0 skipped bundles"
} catch {
  Say "FAILED: $($_.Exception.Message)"
  Say "rolling back $($done -join ', ')"
  # profile relink is content-addressed; no data to undo there.
  if (Test-Path $nodeHomeFull) { Remove-Item $nodeHomeFull -Recurse -Force }
  if (Test-Path $oldNodeDir) { Rename-Item -Path $oldNodeDir -NewName 'nodejs' }
  $npmOld = Join-Path $nodeHomeFull 'node_modules\npm\bin\npm-cli.js'
  if (Test-Path $npmOld) {
    & (Join-Path $nodeHomeFull 'node.exe') $npmOld install -g "@deepseek-ai/dsh@$oldDsh" --no-audit --no-fund --loglevel=error
  }
  Say 'rolled back to the previous Node and dsh; see the failure message above.'
  Restart-App
  throw
} finally {
  $manifest.steps = $done
  $manifest.finishedAt = (Get-Date).ToString('s')
  $manifest | ConvertTo-Json | Set-Content (Join-Path $StageRoot "upgrade-dsh-$stamp.json") -Encoding UTF8
}

Say "done: node $(  (& (Join-Path $nodeHomeFull 'node.exe') -v).Trim() )  dsh $DshVersion"
Restart-App
