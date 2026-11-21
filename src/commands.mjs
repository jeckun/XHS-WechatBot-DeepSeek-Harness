// 微信指令：清单（分页/分类筛选）/ 编号看全文 / 状态 / 介绍 / 帮助
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "./catalog.mjs";

const VERSION = "1.39";
const PAGE_SIZE = 7;
const TOP_CATS = 3; // 清单里默认只展示数量最多的 3 个分类
const DIVIDER = "━━━━━━━━━━━━━━";

const CMD_LIST = /^(清单|列表|拉清单|文稿|所有文稿|全部文稿|看看文稿|列出文稿)\s*$/;
const CMD_CATS = /^(全部分类|所有分类|分类列表|分类)\s*$/;
const CMD_NEXT = /^(下一页|下页|next)\s*$/i;
const CMD_PREV = /^(上一页|上页|prev|previous)\s*$/i;
const CMD_STATUS = /^(状态|队列|status)\s*$/i;
const CMD_MORE = /^(继续|继续看|继续读|接着|接着看|往下|more)\s*$/i;
const CMD_READNUM = /^(?:看|查看|第)?\s*(\d{1,3})\s*(?:条|篇)?$/;
const CMD_HELP = /^(帮助|help|用法|\?|？)\s*$/i;
const CMD_INTRO = /^(介绍|功能|功能介绍|简介|说明|about)\s*$/i;

const VIEW_TTL_MS = 10 * 60 * 1000;
// 翻页上下文：page/filter + 最后一次出列表时间。超过 TTL 或进程重启即失效。
const view = { page: 0, filter: null, at: 0 };

// 长文阅读游标：微信单条消息会被截断（约 3000 字符），所以分段推送，靠「继续」取下一段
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
  view.at = Date.now(); // 每次出列表都续期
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

function introText() {
  return [
    "📌 小红书口播文稿收集",
    "",
    `作者：Jeckun　｜　版本 ${VERSION}　｜　2026-11-20`,
    "",
    "把微信里发来的小红书链接，自动交给「点点」AI 生成口播文案，",
    "存成本地文稿，并建立可翻页、可按分类检索的清单。",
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
    "",
    "【运行前提】",
    "",
    "1. DSH 正在运行，ClawBot 插件已绑定微信（消息通道）",
    "2. 本机装有 Chrome 浏览器（采集时自动驱动）",
    "3. 网络可正常访问小红书（国内网络环境）",
    "4. 小红书网页端保持登录（失效会推送二维码）",
    "",
    "【边界】",
    "",
    "只做小红书文稿采集，其他消息转交助手处理，不会丢弃。",
  ].join("\n");
}

