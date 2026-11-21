#!/usr/bin/env node
// 常驻服务：收消息 → 入队 → 按批处理 → 静默 → 继续
// - 事件驱动：raw-debug.jsonl 有新链接就入队
// - 每批最多 batchSize 条，之后静默 batchCooldownMin 分钟
// - 队列空则休眠，等新消息
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { openQueue, STATUS } from "./queue.mjs";
import { createTail } from "./tail.mjs";
import { extractUrl, extractKey, isXhsUrl } from "./links.mjs";
import { launchBrowser, closeBrowser } from "./browser.mjs";
import { ensureLogin } from "./auth.mjs";
import { processTask } from "./worker.mjs";
import { sendWechatText } from "./notifier.mjs";
import { createQrServer } from "./httpqr.mjs";
import { acquireLock } from "./lock.mjs";
import { handleCommand } from "./commands.mjs";

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));
const q = openQueue(join(cfg.dataDir, "queue.db"));

const recovered = q.recoverStuck();
if (recovered) log.info("startup.recovered", { rolledBack: recovered });

const useNotify = cfg.notifyEnabled !== false;
const notify = (text, opts = {}) =>
  useNotify ? sendWechatText(cfg, text, (e, x) => log.info(e, x), opts) : Promise.resolve({ ok: false });

function lanIp() {
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === "IPv4" && !ni.internal) return ni.address;
    }
  }
  return "127.0.0.1";
}

const tail = createTail({
  file: cfg.rawDebugPath,
  stateFile: cfg.tailStatePath,
  fromStart: cfg.fromStart,
  log: (e, x) => log.info(e, x),
});

let ctx = null;
let page = null;
let server = null;
let lock = null;
let busy = false;
let cooldownUntil = 0;
let lastQrNotify = 0;
let qrUrl = "";

async function ensureBrowser() {
  if (ctx && page) return { ctx, page };
  const b = await launchBrowser(cfg, (e, x) => log.info(e, x));
  ctx = b.ctx;
  page = b.page;
  return { ctx, page };
}

function intake() {
  let records = [];
  try {
    records = tail.readNew();
  } catch (e) {
    log.error("intake.failed", { msg: String(e?.message || e) });
    return;
  }
  for (const rec of records) {
    const items = Array.isArray(rec?.item_list) ? rec.item_list : [];
    const text = items.map((it) => (it?.text_item?.text ? String(it.text_item.text) : "")).filter(Boolean).join("\n").trim();
    if (!text) continue;

    // 指令（清单/状态/帮助）优先处理，不当作链接
    const reply = handleCommand(text, cfg, q, {
      baseUrl: qrUrl.replace(/\/qr$/, ""),
      runtime: { busy, cooldownUntil },
    });
    if (reply) {
      const parts = Array.isArray(reply) ? reply : [reply];
      log.info("msg.command", { head: text.slice(0, 20), parts: parts.length });
      void (async () => {
        for (let i = 0; i < parts.length; i++) {
          let res = await sendWechatText(cfg, parts[i], (e, x) => log.info(e, x), { force: true });
          // 发送超时/失败重试一次：iLink 偶发卡住 20 秒，重试通常能成功
          if (!res || !res.ok) {
            log.warn("command.retry_send", { part: i + 1, reason: res && res.reason });
            await new Promise((r) => setTimeout(r, 1200));
            res = await sendWechatText(cfg, parts[i], (e, x) => log.info(e, x), { force: true });
            if (!res || !res.ok) log.error("command.send_failed", { part: i + 1 });
          }
          if (i < parts.length - 1) await new Promise((r) => setTimeout(r, 400));
        }
      })();
      continue;
    }

    const url = extractUrl(text);
    if (!url || !isXhsUrl(url)) {
      // 超出服务边界：不丢弃，转交助手
      const id = q.enqueueHandoff({ rawText: text, from: rec?.from_user_id || "" });
      log.info("msg.handoff", { id, head: text.slice(0, 30), pending: q.handoffCount() });
      void notify(
        `📨 这条不在采集范围内，已转交给助手处理：\n「${text.slice(0, 40)}」\n（回复助手即可继续）`,
        { force: true },
      );
      continue;
    }
    const key = extractKey(url);
    // 完整链接形式（不带 short: 前缀）可直接和已解析记录比对
    const plainId = key && !key.startsWith("short:") ? key.replace(/^url:/, "") : null;
    if (plainId) {
      const seen = q.existsAnyByNoteId(plainId);
      if (seen) {
        log.info("msg.duplicate_note", { seenIn: seen.id, noteId: plainId });
        void notify(`⏭ 这条已经收录过了（#{${seen.id}}），跳过。`, { force: true });
        continue;
      }
    }

    const r = q.enqueue({ noteId: key, url, rawText: text });
    log.info(r.duplicate ? "msg.duplicate" : "msg.queued", { id: r.id, pending: q.pendingCount() });

  }
}

