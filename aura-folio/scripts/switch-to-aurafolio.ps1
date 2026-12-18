# Switch the machine to AuraFolio in one step.
#
# Why a script: a dsh Host owns the machine exclusively (a second Host makes
# /api/session/create answer 403), so moving from the browser GUI to AuraFolio is
# always "stop the running Host, then start AuraFolio". Doing that by hand costs a
# tray trip every time.
#
# Usage:
#   .\switch-to-aurafolio.ps1 -DryRun      # show what would happen
#   .\switch-to-aurafolio.ps1              # stop other Hosts, start AuraFolio
#   .\switch-to-aurafolio.ps1 -Restart     # restart a running AuraFolio
#   .\switch-to-aurafolio.ps1 -Dist <dir>  # use a portable directory or installed app directory
#
# It stops only node processes running `@deepseek-ai/dsh/lib/bin.js` and their
# children; with -Restart it also stops the AuraFolio window first.
#
# Runs on PowerShell 7 when present (the machine's configured shell).
param(
  [switch]$DryRun,
  [switch]$Restart,
  [int]$WaitSeconds = 60,
  [string]$Dist = ''
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Dist)) {
  $installedDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\aurafolio-launcher'
  $installedExe = Join-Path $installedDir 'AuraFolio.exe'
  if (-not (Test-Path -LiteralPath $installedExe)) {
    throw "Installed AuraFolio not found at $installedExe. Run the AuraFolio installer, or pass -Dist <directory>."
  }
  $Dist = $installedDir
}
$launch = @(
  (Join-Path $Dist 'AuraFolio.exe'),
  (Join-Path $Dist 'AuraFolio.cmd')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $launch) {
  throw "AuraFolio.exe or AuraFolio.cmd not found under $Dist."
}

function Get-DshHosts {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'dsh[\\/]lib[\\/]bin\.js' } |
    ForEach-Object {
      $ports = @(Get-NetTCPConnection -State Listen -OwningProcess $_.ProcessId -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty LocalPort)
      [pscustomobject]@{
        Pid     = $_.ProcessId
        Profile = if ($_.CommandLine -match '--profile\s+(\S+)') { $Matches[1] } else { '(web)' }
        Ports   = ($ports -join ',')
      }
    }
}

function Get-AuraFolioWindow {
  # Match the window title, and fall back to the executable path: a window that is
  # momentarily title-less (during page load) still counts as "the app is running",
  # otherwise the launcher's single-instance lock silently swallows the relaunch.
  Get-Process -Name 'electron', 'AuraFolio' -ErrorAction SilentlyContinue |
    Where-Object {
      $_.MainWindowTitle -like '*AuraFolio*' -or
      ($_.Path -and $_.Path -like '*AuraFolio*')
    } |
    Sort-Object { if ($_.MainWindowTitle) { 0 } else { 1 } } |
    Select-Object -First 1
}

function Stop-DshHosts {
  param([object[]]$Entries)
  foreach ($entry in $Entries) {
    Write-Host ("stopping dsh pid {0} (profile {1})" -f $entry.Pid, $entry.Profile)
    & taskkill /PID $entry.Pid /T /F 2>&1 | Out-Null
  }
  if ($Entries.Count -eq 0) { return $true }
  $deadline = (Get-Date).AddSeconds(15)
  do {
    Start-Sleep -Milliseconds 500
    $left = @(Get-DshHosts)
  } while (($left.Count -gt 0) -and (Get-Date) -lt $deadline)
  if ($left.Count -gt 0) {
    Write-Warning ('these Hosts survived: ' + (($left | ForEach-Object { $_.Pid }) -join ', ') +
      ' - a watchdog may be restarting them')
    return $false
  }
  Write-Host 'all dsh Hosts stopped'
  return $true
}

$hosts = @(Get-DshHosts)
$window = Get-AuraFolioWindow

Write-Host '== switch to AuraFolio =='
if ($hosts.Count -gt 0) {
  Write-Host 'running dsh Hosts:'
  foreach ($entry in $hosts) {
    Write-Host ("  pid={0} profile={1} port={2}" -f $entry.Pid, $entry.Profile, $entry.Ports)
  }
} else {
  Write-Host 'no dsh Host is running'
}

if ($window -and -not $Restart) {
  Write-Host ("AuraFolio is already running (window '{0}')." -f $window.MainWindowTitle)
  Write-Host 'nothing to do; use -Restart to restart it, or -DryRun to inspect.'
  return
}

if ($DryRun) {
  if ($window) { Write-Host ("would stop AuraFolio window {0}" -f $window.Id) }
  if ($hosts.Count -gt 0) { Write-Host 'would stop the Hosts listed above' }
  Write-Host ("would start: {0}" -f $launch)
  return
}

# -Restart: close the app first so its own Host disappears with it.
if ($window) {
  Write-Host ("stopping AuraFolio window {0}" -f $window.Id)
  & taskkill /PID $window.Id /T /F 2>&1 | Out-Null
  Start-Sleep -Seconds 2
}

$hosts = @(Get-DshHosts)
if (-not (Stop-DshHosts -Entries $hosts)) { return }

Start-Process -FilePath $launch -WorkingDirectory $Dist
Write-Host 'AuraFolio launched; waiting for its window...'

$deadline = (Get-Date).AddSeconds($WaitSeconds)
do {
  Start-Sleep -Milliseconds 700
  $window = Get-AuraFolioWindow
} while ((-not $window) -and (Get-Date) -lt $deadline)

if ($window) {
  Write-Host ("AuraFolio window is up: '{0}'" -f $window.MainWindowTitle)
} else {
  # Never leave the machine without a GUI: fall back to the browser host.
  Write-Warning "AuraFolio window did not appear within $WaitSeconds s - falling back to the browser GUI"
  $log = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AuraFolio\fallback-browser.log'
  New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', ('dsh --profile web --no-open --port 3080 > "' + $log + '" 2>&1') -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(90)
  $url = ''
  do {
    Start-Sleep -Milliseconds 700
    $match = Select-String -Path $log -Pattern 'dsh web:\s*(http://\S+)' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($match) { $url = $match.Matches[0].Groups[1].Value }
  } while ((-not $url) -and (Get-Date) -lt $deadline)
  if ($url) {
    Write-Host ("fallback URL: {0}" -f $url)
    Start-Process $url
  } else {
    Write-Warning "fallback also failed; see $log"
  }
}
