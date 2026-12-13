# Deferred switch: wait, then hand the machine to the other GUI.
#
# Why deferred: a dsh Host owns the machine exclusively, so switching means killing
# the Host that is serving the window you are talking in. Doing that from inside an
# agent turn would cut the reply off mid-stream. This wrapper waits a few seconds
# (the reply lands first), then runs the real switch detached, logging to
# %TEMP%\auraf-switch-later.log so the outcome can be read afterwards.
#
# Usage (normally called detached by the agent, not by hand):
#   .\switch-later.ps1 -Target aurafolio -DelaySeconds 10
#   .\switch-later.ps1 -Target browser  -DelaySeconds 10
param(
  [ValidateSet('app', 'browser')]
  [string]$Target = 'app',
  [int]$DelaySeconds = 10,
  [switch]$DryRun,
  [switch]$Restart
)

$ErrorActionPreference = 'Continue'
# Stable, user-level path: %TEMP% differs between an interactive shell and a
# service-created process, which is how one earlier run's log went missing.
$logDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AuraFolio'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'switch.log'
function Note([string]$message) {
  $line = ('[{0}] {1}' -f (Get-Date).ToString('HH:mm:ss'), $message)
  Add-Content -Path $log -Value $line
}

Note ("deferred switch to {0} in {1}s (dryrun={2})" -f $Target, $DelaySeconds, $DryRun.IsPresent)
Start-Sleep -Seconds ([Math]::Max(0, $DelaySeconds))

$scriptName = if ($Target -eq 'browser') { 'switch-to-browser.ps1' } else { 'switch-to-aurafolio.ps1' }
$scriptPath = Join-Path $PSScriptRoot $scriptName
if (-not (Test-Path $scriptPath)) {
  Note ("FAILED: missing " + $scriptPath)
  exit 1
}

$arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath)
if ($DryRun) { $arguments += '-DryRun' }
if ($Restart -and $Target -eq 'app') { $arguments += '-Restart' }
Note ("running " + $scriptName)
$output = & powershell @arguments 2>&1 | Out-String
Note $output
Note ("done (exit {0})" -f $LASTEXITCODE)
