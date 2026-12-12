#!/usr/bin/env node
// 常驻服务：收消息 → 入队 → 按批处理 → 静默 → 继续
// - 事件驱动：raw-debug.jsonl 有新链接就入队
// - 每批最多 batchSize 条，之后静默 batchCooldownMin 分钟
// - 队列空则休眠，等新消息
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { openQueue, STATUS } from "./queue.mjs";
import { createTail } from "./tail.mjs";
import { extractUrl, extractKey, isXhsUrl } from "./links.mjs";
import { parseIgProfileUrl, igTaskKey } from "./ig/url.mjs";
import { processIgTask } from "./ig/task.mjs";
import { checkIgNetwork, loadIgNetState, saveIgNetState } from "./ig/network.mjs";
import { launchBrowser, closeBrowser } from "./browser.mjs";
import { ensureLogin } from "./auth.mjs";
import { processTask, startNewChat } from "./worker.mjs";
import { sendWechatText } from "./notifier.mjs";
import { createQrServer } from "./httpqr.mjs";
import { loadHttpToken } from "./http-auth.mjs";
import { acquireLock } from "./lock.mjs";
import { handleCommand } from "./commands.mjs";
import { isPaused, pauseInfo } from "./gate.mjs";

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));
const q = openQueue(join(cfg.dataDir, "queue.db"));
const httpToken = loadHttpToken(cfg.dataDir);

// 扫码页地址：默认本机 127.0.0.1；只有显式配了 XHS_PUBLIC_URL 才走局域网地址
function qrBase() {
  if (cfg.publicUrl) return cfg.publicUrl.replace(/\/+$/, "");
  const host = cfg.httpHost === "0.0.0.0" ? "127.0.0.1" : cfg.httpHost;
  return `http://${host}:${cfg.httpPort}`;
}
const qrUrl = `${qrBase()}/qr?t=${encodeURIComponent(httpToken)}`;
const qrUrlFile = join(cfg.dataDir, "qr-url.txt");
try {
  writeFileSync(qrUrlFile, `${qrUrl}\n`, { mode: 0o600 });
} catch (e) {
  log.warn("qr.url_file_failed", { msg: String(e?.message || e).slice(0, 120) });
}

const recovered = q.recoverStuck();
if (recovered) log.info("startup.recovered", { rolledBack: recovered });

const useNotify = cfg.notifyEnabled !== false;
/**
 * 发送微信文本，失败时退避重试。
 * iLink 在发送过于频繁时会返回 200 + errmsg "invalid request"，立刻重试必然再失败，
 * 所以这里用指数退避（5s → 20s），而不是毫秒级重试。
 */
async function sendWithRetry(text, opts = {}, delays = [5000, 20000]) {
  if (!useNotify) return { ok: false, reason: "disabled" };
  const fatal = new Set(["disabled", "quiet_hours", "no_token", "no_context_token", "token_stale"]);
  let res = await sendWechatText(cfg, text, (e, x) => log.info(e, x), opts);
  for (const d of delays) {
    if (res && res.ok) break;
    if (res && fatal.has(res.reason)) break;
    log.warn("notify.retry_later", { reason: res && res.reason, waitMs: d });
    await new Promise((r) => setTimeout(r, d));
    res = await sendWechatText(cfg, text, (e, x) => log.info(e, x), opts);
  }
  if (!res || !res.ok) log.error("notify.give_up", { reason: res && res.reason });
  return res;
}

const notify = (text, opts = {}) => sendWithRetry(text, opts);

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
let pausedLogged = false;
let quotaBackoffUntil = 0; // 真配额用完后的退避期，避免顺延→重排空转
let cooldownUntil = 0;
let lastQrNotify = 0;
// Ins 外网状态：VPN 没开时任务排队，退避结束自动再试
const igNet = loadIgNetState(cfg);

/** 外网不通的提醒：按 igNotifyMin 限频，避免每次重试都发微信 */
function notifyIgNet(text) {
  const now = Date.now();
  if (now - (igNet.lastNotifyAt || 0) < (cfg.igNotifyMin ?? 30) * 60_000) return;
  igNet.lastNotifyAt = now;
  saveIgNetState(cfg, igNet);
  void notify(text, { force: true });
}

