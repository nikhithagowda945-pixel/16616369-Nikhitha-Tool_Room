@echo off
setlocal
cd /d "%~dp0"

set NODE_NO_WARNINGS=1
echo Starting Tool Room Manager...
echo Open http://localhost:8080 on this PC.
echo LAN users: http://<this-pc-ip>:8080
echo Press Ctrl+C to stop.
node --no-warnings server.js
if errorlevel 1 (
  echo.
  echo Server stopped with an error. Check the message above.
  pause
)
endlocal
