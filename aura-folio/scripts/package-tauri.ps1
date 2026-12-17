<#
.SYNOPSIS
  Produces the three AuraFolio (Tauri) distribution artifacts.

.DESCRIPTION
  - installer : launcher-tauri/target/release/bundle/nsis/*-setup.exe   (NSIS, per-user, WebView2 bootstrapper embedded)
  - bare exe  : launcher-tauri/target/release/aurafolio.exe             (source build output)
  - portable  : release/AuraFolio-tauri-<ver>-win-x64.zip               (exe + packages/ + docs/, no registry)

  The NSIS installer already carries packages/ and docs/ at its install root
  (bundle.resources). The portable zip mirrors that layout, so the same relative
  paths resolve whether the app was installed or unzipped.

.PARAMETER SkipBuild
  Reuse the existing target/release output instead of rebuilding.

.PARAMETER NoBundle
  Only produce the bare exe.
#>
param(
  [switch]$SkipBuild,
  [switch]$NoBundle
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$tauriDir = Join-Path $root 'launcher-tauri'
$ver = (Get-Content (Join-Path $tauriDir 'tauri.conf.json') -Raw | ConvertFrom-Json).version
$cargoBin = if ($env:CARGO_BIN) { $env:CARGO_BIN } else { 'E:\cargo\bin' }
if (Test-Path $cargoBin) { $env:PATH = "$cargoBin;$env:PATH" }

Write-Host "AuraFolio (Tauri) $ver"

if (-not $SkipBuild) {
  Push-Location $tauriDir
  try {
    if ($NoBundle) {
      npx --yes @tauri-apps/cli@2 build --no-bundle -- --locked
    } else {
      npx --yes @tauri-apps/cli@2 build -- --locked
    }
    if ($LASTEXITCODE -ne 0) { throw "tauri build failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
}

$exe = Join-Path $tauriDir 'target\release\aurafolio.exe'
if (-not (Test-Path $exe)) { throw "missing build output: $exe" }
Write-Host ("bare exe   : {0} ({1:N0} bytes)" -f $exe, (Get-Item $exe).Length)

if ($NoBundle) { return }

$nsis = Get-ChildItem (Join-Path $tauriDir 'target\release\bundle\nsis') -Filter '*-setup.exe' -ErrorAction SilentlyContinue
if ($nsis) {
  $installer = $nsis | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  Write-Host ("installer  : {0} ({1:N0} bytes)" -f $installer.FullName, $installer.Length)
} else {
  Write-Warning "no NSIS installer found; check bundle.targets"
}

# Portable: the same layout the installer produces (exe + packages/ + docs/ at root).
$release = Join-Path $root 'release'
$stage = Join-Path $release "AuraFolio-tauri-$ver-win-x64"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
Copy-Item $exe $stage
Copy-Item (Join-Path $root 'packages') (Join-Path $stage 'packages') -Recurse
Copy-Item (Join-Path $root 'docs') (Join-Path $stage 'docs') -Recurse
$cf = Join-Path $root 'launcher\assets\cloudflared\win32-x64\cloudflared.exe'
if (Test-Path $cf) {
  New-Item -ItemType Directory -Force -Path (Join-Path $stage 'cloudflared\win32-x64') | Out-Null
  Copy-Item $cf (Join-Path $stage 'cloudflared\win32-x64\cloudflared.exe')
} else {
  Write-Warning "cloudflared not staged; run scripts\prepare-cloudflared.cjs win32-x64 first"
}
$zip = Join-Path $release "AuraFolio-tauri-$ver-win-x64.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
$zipMB = (Get-Item $zip).Length / 1MB
Write-Host ("portable   : {0} ({1:N1} MB)" -f $zip, $zipMB)
