@echo off
cd /d "%~dp0"
echo Installing dependencies...
npm install
if errorlevel 1 (
  echo.
  echo npm install failed. Please copy the error above and send it to ChatGPT.
  pause
  exit /b 1
)
echo.
echo Starting CompressPro AI...
npm start
pause
