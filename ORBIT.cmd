@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "PYTHONHOME="
set "PYTHONPATH="
set "VIRTUAL_ENV="
if exist "%~dp0.venv\Scripts\python.exe" (
  "%~dp0.venv\Scripts\python.exe" -I -B -X utf8 "%~dp0scripts\orbit.py" %*
  goto done
)
where uv >nul 2>nul
if errorlevel 1 (
  echo Install uv and Python 3.12, then run ORBIT.cmd setup. 1>&2
  exit /b 1
)
uv run --no-project --offline --no-python-downloads --python 3.12 python -I -B -X utf8 "%~dp0scripts\orbit.py" %*
:done
exit /b %errorlevel%
