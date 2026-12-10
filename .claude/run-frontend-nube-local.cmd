@echo off
rem Frontend apuntando a la API en la nube que corre en local (run-nube-local.cmd).
setlocal
if exist "%ProgramFiles%\nodejs\npm.cmd" set "PATH=%ProgramFiles%\nodejs;%PATH%"
set "VITE_NUBE_URL=http://localhost:8787"
cd /d "%~dp0\.."
call npm --prefix frontend run dev -- --host --port 5174
