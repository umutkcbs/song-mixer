@echo off
chcp 65001 >nul
title Synt Mikser
cd /d "%~dp0"

set "PY="
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -c "import fastapi, uvicorn" >nul 2>&1 && set "PY=.venv\Scripts\python.exe"
)
if not defined PY if exist "mixer\.venv\Scripts\python.exe" (
  "mixer\.venv\Scripts\python.exe" -c "import fastapi, uvicorn" >nul 2>&1 && set "PY=mixer\.venv\Scripts\python.exe"
)
if defined PY goto calistir

echo İlk kurulum: yaklaşık 3 GB indirilecek. İnternet hızına göre birkaç dakika sürer.
py -3.10 -m venv .venv || py -3.13 -m venv .venv || python -m venv .venv || goto hata
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto hata
set "PY=.venv\Scripts\python.exe"
echo tamam> ".venv\kuruldu.txt"

:calistir
if "%~1"=="" (
  "%PY%" server.py --open
) else (
  "%PY%" server.py %*
)
if errorlevel 1 pause
exit /b

:hata
echo.
echo Kurulum tamamlanamadı. Python 3.10 kurulu mu, internet bağlantısı var mı diye bakıp yeniden dene.
pause
exit /b 1
