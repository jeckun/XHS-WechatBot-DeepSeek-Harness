// 队列暂停闸门：用 data/paused.json 做跨进程开关
// 服务每个 tick 读这个文件；CLI 和微信指令都能改它
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

const FILE = "paused.json";

export function pausedPath(dataDir) {
  return join(dataDir, FILE);
}

export function isPaused(dataDir) {
  return existsSync(pausedPath(dataDir));
}

export function pauseInfo(dataDir) {
  try {
    return JSON.parse(readFileSync(pausedPath(dataDir), "utf8"));
  } catch {
    return null;
  }
}

export function setPaused(dataDir, on, note = "") {
  const p = pausedPath(dataDir);
  if (!on) {
    try { rmSync(p, { force: true }); } catch {}
    return { paused: false };
  }
  mkdirSync(dirname(p), { recursive: true });
  const info = { paused: true, at: new Date().toISOString(), note: String(note || "") };
  writeFileSync(p, JSON.stringify(info), "utf8");
  return info;
}