/** 决定这一批能不能做 Ins：返回 false 表示外网不通/仍在退避期 */
async function ensureIgGate() {
  const now = Date.now();
  if (now < (igNet.backoffUntil || 0)) return false;
  // 刚确认可用：5 分钟内不重复探测
  if (igNet.ok === true && now - (igNet.checkedAt || 0) < 5 * 60_000) return true;

  const r = await checkIgNetwork(cfg);
  igNet.checkedAt = now;
  igNet.ok = r.ok;
  if (r.ok) {
    if (igNet.backoffUntil) log.info("ig.network_back", { ms: r.ms });
    igNet.backoffUntil = 0;
    saveIgNetState(cfg, igNet);
    return true;
  }

  const waitMin = cfg.igNetRetryMin ?? 10;
  igNet.backoffUntil = now + waitMin * 60_000;
  saveIgNetState(cfg, igNet);
  log.warn("ig.network_down", { reason: r.reason || r.status, ms: r.ms, retryMin: waitMin });
  notifyIgNet(`🌐 外网不可用（${r.reason || "请求失败"}），Ins 任务已排队，约 ${waitMin} 分钟后自动重试。`);
  return false;
}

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
      runtime: { busy, cooldownUntil },
    });
    if (reply) {
      // 搜索类指令是异步的（要问本地检索服务），统一用 Promise 处理
      void (async () => {
        const resolved = await reply;
        if (!resolved) return;
        const parts = Array.isArray(resolved) ? resolved : [resolved];
        log.info("msg.command", { head: text.slice(0, 20), parts: parts.length });
        for (let i = 0; i < parts.length; i++) {
          await sendWithRetry(parts[i], { force: true });
          if (i < parts.length - 1) await new Promise((r) => setTimeout(r, 400));
        }
      })();
      continue;
    }

    const url = extractUrl(text);

    // Ins 博主主页：记录 Bio/主页链接，并用最近视频生成画像
    const igUser = url ? parseIgProfileUrl(url) : null;
    if (igUser) {
      const key = igTaskKey(igUser);
      const r = q.enqueue({
        noteId: key,
        url,
        rawText: text,
        kind: "ig",
        title: `Ins @${igUser}`,
        refresh: true, // 重新发链接 = 重新采集画像
      });
      log.info(r.duplicate ? "msg.ig_duplicate" : "msg.ig_queued", {
        id: r.id,
        user: igUser,
        pending: q.pendingCount(),
      });
      if (!r.duplicate) {
        void notify(
          `📥 已收到 Ins 博主：@${igUser}\n外网可用时自动采集 Bio、最近视频并生成风格/受众/合作方向画像。`,
          { force: true },
        );
      }
      continue;
    }

    if (!url || !isXhsUrl(url)) {
      // 超出服务边界：不丢弃，转交助手
      const id = q.enqueueHandoff({ rawText: text, from: rec?.from_user_id || "" });
      log.info("msg.handoff", { id, len: text.length, pending: q.handoffCount() });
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
    if (cfg.publicUrl) {
      // 局域网模式：链接带令牌，手机可直接打开
      await notify(`⚠️ 小红书登录已失效，请点开扫码：\n${qrUrl}`);
      log.info("qr.notified", { mode: "url" });
    } else {
      // 仅本机模式：不把令牌放进微信，提示在电脑上打开
      await notify("⚠️ 小红书登录已失效，请在电脑运行「node src/cli.mjs url」打开扫码页。");
      log.info("qr.notified", { mode: "cli" });
    }
  }
}

