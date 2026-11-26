// 结构化日志：stdout JSON 行 + 文件
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function createLogger(dir) {
  if (dir) mkdirSync(dir, { recursive: true });
  const file = dir ? join(dir, `run-${new Date().toLocaleDateString("en-CA")}.log`) : null;

  const emit = (level, ev, extra = {}) => {
    const rec = { t: new Date().toISOString(), level, ev, ...extra };
    const line = JSON.stringify(rec);
    console.log(line);
    if (file) {
      try {
        appendFileSync(file, line + "\n");
      } catch {}
    }
  };

  return {
    info: (ev, extra) => emit("info", ev, extra),
    warn: (ev, extra) => emit("warn", ev, extra),
    error: (ev, extra) => emit("error", ev, extra),
    file,
  };
}
