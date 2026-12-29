@echo off
setlocal
powershell.exe -NoProfile -NonInteractive -File "%~dp0scripts\storm.ps1" %*
exit /b %errorlevel%
