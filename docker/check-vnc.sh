#!/bin/sh
apk update >/dev/null 2>&1
for p in x11vnc novnc websockify; do
  echo "--- $p ---"
  apk search -q "$p" 2>/dev/null | head -4
  apk info -e "$p" >/dev/null 2>&1 && echo "(已安装)" || true
done
