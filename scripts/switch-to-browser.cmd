@echo off
rem One-click switch back: quit AuraFolio, start dsh web, open the browser.
rem Double-click, or run:  switch-to-browser.cmd [-DryRun] [-NoOpen]
rem Prefers PowerShell 7 (pwsh); falls back to Windows PowerShell.
setlocal
set "PS=pwsh"
where pwsh >nul 2>nul || set "PS=powershell"
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0switch-to-browser.ps1" %*
if errorlevel 1 pause
endlocal
