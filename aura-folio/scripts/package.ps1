# AuraFolio packaging: source tree -> dist/AuraFolio (portable).
#
# Single source of truth: packages/ is the code; dist is a copy. Running this
# after every change is what keeps a verification run from testing stale bytes
# (see evidence/M4-persistence-defect.md).
#
# The Electron runtime is copied only when missing: a running AuraFolio holds
# files inside runtime/, and wiping the folder would fail (and would break the
# instance the user is working in). Updates replace app/ and packages/ only,
# which is exactly what the next launch picks up.
param(
  [string]$Root = 'E:\workspaces\aura-folio',
  [string]$Dist = 'E:\workspaces\aura-folio\dist\AuraFolio'
)

$ErrorActionPreference = 'Stop'
# Derived, never hand-maintained: adding a directory under packages/ used to require
# editing this list AND the launcher's copy, and forgetting one shipped an app that
# crashed at load ("Cannot find module './unread-store'" was the launcher-file form
# of the same bug). `context` stays excluded: it is the retired memory tool package.
$packages = Get-ChildItem (Join-Path $Root 'packages') -Directory |
  Where-Object { $_.Name -ne 'context' -and $_.Name -notlike '*.bak*' -and (Test-Path (Join-Path $_.FullName 'package.json')) } |
  Select-Object -ExpandProperty Name
# Product version: one source of truth, the same field CI reads to name the zips.
$ProductVersion = (Get-Content (Join-Path $Root 'launcher\package.json') -Raw | ConvertFrom-Json).version

Write-Host "== AuraFolio package =="
Write-Host "root: $Root"
Write-Host "dist: $Dist"
Write-Host "version: $ProductVersion"

