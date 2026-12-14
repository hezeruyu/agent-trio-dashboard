@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || (pause & exit /b 1)
call tools\run-node.cmd tools\open-dashboard.mjs
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
