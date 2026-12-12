// 微信指令：清单（分页/分类筛选）/ 编号看全文 / 状态 / 介绍 / 帮助
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "./catalog.mjs";
import { titleFromText } from "./links.mjs";
import { displayTitle } from "./title.mjs";
import { isPaused, pauseInfo, setPaused } from "./gate.mjs";
import { openSearchDb, searchKeyword, rrf, groupByDoc } from "./search.mjs";
import { rankByTitle, rerankByTitle, mergeCandidates, interleaveByKeyword, keywordsOf, keywordScore, normalizeForMatch } from "./titlematch.mjs";
import { existsSync } from "node:fs";
import { listIgItems } from "./ig/catalog.mjs";
import { renderIgWechat, igListLine } from "./ig/render.mjs";
import { toSimplified } from "./zh.mjs";

const VERSION = "1.52";
const PAGE_SIZE = 7;
const TOP_CATS = 3; // 清单里默认只展示数量最多的 3 个分类
const DIVIDER = "━━━━━━━━━━━━━━";

const CMD_LIST = /^(清单|列表|拉清单|文稿|所有文稿|全部文稿|看看文稿|列出文稿)\s*$/;
const CMD_CATS = /^(全部分类|所有分类|分类列表|分类)\s*$/;
const CMD_NEXT = /^(下一页|下页|next)\s*$/i;
const CMD_PREV = /^(上一页|上页|prev|previous)\s*$/i;
const CMD_STATUS = /^(状态|status)\s*$/i;
const CMD_QUEUE = /^(队列|显示队列|看看队列|队列列表|待处理|queue)\s*$/i;
const CMD_MORE = /^(继续看|继续读|接着|接着看|往下|more)\s*$/i;
const CMD_READNUM = /^(?:看|查看|第)?\s*(\d{1,3})\s*(?:条|篇)?$/;
const CMD_PAUSE = /^(暂停|暂停队列|暂停采集|停下|stop)\s*$/i;
const CMD_RESUME = /^(继续|恢复|恢复队列|恢复采集|继续采集|继续队列|resume|start)\s*$/i;
// 「Q 关键词」= 只比标题；「Q+ 关键词」= 内容 + 语义
// 注意：不写成一个可选 + 号的正则——那样 "quality 很好" 这类英文会被当成指令。
const CMD_SEARCH_DEEP = /^(?:[qQ]|搜索|搜寻|搜|查找)\s*[+＋]\s*(.+)$/;
const CMD_SEARCH_TITLE = /^(?:[qQ]|搜索|搜寻|搜|查找)\s+(.+)$/;
const CMD_SEARCH_BARE = /^(?:[qQ]|搜索|搜寻|搜|查找)\s*[+＋]\s*$/;
const CMD_HELP = /^(帮助|help|用法|\?|？)\s*$/i;
const CMD_INTRO = /^(介绍|功能|功能介绍|简介|说明|about)\s*$/i;
// Ins 博主：清单 / 编号看画像
const CMD_IG_LIST = /^(?:ins|ig|instagram|博主)\s*(?:清单|列表|博主|博主清单|list)?\s*$/i;
const CMD_IG_READ = /^(?:ins|ig|instagram)\s*[:：#]?\s*(\d{1,3})\s*$/i;

// 「当前列表」：清单和搜索结果共用同一个，落盘到 data/view.json。
// 最近一次「清单」或「Q 查询」产生的列表就是当前列表，编号永远对应当前列表；
// 不会因为时间过去、进程重启而回落到另一种列表。
const view = { kind: null, page: 0, filter: null, q: "", hits: [], at: 0 };
let viewLoaded = false;

function viewPath(cfg) {
  return join(cfg.dataDir, "view.json");
}

function loadView(cfg) {
  if (viewLoaded) return view;
  viewLoaded = true;
  try {
    const j = JSON.parse(readFileSync(viewPath(cfg), "utf8"));
    if (j && j.kind) Object.assign(view, j);
  } catch {}
  return view;
}

function saveView(cfg) {
  try {
    writeFileSync(
      viewPath(cfg),
      JSON.stringify({ ...view, hits: (view.hits || []).slice(0, 60) }),
      "utf8",
    );
  } catch {}
}

// 长文阅读游标：微信单条消息会被截断（约 3000 字符），所以分段推送，靠「接着看」取下一段
// 游标落盘到 data/reader.json —— 进程重启、隔几小时回来都能接着读
const CHUNK = 1200;
const reader = { file: null, title: null, offset: 0, at: 0 };
let readerLoaded = false;

function readerPath(cfg) {
  return join(cfg.dataDir, "reader.json");
}

function loadReader(cfg) {
  if (readerLoaded) return reader;
  readerLoaded = true;
  try {
    const j = JSON.parse(readFileSync(readerPath(cfg), "utf8"));
    if (j && j.file) Object.assign(reader, j);
  } catch {}
  return reader;
}

function saveReader(cfg) {
  try {
    writeFileSync(readerPath(cfg), JSON.stringify(reader), "utf8");
  } catch {}
}

/** 结束当前阅读：清内存 + 删游标文件 */
function clearReader(cfg) {
  if (!reader.file) return;
  reader.file = null;
  reader.title = null;
  reader.offset = 0;
  reader.at = 0;
  try {
    writeFileSync(readerPath(cfg), "{}", "utf8");
  } catch {}
}

function readBody(cfg, file) {
  try {
    return readFileSync(join(cfg.outDir, file), "utf8")
      .split(/^---\s*$/m)
      .slice(1)
      .join("---")
      .trim();
  } catch {
    return null;
  }
}

/** 从文稿头读原始链接与抓取时间（老文稿也适用，不依赖清单是否已带 url） */
function readMeta(cfg, file) {
  try {
    const head = readFileSync(join(cfg.outDir, file), "utf8").split(/^---\s*$/m)[0];
    const url = (head.match(/^>\s*来源[:：]\s*(\S+)\s*$/m) || [])[1] || null;
    const at = (head.match(/^>\s*抓取[:：]\s*(\S+)\s*$/m) || [])[1] || null;
    return { url, at };
  } catch {
    return { url: null, at: null };
  }
}

/** 取 [offset, offset+CHUNK) 一段；尽量切在换行/句号处，不把一句话劈开 */
function sliceChunk(body, offset) {
  const end = Math.min(body.length, offset + CHUNK);
  if (end >= body.length) return { text: body.slice(offset), next: body.length };
  let cut = end;
  const window = body.slice(offset, end);
  const br = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf("。"));
  if (br > CHUNK * 0.6) cut = offset + br + 1;
  return { text: body.slice(offset, cut).trim(), next: cut };
}

