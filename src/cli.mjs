#!/usr/bin/env node
// 命令行入口：enqueue / list / stats / recover
// 用法：node src/cli.mjs <command> [...]
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { openQueue, STATUS } from "./queue.mjs";
import { extractUrl, extractKey, isXhsUrl, titleFromText } from "./links.mjs";
import { loadCatalog, upsertItem, setCategory, pendingItems } from "./catalog.mjs";
import { classify } from "./classify.mjs";
import { setPaused, isPaused, pauseInfo } from "./gate.mjs";
import { loadHttpToken } from "./http-auth.mjs";
import { join } from "node:path";
import { parseIgProfileUrl, igTaskKey, igProfileUrl, normalizeIgUsername } from "./ig/url.mjs";
import { listIgItems, readIgMarkdown, findIgItem } from "./ig/catalog.mjs";
import { reanalyzeIgProfile } from "./ig/task.mjs";
import { checkIgNetwork } from "./ig/network.mjs";

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));
const q = openQueue(join(cfg.dataDir, "queue.db"));

const [, , cmd, ...args] = process.argv;

function fmt(t) {
  const title = t.title || titleFromText(t.raw_text) || "-";
  return [
    String(t.id).padStart(3),
    t.status.padEnd(12),
    title.slice(0, 30).padEnd(32),
    (t.error_kind || "").padEnd(9),
    t.attempts,
    t.created_at.slice(11, 19),
    (t.url || "").slice(0, 50),
  ].join(" ");
}

