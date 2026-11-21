// 增量读取 raw-debug.jsonl 的新增行
// - 只消费以 \n 结尾的完整行（避免读到写了一半的 JSON）
// - 记录偏移量到状态文件，重启后续读
// - 文件被截断/重建时自动归零并告警
import { openSync, readSync, closeSync, statSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, dirname as dn } from "node:path";

export function createTail({ file, stateFile, fromStart = false, log = () => {} }) {
  let offset = 0;
  let primed = false;

  function loadState() {
    if (!stateFile || !existsSync(stateFile)) return null;
    try {
      return JSON.parse(readFileSync(stateFile, "utf8"));
    } catch {
      return null;
    }
  }

  function saveState(size) {
    if (!stateFile) return;
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(
      stateFile,
      JSON.stringify({ file, offset, size, updatedAt: new Date().toISOString() }),
    );
  }

  /** 初始化偏移量。首次启动：fromStart ? 0 : 文件末尾 */
  function prime() {
    if (primed) return;
    primed = true;
    if (!existsSync(file)) {
      offset = 0;
      return;
    }
    const size = statSync(file).size;
    const st = loadState();
    if (st && typeof st.offset === "number" && st.offset <= size) {
      offset = st.offset;
      log("tail.resume", { offset, size });
      return;
    }
    if (st && st.offset > size) {
      log("tail.truncated", { prevOffset: st.offset, size });
      offset = 0;
      return;
    }
    offset = fromStart ? 0 : size;
    log("tail.init", { offset, size, fromStart });
  }

  /** 读取自上次以来的新增完整行，返回解析后的对象数组 */
  function readNew() {
    prime();
    if (!existsSync(file)) return [];
    const size = statSync(file).size;
    if (size < offset) {
      log("tail.truncated", { prevOffset: offset, size });
      offset = 0;
    }
    if (size === offset) return [];

    const len = size - offset;
    const buf = Buffer.alloc(len);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, len, offset);
    } finally {
      closeSync(fd);
    }

    // 只取到最后一个换行符为止
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < 0) return []; // 半行，等下次

    const chunk = buf.subarray(0, lastNl + 1).toString("utf8");
    offset += lastNl + 1;
    saveState(size);

    const out = [];
    for (const line of chunk.split("\n")) {
      const s = line.trim();
      if (!s) continue;
      try {
        out.push(JSON.parse(s));
      } catch (e) {
        log("tail.badjson", { len: s.length, err: String(e.message).slice(0, 80) });
      }
    }
    return out;
  }

  return {
    readNew,
    get offset() {
      return offset;
    },
  };
}
