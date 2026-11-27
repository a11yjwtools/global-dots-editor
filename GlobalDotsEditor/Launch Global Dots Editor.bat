@echo off
rem Personal mode: runs on THIS PC only (http://localhost:8765). Works from a shared/network folder too.
pushd "%~dp0"
title Global Dots Editor
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if errorlevel 1 (
  echo.
  echo The program stopped with an error. Please send a photo of this window.
  pause
)
popd