/** 返回要回复的文本；不是指令则返回 null */
function handleCommandInner(text, cfg, q, opts = {}) {
  const t = String(text || "").trim();
  if (!t) return null;

  const items = itemsOf(cfg);
  const cats = categoriesOf(cfg, items);

  if (CMD_LIST.test(t)) {
    if (!items.length) return "📭 还没有收录任何文稿。";
    view.page = 0;
    view.filter = null;
    return renderList(cfg, items, cats);
  }

  if (CMD_CATS.test(t)) {
    if (!cats.length) return "📭 还没有分类。";
    const lines = ["🗂 全部分类", ""];
    for (const c of cats) lines.push(`- ${c.code} ${c.name}（${c.count}）`);
    lines.push("", "回复分类编号（如 G1）查看指定分类文稿清单");
    return lines.join("\n");
  }

  const stale = !view.at || Date.now() - view.at > VIEW_TTL_MS;
  const needListHint = "翻页要先有列表。请先发「清单」（或分类编号，如 G1），再发「下一页」。";

  if (CMD_NEXT.test(t)) {
    if (stale) return needListHint;
    view.page += 1;
    return renderList(cfg, items, cats);
  }

  if (CMD_PREV.test(t)) {
    if (stale) return needListHint;
    view.page -= 1;
    return renderList(cfg, items, cats);
  }

  // 分类编号 G1 / g1 / G?
  const g = t.match(/^[Gg]\s*(\d{1,2}|\?)$/);
  if (g) {
    const want = g[1] === "?" ? "G?" : `G${Number(g[1])}`;
    const cat = cats.find((c) => c.code === want);
    if (!cat) return "没有这个分类编号，发「全部分类」看看现有分类。";
    view.filter = cat.name;
    view.page = 0;
    view.at = Date.now();
    return renderList(cfg, items, cats);
  }

  // 回复编号看全文（长文分段，「继续」看下一段）
  const num = (t.match(CMD_READNUM) || [])[1];
  if (num) {
    const it = items[Number(num) - 1];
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

    const head = [`📄 ${num}. ${it.title}`, `${it.date} · ${it.category || "（待分类）"}`, "", text];
    if (next < body.length) {
      head.push("", `${DIVIDER}`, "", `还有 ${body.length - next} 字未显示，回复「继续」往下看`);
    } else {
      head.push("", `${DIVIDER}`, "", "（全文完）");
    }
    return head.join("\n");
  }

  if (CMD_MORE.test(t)) {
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
      out.push("", `${DIVIDER}`, "", `还有 ${body.length - next} 字未显示，回复「继续」往下看`);
    } else {
      out.push("", `${DIVIDER}`, "", "（全文完）");
    }
    return out.join("\n");
  }

  if (CMD_STATUS.test(t)) {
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

    // 运行标志：执行中 = 批次正在跑；静默 = 批次之间休息；空闲 = 无待办
    const rt = opts.runtime || {};
    let flag;
    if (rt.busy) {
      flag = "🔵 执行中（批次处理中）";
    } else if (rt.cooldownUntil && Date.now() < rt.cooldownUntil) {
      const leftMin = Math.max(1, Math.ceil((rt.cooldownUntil - Date.now()) / 60000));
      flag = `💤 静默（批次间休息，约 ${leftMin} 分钟后继续）`;
    } else if (q.pendingCount() > 0) {
      flag = "🔵 执行中（即将开始下一批）";
    } else {
      flag = "⚪ 空闲（无待处理）";
    }

    const lines = ["📊 队列状态", "", flag, ""];
    lines.push(parts.length ? parts.join(" · ") : "队列为空");
    lines.push("", `待处理 ${q.pendingCount()} 条`);
    if (handoff) lines.push(`待转交 ${handoff} 条（需要助手处理）`);
    return lines.join("\n");
  }

  if (CMD_INTRO.test(t)) return introText();

  if (CMD_HELP.test(t)) {
    return [
      "🤖 用法",
      "",
      "- 直接发小红书链接（纯文本）→ 自动采集口播文案",
      "- 发「清单」→ 看文稿列表（每页 7 条，最新在前）",
      "- 发「全部分类」→ 看所有分类编号",
      "- 回复分类编号（如 G1）→ 查看指定分类文稿清单",
      "- 「下一页」「上一页」→ 翻页",
      "- 回复编号（如 3）→ 查看该篇全文",
      "- 发「继续」→ 接着上次没读完的往下看（关了微信、隔几小时回来都行）",
      "- 发「状态」→ 查看队列情况",
      "- 发「介绍」→ 看这个工具是什么",
      "",
      "注意：不能转发卡片，要复制链接后粘贴成文字。",
    ].join("\n");
  }

  return null;
}

/**
 * 对外入口：先处理指令，再按规则维护阅读游标。
 * 规则（用户明确要求）：
 *  - 只有「继续」保留当前阅读状态
 *  - 任何其它指令（清单/状态/翻页/编号…）都视为"不看了"，清掉当前文章
 *  - 不是指令（handoff 类消息）则不动游标
 */
export function handleCommand(text, cfg, q, opts = {}) {
  const t = String(text || "").trim();
  const reply = handleCommandInner(text, cfg, q, opts);
  if (reply === null) return null;

  loadReader(cfg);
  const isMore = CMD_MORE.test(t);
  const isReading = CMD_READNUM.test(t); // 重新开始读某篇，游标由该分支重置
  if (!isMore && !isReading) clearReader(cfg);

  // 读完一篇后立刻结束阅读，避免下次「继续」还停在这篇末尾
  if (isMore && reader.file) {
    const body = readBody(cfg, reader.file);
    if (body && reader.offset >= body.length) clearReader(cfg);
  }
  return reply;
}

