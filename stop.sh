#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

PID_FILE="data/server.pid"
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    rm -f "$PID_FILE"
    echo "[BTC 区间镜] 已停止服务 (PID ${PID})"
    exit 0
  fi
  rm -f "$PID_FILE"
fi
echo "[BTC 区间镜] 未发现运行中的后台服务"
