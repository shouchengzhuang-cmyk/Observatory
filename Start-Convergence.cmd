@echo off
setlocal
powershell.exe -NoProfile -NonInteractive -File "%~dp0scripts\convergence.ps1" -Action Start %*
set "result=%errorlevel%"
if not "%result%"=="0" if /I not "%~1"=="-NoBrowser" pause
exit /b %result%
