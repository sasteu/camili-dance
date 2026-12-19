@echo off
setlocal
cd /d "%~dp0"
set "CAM_NODE=%ProgramFiles%\nodejs\node.exe"
set "CAM_SOURCE=Node.js instalado no Windows"
if exist "%CAM_NODE%" goto ready
where node.exe >nul 2>nul
if not errorlevel 1 (
    set "CAM_NODE=node.exe"
    goto ready
)
set "CAM_NODE=%~dp0runtime\node.exe"
set "CAM_SOURCE=Node.js portatil"
if not exist "%CAM_NODE%" goto missing

:ready
if /i "%~1"=="--check" goto check

echo Iniciando Camili Dance...
echo Usando %CAM_SOURCE%.
echo Mantenha esta janela aberta enquanto joga.
"%CAM_NODE%" "%~dp0server.mjs" --open
if errorlevel 1 goto fail
exit /b 0

:check
echo Usando %CAM_SOURCE%.
echo Executavel: %CAM_NODE%
"%CAM_NODE%" --version
if errorlevel 1 goto fail
"%CAM_NODE%" --check "%~dp0server.mjs"
if errorlevel 1 goto fail
echo Inicializador verificado.
exit /b 0

:missing
echo Nao foi encontrado o Node.js.
echo Instale o Node.js ou confira a pasta runtime do Camili Dance.
pause
exit /b 1

:fail
echo.
echo Nao foi possivel iniciar o Camili Dance. A mensagem de erro esta acima.
pause
exit /b 1
