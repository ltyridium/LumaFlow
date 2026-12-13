@echo off
setlocal
cd /d "%~dp0apps\studio" || exit /b 1
set "mode=%~1"
if "%mode%"=="" set "mode=run"
if /i "%mode%"=="help" goto help
where npm.cmd >nul 2>&1 || (echo Node.js and npm are required. & goto failed)
where cargo.exe >nul 2>&1 || (echo Install Rust with the MSVC toolchain. & goto failed)
if not exist node_modules\.bin\tauri.cmd (
    call npm.cmd ci
    if errorlevel 1 goto failed
)
set "RUST_BACKTRACE=1"
if /i "%mode%"=="run" goto cli
if /i "%mode%"=="dev" goto cli
if /i "%mode%"=="build" goto cli
goto desktop
:cli
cargo build --locked --manifest-path "..\..\Cargo.toml" --target-dir "..\..\target" -p lumaflow-cli
if errorlevel 1 goto failed
:desktop
set "CARGO_BUILD_BUILD_DIR=%CD%\src-tauri\target"
set "CARGO_TARGET_DIR=%CD%\src-tauri\target\desktop"
if /i "%mode%"=="dev" goto dev
if /i "%mode%"=="test" goto test
if /i "%mode%"=="build" goto build
if /i "%mode%"=="run" goto build
:help
echo Studio.cmd [run ^| build ^| dev ^| test]
echo   run     Build and launch the desktop app
echo   build   Build the desktop debug executable with embedded assets
echo   dev     Launch Tauri with Vite hot reload
echo   test    Run Studio and shared runtime tests
if /i "%mode%"=="help" exit /b 0
exit /b 2
:dev
set "CARGO_TARGET_DIR=%CD%\src-tauri\target\dev-app"
rem Keep source locations for hot reload. The desktop/F5 build keeps full symbols.
if not defined CARGO_PROFILE_DEV_DEBUG set "CARGO_PROFILE_DEV_DEBUG=1"
call npm.cmd run tauri dev
exit /b %errorlevel%
:test
node --test scripts\test-build-local.mjs
if errorlevel 1 exit /b 1
call npm.cmd test
if errorlevel 1 exit /b 1
set "CARGO_BUILD_BUILD_DIR="
set "CARGO_TARGET_DIR="
cargo test --manifest-path "..\..\Cargo.toml" --workspace
if errorlevel 1 exit /b 1
cargo build --manifest-path "..\..\Cargo.toml" -p lumaflow-cli
if errorlevel 1 exit /b 1
set "LUMAFLOW_TEST_CLI=%CD%\..\..\target\debug\lumaflow.exe"
set "CARGO_BUILD_BUILD_DIR=%CD%\src-tauri\target"
set "CARGO_TARGET_DIR=%CD%\src-tauri\target\desktop"
cargo test --manifest-path src-tauri\Cargo.toml --lib
exit /b %errorlevel%
:build
node scripts\build-local.mjs
if errorlevel 1 goto failed
cargo build --manifest-path src-tauri\Cargo.toml --features tauri/custom-protocol
if errorlevel 1 goto failed
set "exe=%CARGO_TARGET_DIR%\debug\lumaflow-studio.exe"
echo Built "%exe%"
if /i "%mode%"=="run" start "" "%exe%"
exit /b 0
:failed
echo Studio failed. See README.md for setup and troubleshooting.
if "%~1"=="" pause
exit /b 1
