@echo off
chcp 65001 >nul
setlocal EnableExtensions

cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未找到 Node.js。
  echo 请安装 Node.js 18 或更高版本后重新运行本脚本。
  echo 下载地址：https://nodejs.org/
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [错误] 未找到 npm。请重新安装 Node.js，并确认 npm 已加入 PATH。
  pause
  exit /b 1
)

if not exist "node_modules\mammoth\package.json" goto install_dependencies
if not exist "node_modules\jszip\package.json" goto install_dependencies
if not exist "node_modules\@xmldom\xmldom\package.json" goto install_dependencies
if not exist "node_modules\pdf-parse\package.json" goto install_dependencies
goto start_server

:install_dependencies
echo [1/2] 首次运行，正在安装依赖（需要网络）...
call npm ci --omit=dev --no-audit --no-fund
if errorlevel 1 (
  echo [错误] 依赖安装失败。请检查网络/代理后重试。
  pause
  exit /b 1
)

:start_server
set "DATA_ROOT=%LOCALAPPDATA%\HomeworkInjector"
if not exist "%DATA_ROOT%" mkdir "%DATA_ROOT%" >nul 2>&1

echo [2/2] 正在启动作业注入器...
echo 浏览器会自动打开 http://127.0.0.1:7788
echo 关闭本窗口即可停止服务。
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Sleep -Milliseconds 900; Start-Process 'http://127.0.0.1:7788'"
node webui.js --host 127.0.0.1 --port 7788 --data-root "%DATA_ROOT%"
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo 作业注入器已停止（退出码 %EXIT_CODE%）。
pause
exit /b %EXIT_CODE%
