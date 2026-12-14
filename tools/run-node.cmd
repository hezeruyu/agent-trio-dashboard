@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Probe the executable itself. Do not change PATH or search the working directory.
if defined AGENT_TRIO_NODE (
  set "candidate=%AGENT_TRIO_NODE%"
  call :probe
  if not errorlevel 1 goto run
  echo AGENT_TRIO_NODE 无效。请指定兼容的 node.exe 完整路径，或清除此变量后重试。
  goto missing
)

for %%N in (node.exe) do set "candidate=%%~$PATH:N"
call :probe
if not errorlevel 1 goto run

if defined LOCALAPPDATA (
  set "candidate=%LOCALAPPDATA%\Programs\nodejs\node.exe"
  call :probe
  if not errorlevel 1 goto run
  for /d %%D in ("%LOCALAPPDATA%\Programs\node-v*-win-x64") do (
    set "candidate=%%~fD\node.exe"
    call :probe
    if not errorlevel 1 goto run
  )
)
if defined ProgramFiles (
  set "candidate=%ProgramFiles%\nodejs\node.exe"
  call :probe
  if not errorlevel 1 goto run
)
rem Try additional PATH entries if the first one was too old.
for /f "skip=1 delims=" %%N in ('%SystemRoot%\System32\where.exe $PATH:node.exe 2^>nul') do (
  set "candidate=%%N"
  call :probe
  if not errorlevel 1 goto run
)

:missing
echo 需要 Windows x64 版 Node.js 24 或更新版本。请从 https://nodejs.org/ 安装后重试。
echo 也可将 AGENT_TRIO_NODE 设为已安装的 node.exe 完整路径。
exit /b 1

:probe
if not defined candidate exit /b 1
if not "%candidate:~1,2%"==":\" exit /b 1
if /i not "%candidate:~-9%"=="\node.exe" exit /b 1
if not exist "%candidate%" exit /b 1
"%candidate%" -e "process.exit(process.arch === 'x64' && Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>nul
if "%errorlevel%"=="0" exit /b 0
exit /b 1

:run
echo Node.js "%candidate%"
"%candidate%" "%~1"
exit /b %errorlevel%
