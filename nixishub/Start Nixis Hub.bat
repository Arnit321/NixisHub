
@echo off
title Nixis Hub Launcher
color 0B

cd /d "%~dp0"

echo.
echo  ============================
echo       NIXIS HUB LAUNCHER
echo  ============================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo ERROR: Node.js is not installed!
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo ERROR: npm is not installed!
    pause
    exit /b 1
)

echo [1/3] Installing dependencies...
call npm install
if errorlevel 1 (
    echo Dependency installation failed!
    pause
    exit /b 1
)

echo.
echo [2/3] Starting Nixis Hub...
echo.
echo [3/3] Open your browser at:
echo.
echo       http://localhost:8080
echo.

start "" http://localhost:8080

call npm start

pause
