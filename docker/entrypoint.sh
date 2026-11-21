#!/bin/sh
set -e

# 启动虚拟屏（headed 浏览器需要 DISPLAY）
Xvfb :99 -screen 0 1440x900x24 >/tmp/xvfb.log 2>&1 &
sleep 2

ENTRY="${XHS_ENTRY:-service.mjs}"
echo "[entrypoint] Xvfb ready, starting $ENTRY $*"

exec node "/app/src/$ENTRY" "$@"
