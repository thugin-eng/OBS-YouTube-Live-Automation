@echo off
title YouTube - Login First
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js LTS was not found.
  pause
  exit /b 1
)
node.exe "%~dp0Login-First.mjs"
echo.
pause

