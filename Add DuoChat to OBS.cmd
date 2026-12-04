@echo off
setlocal
cd /d "%~dp0"
if exist "runtime\node.exe" (
  "runtime\node.exe" scripts\install-obs.js %*
) else (
  node.exe scripts\install-obs.js %*
)
if errorlevel 1 pause
