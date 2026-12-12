// 宿主机常驻检索服务：
//  - 用本地 bge-small-zh 算向量（完全离线），增量索引 out/ 下的文稿
//  - 提供 HTTP 接口给容器里的微信服务调用：GET /search?q=...&limit=8
// 用法：node host-tools/searchd.mjs   （默认 127.0.0.1:7788）
import { createServer } from "node:http";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  openSearchDb,
  splitChunks,
  upsertDoc,
  insertChunk,
  markDocDone,
  searchKeyword,
  searchVector,
  rrf,
  groupByDoc,
  makeSnippet,
  hashText,
  packVector,
} from "../src/search.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, "out");
const DB_PATH = join(ROOT, "data", "search.db");
const MODEL_DIR = join(ROOT, "host-tools", "models");
const MODEL_ID = "bge-small-zh-v1.5";
const PORT = Number(process.env.XHS_SEARCH_PORT || 7788);
const SCAN_MS = Number(process.env.XHS_SEARCH_SCAN_SEC || 20) * 1000;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const db = openSearchDb(DB_PATH);

let pipe = null;
async function getPipe() {
  if (pipe) return pipe;
  const { pipeline, env } = await import("@xenova/transformers");
  env.allowRemoteModels = false; // 只用本地已下载的模型，绝不联网
  env.localModelPath = MODEL_DIR;
  const t0 = Date.now();
  pipe = await pipeline("feature-extraction", MODEL_ID);
  log(`模型就绪（${((Date.now() - t0) / 1000).toFixed(2)}s）`);
  return pipe;
}

async function embed(texts) {
  const p = await getPipe();
  const out = await p(texts, { pooling: "mean", normalize: true });
  const dim = out.dims[out.dims.length - 1];
  const flat = out.data;
  const vecs = [];
  for (let i = 0; i < texts.length; i++) vecs.push(flat.slice(i * dim, (i + 1) * dim));
  return vecs;
}

function loadCatalog() {
  try {
    const j = JSON.parse(readFileSync(join(OUT_DIR, "catalog.json"), "utf8"));
    const map = new Map();
    for (const it of j.items || []) map.set(it.file, it);
    return map;
  } catch {
    return new Map();
  }
}

