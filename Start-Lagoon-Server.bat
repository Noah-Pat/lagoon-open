@echo off
title Lagoon Open LAN Server
cd /d "%~dp0"
node --version >nul 2>&1 && (node lagoon-server.mjs & goto end)
py -3 --version >nul 2>&1 && (py -3 lagoon-server.py & goto end)
python --version >nul 2>&1 && (python lagoon-server.py & goto end)
echo Neither Node.js nor Python 3 was found. Install Node.js from https://nodejs.org/ and re-run this script.
:end
pause
