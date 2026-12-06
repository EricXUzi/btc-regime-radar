#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

PID_FILE="data/server.pid"
LOG_FILE="data/server.log"
PORT="${PORT:-8790}"

mkdir -p data

if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  OLD_PORT="$(cat data/server.port 2>/dev/null || echo "$PORT")"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "[BTC 区间镜] 服务已在运行 (PID ${OLD_PID})：http://127.0.0.1:${OLD_PORT}"
    open "http://127.0.0.1:${OLD_PORT}" >/dev/null 2>&1 || true
    exit 0
  fi
fi

while lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; do
  PORT=$((PORT + 1))
done

if [ ! -d "node_modules" ]; then
  echo "[BTC 区间镜] 首次运行，正在安装依赖..."
  npm install
fi

if [ ! -d "dist" ] || [ "${1:-}" = "--rebuild" ]; then
  echo "[BTC 区间镜] 正在构建前端..."
  npm run build
fi

echo "$PORT" > data/server.port

if [ "${1:-}" = "--bg" ] || [ "${1:-}" = "-d" ]; then
  nohup env PORT="$PORT" node server.mjs >"$LOG_FILE" 2>&1 </dev/null &
  NEW_PID=$!
  echo "$NEW_PID" >"$PID_FILE"
  sleep 0.8
  echo "[BTC 区间镜] 已在后台启动 (PID ${NEW_PID})：http://127.0.0.1:${PORT}"
  echo "[BTC 区间镜] 停止请运行：./stop.sh"
  open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
  exit 0
fi

echo "[BTC 区间镜] 启动本地复盘台：http://127.0.0.1:${PORT}"
(sleep 0.8 && open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true) &
exec env PORT="$PORT" node server.mjs
