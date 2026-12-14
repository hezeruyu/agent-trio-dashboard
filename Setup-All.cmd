@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
node.exe -e "if (process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 24) process.exit(1)" >nul 2>nul
if errorlevel 1 (
  echo 需要 Windows x64 版 Node.js 24 或更新版本。安装后请重新双击本文件。
  echo https://nodejs.org/
  popd
  pause
  exit /b 1
)
node.exe tools\setup-all.mjs
set "result=%errorlevel%"
popd
pause
exit /b %result%
