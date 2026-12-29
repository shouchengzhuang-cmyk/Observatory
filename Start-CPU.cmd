@echo off
call "%~dp0Start-Convergence.cmd" %* -Cpu
exit /b %errorlevel%
