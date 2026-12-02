@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 Node.js。请安装 Node.js 22 或更新版本后重新启动。
  pause
  exit /b 1
)
node -e "if(Number(process.versions.node.split('.')[0])<22)process.exit(1)"
if errorlevel 1 (
  echo Node.js 版本过低，本项目需要 Node.js 22 或更新版本。
  pause
  exit /b 1
)
if not exist "electron\main.mjs" (
  echo 缺少 electron\main.mjs。请在完整项目目录中运行。
  pause
  exit /b 1
)
if not exist "node_modules\.bin\electron.cmd" (
  echo 尚未安装桌面运行依赖。请在此目录打开终端并执行：
  echo npm install
  echo npm run setup:desktop
  echo 安装成功后重新双击此脚本。
  pause
  exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo 尚未下载 Electron 二进制。请在项目目录执行：
  echo npm run setup:desktop
  pause
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE="
echo 正在启动桌面版，数据默认保存在 %%APPDATA%%\OpenWorkbench。
call node_modules\.bin\electron.cmd .
if errorlevel 1 (
  echo 桌面版启动失败。请查看上面的错误信息。
  pause
)
endlocal
