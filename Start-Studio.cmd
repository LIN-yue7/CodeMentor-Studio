@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start_workbench.ps1" -Port 8780 -AutoPrepare -OpenBrowser
if errorlevel 1 pause
