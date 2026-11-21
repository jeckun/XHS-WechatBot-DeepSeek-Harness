#!/bin/sh
echo "alpine: $(cat /etc/alpine-release)"
node -v
node -e "require('node:sqlite');console.log('sqlite ok')"
apk add --no-cache chromium xvfb >/tmp/apk.log 2>&1 && echo "apk ok" || { echo "apk FAILED"; tail -6 /tmp/apk.log; exit 1; }
ls -l /usr/bin/chromium* 2>/dev/null || echo "no chromium binary"