async function runBatch() {
  if (busy) return; // 双保险：同一时刻只允许一批
  busy = true; // 同步置位，防止相邻心跳重复开工
  const batch = cfg.batchSize;
  let processed = 0;
  let failed = 0;

  try {
    // 外网预检：Ins 任务需要 VPN；不通就排队（退避后再试），不影响小红书任务
    const igPending = q.countPendingKind("ig");
    let allowIg = igPending > 0 ? await ensureIgGate() : true;
    if (!allowIg && q.pendingCount() === igPending) {
      log.info("ig.waiting_network", { pending: igPending });
      return;
    }

    const b = await ensureBrowser();
    page = b.page;

    if (!server) {
      server = createQrServer({
        port: cfg.httpPort,
        host: cfg.httpHost,
        token: httpToken,
        log: (e, x) => log.info(e, x),
        outDir: cfg.outDir,
      });
      const httpPort = await server.listen();
      log.info("http.ready", { port: httpPort, host: cfg.httpHost, qrUrlFile });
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
      // 冷却结束后也要再查一次暂停，否则暂停指令会晚一条才生效
      if (isPaused(cfg.dataDir)) {
        log.info("batch.paused", { done: processed + failed, left: q.pendingCount() });
        break;
      }
      const task = first ? q.nextNewest(allowIg ? null : ["xhs"]) : q.nextOldest(allowIg ? null : ["xhs"]);
      first = false;
      if (!task) {
        if (!allowIg && igPending > 0) log.info("ig.waiting_network", { pending: igPending });
        break;
      }

      q.mark(task.id, STATUS.PROCESSING);
      log.info("task.begin", { id: task.id, attempt: task.attempts, kind: task.kind || "xhs" });

      let r;
      try {
        r =
          task.kind === "ig"
            ? await processIgTask(page, task, cfg, (e, x) => log.info(e, x))
            : await processTask(page, task, cfg, (e, x) => log.info(e, x), q);
      } catch (e) {
        r = { ok: false, errorKind: "ui", errorMsg: String(e?.message || e).slice(0, 200) };
      }

      if (r.ok && r.skipped) {
        // 重复任务：worker 返回 skipped，此时没有 answer，不能走下面的正文分支
        processed++;
        q.mark(task.id, STATUS.DONE, { clearError: true });
        log.info("task.skipped", { id: task.id, title: r.title, reason: r.reason });
        await notify(`⏭ 已收录过《${r.title}》，跳过`);
      } else if (r.ok && task.kind === "ig") {
        processed++;
        q.mark(task.id, STATUS.DONE, { outputPath: r.path, clearError: true });
        const it = r.item || {};
        log.info("ig.task_done", { id: task.id, username: it.username, videos: it.videoCount });
        const collab = (it.collab || []).filter(Boolean).slice(0, 2);
        await notify(
          [
            `✅ Ins 博主已收录：${it.name}（@${it.username}）`,
            `👥 ${it.followers || "?"} 粉丝 · 最近 ${it.videoCount || 0} 条内容`,
            it.accountType ? `🏷 类型：${it.accountType}` : null,
            `🎯 风格：${it.style || "-"}`,
            `👥 受众：${it.audience || "-"}`,
            collab.length ? `💼 合作：${collab.join("；")}` : null,
            `🔗 ${it.url}`,
            `回复「Ins 清单」查看完整画像`,
          ]
            .filter(Boolean)
            .join("\n"),
        );
      } else if (r.ok) {
        processed++;
        q.mark(task.id, STATUS.DONE, { outputPath: r.path, clearError: true });
        log.info("task.done", { id: task.id, title: r.title });
        await notify(`✅ 已采集《${r.title}》\n${r.answer.replace(/\s/g, "").length} 字 · 文稿已存本地\n🔗 来源：${task.url}`);
      } else if (r.errorKind === "network") {
        // 采集途中外网断了：这条排队，本批不再碰 Ins，小红书任务照常继续
        q.mark(task.id, STATUS.DEFERRED, { errorKind: "network", errorMsg: r.errorMsg });
        const waitMin = cfg.igNetRetryMin ?? 10;
        igNet.backoffUntil = Date.now() + waitMin * 60_000;
        igNet.ok = false;
        igNet.checkedAt = Date.now();
        saveIgNetState(cfg, igNet);
        allowIg = false;
        log.warn("ig.network_failed", { id: task.id, msg: r.errorMsg, retryMin: waitMin });
        notifyIgNet(`🌐 采集 Ins 时外网断开（${r.errorMsg}），已排队，约 ${waitMin} 分钟后重试。`);
        continue;
      } else if (r.errorKind === "quota") {
        q.mark(task.id, STATUS.DEFERRED, { errorKind: "quota", errorMsg: r.errorMsg });
        log.warn("task.deferred", { id: task.id, msg: r.errorMsg });
        quotaBackoffUntil = Date.now() + (cfg.quotaBackoffMin ?? 30) * 60_000;
        log.info("quota.backoff", { untilMin: cfg.quotaBackoffMin ?? 30 });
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
        if (task.kind === "ig") {
          await notify(`⚠️ Ins 采集失败：${task.title || task.url}\n${r.errorMsg || "未知原因"}`);
        }
      } else {
        q.mark(task.id, STATUS.RETRY, { errorKind: "ui", errorMsg: r.errorMsg });
        log.warn("task.retry", { id: task.id, attempt: task.attempts + 1 });
      }

      // 这一条收尾后立刻清空点点对话：对话框应该时刻是干净的（Ins 任务不涉及点点）
      if (task.kind !== "ig") {
        try {
          await startNewChat(page, (e, x) => log.info(e, x), `clear-after#${task.id}`);
        } catch {}
      }

      if (isPaused(cfg.dataDir)) {
        log.info("batch.paused", { done: processed + failed, left: q.pendingCount() });
        break; // 这一条收尾后不再继续，剩下的留到恢复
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
    log.info("batch.end", { processed, failed, remaining, allowIg });
    if (processed + failed > 0) {
      await notify(`📋 本批完成：成功 ${processed} 条，失败 ${failed} 条，剩余 ${remaining} 条。`);
    }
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

  // 暂停闸门：data/paused.json 存在时不开新批次（当前这一条照常收尾）
  if (isPaused(cfg.dataDir)) {
    if (!pausedLogged) {
      pausedLogged = true;
      const info = pauseInfo(cfg.dataDir);
      log.info("queue.paused", { at: info?.at || null, note: info?.note || "" });
    }
    return;
  }
  pausedLogged = false;

  if (q.pendingCount() <= 0) {
    // 「新增」清空后，立刻把顺延的接上来（不用等第二天、也不用等空闲）
    // 但真实配额用完时要退避，否则会顺延→重排→又顺延地空转
    if (Date.now() < quotaBackoffUntil) return;
    try {
      const n = q.requeueByStatus("deferred");
      if (n) log.info("deferred.appended", { n, pending: q.pendingCount() });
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

  server = createQrServer({
    port: cfg.httpPort,
    host: cfg.httpHost,
    token: httpToken,
    log: (e, x) => log.info(e, x),
    outDir: cfg.outDir,
  });
  const httpPort = await server.listen();
  log.info("service.start", {
    httpPort,
    httpHost: cfg.httpHost,
    qrUrlFile,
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