/**
 * 队列总览：新增 + 顺延合成一张表，按执行顺序排（每批第一条取最新，其余按入队顺序）
 * 微信单条会被截断，所以按 1200 字符左右切成多段，服务会依次发出
 */
/**
 * 队列状态行：必须反映"此刻真在干什么"，不能有活儿就说在采、没活儿也说在采。
 *  暂停闸门 > 批次执行中 > 批次间隔（冷却）> 有积压待开工 > 空闲
 */
function queueStatusLine(cfg, q, runtime = {}, paused = isPaused(cfg.dataDir)) {
  if (paused) {
    const info = pauseInfo(cfg.dataDir);
    const when = info?.at
      ? new Date(info.at).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Asia/Shanghai",
        })
      : "";
    return `⏸ 已暂停采集（${when} 起，发「继续」恢复）`;
  }
  if (runtime?.busy) return "▶️ 采集中（正处理这一批）";
  if (runtime?.cooldownUntil && Date.now() < runtime.cooldownUntil) {
    const m = Math.max(1, Math.ceil((runtime.cooldownUntil - Date.now()) / 60000));
    return `💤 批次间隔（约 ${m} 分钟后继续）`;
  }
  if (q.pendingCount() > 0) return "⏳ 待开工（即将进入下一批）";
  return "⏸ 暂停采集（队列为空，发链接即入队）";
}

