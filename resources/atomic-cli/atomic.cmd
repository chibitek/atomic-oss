@echo off
rem Atomic CLI launcher for Windows, bundled with Atomic desktop in
rem resources\atomic-cli and put on the user's PATH by the installer
rem (build/installer.nsh). Same order as resources/atomic-cli/atomic on
rem macOS and Linux: a bundled engine beside this folder first, then the
rem managed Atomic Engine that Atomic installs under
rem %OMB_DATA_DIR% or %USERPROFILE%\.atomic-app\tools\atomic-engine\<version>
rem (server/atomic-engine-runtime.ts). Arguments pass through unchanged and
rem the engine's exit code is returned. Reads no tokens.
setlocal EnableExtensions DisableDelayedExpansion
set "ATOMIC_PY="
if exist "%~dp0..\atomic-engine\python\python.exe" set "ATOMIC_PY=%~dp0..\atomic-engine\python\python.exe"
if defined ATOMIC_PY goto run
set "ATOMIC_DATA=%USERPROFILE%\.atomic-app"
if defined OMB_DATA_DIR set "ATOMIC_DATA=%OMB_DATA_DIR%"
rem Only a complete install (its marker is written last) counts.
for /d %%D in ("%ATOMIC_DATA%\tools\atomic-engine\*") do if exist "%%~fD\.atomic-engine-installed" if exist "%%~fD\atomic-engine\python\python.exe" set "ATOMIC_PY=%%~fD\atomic-engine\python\python.exe"
if defined ATOMIC_PY goto run
echo Atomic Engine is not installed. Open Atomic to install it, or reinstall Atomic. 1>&2
exit /b 127
:run
"%ATOMIC_PY%" -m hermes_cli.main %*
exit /b %ERRORLEVEL%
