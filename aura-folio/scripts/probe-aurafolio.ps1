# Run a JS expression in the running AuraFolio page WITHOUT reloading it.
# Writes <userData>/eval.request; the launcher executes it and logs `probe: <json>`.
param(
  [string]$Code = '',
  [string]$File = ''
)
if ($File -ne '') { $Code = Get-Content $File -Raw -Encoding UTF8 }
if ($Code.Trim() -eq '') { Write-Warning 'nothing to evaluate: pass -Code or -File'; return }
$target = Join-Path $env:APPDATA 'aurafolio-launcher\eval.request'
Set-Content -Path $target -Value ("(async () => { " + $Code + " })()") -Encoding UTF8
Write-Host ("probe sent: " + $target)
