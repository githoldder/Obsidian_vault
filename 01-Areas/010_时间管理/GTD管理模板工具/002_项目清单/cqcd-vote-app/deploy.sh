#!/usr/bin/env bash
set -e

APP_DIR="${1:-/opt/cqcd-vote-app}"
PORT="${PORT:-3000}"

echo "==> [1/4] 检查 Node.js (>=22)"
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  VER=$(node -v | sed 's/v//' | cut -d. -f1)
  if [ "$VER" -ge 22 ]; then
    NEED_NODE=0
    echo "已安装 Node $(node -v)"
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "==> [2/4] 安装依赖（国内镜像）"
cd "$APP_DIR"
npm config set registry https://registry.npmmirror.com
npm install --omit=dev

if ! command -v pm2 >/dev/null 2>&1; then
  sudo npm install -g pm2
fi

echo "==> [3/4] 启动 PM2 服务（端口 $PORT）"
PORT="$PORT" pm2 startOrReload ecosystem.config.js --update-env
pm2 save
pm2 startup | tail -n 1 | grep -E "^sudo " && eval "$(pm2 startup | tail -n 1)" || true

echo "==> [4/4] 部署完成"
echo "访问地址：http://101.34.72.227:${PORT}"
echo "如无法访问，请在腾讯云轻量控制台 -> 防火墙 放行 TCP ${PORT} 端口。"
