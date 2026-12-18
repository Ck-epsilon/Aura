# Switch the machine back to the browser GUI, in one step.
#
# Mirror of switch-to-aurafolio.ps1: quit AuraFolio (its Host goes with it), start
# `dsh web` on the usual port, and open the URL it prints (which carries the
# token) in the default browser.
#
# Usage:
#   .\switch-to-browser.ps1 -DryRun      # show what would happen
#   .\switch-to-browser.ps1              # quit AuraFolio, start dsh web, open browser
#   .\switch-to-browser.ps1 -NoOpen      # same, but print the URL instead of opening it
#   .\switch-to-browser.ps1 -Port 3080 -Home C:\Users\me\.dsh
param(
  [switch]$DryRun,
  [switch]$NoOpen,
  [switch]$NoKill,
  [int]$Port = 3080,
  [string]$DshHome = '',
  [string]$Profile = 'web',
  [int]$WaitSeconds = 90
)

$ErrorActionPreference = 'Stop'

function Get-AuraFolioWindow {
  Get-Process -Name 'electron', 'AuraFolio' -ErrorAction SilentlyContinue |
    Where-Object {
      $_.MainWindowTitle -like 'AuraFolio*' -or
      ($_.Path -and $_.Path -like '*AuraFolio*')
    } |
    Select-Object -First 1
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
        Cmd     = $_.CommandLine
      }
    }
}

function Get-ListeningUrl {
  param([int]$PortNumber)
  $owner = (Get-NetTCPConnection -LocalPort $PortNumber -State Listen -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty OwningProcess)
  if (-not $owner) { return '' }
  return "http://127.0.0.1:$PortNumber/"
}

$window = Get-AuraFolioWindow
$hosts = @(Get-DshHosts)
$existing = Get-ListeningUrl -PortNumber $Port

Write-Host '== switch to browser GUI =='
if ($window) { Write-Host ("AuraFolio window: {0}" -f $window.MainWindowTitle) } else { Write-Host 'AuraFolio is not running' }
if ($hosts.Count -gt 0) {
  Write-Host 'running dsh Hosts:'
  foreach ($entry in $hosts) {
    Write-Host ("  pid={0} profile={1} port={2}" -f $entry.Pid, $entry.Profile, $entry.Ports)
  }
}

if ($existing) {
  Write-Host ("port {0} already serves {1}" -f $Port, $existing)
  if ($DryRun) { Write-Host 'would open that URL'; return }
  if (-not $NoOpen) { Start-Process $existing }
  Write-Host ("URL: {0}" -f $existing)
  return
}

if ($DryRun) {
  if ($window -and -not $NoKill) { Write-Host ("would stop AuraFolio window {0}" -f $window.Id) }
  if ($hosts.Count -gt 0 -and -not $NoKill) { Write-Host 'would stop the Hosts listed above' }
  Write-Host ("would start: dsh web --no-open --port {0}" -f $Port)
  return
}

# 1. quit AuraFolio (its dsh child dies with the tree)
if ($window -and -not $NoKill) {
  Write-Host ("stopping AuraFolio window {0}" -f $window.Id)
  & taskkill /PID $window.Id /T /F 2>&1 | Out-Null
  Start-Sleep -Seconds 2
}

# 2. stop whatever Host is left, so `dsh web` can own the port
if (-not $NoKill) {
  foreach ($entry in @(Get-DshHosts)) {
    Write-Host ("stopping dsh pid {0} (profile {1})" -f $entry.Pid, $entry.Profile)
    & taskkill /PID $entry.Pid /T /F 2>&1 | Out-Null
  }
  Start-Sleep -Seconds 1
}

# 3. start the browser profile and read its URL
$log = Join-Path $env:TEMP ('aurafolio-browser-' + [int][double]::Parse((Get-Date -UFormat %s)) + '.log')
if ($DshHome) { $env:DSH_HOME = $DshHome }
$cmd = "dsh --profile $Profile --no-open --port $Port > `"$log`" 2>&1"
Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $cmd -WorkingDirectory $env:USERPROFILE -WindowStyle Hidden
Write-Host ("started: {0}" -f $cmd)

$url = ''
$deadline = (Get-Date).AddSeconds($WaitSeconds)
do {
  Start-Sleep -Milliseconds 700
  if (Test-Path $log) {
    $match = Select-String -Path $log -Pattern 'dsh web:\s*(http://\S+)' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($match) { $url = $match.Matches[0].Groups[1].Value }
  }
  if (-not $url -and (Test-Path $log)) {
    $failure = Select-String -Path $log -Pattern "EADDRINUSE|error:|Error:" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($failure) {
      Write-Warning ("dsh reported: " + $failure.Line.Trim())
      return
    }
  }
} while ((-not $url) -and (Get-Date) -lt $deadline)

if (-not $url) {
  Write-Warning "no URL within $WaitSeconds s; see $log"
  return
}

Write-Host ("URL: {0}" -f $url)
if (-not $NoOpen) {
  Start-Process $url
  Write-Host 'opened in the default browser'
}