function queueReply(cfg, q, opts = {}) {
  const all = q.db
    .prepare(
      "SELECT id, status, raw_text, title, deferred_once FROM tasks WHERE status IN ('pending','deferred') ORDER BY id",
    )
    .all();
  // 顺延的现在也会被当作可执行任务接进队列，只是标签不同
  const isDeferred = (r) => r.status === "deferred" || r.deferred_once === 1;
  const pending = all.filter((r) => r.status === "pending" && !isDeferred(r));
  const deferred = all.filter(isDeferred);

  // 执行顺序：先把「新增」跑完（每批第一条取最新，其余按入队顺序），再顺延
  const byNewest = [...all].sort((a, b) => (a.deferred_once - b.deferred_once) || (b.id - a.id));
  const ordered = [...(byNewest.length ? [byNewest[0]] : []), ...byNewest.slice(1).sort((a, b) => (a.deferred_once - b.deferred_once) || (a.id - b.id))];

  // 纯链接消息没有标题：用短码占位，等采集时再读真实标题
  const titleOf = (r) => {
    const t = displayTitle(r.title || titleFromText(r.raw_text) || "");
    if (t) return t;
    const code =
      (String(r.url || "").match(/(?:xhslink\.cn\/[a-z]\/|item\/)([A-Za-z0-9]{6,})/i) || [])[1] || "";
    return code ? `（纯链接 · ${code}）` : "（纯链接，标题待读取）";
  };

  const paused = isPaused(cfg.dataDir);
  const lines = [`📥 队列 ${ordered.length} 条（新增 ${pending.length} · 顺延 ${deferred.length}）`];
  lines.push(queueStatusLine(cfg, q, opts.runtime, paused));
  lines.push("");
  if (!ordered.length) lines.push("（队列为空，发链接即入队）");
  ordered.forEach((r, i) => {
    lines.push(`${i + 1}. [${isDeferred(r) ? "顺延" : "新增"}] ${titleOf(r)}`);
  });

  // 分段
  const parts = [];
  let cur = "";
  for (const l of lines) {
    if (cur && cur.length + l.length + 1 > 1200) {
      parts.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur) parts.push(cur);
  return parts;
}

const SEARCH_URL = process.env.XHS_SEARCH_URL || "http://host.docker.internal:7788";
const SEARCH_MAX = 50; // 检索服务最多回这么多篇，再按清单规则分页

/** 搜索结果显示：逐行对齐微信端「清单」的版式（含分类块与翻页分割线） */
function renderSearchPage(cfg, q) {
  const hits = view.hits;
  const total = hits.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  view.page = Math.min(Math.max(view.page, 0), pages - 1);
  const start = view.page * PAGE_SIZE;
  const pageHits = hits.slice(start, start + PAGE_SIZE);

  const head =
    view.mode === "title"
      ? `🔍 标题「${q}」（共 ${total} 篇 · 第 ${view.page + 1}/${pages} 页）`
      : `🔍 语义+标题「${q}」（共 ${total} 篇 · 第 ${view.page + 1}/${pages} 页）`;
  const lines = pageHits.map((h, i) => `${start + i + 1}. ${h.title}`);

  const out = [head, "", ...lines, "", "回复编号看全文"];

  // 分类块：与清单完全一致（编号仍用 catalog 里的稳定 G 编号，数量按本次命中统计）
  const cat = loadCatalog(cfg);
  const counts = new Map();
  for (const h of hits) counts.set(h.category || "（待分类）", (counts.get(h.category || "（待分类）") || 0) + 1);
  const shown = (cat.categories || [])
    .map((c) => ({ ...c, count: counts.get(c.name) || 0 }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count || String(a.code).localeCompare(String(b.code)))
    .slice(0, TOP_CATS);
  const allCatN = (cat.categories || []).length;

  out.push("", DIVIDER, "");
  for (const c of shown) out.push(`- ${c.code} ${c.name}（${c.count}）`);
  out.push("", "回复分类编号（如 G1）查看指定分类文稿清单");
  if (allCatN > TOP_CATS) {
    out.push("", `回复「全部分类」查看其余 ${allCatN - TOP_CATS} 个分类`);
  }

  // 翻页提示放最底部，和清单一致
  const nav = [];
  if (view.page > 0) nav.push("上一页");
  if (view.page < pages - 1) nav.push("下一页");
  if (nav.length) {
    out.push("", DIVIDER, "");
    const hint =
      nav.length === 2
        ? '回复“上一页”或“下一页”翻页'
        : nav[0] === "下一页"
          ? '回复“下一页”翻页'
          : '回复“上一页”翻页';
    out.push(hint);
  }

  if (view.degraded) out.push("", "（检索服务未启动，当前为关键词降级结果）");
  return out.join("\n");
}

/** 检索结果统一用清单标题/文件：旧索引里的长 H1 标题、旧文件名都在这里收口。 */
function normalizeSearchHits(cfg, hits) {
  const items = loadCatalog(cfg).items;
  const byFile = new Map(items.map((it) => [it.file, it]));
  const out = [];
  for (const h of hits || []) {
    const it = byFile.get(h.file);
    const title = displayTitle(it?.title || h.title) || String(it?.title || h.title || "").trim();
    if (!h.file || !title) continue;
    out.push({
      ...h,
      file: it?.file || h.file,
      title,
      date: it?.date || h.date,
      category: it?.category || h.category,
    });
  }
  return out;
}

/** 严格标题命中（Q 用；Q+ 第一轮也并入，保证「Q+」是「Q」的超集） */
function titleHits(cfg, q) {
  return rankByTitle(itemsOf(cfg), q, SEARCH_MAX).map((it) => ({
    ...it,
    title: displayTitle(it.title) || String(it.title || "").trim(),
  }));
}

/** 标题检索（Q）：只比标题字面；多关键词按词轮流，命中词数多的在前；查不到提示改用 Q+ */
function titleReply(cfg, q) {
  const kws = keywordsOf(q);
  let hits;
  if (kws.length > 1) {
    hits = rerankByTitle(interleaveByKeyword(kws.map((k) => titleHits(cfg, k)), kws), q);
  } else {
    hits = titleHits(cfg, q);
  }

  view.kind = "search";
  view.mode = "title";
  view.hits = hits;
  view.q = q;
  view.at = Date.now();
  view.page = 0;
  view.filter = null;
  view.degraded = false;
  saveView(cfg);

  if (!hits.length) {
    return [
      `🔍 标题里没有「${q}」`,
      "",
      `用「Q+ ${q}」查询更多（按内容和语义找），`,
      "或者把词缩短一点再试（例如只发「Q 投流」）。",
    ].join("\n");
  }
  return renderSearchPage(cfg, q);
}

/** 一次语义召回（Q+ 第一轮）；失败抛错，由调用方决定是否降级 */
async function fetchSemantic(cfg, q) {
  const url = `${SEARCH_URL}/search?q=${encodeURIComponent(q)}&limit=${SEARCH_MAX}&mode=semantic`;
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`search_${r.status}`);
  const j = await r.json();
  return (j.hits || []).map((h) => ({
    file: h.file,
    title: h.title,
    date: h.date,
    category: h.category,
  }));
}

/**
 * Q+ 第二轮：按内容命中分排序。
 * 每个关键词：字面命中（标题或正文出现）= 1 分，只有语义命中 = 0.5 分，同词取高不叠加；
 * 多关键词相加。同分保持第一轮顺序。
 */
function rankByMatchedKeywords(cfg, hits, kws, semMembership) {
  const cache = new Map();
  const counted = hits.map((h) => {
    let text = cache.get(h.file);
    if (text === undefined) {
      const body = readBody(cfg, h.file) || "";
      text = normalizeForMatch(`${h.title || ""}\n${body}`);
      cache.set(h.file, text);
    }
    const matched = keywordScore(kws, text, (i) => semMembership?.[i]?.has(h.file) === true);
    return { ...h, matched };
  });
  return counted
    .map((h, i) => ({ h, i }))
    .sort((a, b) => b.h.matched - a.h.matched || a.i - b.i)
    .map(({ h }) => h);
}

/**
 * Q+：第一轮语义召回；第二轮按「命中的关键词数」排序
 * （标题或正文出现该词都算命中，只数不同关键词个数，不数出现次数）。
 * 单关键词：语义召回 + 严格标题命中，标题命中的排在前面。
 * 多关键词：每个词各自「标题命中 → 语义召回」排一份，再按词轮流展开，
 *           保证每个词都能露头（否则高频词会吃掉整页）。
 */
async function searchReply(cfg, q, mode = "full") {
  const kws = keywordsOf(q);
  let hits = null;
  let semMembership = null; // 每个关键词的语义召回成员，用于「只语义命中」记 0.5
  let degraded = false;
  try {
    if (kws.length > 1) {
      const lists = await Promise.all(kws.map((k) => fetchSemantic(cfg, k)));
      semMembership = lists.map((l) => new Set(l.map((h) => h.file)));
      const ordered =
        mode === "full"
          ? lists.map((list, i) => mergeCandidates(titleHits(cfg, kws[i]), list))
          : lists;
      hits = interleaveByKeyword(ordered, kws);
    } else {
      const list = await fetchSemantic(cfg, q);
      semMembership = [new Set(list.map((h) => h.file))];
      hits = list;
    }
  } catch {
    /* 检索服务没起来、或向量不可用 → 降级 */
    hits = null;
  }
  if (!hits) {
    hits = fallbackSearch(cfg, q, SEARCH_MAX);
    degraded = true;
  }
  hits = normalizeSearchHits(cfg, hits);
  if (mode === "full") {
    // 单关键词：标题命中排在语义召回之前
    if (kws.length <= 1) hits = mergeCandidates(titleHits(cfg, q), hits);
    // 第二轮：字面命中 1 分 / 仅语义命中 0.5 分，按关键词累加
    hits = rankByMatchedKeywords(cfg, hits, kws, semMembership);
  }

  view.kind = "search";
  view.mode = mode;
  view.hits = hits;
  view.q = q;
  view.at = Date.now();
  view.page = 0;
  view.filter = null;
  view.degraded = degraded;
  saveView(cfg);

  if (!hits.length) {
    return [
      `🔍 「${q}」没有找到相关内容`,
      "",
      "换个更宽泛的词，再发「Q+ 关键词」试试；",
      "或者发「Q 关键词」按标题找。",
    ].join("\n");
  }
  return renderSearchPage(cfg, q);
}

/** 容器内降级：只用本地 bigram 索引 */
function fallbackSearch(cfg, q, limit = 7) {
  const dbPath = join(cfg.dataDir, "search.db");
  if (!existsSync(dbPath)) return [];
  try {
    const db = openSearchDb(dbPath);
    const kw = searchKeyword(db, q, 60);
    const docs = groupByDoc(db, rrf([kw]), limit, q);
    return docs.map((d) => ({
      file: d.file,
      title: d.title,
      date: d.date,
      category: d.category,
    }));
  } catch {
    return [];
  }
}

function listTranscripts(outDir) {
  let files = [];
  try {
    files = readdirSync(outDir).filter((f) => f.endsWith(".md") && f !== "answer.md");
  } catch {
    return [];
  }
  return files.map((f) => {
    const p = join(outDir, f);
    let date = statSync(p).mtime;
    try {
      const c = readFileSync(p, "utf8");
      const m = c.match(/抓取：(\S+)/);
      if (m) date = new Date(m[1]);
    } catch {}
    return {
      id: f.replace(/\.md$/, ""),
      title: f.replace(/\.md$/, ""),
      file: f,
      date: date.toISOString().slice(0, 10),
      collectedAt: date.toISOString(),
    };
  });
}

/** 条目：按采集时间倒序（最近的在最前） */
function itemsOf(cfg) {
  const cat = loadCatalog(cfg);
  const items = cat.items.length
    ? cat.items
    : listTranscripts(cfg.outDir).map((it) => ({ ...it, chars: 0, category: null }));
  return items
    .slice()
    .sort((a, b) => String(b.collectedAt || b.date).localeCompare(String(a.collectedAt || a.date)));
}

/** 分类：编码来自 catalog.categories（稳定不变），按数量倒序用于展示 */
function categoriesOf(cfg, items) {
  const cat = loadCatalog(cfg);
  const counts = new Map();
  for (const it of items) {
    const n = it.category || "（待分类）";
    counts.set(n, (counts.get(n) || 0) + 1);
  }
  const list = (cat.categories || []).map((c) => ({ ...c, count: counts.get(c.name) || 0 }));
  if (counts.has("（待分类）") && !list.some((c) => c.name === "（待分类）")) {
    list.push({ code: "G?", name: "（待分类）", count: counts.get("（待分类）") });
  }
  // 「待分类」永远排最后，避免占住前三位
  return list.sort((a, b) => {
    const pa = a.code === "G?" ? 1 : 0;
    const pb = b.code === "G?" ? 1 : 0;
    return pa - pb || b.count - a.count || String(a.code).localeCompare(String(b.code));
  });
}

function renderList(cfg, items, cats, opts = {}) {
  view.kind = "list";
  view.hits = [];
  view.q = "";
  view.at = Date.now();
  saveView(cfg);
  const all = items;
  const filtered = view.filter
    ? all.filter((it) => (it.category || "（待分类）") === view.filter)
    : all;

  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  view.page = Math.min(Math.max(view.page, 0), pages - 1);

  const pageItems = filtered.slice(view.page * PAGE_SIZE, view.page * PAGE_SIZE + PAGE_SIZE);
  const head = view.filter
    ? `📋 ${view.filter}（${total} 篇 · 第 ${view.page + 1}/${pages} 页）`
    : `📋 口播文稿（共 ${total} 篇 · 第 ${view.page + 1}/${pages} 页）`;

  const lines = pageItems.map((it) => `${all.indexOf(it) + 1}. ${it.title}`);

  const out = [head, "", ...lines, "", "回复编号看全文"];

  // 分类：默认只列数量最多的 3 个；「全部分类」展示全部
  const shown = opts.allCats ? cats : cats.slice(0, TOP_CATS);
  out.push("", DIVIDER, "");
  for (const c of shown) out.push(`- ${c.code} ${c.name}（${c.count}）`);
  out.push("", "回复分类编号（如 G1）查看指定分类文稿清单");
  if (!opts.allCats && cats.length > TOP_CATS) {
    out.push("", `回复「全部分类」查看其余 ${cats.length - TOP_CATS} 个分类`);
  }

  // 翻页提示放最底部
  const nav = [];
  if (view.page > 0) nav.push("上一页");
  if (view.page < pages - 1) nav.push("下一页");
  if (nav.length) {
    const hint =
      nav.length === 2
        ? '回复“上一页”或“下一页”翻页'
        : nav[0] === "下一页"
          ? '回复“下一页”翻页'
          : '回复“上一页”翻页';
    out.push("", DIVIDER, "", hint);
  }

  return out.join("\n");
}

/** Ins 博主清单：按采集时间倒序，编号用于「Ins 1」查看画像 */
function renderIgList(cfg) {
  const items = listIgItems(cfg);
  if (!items.length) {
    return "📭 还没有收录 Ins 博主。\n把 instagram.com/<用户名> 的链接发过来即可。";
  }
  view.kind = "ig";
  view.hits = [];
  view.q = "";
  view.filter = null;
  view.at = Date.now();
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  view.page = Math.min(Math.max(view.page, 0), pages - 1);
  saveView(cfg);

  const start = view.page * PAGE_SIZE;
  const pageItems = items.slice(start, start + PAGE_SIZE);
  const out = [
    `📸 Ins 博主（共 ${items.length} 位 · 第 ${view.page + 1}/${pages} 页）`,
    "",
    ...pageItems.map((it, i) => igListLine(it, start + i + 1)),
    "",
    "回复编号看博主画像（如 Ins 1）",
  ];
  if (pages > 1) out.push("", DIVIDER, "", '回复“上一页”或“下一页”翻页');
  return out.join("\n");
}

function introText() {
  return [
    "📌 小红书口播文稿收集",
    "",
    `作者：Jeckun　｜　版本 ${VERSION}　｜　2026-11-26`,
    "",
    "把微信里发来的小红书链接，自动交给「点点」AI 生成口播文案，",
    "存成本地文稿，并建立可翻页、可按分类检索的清单。",
    "",
    "Ins 博主链接则会记录 Bio 与主页链接，读最近 12 条视频后生成画像：",
    "内容风格、面向人群、可能的商业合作方向。",
    "",
    "【怎么用】",
    "",
    "发送指令到微信ClawBot消息框，将会自动完成指定任务。具体指令如下：",
    "",
    "- 发送小红书链接 → 自动采集视频口播文稿",
    "- 发「清单」→ 返回已采集文稿清单",
    "- 发文稿数字编号（如 3）→ 返回口播文稿全文",
    "- 发分类编号（如G1）→ 返回指定分类文稿清单",
    "- 发「全部分类」→ 返回全部分类",
    "- 发「状态」→ 看队列",
    "- 繁体指令同样可用（如「清單」「狀態」「暫停」「繼續」）",
    "",
    "【运行前提】",
    "",
    "1. DSH 正在运行，ClawBot 插件已绑定微信（消息通道）",
    "2. 本机装有 Chrome 浏览器（采集时自动驱动）",
    "3. 网络可正常访问小红书（国内网络环境）；Ins 需要外网/VPN，不通时任务会排队",
    "4. 小红书网页端保持登录（失效会推送二维码）",
    "",
    "【边界】",
    "",
    "采集小红书文稿与 Ins 博主画像；其他消息转交助手处理，不会丢弃。",
  ].join("\n");
}

/** 返回要回复的文本；不是指令则返回 null */
function handleCommandInner(text, cfg, q, opts = {}) {
  const t = String(text || "").trim();
  if (!t) return null;
  // 繁体指令（清單/狀態/暫停/繼續…）统一转成简体再识别；
  // 检索词也随指令一起转简体（更容易命中简体文稿），落盘的正文/标题不受影响
  const ts = toSimplified(t);

  const items = itemsOf(cfg);
  const cats = categoriesOf(cfg, items);

  // Ins 博主：清单 / 编号看画像
  if (CMD_IG_LIST.test(ts)) {
    view.page = 0;
    return renderIgList(cfg);
  }
  const igNum = ts.match(CMD_IG_READ);
  if (igNum) {
    const igItems = listIgItems(cfg);
    const idx = Number(igNum[1]) - 1;
    const it = igItems[idx];
    if (!it) {
      return igItems.length
        ? `Ins 清单只有 ${igItems.length} 位博主，没有第 ${igNum[1]} 位。发「Ins 清单」看看。`
        : "📭 还没有收录 Ins 博主。发一个 instagram.com/<用户名> 链接即可。";
    }
    return renderIgWechat(it);
  }

  if (CMD_LIST.test(ts)) {
    if (!items.length) return "📭 还没有收录任何文稿。";
    view.page = 0;
    view.filter = null;
    return renderList(cfg, items, cats); // 内部会把 kind 置为 list 并落盘
  }

  if (CMD_CATS.test(ts)) {
    if (!cats.length) return "📭 还没有分类。";
    const lines = ["🗂 全部分类", ""];
    for (const c of cats) lines.push(`- ${c.code} ${c.name}（${c.count}）`);
    lines.push("", "回复分类编号（如 G1）查看指定分类文稿清单");
    return lines.join("\n");
  }

  const needListHint = "翻页要先有列表。请先发「清单」（或分类编号，如 G1），再发「下一页」。";

  if (CMD_NEXT.test(ts)) {
    loadView(cfg);
    if (view.kind === "ig") {
      view.page += 1;
      return renderIgList(cfg);
    }
    if (view.kind === "search" && view.hits.length) {
      view.page += 1;
      view.at = Date.now();
      saveView(cfg);
      return renderSearchPage(cfg, view.q);
    }
    if (view.kind !== "list") return needListHint;
    view.page += 1;
    return renderList(cfg, items, cats);
  }

  if (CMD_PREV.test(ts)) {
    loadView(cfg);
    if (view.kind === "ig") {
      view.page -= 1;
      return renderIgList(cfg);
    }
    if (view.kind === "search" && view.hits.length) {
      view.page -= 1;
      view.at = Date.now();
      saveView(cfg);
      return renderSearchPage(cfg, view.q);
    }
    if (view.kind !== "list") return needListHint;
    view.page -= 1;
    return renderList(cfg, items, cats);
  }

  // 分类编号 G1 / g1 / G?
  const g = ts.match(/^[Gg]\s*(\d{1,2}|\?)$/);
  if (g) {
    const want = g[1] === "?" ? "G?" : `G${Number(g[1])}`;
    const cat = cats.find((c) => c.code === want);
    if (!cat) return "没有这个分类编号，发「全部分类」看看现有分类。";
    view.filter = cat.name;
    view.page = 0;
    view.at = Date.now();
    return renderList(cfg, items, cats);
  }

  // 回复编号看全文：编号永远对应「当前列表」（最近一次清单或查询产生的那个）
  const num = (ts.match(CMD_READNUM) || [])[1];
  if (num) {
    loadView(cfg);
    const idx = Number(num) - 1;
    let it = null;
    if (view.kind === "search" && view.hits.length) {
      if (idx >= 0 && idx < view.hits.length) it = view.hits[idx];
      if (!it) return `当前列表只有 ${view.hits.length} 条，没有第 ${num} 条。发「Q 关键词」重新查询。`;
    } else {
      it = items[idx];
    }
    if (!it) return `没有第 ${num} 条，发「清单」看看现有编号。`;
    const body = readBody(cfg, it.file);
    if (body === null) return `《${it.title}》的文件读不到，可能已被删除。`;

    loadReader(cfg);
    const { text, next } = sliceChunk(body, 0);
    reader.file = it.file;
    reader.title = it.title;
    reader.offset = next;
    reader.at = Date.now();
    saveReader(cfg);

    const head = [`📄 ${num}. ${it.title}`, `${it.date} · ${it.category || "（待分类）"}`];
    const meta = readMeta(cfg, it.file);
    const src = meta.url || loadCatalog(cfg).items.find((x) => x.file === it.file)?.url;
    if (src) head.push(`🔗 来源：${src}`);
    head.push("", text);
    if (next < body.length) {
      head.push("", `${DIVIDER}`, "", `还有 ${body.length - next} 字未显示，回复「接着看」往下看`);
    } else {
      head.push("", `${DIVIDER}`, "", "（全文完）");
    }
    return head.join("\n");
  }

  if (CMD_MORE.test(ts)) {
    loadReader(cfg);
    if (!reader.file) {
      return "没有未读完的文稿。发「清单」看列表，回复编号开始读。";
    }
    const body = readBody(cfg, reader.file);
    if (body === null) return `《${reader.title}》的文件读不到，可能已被删除。`;
    if (reader.offset >= body.length) {
      return `《${reader.title}》已经读到结尾了。回复「清单」看其它文稿。`;
    }

    const { text, next } = sliceChunk(body, reader.offset);
    reader.offset = next;
    reader.at = Date.now();
    saveReader(cfg);

    const out = [`📄 ${reader.title}（续）`, "", text];
    if (next < body.length) {
      out.push("", `${DIVIDER}`, "", `还有 ${body.length - next} 字未显示，回复「接着看」往下看`);
    } else {
      out.push("", `${DIVIDER}`, "", "（全文完）");
    }
    return out.join("\n");
  }

  if (CMD_PAUSE.test(ts)) {
    setPaused(cfg.dataDir, true, "wechat");
    return [
      "⏸ 已暂停采集",
      "",
      "正在处理的那条会收尾，之后不再开新任务。",
      "发「继续」恢复采集，发「队列」看积压。",
      "",
      `当前待处理 ${q.pendingCount()} 条`,
    ].join("\n");
  }

  if (CMD_RESUME.test(ts)) {
    setPaused(cfg.dataDir, false);
    return [
      "▶️ 已继续采集",
      "",
      `当前待处理 ${q.pendingCount()} 条，稍后自动开工。`,
      "发「暂停」可随时停。",
    ].join("\n");
  }

  if (CMD_QUEUE.test(ts)) return queueReply(cfg, q, opts);

  // 「Q 关键词」按标题找；「Q+ 关键词」按内容和语义找
  if (CMD_SEARCH_BARE.test(ts)) return "用法：Q+ 方向（按内容和语义检索，例如：Q+ 广告投流）";
  const deep = ts.match(CMD_SEARCH_DEEP);
  if (deep) {
    const kw = deep[1].trim().slice(0, 60);
    if (!normalizeForMatch(kw)) return "用法：Q+ 方向（按内容和语义检索，例如：Q+ 广告投流）";
    return searchReply(cfg, kw, "full");
  }
  const shallow = ts.match(CMD_SEARCH_TITLE);
  if (shallow) {
    const kw = shallow[1].trim().slice(0, 60);
    if (!normalizeForMatch(kw)) return "用法：Q 关键词（按标题匹配，例如：Q 投流）";
    return titleReply(cfg, kw);
  }

  if (CMD_STATUS.test(ts)) {
    const LABEL = {
      pending: "待处理",
      processing: "处理中",
      done: "已完成",
      retry: "重试中",
      deferred: "顺延",
      needs_login: "待登录",
      failed: "失败",
      duplicate: "重复跳过",
      ignored: "忽略",
    };
    const ORDER = ["done", "processing", "pending", "retry", "deferred", "needs_login", "failed", "duplicate", "ignored"];
    const s = q.countByStatus();
    const parts = ORDER.filter((k) => s[k]).map((k) => `${LABEL[k] || k} ${s[k]}`);
    const handoff = q.handoffCount();

    // 运行标志与「队列」保持同一套判定，避免两处显示不一致
    const flag = queueStatusLine(cfg, q, opts.runtime);

    const lines = ["📊 队列状态", "", flag, ""];
    lines.push(parts.length ? parts.join(" · ") : "队列为空");
    lines.push("", `待处理 ${q.pendingCount()} 条`);
    if (handoff) lines.push(`待转交 ${handoff} 条（需要助手处理）`);
    return lines.join("\n");
  }

  if (CMD_INTRO.test(ts)) return introText();

  if (CMD_HELP.test(ts)) {
    return [
      "🤖 用法",
      "",
      "- 直接发小红书链接（纯文本）→ 自动采集口播文案",
      "- 直接发 Ins 博主主页链接（instagram.com/<用户名>）→ 记录 Bio/主页，并生成风格、受众、合作方向画像",
      "- 发「Ins 清单」→ 看已收录的 Ins 博主（如「Ins 1」看画像）",
      "- 发「清单」→ 看文稿列表（每页 7 条，最新在前）",
      "- 发「全部分类」→ 看所有分类编号",
      "- 回复分类编号（如 G1）→ 查看指定分类文稿清单",
      "- 「下一页」「上一页」→ 翻页",
      "- 回复编号（如 3）→ 查看该篇全文",
      "- 发「接着看」→ 长文接着上次没读完的往下看",
      "- 发「状态」→ 查看队列情况",
      "- 发「暂停」→ 停止采集（当前这条收尾后不再开工）",
      "- 发「继续」→ 恢复采集（配合「暂停」）",
      "- 发「队列」→ 看队列（新增/顺延合并，按执行顺序）",
      "- 发「Q 关键词」→ 按标题找，匹配度高的在前（如 Q 投流）",
      "- 发「Q+ 关键词」→ 按内容和语义找（如 Q+ 广告投流）",
      "- 发「介绍」→ 看这个工具是什么",
      "",
      "繁体指令同样可用（例如：清單、狀態、暫停、繼續、佇列、下一頁、Ins 清單）。",
      "注意：不能转发卡片，要复制链接后粘贴成文字。",
    ].join("\n");
  }

  return null;
}

/**
 * 对外入口：先处理指令，再按规则维护阅读游标。
 * 规则（用户明确要求）：
 *  - 只有「接着看」保留当前阅读状态
 *  - 任何其它指令（清单/状态/翻页/编号…）都视为"不看了"，清掉当前文章
 *  - 不是指令（handoff 类消息）则不动游标
 */
export function handleCommand(text, cfg, q, opts = {}) {
  const t = String(text || "").trim();
  const ts = toSimplified(t);
  const reply = handleCommandInner(text, cfg, q, opts);
  if (reply === null) return null;

  const finish = (value) => {
    loadReader(cfg);
    const isMore = CMD_MORE.test(ts);
    const isReading = CMD_READNUM.test(ts); // 重新开始读某篇，游标由该分支重置
    if (!isMore && !isReading) clearReader(cfg);

    // 读完一篇后立刻结束阅读，避免下次「接着看」还停在这篇末尾
    if (isMore && reader.file) {
      const body = readBody(cfg, reader.file);
      if (body && reader.offset >= body.length) clearReader(cfg);
    }
    return value;
  };

  // 搜索是异步的（要问宿主机检索服务），其余指令同步返回
  if (reply && typeof reply.then === "function") return reply.then(finish);
  return finish(reply);
}








