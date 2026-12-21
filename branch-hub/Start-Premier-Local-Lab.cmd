@echo off
setlocal
cd /d "%~dp0"
echo TEST ONLY - PremierOS Local Lab. No production, no internet services.
echo The separate lab profile and registry will be preserved on restart.
"%~dp0node.exe" "%~dp0local-lab-issuer.cjs"
echo Local lab console closed.
pause