switch (cmd) {
  case "enqueue": {
    const raw = args.join(" ");
    const url = extractUrl(raw) || (isXhsUrl(raw) ? raw : null);
    if (!url) {
      log.error("enqueue.invalid", { raw });
      process.exit(1);
    }
    const key = extractKey(url);
    const r = q.enqueue({ noteId: key, url, rawText: raw });
    log.info(r.duplicate ? "enqueue.duplicate" : "enqueue.ok", { id: r.id, key, url });
    break;
  }

  case "list": {
    const rows = q.db.prepare("SELECT * FROM tasks ORDER BY id ASC").all();
    if (!rows.length) {
      console.log("(队列为空)");
      break;
    }
    console.log("id  status       title                            err       try  time      url");
    for (const r of rows) console.log(fmt(r));
    console.log(`\n共 ${rows.length} 条`);
    break;
  }

  case "stats": {
    console.log(JSON.stringify(q.countByStatus(), null, 1));
    console.log("pending:", q.pendingCount());
    break;
  }

  case "report": {
    // 用户只看：完成多少、失败多少、失败原因
    const done = q.db.prepare("SELECT COUNT(*) n FROM tasks WHERE status='done'").get();
    const failed = q.db
      .prepare("SELECT * FROM tasks WHERE status='failed' ORDER BY id ASC")
      .all();
    console.log(`完成 ${Number(done.n)} 条`);
    console.log(`失败 ${failed.length} 条`);
    for (const r of failed) {
      console.log(`  #${r.id} [${r.error_kind || "-"}] ${r.error_msg || "(无原因)"}`);
    }
    console.log(`待处理 ${q.pendingCount()} 条`);
    break;
  }

  case "search": {
    const kw = args.join(" ").trim();
    if (!kw) { console.log("用法: node src/cli.mjs search <关键词>"); process.exit(1); }
    const url = (process.env.XHS_SEARCH_URL || "http://127.0.0.1:7788");
    try {
      const r = await fetch(`${url}/search?q=${encodeURIComponent(kw)}&limit=7`, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      console.log(`🔍 「${kw}」命中 ${j.hits.length} 篇 / ${j.ms}ms`);
      j.hits.forEach((h, i) => {
        console.log(`\n${i + 1}. ${h.title}`);
        console.log(`   ${h.date} · ${h.category || "（待分类）"} · score=${h.score}`);
        if (h.snippet) console.log(`   ${h.snippet}`);
      });
    } catch (e) {
      console.log(`检索服务不可用（${url}）：${String(e?.message || e)}`);
      console.log("先启动：node host-tools/searchd.mjs");
      process.exit(1);
    }
    break;
  }

  case "search-index": {
    const url = (process.env.XHS_SEARCH_URL || "http://127.0.0.1:7788");
    try {
      const r = await fetch(`${url}/reindex`, { method: "POST", signal: AbortSignal.timeout(120000) });
      console.log(JSON.stringify(await r.json(), null, 1));
    } catch (e) {
      console.log(`检索服务不可用（${url}）：${String(e?.message || e)}`);
      process.exit(1);
    }
    break;
  }

  case "requeue": {
    // 用法：requeue <id...> | requeue deferred|failed|all
    // 服务下一轮心跳会自动开工（无需重启）
    const keyword = args[0];
    const groups = { deferred: ["deferred"], failed: ["failed"], all: ["deferred", "failed", "needs_login"] };

    if (keyword && groups[keyword]) {
      let total = 0;
      for (const st of groups[keyword]) total += q.requeueByStatus(st);
      // 立即唤醒（避免被批间冷却挡住）
      console.log(`已把 ${total} 条（${keyword}）放回队列，服务会在下一轮心跳开工`);
      break;
    }

    const ids = args.map(Number).filter(Boolean);
    if (!ids.length) {
      const rows = q.db
        .prepare("SELECT * FROM tasks WHERE status IN ('deferred','failed','retry','needs_login') ORDER BY id")
        .all();
      if (!rows.length) { console.log("(没有可重跑的条目)"); break; }
      for (const r of rows) console.log(`#${r.id} ${r.status} ${r.error_msg || ""} ${r.url}`);
      console.log("\n用法: node src/cli.mjs requeue <id...> 或 requeue deferred|failed|all");
      break;
    }
    for (const id of ids) q.requeueById(id);
    console.log(`已把 ${ids.length} 条放回队列`);
    break;
  }

  case "daily": {
    // 按自然日统计：完成/顺延/失败，以及首次撞配额的时间
    const rows = q.db
      .prepare("SELECT id,status,updated_at FROM tasks WHERE status IN ('done','deferred','failed')")
      .all();
    const local = (iso) => new Date(iso).toLocaleDateString("en-CA");
    const hm = (iso) => new Date(iso).toLocaleTimeString("zh-CN", { hour12: false });
    const days = new Map();
    for (const r of rows) {
      const d = local(r.updated_at);
      if (!days.has(d)) days.set(d, { done: 0, deferred: 0, failed: 0, firstDone: null, lastDone: null, firstQuota: null });
      const v = days.get(d);
      v[r.status]++;
      if (r.status === "done") {
        if (!v.firstDone || r.updated_at < v.firstDone) v.firstDone = r.updated_at;
        if (!v.lastDone || r.updated_at > v.lastDone) v.lastDone = r.updated_at;
      }
      if (r.status === "deferred" && (!v.firstQuota || r.updated_at < v.firstQuota)) v.firstQuota = r.updated_at;
    }
    console.log("日期        完成  顺延  失败  首条完成   末条完成   首次撞配额");
    for (const d of [...days.keys()].sort()) {
      const v = days.get(d);
      console.log(
        `${d}  ${String(v.done).padStart(4)}  ${String(v.deferred).padStart(4)}  ${String(v.failed).padStart(4)}  ` +
        `${v.firstDone ? hm(v.firstDone) : "   -    "}   ${v.lastDone ? hm(v.lastDone) : "   -    "}   ${v.firstQuota ? hm(v.firstQuota) : "-"}`,
      );
    }
    break;
  }

  case "pause": {
    const info = setPaused(cfg.dataDir, true, args.join(" "));
    log.info("queue.paused", { at: info.at });
    console.log(`⏸ 队列已暂停（${info.at}）。正在处理的那条会收尾，之后不再开工。`);
    break;
  }

  case "resume": {
    setPaused(cfg.dataDir, false);
    log.info("queue.resumed", {});
    console.log("▶️ 队列已恢复，下一轮心跳继续。");
    break;
  }

  case "prune": {
    // 清理垃圾记录：ignored（无链接的消息，不产生文稿，留着只会污染计数）
    const ignored = q.db.prepare("SELECT COUNT(*) n FROM tasks WHERE status='ignored'").get();
    const n = Number(ignored.n);
    q.db.prepare("DELETE FROM tasks WHERE status='ignored'").run();
    log.info("prune.ignored", { removed: n });
    console.log(`已清理 ignored 记录 ${n} 条`);
    break;
  }

  case "catalog": {
    const cat = loadCatalog(cfg);
    if (!cat.items.length) { console.log("(清单为空)"); break; }
    for (const it of cat.items) {
      const c = it.category || "（待分类）";
      console.log(`${it.title} | ${it.date} | ${it.chars}字 | ${c}`);
    }
    const pend = cat.items.filter((i) => !i.category).length;
    console.log(`\n共 ${cat.items.length} 条，待分类 ${pend} 条`);
    break;
  }

  case "classify-all": {
    // 规则调整后重算全部分类
    const { readFileSync } = await import("node:fs");
    const cat = loadCatalog(cfg);
    let n = 0;
    for (const it of cat.items) {
      let body = "";
      try {
        body = readFileSync(join(cfg.outDir, it.file), "utf8").split(/^---\s*$/m).slice(1).join("---");
      } catch {}
      const category = classify({ title: it.title, text: body });
      if (category !== it.category) {
        setCategory(cfg, it.id, category);
        console.log(`${it.title} | ${it.category || "-"} → ${category}`);
        n++;
      }
    }
    console.log(`\n共更新 ${n} 条`);
    break;
  }

  case "classify-pending": {
    // 补齐历史漏分类（老版本采集的文稿没有分类）
    const { readFileSync } = await import("node:fs");
    const pend = pendingItems(cfg);
    if (!pend.length) { console.log("(没有待分类条目)"); break; }
    let n = 0;
    for (const it of pend) {
      let body = "";
      try {
        body = readFileSync(join(cfg.outDir, it.file), "utf8").split(/^---\s*$/m).slice(1).join("---");
      } catch {}
      const category = classify({ title: it.title, text: body });
      setCategory(cfg, it.id, category);
      console.log(`${it.title} → ${category}`);
      n++;
    }
    console.log(`\n已自动分类 ${n} 条`);
    break;
  }

  case "catalog-pending": {
    const pend = pendingItems(cfg);
    if (!pend.length) { console.log("(没有待分类条目)"); break; }
    for (const it of pend) console.log(`${it.id}`);
    break;
  }

  case "catalog-set": {
    const [key, ...rest] = args;
    const category = rest.join(" ");
    if (!key || !category) { console.log("用法: node src/cli.mjs catalog-set <id或标题> <分类>"); process.exit(1); }
    const hit = setCategory(cfg, key, category);
    console.log(hit ? `已分类：${hit.title} → ${hit.category}` : "没找到该条目");
    break;
  }

  case "catalog-build": {
    const files = q.db.prepare("SELECT 1").get() && null; // 占位，保持结构一致
    const { readdirSync, readFileSync } = await import("node:fs");
    let n = 0;
    for (const f of readdirSync(cfg.outDir)) {
      if (!f.endsWith(".md") || f === "answer.md") continue;
      const raw = readFileSync(join(cfg.outDir, f), "utf8");
      const m = raw.match(/抓取：(\S+)/);
      const src = raw.match(/^>\s*来源[:：]\s*(\S+)\s*$/m);
      const title = f.replace(/\.md$/, "");
      const body = raw.split(/^---\s*$/m).slice(1).join("---");
      upsertItem(cfg, {
        title,
        file: f,
        date: m ? new Date(m[1]).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        chars: body.replace(/\s/g, "").length,
        url: src ? src[1] : null,
      });
      n++;
    }
    console.log(`已从 out/ 重建 ${n} 条清单条目`);
    break;
  }


  case "handoff": {
    const rows = q.listHandoff("new");
    if (!rows.length) { console.log("(没有待转交消息)"); break; }
    for (const r of rows) {
      console.log(`#${r.id}  ${r.created_at.slice(11, 19)}`);
      console.log(r.raw_text);
      console.log("---");
    }
    console.log(`\n共 ${rows.length} 条待转交`);
    break;
  }

  case "handoff-done": {
    const ids = args.map(Number).filter(Boolean);
    if (!ids.length) { console.log("用法: node src/cli.mjs handoff-done <id...>"); process.exit(1); }
    for (const id of ids) q.markHandoff(id, "handled");
    console.log(`已标记 ${ids.length} 条为已处理`);
    break;
  }

  case "ig": {
    // 手动入队一个 Ins 博主：链接或用户名都收
    const raw = args.join(" ").trim();
    const url = extractUrl(raw) || (/instagram\.com/i.test(raw) ? raw : null);
    const user =
      (url && parseIgProfileUrl(url)) ||
      (raw && /^[A-Za-z0-9._]{1,40}$/.test(raw) ? normalizeIgUsername(raw) : null);
    if (!user) {
      console.log("用法: node src/cli.mjs ig <https://www.instagram.com/用户名/ | 用户名>");
      process.exit(1);
    }
    const r = q.enqueue({
      noteId: igTaskKey(user),
      url: igProfileUrl(user),
      rawText: raw,
      kind: "ig",
      title: `Ins @${user}`,
      refresh: true,
    });
    log.info(r.duplicate ? "ig.enqueue_duplicate" : "ig.enqueue_ok", { id: r.id, user });
    console.log(
      `已入队 Ins 博主：@${user}（#${r.id}）${r.duplicate ? "，这条已在队列里，不会重复执行" : ""}`,
    );
    console.log("服务下一轮心跳会先检查外网（不通就排队），再采集 Bio 与最近视频并生成画像。");
    break;
  }

  case "ig-list": {
    const items = listIgItems(cfg);
    if (!items.length) {
      console.log("(Ins 清单为空)");
      break;
    }
    for (const [i, it] of items.entries()) {
      const type = it.accountType ? ` · ${it.accountType}` : "";
      console.log(
        `${i + 1}. ${it.name} (@${it.username}) · ${it.followers || "?"}粉${type} · ${it.style || "-"}`,
      );
      console.log(`   ${it.url}  ${it.collectedAt || ""}`);
    }
    console.log(`\n共 ${items.length} 位博主`);
    break;
  }

  case "ig-show": {
    const user = normalizeIgUsername(args[0] || "");
    const md = user ? readIgMarkdown(cfg, user) : null;
    if (!md) {
      console.log("用法: node src/cli.mjs ig-show <用户名>（先用 ig-list 看已收录的）");
      process.exit(1);
    }
    console.log(md);
    break;
  }

  case "ig-analyze": {
    // 用已保存的原始数据重跑画像（换模型/改提示词后不用重新采集）
    const user = normalizeIgUsername(args[0] || "");
    if (!user || !findIgItem(cfg, user)) {
      console.log("用法: node src/cli.mjs ig-analyze <用户名>（先用 ig-list 看已收录的）");
      process.exit(1);
    }
    if (!cfg.llmApiKey) {
      // 没有 key 时跑下去只会把现有画像覆盖成规则版，直接拒绝
      console.log("没有配置 XHS_LLM_API_KEY，未改动现有画像（可在 docker exec 的容器里跑，或先设置环境变量）。");
      process.exit(1);
    }
    let saved;
    try {
      saved = await reanalyzeIgProfile(cfg, user, (ev, x) => log.info(ev, x));
    } catch (e) {
      console.log(`画像生成失败，未改动现有档案：${String(e?.message || e).slice(0, 120)}`);
      process.exit(1);
    }
    console.log(`已重新生成画像：@${user}（${saved.item.analysisBy}）`);
    console.log(saved.item.style);
    break;
  }

  case "ig-check": {
    const r = await checkIgNetwork(cfg);
    console.log(r.ok ? `外网可用（HTTP ${r.status}，${r.ms}ms）` : `外网不可用：${r.reason}（${r.ms}ms）`);
    break;
  }

  case "url": {
    // 打印带令牌的扫码页地址；令牌只输出到终端，不写日志
    const token = loadHttpToken(cfg.dataDir);
    const host = cfg.httpHost === "0.0.0.0" ? "127.0.0.1" : cfg.httpHost;
    const base = cfg.publicUrl ? cfg.publicUrl.replace(/\/+$/, "") : `http://${host}:${cfg.httpPort}`;
    console.log(`${base}/qr?t=${encodeURIComponent(token)}`);
    break;
  }

  case "recover": {
    const n = q.recoverStuck();
    log.info("recover", { rolledBack: n });
    break;
  }

  case "next": {
    const mode = args[0] || "oldest";
    const t = mode === "newest" ? q.nextNewest() : q.nextOldest();
    console.log(t ? fmt(t) : "(无待处理任务)");
    break;
  }

  default:
    console.log(`用法:
  node src/cli.mjs enqueue <文本或URL>
  node src/cli.mjs ig <Ins主页链接|用户名>
  node src/cli.mjs ig-list
  node src/cli.mjs ig-show <用户名>
  node src/cli.mjs ig-analyze <用户名>
  node src/cli.mjs ig-check
  node src/cli.mjs list
  node src/cli.mjs stats
  node src/cli.mjs next [newest|oldest]
  node src/cli.mjs url
  node src/cli.mjs recover`);
    process.exit(cmd ? 1 : 0);
}

q.close();
