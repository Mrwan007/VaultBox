@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [VaultBox] Node.js was not found. Please install Node.js 24.7 or newer.
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo [VaultBox] Building the frontend, please wait...
  call npm run build
  if errorlevel 1 (
    echo [VaultBox] Build failed. Run "npm install" then "npm run build".
    pause
    exit /b 1
  )
)

echo [VaultBox] Starting local offline vault...
node "server\index.mjs"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [VaultBox] Exited with code %RC%.
  pause
)
exit /b %RC%
