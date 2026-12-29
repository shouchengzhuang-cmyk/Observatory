@echo off
setlocal
pushd "%~dp0" || exit /b 1
if exist "Observatory.exe" goto packaged
if not exist ".venv\Scripts\python.exe" goto missing
".venv\Scripts\python.exe" -m scripts.observatory_desktop start
goto done
:packaged
"Observatory.exe" start
goto done
:missing
echo Missing Python environment. See docs\observatory-offline.md.
popd
if not "%OBSERVATORY_NO_BROWSER%"=="1" pause
exit /b 1
:done
set "status=%errorlevel%"
popd
if not "%status%"=="0" if not "%OBSERVATORY_NO_BROWSER%"=="1" pause
exit /b %status%
