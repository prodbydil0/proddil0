@echo off
title prod.dil0 - Install
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo Node.js is missing. Install version 22 or newer from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if %errorlevel% neq 0 (
  echo Your Node.js is too old. Install version 22 or newer from https://nodejs.org/
  pause
  exit /b 1
)
if not exist ".env" copy ".env.example" ".env" >nul
echo Installing. This can take a few minutes.
call npm ci
if %errorlevel% neq 0 (
  echo The installation failed. Check your internet connection and run this file again.
  pause
  exit /b 1
)
echo.
echo Done. Open START-WEBSITE.bat.
pause
