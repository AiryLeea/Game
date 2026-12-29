@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo 请安装 Node.js 24 或更高版本 https://nodejs.org/
  echo 也可以直接打开 index.html 单机游玩。
  pause
  popd
  exit /b 1
)
node server.js --open %*
if errorlevel 1 pause
popd
