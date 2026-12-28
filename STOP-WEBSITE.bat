@echo off
title prod.dil0 - Stop
echo Stopping the program that uses port 3000.
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":3000 " ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>nul
echo Stopped.
pause
