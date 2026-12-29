@echo off
title YouTube - Live Automation
cd /d "%~dp0"
echo YouTube Live Automation
echo This package uses Node.js directly. Do not run as Administrator.
where node.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js LTS was not found. Install Node.js and reopen this window.
  pause
  exit /b 1
)
node.exe "%~dp0Start-Live.mjs"
echo.
echo Automation stopped. Check the logs folder for details.
pause

