@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || (pause & exit /b 1)
call tools\run-node.cmd tools\setup-all.mjs
set "result=%errorlevel%"
popd
pause
exit /b %result%