async function onQr(qrPath) {
  try { server.setQr(readFileSync(qrPath)); } catch {}
  const now = Date.now();
  if (now - lastQrNotify > cfg.qrResendMin * 60_000) {
    lastQrNotify = now;
    await notify(`⚠️ 小红书登录已失效，请点开扫码：\n${qrUrl}`);
  }
}

async function runBatch() {
  if (busy) return; // 双保险：同一时刻只允许一批
  busy = true; // 同步置位，防止相邻心跳重复开工
  const batch = cfg.batchSize;
  let processed = 0;
  let failed = 0;

  try {
    const b = await ensureBrowser();
    page = b.page;

    if (!server) {
      server = createQrServer({ port: cfg.httpPort, log: (e, x) => log.info(e, x), outDir: cfg.outDir });
      await server.listen();
      qrUrl = cfg.publicUrl ? cfg.publicUrl.replace(/\/+$/, "") + "/qr" : `http://${lanIp()}:${cfg.httpPort}/qr`;
      log.info("http.ready", { qrUrl });
    }

    const ok = await ensureLogin(
      page, cfg, (e, x) => log.info(e, x), onQr, () => server.needsRefresh(),
    );
    if (!ok) { log.error("batch.login_failed", {}); return; }
    server.setLoggedIn(true);
    server.setPhase("running");

    log.info("batch.start", { pending: q.pendingCount(), batch });
    let first = true;
    while (processed + failed < batch) {
      const task = first ? q.nextNewest() : q.nextOldest();
      first = false;
      if (!task) break;

      q.mark(task.id, STATUS.PROCESSING);
      log.info("task.begin", { id: task.id, attempt: task.attempts });

      let r;
      try {
        r = await processTask(page, task, cfg, (e, x) => log.info(e, x), q);
      } catch (e) {
        r = { ok: false, errorKind: "ui", errorMsg: String(e?.message || e).slice(0, 200) };
      }

      if (r.ok) {
        processed++;
        q.mark(task.id, STATUS.DONE, { outputPath: r.path, clearError: true });
        log.info("task.done", { id: task.id, title: r.title });
        await notify(`✅ 已采集《${r.title}》\n${r.answer.replace(/\s/g, "").length} 字 · 文稿已存本地`);
      } else if (r.errorKind === "quota") {
        q.mark(task.id, STATUS.DEFERRED, { errorKind: "quota", errorMsg: r.errorMsg });
        log.warn("task.deferred", { id: task.id });
        await notify("⚠️ 点点配额已用完，剩余任务顺延到下次。");
        break;
      } else if (r.errorKind === "login") {
        q.mark(task.id, STATUS.NEEDS_LOGIN, { errorKind: "login", errorMsg: r.errorMsg });
        const ok2 = await ensureLogin(page, cfg, (e, x) => log.info(e, x), onQr, () => server.needsRefresh());
        if (!ok2) break;
        server.setLoggedIn(true);
        first = true;
        continue;
      } else if (r.errorKind === "permanent" || task.attempts >= cfg.maxUiRetries) {
        failed++;
        q.mark(task.id, STATUS.FAILED, { errorKind: r.errorKind || "ui", errorMsg: r.errorMsg });
        log.warn("task.failed", { id: task.id, msg: r.errorMsg });
      } else {
        q.mark(task.id, STATUS.RETRY, { errorKind: "ui", errorMsg: r.errorMsg });
        log.warn("task.retry", { id: task.id, attempt: task.attempts + 1 });
      }

      if (processed + failed < batch && q.pendingCount() > 0) {
        const wait = Math.round(
          (cfg.itemDelayMin * 60_000) +
            Math.random() * (cfg.itemDelayMax - cfg.itemDelayMin) * 60_000,
        );
        log.info("task.cooldown", { waitMs: wait });
        await new Promise((r2) => setTimeout(r2, wait));
      }
    }

    const remaining = q.pendingCount();
    log.info("batch.end", { processed, failed, remaining });
    await notify(`📋 本批完成：成功 ${processed} 条，失败 ${failed} 条，剩余 ${remaining} 条。`);
  } catch (e) {
    log.error("batch.error", { msg: String(e?.message || e) });
  } finally {
    busy = false;
    const left = q.pendingCount();
    if (left > 0) {
      // 只有还有积压才进入冷却；时长在 [batchCooldownMin, batchCooldownMax] 间随机
      const lo = cfg.batchCooldownMin ?? 8;
      const hi = Math.max(lo, cfg.batchCooldownMax ?? lo);
      const min = Math.round(lo + Math.random() * (hi - lo));
      cooldownUntil = Date.now() + min * 60_000;
      log.info("batch.cooldown", { left, untilMin: min });
    } else {
      // 队列已清空：直接空闲，下一条链接来了立刻处理
      cooldownUntil = 0;
      log.info("batch.idle", {});
    }
  }
}

