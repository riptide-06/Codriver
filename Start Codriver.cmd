@echo off
setlocal
cd /d "%~dp0"
title Codriver
set "NODE_DIR=%~dp0runtime\node-v22.12.0-win-x64"
if not exist "%NODE_DIR%\node.exe" (
  echo Getting Node, one time, about 30 MB
  if not exist runtime mkdir runtime
  curl.exe -L --fail -o "runtime\node.zip" https://nodejs.org/dist/v22.12.0/node-v22.12.0-win-x64.zip || goto :fail
  tar.exe -xf "runtime\node.zip" -C runtime || goto :fail
  del "runtime\node.zip"
)
set "PATH=%NODE_DIR%;%PATH%"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing, one time. This takes a few minutes.
  call npm install --no-audit --no-fund || goto :fail
)
call npm run setup || goto :fail
call npm start
goto :eof
:fail
echo.
echo Something went wrong in the step above. Nothing was changed outside this folder.
pause
