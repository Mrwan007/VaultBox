@echo off
setlocal
cd /d "%~dp0"

echo [VaultBox] Building standalone Windows executable...

where cargo >nul 2>nul
if errorlevel 1 (
  echo [VaultBox] Rust toolchain not found. Install Rust from https://rustup.rs/ first.
  pause
  exit /b 1
)

rem Always rebuild the frontend so the exe never embeds a stale bundle.
echo [VaultBox] Building frontend...
call npm run build
if errorlevel 1 goto :fail

rem MinGW/GNU ld cannot link when the working directory contains non-ASCII
rem characters. Mirror the Rust crate, embedded browser extension, dist and
rem embedded DLL into an ASCII temp folder and build there; the single-file exe
rem is copied back to this folder. browser-extension/ is embedded into the exe
rem via include_bytes!("../../browser-extension/...") from src-tauri/src.
set "BUILD=%TEMP%\vaultbox-rust-check"

robocopy "src-tauri" "%BUILD%\src-tauri" /E /XD target /NFL /NDL /NJH /NJS /NP
if errorlevel 8 goto :fail
robocopy "third_party" "%BUILD%\third_party" /E /NFL /NDL /NJH /NJS /NP
if errorlevel 8 goto :fail
robocopy "browser-extension" "%BUILD%\browser-extension" /MIR /NFL /NDL /NJH /NJS /NP
if errorlevel 8 goto :fail
robocopy "dist" "%BUILD%\dist" /MIR /NFL /NDL /NJH /NJS /NP
if errorlevel 8 goto :fail

echo [VaultBox] Compiling native exe (first time takes several minutes)...
cargo build --release --features custom-protocol --manifest-path "%BUILD%\src-tauri\Cargo.toml"
if errorlevel 1 goto :fail

copy /Y "%BUILD%\src-tauri\target\release\VaultBox.exe" "VaultBox.exe" >nul
if errorlevel 1 goto :fail

echo.
echo [VaultBox] Done: VaultBox.exe (single file, embeds WebView2Loader.dll)
echo [VaultBox] Requires the Windows WebView2 runtime.
pause
exit /b 0

:fail
echo.
echo [VaultBox] Build failed. Check the messages above.
pause
exit /b 1
