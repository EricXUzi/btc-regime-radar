#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo "[BTC 区间镜] 1/3 构建生产包..."
npm run build
touch dist/.nojekyll

echo "[BTC 区间镜] 2/3 发布 dist/ 到 gh-pages 分支..."
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
cp -R dist/. "$TMP_DIR/"
REMOTE_URL="$(git remote get-url origin)"

(
  cd "$TMP_DIR"
  git init -q -b gh-pages
  git add -A
  git commit -q -m "Deploy BTC Regime Radar $(date '+%Y-%m-%d %H:%M:%S')"
  git remote add origin "$REMOTE_URL"
  git push -f origin gh-pages
)

echo "[BTC 区间镜] 3/3 发布完成：https://ericxuzi.github.io/btc-regime-radar/"
