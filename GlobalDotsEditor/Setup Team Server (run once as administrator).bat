@echo off
rem Run ONCE on the server PC: right-click this file > "Run as administrator".
rem It lets the program accept connections from other PCs and opens the Windows firewall for it.
set PORT=8765
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
netsh http delete urlacl url=http://+:%PORT%/ >nul 2>&1
netsh http add urlacl url=http://+:%PORT%/ sddl=D:(A;;GX;;;WD)
netsh advfirewall firewall delete rule name="Global Dots Editor" >nul 2>&1
netsh advfirewall firewall add rule name="Global Dots Editor" dir=in action=allow protocol=TCP localport=%PORT% profile=domain,private
echo.
echo Done. Now start the server with "Start Team Server.bat".
echo Everybody on the network opens:  http://%COMPUTERNAME%:%PORT%/
pause
