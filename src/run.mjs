#!/usr/bin/env node
// 主运行器：单实例锁 → 扫码页 → 登录 → 逐条处理 → 微信汇报
// 用法：node src/run.mjs [--once] [--max N]
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { openQueue, STATUS } from "./queue.mjs";
import { launchBrowser, closeBrowser } from "./browser.mjs";
import { ensureLogin } from "./auth.mjs";
import { processTask } from "./worker.mjs";
import { sendWechatText } from "./notifier.mjs";
import { createQrServer } from "./httpqr.mjs";
import { loadHttpToken } from "./http-auth.mjs";
import { acquireLock } from "./lock.mjs";

const args = process.argv.slice(2);
const once = args.includes("--once");
const maxArg = args.indexOf("--max");
const maxOverride = maxArg >= 0 ? Number(args[maxArg + 1]) : null;

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));
const q = openQueue(join(cfg.dataDir, "queue.db"));

const recovered = q.recoverStuck();
if (recovered) log.info("startup.recovered", { rolledBack: recovered });

const useNotify = cfg.notifyEnabled !== false;
const httpToken = loadHttpToken(cfg.dataDir);

function qrBase() {
  if (cfg.publicUrl) return cfg.publicUrl.replace(/\/+$/, "");
  const host = cfg.httpHost === "0.0.0.0" ? "127.0.0.1" : cfg.httpHost;
  return `http://${host}:${cfg.httpPort}`;
}

async function notify(text) {
  if (!useNotify) return { ok: false, reason: "disabled" };
  return sendWechatText(cfg, text, (e, x) => log.info(e, x));
}

let ctx = null;
let server = null;
let lock = null;
const startedAt = Date.now();

async function main() {
  lock = acquireLock(join(cfg.dataDir, "worker.lock"), (e, x) => log.info(e, x));

  server = createQrServer({ port: cfg.httpPort, host: cfg.httpHost, token: httpToken, log: (e, x) => log.info(e, x), outDir: cfg.outDir });
  await server.listen();
  const qrUrl = `${qrBase()}/qr?t=${encodeURIComponent(httpToken)}`;
  log.info("http.ready", { qrBase: qrBase() });

  const pending = q.pendingCount();
  log.info("run.start", { pending, batchSize: maxOverride ?? cfg.batchSize });
  if (!pending) {
    log.info("run.idle", {});
    server.setPhase("idle");
    return;
  }

  const b = await launchBrowser(cfg, (e, x) => log.info(e, x));
  ctx = b.ctx;
  const page = b.page;

  let lastQrNotify = 0;
  const logged = await ensureLogin(
    page,
    cfg,
    (e, x) => log.info(e, x),
    async (qrPath) => {
      try {
        server.setQr(readFileSync(qrPath));
      } catch {}
      const now = Date.now();
      if (now - lastQrNotify > cfg.qrResendMin * 60_000 || lastQrNotify === 0) {
        lastQrNotify = now;
        await notify(
          cfg.publicUrl
            ? `⚠️ 小红书登录已失效，请点开扫码：\n${qrUrl}`
            : "⚠️ 小红书登录已失效，请在电脑运行「node src/cli.mjs url」打开扫码页。",
        );
      }
    },
    () => server.needsRefresh(),
  );

  if (!logged) {
    log.error("run.abort", { reason: "not logged in" });
    server.setPhase("login-failed");
    return;
  }
  server.setLoggedIn(true);
  server.setPhase("running");

  const maxTasks = maxOverride ?? cfg.batchSize;
  let processed = 0;
  let failed = 0;
  let first = true;

  while (processed + failed < maxTasks) {
    const task = first ? q.nextNewest() : q.nextOldest();
    first = false;
    if (!task) break;

    q.mark(task.id, STATUS.PROCESSING);
    log.info("task.begin", { id: task.id, url: task.url, attempt: task.attempts });

    let r;
    try {
      r = await processTask(page, task, cfg, (e, x) => log.info(e, x), q);
    } catch (e) {
      r = { ok: false, errorKind: "ui", errorMsg: String(e?.message || e).slice(0, 200) };
    }

    if (r.ok) {
      processed++;
      q.mark(task.id, STATUS.DONE, { outputPath: r.path, clearError: true });
      log.info("task.done", { id: task.id, title: r.title, path: r.path });
      await notify(`✅ 文案已生成\n\n**${r.title}**\n🔗 来源：${task.url}\n${r.answer.slice(0, 400)}`);
    } else if (r.errorKind === "quota") {
      q.mark(task.id, STATUS.DEFERRED, { errorKind: "quota", errorMsg: r.errorMsg });
      log.warn("task.deferred", { id: task.id, msg: r.errorMsg });
      await notify(`⚠️ 点点配额已用完，剩余任务顺延到下次。`);
      break;
    } else if (r.errorKind === "login") {
      q.mark(task.id, STATUS.NEEDS_LOGIN, { errorKind: "login", errorMsg: r.errorMsg });
      log.warn("task.needs_login", { id: task.id });
      const ok = await ensureLogin(
        page,
        cfg,
        (e, x) => log.info(e, x),
        async (p) => {
          try { server.setQr(readFileSync(p)); } catch {}
          await notify(
      cfg.publicUrl
        ? `⚠️ 处理中途登录失效，请点开扫码：\n${qrUrl}`
        : "⚠️ 处理中途登录失效，请在电脑运行「node src/cli.mjs url」打开扫码页。",
    );
        },
        () => server.needsRefresh(),
      );
      if (!ok) break;
      first = true; // 重新登录后从头取最新
      continue;
    } else if (r.errorKind === "permanent") {
      failed++;
      q.mark(task.id, STATUS.FAILED, { errorKind: "permanent", errorMsg: r.errorMsg });
      log.warn("task.failed", { id: task.id, msg: r.errorMsg });
    } else if (task.attempts < cfg.maxUiRetries) {
      q.mark(task.id, STATUS.RETRY, { errorKind: "ui", errorMsg: r.errorMsg });
      log.warn("task.retry", { id: task.id, attempt: task.attempts + 1, msg: r.errorMsg });
    } else {
      failed++;
      q.mark(task.id, STATUS.FAILED, { errorKind: "ui", errorMsg: r.errorMsg });
      log.warn("task.failed", { id: task.id, msg: r.errorMsg });
    }

    if (processed + failed < maxTasks && q.pendingCount() > 0) {
      const min = cfg.itemDelayMin * 60_000;
      const max = cfg.itemDelayMax * 60_000;
      const wait = Math.round(min + Math.random() * Math.max(0, max - min));
      log.info("task.cooldown", { waitMs: wait });
      await new Promise((r2) => setTimeout(r2, wait));
    }
  }

  const remaining = q.pendingCount();
  log.info("run.end", {
    processed,
    failed,
    remaining,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
  });
  server.setPhase("done");
  if (processed || failed || remaining) {
    await notify(
      `📋 本批完成：成功 ${processed} 条，失败 ${failed} 条，剩余 ${remaining} 条待处理。`,
    );
  }
}

async function cleanup(sig) {
  log.info("shutdown", { sig });
  await closeBrowser(ctx, (e, x) => log.info(e, x));
  try { server?.close(); } catch {}
  try { q.close(); } catch {}
  try { lock?.release(); } catch {}
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await cleanup(sig);
    process.exit(0);
  });
}

main()
  .catch((e) => log.error("run.fatal", { msg: String(e?.message || e) }))
  .finally(async () => {
    await cleanup("end");
    setTimeout(() => process.exit(0), 200);
  });
