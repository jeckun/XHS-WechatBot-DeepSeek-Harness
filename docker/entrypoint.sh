#!/bin/sh
set -e

# 虚拟屏尺寸：默认 1440x1200（比视口高，留出浏览器工具栏的空间，避免底部被裁掉）
SCREEN_W="${SCREEN_W:-1280}"
SCREEN_H="${SCREEN_H:-820}"

# 清理上次 stop/start 留下的 X lock/socket；否则 Xvfb 会静默退出，
# 浏览器随后报 "Missing X server or $DISPLAY"。
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
mkdir -p /tmp/.X11-unix

Xvfb :99 -screen 0 ${SCREEN_W}x${SCREEN_H}x24 >/tmp/xvfb.log 2>&1 &
sleep 2
if [ ! -S /tmp/.X11-unix/X99 ]; then
  echo "[entrypoint] Xvfb failed to start"
  cat /tmp/xvfb.log 2>/dev/null || true
  exit 1
fi

# 把虚拟屏投成网页：x11vnc(5900) + websockify/noVNC(6080)
# 仅局域网可访问；看画面用 http://<IP>:6080/vnc.html
if [ "${XHS_VNC:-1}" = "1" ]; then
  x11vnc -display :99 -forever -shared -localhost -nopw -rfbport 5900 -o /tmp/x11vnc.log >/dev/null 2>&1 &
  websockify --web=/usr/share/novnc 6080 localhost:5900 >/tmp/websockify.log 2>&1 &
  echo "[entrypoint] VNC: http://0.0.0.0:6080/vnc.html  (screen ${SCREEN_W}x${SCREEN_H})"
fi

ENTRY="${XHS_ENTRY:-service.mjs}"
echo "[entrypoint] Xvfb ready, starting $ENTRY $*"

exec node "/app/src/$ENTRY" "$@"