function parseDoc(file, item) {
  const raw = readFileSync(join(OUT_DIR, file), "utf8");
  const h1 = (raw.match(/^#\s+(.+)$/m) || [])[1]?.trim() || file.replace(/\.md$/, "");
  // 清单标题优先：H1 可能是整段正文，直接进索引会把搜索列表撑爆。
  const title = String(item?.title || "").trim() || h1;
  const at = (raw.match(/抓取：(\S+)/) || [])[1] || null;
  const body = raw.split(/^---\s*$/m).slice(1).join("---").trim();
  return { title, body, date: at ? at.slice(0, 10) : new Date().toISOString().slice(0, 10) };
}

let indexing = false;
async function scanOnce(force = false) {
  if (indexing) return { skipped: true };
  indexing = true;
  const t0 = Date.now();
  let added = 0, updated = 0, embedded = 0;
  try {
    const cat = loadCatalog();
    const files = readdirSync(OUT_DIR).filter((f) => f.endsWith(".md") && f !== "answer.md");
    for (const file of files) {
      let stat;
      try {
        stat = statSync(join(OUT_DIR, file));
      } catch {
        continue;
      }
      const item = cat.get(file);
      const { title, body, date } = parseDoc(file, item);
      const hash = hashText(body);
      const prev = db.prepare("SELECT id, hash, chunk_n, embedded_n FROM docs WHERE file=?").get(file);
      if (!force && prev && prev.hash === hash && prev.chunk_n > 0 && prev.embedded_n === prev.chunk_n) continue;

      const docId = upsertDoc(db, {
        file,
        title,
        category: item?.category || null,
        date: item?.date || date,
        chars: body.replace(/\s/g, "").length,
        hash,
      });
      const chunks = splitChunks(body).slice(0, 40); // 单篇最多切 40 块，防异常文件
      let ord = 0;
      for (const text of chunks) {
        // 每块单独嵌入（模型很快，5~10ms/条）
        const [vec] = await embed([text]);
        const { buf } = packVector(vec);
        insertChunk(db, docId, ord++, text, buf);
        embedded++;
      }
      markDocDone(db, docId);
      if (prev) updated++;
      else added++;
    }
    const ms = Date.now() - t0;
    if (added || updated) log(`索引完成：新增 ${added} 篇 / 更新 ${updated} 篇 / ${embedded} 块 / ${ms}ms`);
    return { added, updated, chunks: embedded, ms };
  } catch (e) {
    log("索引失败:", String(e?.message || e));
    return { error: String(e?.message || e) };
  } finally {
    indexing = false;
  }
}

async function doSearch(q, limit = 8) {
  const t0 = Date.now();
  const kw = searchKeyword(db, q, 40);
  let vec = [];
  try {
    const [qv] = await embed([q]);
    vec = searchVector(db, qv, 40);
  } catch (e) {
    log("向量路不可用，降级纯关键词:", String(e?.message || e).slice(0, 80));
  }
  const fused = rrf([kw, vec], 60, [1.0, 0.7]);
  const docs = groupByDoc(db, fused, limit, q);
  // 相关性门槛：比第一名低太多的直接丢弃，避免弱相关凑数
  const top = docs[0]?.score || 0;
  const kept = docs.filter((d, i) => i === 0 || d.score >= top * 0.30);
  return { query: q, method: "hybrid", total: kept.length, ms: Date.now() - t0, hits: toHits(kept, q) };
}

/** 只走语义：给「Q+」当第一轮召回用，标题排序交给调用方（容器侧）做 */
async function doSemantic(q, limit = 8) {
  const t0 = Date.now();
  let vec = [];
  try {
    const [qv] = await embed([q]);
    vec = searchVector(db, qv, 40);
  } catch (e) {
    log("语义路不可用:", String(e?.message || e).slice(0, 80));
    throw new Error("vector_unavailable");
  }
  // 这里不加标题加权（boost 传空串）：第一轮只认语义，标题是第二轮的事
  const docs = groupByDoc(db, rrf([vec]), limit, "");
  const top = docs[0]?.score || 0;
  const kept = docs.filter((d, i) => i === 0 || d.score >= top * 0.30);
  return { query: q, method: "semantic", total: kept.length, ms: Date.now() - t0, hits: toHits(kept, q) };
}

function toHits(docs, q) {
  return docs.map((d) => ({
    file: d.file,
    title: d.title,
    category: d.category,
    date: d.date,
    score: Number(d.score.toFixed(5)),
    snippet: makeSnippet(d.snippets.join(" "), q, 100),
  }));
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const send = (code, obj) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(obj, null, 1));
  };
  if (url.pathname === "/health") {
    const docs = db.prepare("SELECT COUNT(*) n FROM docs").get().n;
    const chunks = db.prepare("SELECT COUNT(*) n FROM chunks").get().n;
    return send(200, { ok: true, docs: Number(docs), chunks: Number(chunks), model: MODEL_ID, port: PORT });
  }
  if (url.pathname === "/search") {
    const q = (url.searchParams.get("q") || "").trim();
    const limit = Math.min(50, Number(url.searchParams.get("limit") || 8));
    const mode = url.searchParams.get("mode") || "hybrid";
    if (!q) return send(400, { error: "缺少 q" });
    const run = mode === "semantic" ? doSemantic(q, limit) : doSearch(q, limit);
    void run
      .then((r) => send(200, r))
      .catch((e) => send(500, { error: String(e?.message || e) }));
    return;
  }
  if (url.pathname === "/reindex") {
    void scanOnce(true).then((r) => send(200, r));
    return;
  }
  send(404, { error: "not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  log(`检索服务已启动 http://127.0.0.1:${PORT}  db=${DB_PATH}`);
  void scanOnce();
  setInterval(() => void scanOnce(), SCAN_MS);
});




