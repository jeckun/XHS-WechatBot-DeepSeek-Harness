#!/usr/bin/env node
// 主循环：跟踪 raw-debug.jsonl → 解析链接 → 入队
// 说明：本阶段（M2）只做"收消息入队"，不启动浏览器。
import { join } from "node:path";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { openQueue, STATUS } from "./queue.mjs";
import { createTail } from "./tail.mjs";
import { extractUrl, extractKey, isXhsUrl } from "./links.mjs";

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));
const q = openQueue(join(cfg.dataDir, "queue.db"));

const recovered = q.recoverStuck();
if (recovered) log.info("startup.recovered", { rolledBack: recovered });

const tail = createTail({
  file: cfg.rawDebugPath,
  stateFile: cfg.tailStatePath,
  fromStart: cfg.fromStart,
  log: (ev, extra) => log.info(ev, extra),
});

/** 从一条原始记录里取出文本 */
function textOf(rec) {
  const items = Array.isArray(rec?.item_list) ? rec.item_list : [];
  return items
    .map((it) => (it?.text_item?.text ? String(it.text_item.text) : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function handleRecord(rec) {
  const text = textOf(rec);
  if (!text) {
    log.info("msg.no_text", { seq: rec?.seq });
    return;
  }
  const url = extractUrl(text);
  if (!url || !isXhsUrl(url)) {
    const id = q.enqueueIgnored({ rawText: text });
    log.info("msg.ignored", { seq: rec?.seq, id, head: text.slice(0, 40) });
    return;
  }
  const key = extractKey(url);
  const r = q.enqueue({ noteId: key, url, rawText: text });
  log.info(r.duplicate ? "msg.duplicate" : "msg.queued", {
    seq: rec?.seq,
    id: r.id,
    key,
    url,
    pending: q.pendingCount(),
  });
}

function tick() {
  try {
    const records = tail.readNew();
    if (!records.length) return;
    log.info("tail.batch", { n: records.length, offset: tail.offset });
    for (const rec of records) handleRecord(rec);
  } catch (e) {
    log.error("tick.failed", { msg: String(e?.message || e) });
  }
}

log.info("startup", {
  rawDebug: cfg.rawDebugPath,
  pollSec: cfg.pollSec,
  fromStart: cfg.fromStart,
  pending: q.pendingCount(),
});

tick(); // 启动时先补一次
const timer = setInterval(tick, cfg.pollSec * 1000);

function shutdown(sig) {
  log.info("shutdown", { sig });
  clearInterval(timer);
  q.close();
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
