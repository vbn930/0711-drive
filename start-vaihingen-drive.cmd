@echo off
rem Double-click launcher for Vaihingen Drive. No PowerShell or policy change needed.
rem Keep this file ASCII with CRLF line endings. All real work is in scripts\launch.mjs.
setlocal DisableDelayedExpansion
set "ROOT=%~dp0"
set "NODE_EXE="

if not defined VAIHINGEN_NODE_DIR goto find_portable
if not exist "%VAIHINGEN_NODE_DIR%\node.exe" goto bad_override
set "NODE_EXE=%VAIHINGEN_NODE_DIR%\node.exe"
goto check_node

:find_portable
for /d %%D in ("%ROOT%.tools\node-*") do if exist "%%~fD\node.exe" set "NODE_EXE=%%~fD\node.exe"
if not defined NODE_EXE for %%I in (node.exe) do set "NODE_EXE=%%~$PATH:I"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE goto no_node

:check_node
"%NODE_EXE%" -e "process.exit(parseInt(process.versions.node,10)>=18?0:1)"
if errorlevel 1 goto old_node
if not exist "%ROOT%scripts\launch.mjs" goto no_script
"%NODE_EXE%" "%ROOT%scripts\launch.mjs" %*
set "RC=%ERRORLEVEL%"
if "%RC%"=="0" exit /b 0
goto fail

:bad_override
echo [ERROR] VAIHINGEN_NODE_DIR is set but node.exe was not found in:
echo         "%VAIHINGEN_NODE_DIR%"
set "RC=1"
goto fail

:no_node
echo [ERROR] Node.js was not found.
echo         Either unzip the portable Node.js ^(Windows x64 .zip^) into
echo           "%ROOT%.tools\"
echo         so that .tools\node-vXX-win-x64\node.exe exists, or install
echo         Node.js LTS from https://nodejs.org/ and run this file again.
set "RC=1"
goto fail

:old_node
echo [ERROR] Node.js 18 or newer is required. Could not use:
echo         "%NODE_EXE%"
set "RC=1"
goto fail

:no_script
echo [ERROR] scripts\launch.mjs is missing. Copy the whole project folder.
set "RC=1"
goto fail

:fail
echo.
echo Vaihingen Drive did not start. See the message above.
pause
exit /b %RC%
