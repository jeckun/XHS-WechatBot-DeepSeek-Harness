// 本地检索核心：分块、bigram 索引、向量余弦、RRF 融合
// 这个文件要在「宿主机索引器」和「容器内降级检索」两边都能跑，
// 所以**不能**依赖 transformers（模型只在宿主机侧加载）。
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS docs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  file       TEXT UNIQUE NOT NULL,
  title      TEXT,
  category   TEXT,
  date       TEXT,
  chars      INTEGER,
  hash       TEXT,
  chunk_n    INTEGER DEFAULT 0,
  embedded_n INTEGER DEFAULT 0,
  indexed_at TEXT
);
CREATE TABLE IF NOT EXISTS chunks (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id  INTEGER NOT NULL,
  ord     INTEGER NOT NULL,
  text    TEXT NOT NULL,
  emb     BLOB,
  norm    REAL,
  UNIQUE(doc_id, ord)
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);
CREATE VIRTUAL TABLE IF NOT EXISTS grams USING fts5(
  chunk_id UNINDEXED,
  bigrams
);
`;

export function openSearchDb(path) {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

export const hashText = (s) => createHash("sha1").update(String(s)).digest("hex");

/** 按段落累积成 ~size 字一块，带 overlap 重叠，避免一句话被切开 */
export function splitChunks(text, size = 420, overlap = 80) {
  const paras = String(text || "")
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const chunks = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > size) {
      chunks.push(cur);
      cur = cur.slice(Math.max(0, cur.length - overlap)) + "\n" + p;
    } else {
      cur = cur ? `${cur}\n${p}` : p;
    }
    // 单段就超长：硬切
    while (cur.length > size * 2) {
      chunks.push(cur.slice(0, size));
      cur = cur.slice(size - overlap);
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

const CJK = /[\u4e00-\u9fff]/;

/** 中文按二元组、英文数字按词，返回 token 数组 */
export function bigrams(text) {
  const s = String(text || "").toLowerCase();
  const out = [];
  // 按非中日韩/字母数字切段
  const runs = s.split(/[^\u4e00-\u9fff a-z0-9]+/i);
  for (const raw of runs) {
    const run = raw.trim();
    if (!run) continue;
    const cjkPart = run.replace(/\s+/g, "");
    if (CJK.test(cjkPart)) {
      if (cjkPart.length === 1) out.push(cjkPart);
      for (let i = 0; i + 1 < cjkPart.length; i++) out.push(cjkPart.slice(i, i + 2));
    }
    for (const w of run.split(/\s+/)) {
      if (w && !CJK.test(w) && w.length >= 2) out.push(w);
    }
  }
  return out;
}

/** 向量归一化 + 存成 Float32 BLOB（检索时只需点积） */
export function packVector(vec) {
  let n = 0;
  for (const v of vec) n += v * v;
  const norm = Math.sqrt(n) || 1;
  const f = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) f[i] = vec[i] / norm;
  return { buf: Buffer.from(f.buffer), norm: 1 };
}

export function unpackVector(buf) {
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

export function dot(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/** 写入/更新一篇文稿（先删旧 chunks、旧 grams） */
export function upsertDoc(db, { file, title, category, date, chars, hash }) {
  const prev = db.prepare("SELECT id FROM docs WHERE file=?").get(file);
  if (prev) {
    const ids = db.prepare("SELECT id FROM chunks WHERE doc_id=?").all(prev.id).map((r) => r.id);
    const delGram = db.prepare("DELETE FROM grams WHERE chunk_id=?");
    for (const id of ids) delGram.run(id);
    db.prepare("DELETE FROM chunks WHERE doc_id=?").run(prev.id);
    db.prepare(
      "UPDATE docs SET title=?, category=?, date=?, chars=?, hash=?, chunk_n=0, embedded_n=0, indexed_at=? WHERE id=?",
    ).run(title, category, date, chars, hash, new Date().toISOString(), prev.id);
    return prev.id;
  }
  const r = db
    .prepare(
      "INSERT INTO docs (file,title,category,date,chars,hash,indexed_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(file, title, category, date, chars, hash, new Date().toISOString());
  return Number(r.lastInsertRowid);
}

export function insertChunk(db, docId, ord, text, embBuf = null) {
  const r = db
    .prepare("INSERT INTO chunks (doc_id, ord, text, emb, norm) VALUES (?,?,?,?,?)")
    .run(docId, ord, text, embBuf, embBuf ? 1 : null);
  const chunkId = Number(r.lastInsertRowid);
  db.prepare("INSERT INTO grams (chunk_id, bigrams) VALUES (?,?)").run(chunkId, bigrams(text).join(" "));
  return chunkId;
}

export function markDocDone(db, docId) {
  const c = db.prepare("SELECT COUNT(*) n, SUM(emb IS NOT NULL) e FROM chunks WHERE doc_id=?").get(docId);
  db.prepare("UPDATE docs SET chunk_n=?, embedded_n=?, indexed_at=? WHERE id=?").run(
    Number(c.n),
    Number(c.e || 0),
    new Date().toISOString(),
    docId,
  );
}

/** 关键词路：bigram AND 命中，bm25 排序；0 结果再退回 OR */
export function searchKeyword(db, query, limit = 40) {
  const grams = [...new Set(bigrams(query))];
  if (!grams.length) return [];
  const run = (expr) => {
    try {
      return db
        .prepare(
          `SELECT chunk_id AS id, bm25(grams) AS score FROM grams WHERE grams MATCH ?
           ORDER BY score LIMIT ?`,
        )
        .all(expr, limit);
    } catch {
      return [];
    }
  };
  let rows = run(grams.join(" "));
  if (!rows.length && grams.length > 1) rows = run(grams.join(" OR "));
  return rows.map((r) => ({ chunkId: Number(r.id), score: r.score }));
}

/** 向量路：对库内所有已嵌入 chunk 做余弦，返回 TopK */
export function searchVector(db, queryVec, limit = 40) {
  const rows = db.prepare("SELECT id, emb FROM chunks WHERE emb IS NOT NULL").all();
  const scored = [];
  for (const r of rows) {
    const v = unpackVector(r.emb);
    scored.push({ chunkId: Number(r.id), score: dot(queryVec, v) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/** Reciprocal Rank Fusion：多路结果按名次融合，可给每路不同权重 */
export function rrf(lists, k = 60, weights = null) {
  const acc = new Map();
  lists.forEach((list, li) => {
    const w = weights?.[li] ?? 1;
    list.forEach((item, rank) => {
      const cur = acc.get(item.chunkId) || 0;
      acc.set(item.chunkId, cur + (w * 1) / (k + rank + 1));
    });
  });
  return [...acc.entries()]
    .map(([chunkId, score]) => ({ chunkId, score }))
    .sort((a, b) => b.score - a.score);
}

/** 把 chunk 命中聚合成文档级结果，返回 [{doc, chunkText, score}] */
export function groupByDoc(db, fused, limit = 8, boostQuery = "") {
  const byDoc = new Map();
  const chunkStmt = db.prepare(
    `SELECT c.id, c.doc_id, c.text, d.file, d.title, d.category, d.date
     FROM chunks c JOIN docs d ON d.id = c.doc_id WHERE c.id = ?`,
  );
  const qGrams = boostQuery ? [...new Set(bigrams(boostQuery))] : [];
  for (const hit of fused) {
    const c = chunkStmt.get(hit.chunkId);
    if (!c) continue;
    const prev = byDoc.get(c.doc_id);
    if (!prev) byDoc.set(c.doc_id, { ...c, score: hit.score, snippets: [c.text] });
    else {
      prev.score += hit.score * 0.3;
      if (prev.snippets.length < 3) prev.snippets.push(c.text);
    }
  }
  // 标题命中加权：标题里出现查询词的文档更可能是"讲这个主题"的
  for (const d of byDoc.values()) {
    if (!qGrams.length) continue;
    const title = String(d.title || "");
    const hitN = qGrams.filter((g) => title.includes(g)).length;
    if (hitN) d.score *= 1 + Math.min(0.6, hitN * 0.3);
  }
  return [...byDoc.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/** 生成命中摘要：把查询词附近那段截出来 */
export function makeSnippet(text, query, width = 90) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const grams = bigrams(query);
  let at = -1;
  for (const g of grams) {
    const i = t.indexOf(g);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return t.slice(0, width) + (t.length > width ? "…" : "");
  const start = Math.max(0, at - Math.floor(width / 3));
  return (start > 0 ? "…" : "") + t.slice(start, start + width) + (start + width < t.length ? "…" : "");
}
