@echo off
title prod.dil0 - Store (keep this window open)
cd /d "%~dp0"
if not exist "node_modules" (
  echo Run INSTALL.bat first.
  pause
  exit /b 1
)
if not exist ".env" copy ".env.example" ".env" >nul
echo Store:  http://localhost:3000
echo Admin:  http://localhost:3000/studio-admin
echo.
start "" cmd /c "timeout /t 5 >nul & start http://localhost:3000"
call npm run dev
pause
