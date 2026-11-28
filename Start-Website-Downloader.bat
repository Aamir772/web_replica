@echo off
setlocal
cd /d "%~dp0"
title Site Archive Studio - Local Launcher

echo ================================================
echo       SITE ARCHIVE STUDIO - LOCAL LAUNCHER
echo ================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js is not installed or not on PATH.
  echo Install Node.js LTS, then reopen this launcher.
  pause
  exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: npm is not installed or not on PATH.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Dependencies are not installed yet.
  choice /c YN /m "Install project dependencies with npm now"
  if errorlevel 2 (
    echo Cancelled. Dependencies are required to run the app.
    pause
    exit /b 1
  )
  call npm install
  if errorlevel 1 (
    echo ERROR: npm install failed. See the output above.
    pause
    exit /b 1
  )
)

echo.
echo Starting the application in a separate window...
start "Website Downloader Server" cmd /k "cd /d "%~dp0" ^&^& npm start"

echo Waiting for server startup...
for /l %%i in (1,1,15) do (
  ping 127.0.0.1 -n 2 >nul
  powershell -NoProfile -Command "try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000' -TimeoutSec 1; exit 0 } catch { exit 1 }" >nul 2>&1
  if not errorlevel 1 goto OPEN
)

echo Server did not respond at http://127.0.0.1:3000 within the wait period.
echo Check the server window for errors. Do not expose this app publicly.
pause
exit /b 1

:OPEN
echo Opening http://127.0.0.1:3000
start "" "http://127.0.0.1:3000"
echo.
echo Keep the server window open while using the application.
echo Close that server window or press Ctrl+C there to stop it.
pause
endlocal
