@echo off
rem One-click switch: stop the running dsh Host, then start AuraFolio.
rem Double-click, or run:  switch-to-aurafolio.cmd [-DryRun] [-Restart]
rem Prefers PowerShell 7 (pwsh); falls back to Windows PowerShell.
setlocal
set "PS=pwsh"
where pwsh >nul 2>nul || set "PS=powershell"
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0switch-to-aurafolio.ps1" %*
if errorlevel 1 pause
endlocal
