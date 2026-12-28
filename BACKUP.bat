@echo off
title prod.dil0 - Backup
cd /d "%~dp0"
call npm run backup
echo.
echo Copy the ZIP file from the "backups" folder to another disk or to the cloud.
pause