New-Item -ItemType Directory -Force -Path (Join-Path $Dist 'app'), (Join-Path $Dist 'runtime'), (Join-Path $Dist 'packages') | Out-Null
# Replace only the parts that are ours; never delete runtime/ (may be in use).
foreach ($folder in 'app', 'packages') {
  $target = Join-Path $Dist $folder
  if (Test-Path $target) { Remove-Item $target -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $target | Out-Null
}

# 1. launcher app — every launcher module, not a hand-maintained list: this list
#    already drifted once (unread-store.js was added but never copied, and the app
#    crashed at load with "Cannot find module './unread-store'").
Get-ChildItem (Join-Path $Root 'launcher') -File -Filter '*.js' | ForEach-Object {
  Copy-Item $_.FullName (Join-Path $Dist 'app') -Force
}
Copy-Item (Join-Path $Root 'launcher\platform') (Join-Path $Dist 'app\platform') -Recurse -Force
# The one runtime dependency (dependency-free QR generator); the rest of the
# launcher runs on Electron built-ins only.
$vendor = Join-Path $Dist 'app\node_modules'
New-Item -ItemType Directory -Force -Path $vendor | Out-Null
Copy-Item (Join-Path $Root 'launcher\node_modules\qrcode-svg') (Join-Path $vendor 'qrcode-svg') -Recurse -Force
Copy-Item (Join-Path $Root 'launcher\package.json') (Join-Path $Dist 'app') -Force
Copy-Item (Join-Path $Root 'launcher\known-good.json') (Join-Path $Dist 'app') -Force
if (Test-Path (Join-Path $Root 'launcher\extra-plugins.json')) {
  Copy-Item (Join-Path $Root 'launcher\extra-plugins.json') (Join-Path $Dist 'app') -Force
}
Copy-Item (Join-Path $Root 'launcher\ui') (Join-Path $Dist 'app\ui') -Recurse -Force
if (Test-Path (Join-Path $Root 'launcher\assets')) {
  # cloudflared and Caddy are shipped as resources/<tool>/<platform>-<arch>, not
  # as launcher assets, so the portable dist and the electron-builder zip agree
  # on one layout (and the app payload does not carry duplicate copies).
  $assetsTarget = Join-Path $Dist 'app\assets'
  New-Item -ItemType Directory -Force -Path $assetsTarget | Out-Null
  Get-ChildItem (Join-Path $Root 'launcher\assets') -Force |
    Where-Object { $_.Name -ne 'cloudflared' -and $_.Name -ne 'caddy' } |
    Copy-Item -Destination $assetsTarget -Recurse -Force
}
$bundledCloudflared = Join-Path $Root 'launcher\assets\cloudflared\win32-x64\cloudflared.exe'
if (Test-Path $bundledCloudflared) {
  $cloudflaredTarget = Join-Path $Dist 'resources\cloudflared\win32-x64'
  New-Item -ItemType Directory -Force -Path $cloudflaredTarget | Out-Null
  Copy-Item $bundledCloudflared (Join-Path $cloudflaredTarget 'cloudflared.exe') -Force
} else {
  Write-Host 'cloudflared: not staged; phone access will download it on first use (run: node scripts/prepare-cloudflared.cjs win32-x64)'
}
$bundledCaddy = Join-Path $Root 'launcher\assets\caddy\win32-x64\caddy.exe'
if (-not (Test-Path $bundledCaddy)) {
  throw "Caddy missing: $bundledCaddy (run: node scripts/prepare-caddy.cjs win32-x64)"
}
$caddySource = Split-Path $bundledCaddy -Parent
$caddyTarget = Join-Path $Dist 'resources\caddy\win32-x64'
New-Item -ItemType Directory -Force -Path $caddyTarget | Out-Null
Copy-Item (Join-Path $caddySource '*') $caddyTarget -Recurse -Force

# 2. electron runtime (only when the copy is missing)
$runtime = Join-Path $Root 'launcher\node_modules\electron\dist'
if (-not (Test-Path (Join-Path $runtime 'electron.exe'))) {
  throw "electron runtime missing: $runtime (run npm install in launcher/)"
}
if (-not (Test-Path (Join-Path $Dist 'runtime\electron.exe'))) {
  Copy-Item (Join-Path $runtime '*') (Join-Path $Dist 'runtime') -Recurse -Force
} else {
  Write-Host "runtime kept (already present)"
}

# 3. client packages
foreach ($name in $packages) {
  Copy-Item (Join-Path $Root "packages\$name") (Join-Path $Dist "packages\$name") -Recurse -Force
}

# 3b. receiver docs: same files (and same relative path) as resources/docs inside
# the electron-builder zip, so a local dist and a CI artifact carry one docs set.
$distDocs = Join-Path $Dist 'resources\docs'
# Clear first: a doc removed from the source must not survive as stale bytes here.
if (Test-Path $distDocs) { Remove-Item $distDocs -Recurse -Force }
New-Item -ItemType Directory -Force -Path $distDocs | Out-Null
foreach ($name in 'INSTALL-windows.md', 'IPV6.md', 'PRODUCT.md', 'THIRD-PARTY.md') {
  $source = Join-Path $Root "docs\$name"
  if (-not (Test-Path $source)) { throw "missing delivery doc: $source" }
  Copy-Item $source (Join-Path $distDocs $name) -Force
}

# 4. entry point
$cmd = @'
@echo off
rem AuraFolio portable launcher
set "AURAFOLIO_PACKAGES=%~dp0packages"
start "" "%~dp0runtime\electron.exe" "%~dp0app"
'@
Set-Content -Path (Join-Path $Dist 'AuraFolio.cmd') -Value $cmd -Encoding ASCII

# 5. build info (the settings page prints its own BUILD marker; this records the copy)
$settingsClient = Join-Path $Dist 'packages\settings\client.js'
$build = (Select-String -Path $settingsClient -Pattern 'const BUILD = (\d+)' | Select-Object -First 1).Matches.Groups[1].Value
$info = [ordered]@{
  product   = 'AuraFolio'
  version   = $ProductVersion
  builtAt   = (Get-Date).ToString('s')
  build     = $build
  dsh       = (Get-Content (Join-Path $Dist 'app\known-good.json') -Raw | ConvertFrom-Json).dsh
  electron  = (Get-Content (Join-Path $Root 'launcher\node_modules\electron\package.json') -Raw | ConvertFrom-Json).version
  packages  = $packages
}
$info | ConvertTo-Json | Set-Content -Path (Join-Path $Dist 'build-info.json') -Encoding UTF8

$size = (Get-ChildItem $Dist -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ("build: {0}  electron: {1}  size: {2:N1} MB" -f $build, $info.electron, ($size / 1MB))
Write-Host "done: $Dist"
