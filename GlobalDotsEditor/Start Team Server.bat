@echo off
rem TEAM mode: run this on ONE PC (the server PC). Everybody else just opens the address in a browser.
pushd "%~dp0"
title Global Dots Editor - TEAM SERVER (keep open)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Shared -NoBrowser
echo.
echo The team server has stopped.
pause
popd
