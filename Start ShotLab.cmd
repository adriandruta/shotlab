@echo off
rem Starts ShotLab and opens it in the browser. Works in the portable folder and in the sources.
title ShotLab
cd /d "%~dp0"

set "NODE=node"
if exist "%~dp0node.exe" set "NODE=%~dp0node.exe"

"%NODE%" --version >nul 2>&1
if errorlevel 1 goto no_node

if exist "dist\server\index.js" if exist "dist\web\index.html" goto start
echo Preparing ShotLab for the first start. This takes a minute.
call npm ci
if errorlevel 1 goto failed
call npm run build
if errorlevel 1 goto failed

:start
"%NODE%" dist\server\index.js --open
if errorlevel 1 goto failed
exit /b 0

:no_node
echo ShotLab needs Node.js 22.15 or newer. Download it from https://nodejs.org and start again.
pause
exit /b 1

:failed
echo.
echo ShotLab stopped because of the problem above.
pause
exit /b 1
