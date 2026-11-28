# Delayed self-restart used to activate launcher/main-process changes.
# Runs as a scheduled task, so it is not a child of the dsh Host it is about to stop.
param([int]$DelaySeconds = 40)
Start-Sleep -Seconds $DelaySeconds
$log = Join-Path $env:TEMP 'auraf-restart.log'
"$(Get-Date -Format o) restarting" | Out-File $log -Encoding utf8
& 'E:\workspaces\aura-folio\scripts\switch-to-aurafolio.ps1' -Restart *>> $log
"$(Get-Date -Format o) done" | Out-File $log -Append -Encoding utf8
schtasks /delete /tn AuraFolioRestartOnce /f *> $null
