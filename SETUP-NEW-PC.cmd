@echo off
title OBS Automation Setup
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js LTS was not found.
  pause
  exit /b 1
)
where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm was not found. Reinstall Node.js LTS.
  pause
  exit /b 1
)
set "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
call npm.cmd ci --no-audit --no-fund
if errorlevel 1 (
  echo ERROR: Dependency installation failed.
  pause
  exit /b 1
)
if not exist "logs" mkdir "logs"
if not exist "profiles" mkdir "profiles"
if not exist "config.json" copy /Y "config.example.json" "config.json" >nul
echo Edit config.json before running OPEN-OBS.cmd.
echo.
pause
