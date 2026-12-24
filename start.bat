@echo off
setlocal
cd /d "%~dp0"
where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo PowerShell was not found. Please install Windows PowerShell.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
set "code=%ERRORLEVEL%"
if not "%code%"=="0" (
  echo.
  echo HER stopped with exit code %code%.
  pause
)
exit /b %code%
