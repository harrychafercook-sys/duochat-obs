@echo off
setlocal
cd /d "%~dp0"
if exist "runtime\node.exe" (
  "runtime\node.exe" src\server.js --open
) else (
  where node.exe >nul 2>nul
  if errorlevel 1 (
    echo Use the portable Windows download or install Node.js 22.14 or newer.
    pause
    exit /b 1
  )
  if not exist "node_modules\@grpc\grpc-js\package.json" (
    echo Run npm ci in this folder once, then start DuoChat again.
    pause
    exit /b 1
  )
  node.exe src\server.js --open
)
if errorlevel 1 pause
