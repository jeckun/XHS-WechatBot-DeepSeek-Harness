#!/bin/sh
apk update >/dev/null 2>&1
for p in font-noto-cjk font-wqy-zenhei font-wqy-microhei; do
  printf '%-22s' "$p"
  found=$(apk search -q "$p" 2>/dev/null | head -1)
  if [ -n "$found" ]; then echo "$found"; else echo '(无)'; fi
done
