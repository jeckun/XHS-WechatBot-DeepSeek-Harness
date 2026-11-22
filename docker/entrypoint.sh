#!/bin/sh
set -e

# 启动虚拟屏（headed 浏览器需要 DISPLAY）
Xvfb :99 -screen 0 1440x900x24 >/tmp/xvfb.log 2>&1 &
sleep 2

# 把虚拟屏投成网页：x11vnc(5900) + websockify/noVNC(6080)
# 仅局域网可访问；看画面用 http://<IP>:6080/vnc.html
if [ "${XHS_VNC:-1}" = "1" ]; then
  x11vnc -display :99 -forever -shared -nopw -rfbport 5900 -o /tmp/x11vnc.log >/dev/null 2>&1 &
  websockify --web=/usr/share/novnc 6080 localhost:5900 >/tmp/websockify.log 2>&1 &
  echo "[entrypoint] VNC: http://0.0.0.0:6080/vnc.html"
fi

ENTRY="${XHS_ENTRY:-service.mjs}"
echo "[entrypoint] Xvfb ready, starting $ENTRY $*"

exec node "/app/src/$ENTRY" "$@"
