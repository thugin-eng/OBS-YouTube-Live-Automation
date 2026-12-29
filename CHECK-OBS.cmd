@echo off
setlocal
title Verify YouTube OBS
node.exe "%~dp0Start-Live.mjs" --check-obs
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%

