@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 x64 first. https://nodejs.org/
  pause
  exit /b 1
)
node.exe "%~dp0tools\open-dashboard.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
