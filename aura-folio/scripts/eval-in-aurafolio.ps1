# Run a JavaScript snippet inside the running AuraFolio window and read its result.
#
# The launcher watches <userData>/eval.js; when the file changes it evaluates the
# code in the page and logs the JSON result to launcher.log. This is the window into
# the live UI — otherwise the only feedback loop is "take a screenshot and guess".
#
# Usage:
#   .\eval-in-aurafolio.ps1 -Code "document.title"
#   .\eval-in-aurafolio.ps1 -File .\probe.js
#   (then) Get-Content "$env:APPDATA\aurafolio-launcher\launcher.log" -Tail 5
param(
  [string]$Code = '',
  [string]$File = ''
)

if ($File -ne '') {
  $Code = Get-Content $File -Raw -Encoding UTF8
}
if ($Code.Trim() -eq '') {
  Write-Warning 'nothing to evaluate: pass -Code or -File'
  return
}
$target = Join-Path $env:APPDATA 'aurafolio-launcher\eval.js'
Set-Content -Path $target -Value ("(async () => { " + $Code + " })()") -Encoding UTF8
Write-Host ("evaluating in AuraFolio: " + $target)