/**
 * 每 5 秒一次的心跳：只做"收消息 + 决定要不要开工"。
 * 采集批次用 void 扔到后台，绝不 await —— 否则一次批次会拖住整个心跳，
 * 期间收到的指令（清单/状态）和链接都读不到。
 */
function tick() {
  try {
    intake(); // 指令与链接都在这里处理，永远先跑
  } catch (e) {
    log.error("intake.error", { msg: String(e?.message || e) });
  }

  if (busy) return;
  if (q.pendingCount() <= 0) {
    // 空闲时检查：昨天因配额顺延的任务是否该重新入队
    try {
      const n = q.requeueDeferredNotToday(new Date().toLocaleDateString("en-CA"));
      if (n) log.info("deferred.requeued", { n });
    } catch (e) {
      log.error("deferred.requeue_failed", { msg: String(e?.message || e) });
    }
    if (q.pendingCount() <= 0) return;
  }
  if (Date.now() < cooldownUntil) return;

  void runBatch(); // 后台执行，不阻塞心跳
}

async function main() {
  lock = acquireLock(join(cfg.dataDir, "worker.lock"), (e, x) => log.info(e, x));

  server = createQrServer({ port: cfg.httpPort, log: (e, x) => log.info(e, x), outDir: cfg.outDir });
  await server.listen();
  qrUrl = cfg.publicUrl ? cfg.publicUrl.replace(/\/+$/, "") + "/qr" : `http://${lanIp()}:${cfg.httpPort}/qr`;
  log.info("service.start", {
    qrUrl,
    pending: q.pendingCount(),
    batchSize: cfg.batchSize,
    cooldownMin: cfg.batchCooldownMin,
    quiet: `${cfg.quietStartHour}:00-${cfg.quietEndHour}:00`,
  });

  // 先注册轮询，再跑第一批：否则 runBatch 期间（几分钟到十几分钟）轮询不会启动，
  // 期间收到的指令和链接全都读不到。
  setInterval(() => { void tick(); }, cfg.pollSec * 1000);
  void tick();
}

async function shutdown(sig) {
  log.info("shutdown", { sig });
  await closeBrowser(ctx, (e, x) => log.info(e, x));
  try { server?.close(); } catch {}
  try { q.close(); } catch {}
  try { lock?.release(); } catch {}
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => { await shutdown(sig); process.exit(0); });
}

main().catch(async (e) => {
  log.error("service.fatal", { msg: String(e?.message || e) });
  await shutdown("fatal");
  process.exit(1);
});
