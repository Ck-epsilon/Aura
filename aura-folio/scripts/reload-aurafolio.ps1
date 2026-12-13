# Ask the running AuraFolio window to clear its cache and reload.
#
# Client-plugin changes need only this: no Host restart, no interrupted session.
# The launcher watches <userData>/reload.request and reloads on every new write.
#
# Usage:  .\reload-aurafolio.ps1     (then read %APPDATA%\aurafolio-launcher\launcher.log)
param(
  [switch]$DryRun
)

$marker = Join-Path $env:APPDATA 'aurafolio-launcher\reload.request'
if ($DryRun) {
  Write-Host ("would touch " + $marker)
  return
}
$dir = Split-Path $marker -Parent
if (-not (Test-Path $dir)) {
  Write-Warning ("AuraFolio userData not found: " + $dir)
  return
}
Set-Content -Path $marker -Value ((Get-Date).ToString('o')) -Encoding UTF8
Write-Host ("reload requested: " + $marker)
