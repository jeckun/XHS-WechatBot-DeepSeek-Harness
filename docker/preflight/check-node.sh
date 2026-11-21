#!/bin/sh
echo "alpine: $(cat /etc/alpine-release)"
apk add --no-cache nodejs-current >/tmp/apk.log 2>&1 || { echo "apk failed"; tail -5 /tmp/apk.log; exit 1; }
echo "node: $(node -v)"
node -e "const s=require('node:sqlite'); const db=new s.DatabaseSync(':memory:'); db.exec('CREATE TABLE t(a)'); console.log('sqlite ok')" || echo "sqlite missing"
