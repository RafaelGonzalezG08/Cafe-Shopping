@echo off
rem API en la nube (cloud-api) corriendo EN LOCAL con wrangler dev, con su
rem propia D1/R2 de prueba en cloud-api\.wrangler (no toca la nube real).
rem Claves solo de prueba, nunca las de produccion.
setlocal
if exist "%ProgramFiles%\nodejs\npm.cmd" set "PATH=%ProgramFiles%\nodejs;%PATH%"
cd /d "%~dp0\..\cloud-api"
call npx wrangler d1 migrations apply cafe-shopping --local
call npx wrangler dev --local --port 8787 --var JWT_SECRET:secreto-local-de-prueba --var CODIGO_CONFIGURACION:PRUEBA-LOCAL
