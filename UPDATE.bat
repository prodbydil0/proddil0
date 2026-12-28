@echo off
title prod.dil0 - Update
cd /d "%~dp0"
echo Close the store window first (STOP-WEBSITE.bat).
pause
echo Step 1 of 3: backup
call npm run backup
echo Step 2 of 3: new version
call git pull --ff-only
if %errorlevel% neq 0 (
  echo The new version could not be downloaded. Nothing was changed.
  pause
  exit /b 1
)
echo Step 3 of 3: packages
call npm ci
echo.
echo Done. Open START-WEBSITE.bat. Your beats, orders and settings stay as they are.
pause
