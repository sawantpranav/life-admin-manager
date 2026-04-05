@echo off
rem Ensure we are in the backend directory
cd /d "%~dp0"

echo Generating SSL certificates with OpenSSL...
node generate-cert.js
if errorlevel 1 (
  echo.
  echo Failed to generate SSL certificates. Please make sure OpenSSL is installed and available in PATH.
  exit /b 1
)
echo.
echo Starting secure server...
npm start
