// 单实例锁（心跳式）
// 不用 pid 判断（容器重建后 pid 会重复），改为周期性 touch 锁文件 + 记录 hostname。
// 心跳超 60 秒，或发现锁来自另一个容器（hostname 不同），即视为陈旧。
import {
  openSync, writeSync, closeSync, existsSync, unlinkSync, mkdirSync,
  statSync, utimesSync, readFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { hostname } from "node:os";

const STALE_MS = 60_000;
const HEARTBEAT_MS = 20_000;

export function acquireLock(lockPath, log) {
  mkdirSync(dirname(lockPath), { recursive: true });

  if (existsSync(lockPath)) {
    const ageMs = Date.now() - statSync(lockPath).mtimeMs;
    let sameHost = true;
    try {
      const prev = JSON.parse(readFileSync(lockPath, "utf8"));
      sameHost = (prev.host || "") === hostname();
    } catch {}

    // 换容器后 hostname 变了：即便心跳还"新鲜"，也一定是上一个容器的残留
    if (sameHost && ageMs < STALE_MS) {
      throw new Error(
        `已有实例在运行（锁文件 ${Math.round(ageMs / 1000)} 秒前仍有心跳）。` +
          `若确认没有，删除 ${lockPath} 后重试。`,
      );
    }
    log?.("lock.stale", { ageSec: Math.round(ageMs / 1000), sameHost });
  }

  const fd = openSync(lockPath, "w");
  writeSync(
    fd,
    JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }),
  );
  closeSync(fd);

  const timer = setInterval(() => {
    try { const now = new Date(); utimesSync(lockPath, now, now); } catch {}
  }, HEARTBEAT_MS);
  timer.unref?.();

  return {
    path: lockPath,
    release() {
      clearInterval(timer);
      try { unlinkSync(lockPath); } catch {}
    },
  };
}
