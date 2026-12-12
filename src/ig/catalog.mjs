// Ins 博主清单：ig-out/index.json（清单）+ 每个博主的 .md / .json（原始数据）
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { countToNumber } from "./parse.mjs";
import { igProfileUrl, normalizeIgUsername } from "./url.mjs";
import { renderIgMarkdown } from "./render.mjs";

export function igIndexPath(cfg) {
  return join(cfg.igOutDir, "index.json");
}

export function loadIgIndex(cfg) {
  try {
    const j = JSON.parse(readFileSync(igIndexPath(cfg), "utf8"));
    return { version: 1, items: Array.isArray(j.items) ? j.items : [] };
  } catch {
    return { version: 1, items: [] };
  }
}

function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}

export function saveIgIndex(cfg, index) {
  mkdirSync(cfg.igOutDir, { recursive: true });
  atomicWrite(igIndexPath(cfg), JSON.stringify({ ...index, updatedAt: new Date().toISOString() }, null, 1));
}

export function listIgItems(cfg) {
  return loadIgIndex(cfg).items.slice().sort((a, b) =>
    String(b.collectedAt || "").localeCompare(String(a.collectedAt || "")),
  );
}

export function findIgItem(cfg, username) {
  const u = normalizeIgUsername(username).toLowerCase();
  return loadIgIndex(cfg).items.find((it) => String(it.username || "").toLowerCase() === u) || null;
}

/** 把原始数据 + 画像落盘，并更新清单（同一博主覆盖旧档案） */
export function saveIgRecord(cfg, raw, analysis) {
  mkdirSync(cfg.igOutDir, { recursive: true });
  const username = normalizeIgUsername(raw.username);
  const file = `${username}.md`;
  const jsonFile = `${username}.json`;
  const md = renderIgMarkdown(raw, analysis);
  writeFileSync(join(cfg.igOutDir, file), md, "utf8");
  writeFileSync(
    join(cfg.igOutDir, jsonFile),
    JSON.stringify({ ...raw, analysis }, null, 1),
    "utf8",
  );

  const likes = (raw.videos || []).map((v) => countToNumber(v.likes)).filter((n) => Number.isFinite(n));
  const comments = (raw.videos || []).map((v) => countToNumber(v.comments)).filter((n) => Number.isFinite(n));
  const item = {
    username,
    name: raw.displayName || username,
    url: raw.profileUrl || igProfileUrl(username),
    file,
    jsonFile,
    bio: raw.bio || "",
    externalUrl: raw.externalUrl || "",
    followers: raw.followers || null,
    following: raw.following || null,
    posts: raw.posts || null,
    tags: analysis.tags || [],
    accountType: analysis.accountType || "",
    accountTypeReason: analysis.accountTypeReason || "",
    style: analysis.style || "",
    styleDetail: analysis.styleDetail || "",
    audience: analysis.audience || "",
    audienceDetail: analysis.audienceDetail || "",
    collab: analysis.collab || [],
    analysisNote: analysis.notes || "",
    analysisBy: analysis.by || "",
    videoCount: (raw.videos || []).length,
    aiLabelledPosts: raw.aiLabelledPosts ?? null,
    avgLikes: likes.length ? Math.round(likes.reduce((a, b) => a + b, 0) / likes.length) : null,
    avgComments: comments.length ? Math.round(comments.reduce((a, b) => a + b, 0) / comments.length) : null,
    collectedAt: raw.collectedAt || new Date().toISOString(),
  };

  const index = loadIgIndex(cfg);
  index.items = index.items.filter((it) => String(it.username).toLowerCase() !== username.toLowerCase());
  index.items.push(item);
  saveIgIndex(cfg, index);

  return { path: join(cfg.igOutDir, file), jsonPath: join(cfg.igOutDir, jsonFile), item };
}

export function readIgRaw(cfg, username) {
  const u = normalizeIgUsername(username);
  const p = join(cfg.igOutDir, `${u}.json`);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function readIgMarkdown(cfg, username) {
  const it = findIgItem(cfg, username);
  if (!it) return null;
  try {
    return readFileSync(join(cfg.igOutDir, it.file), "utf8");
  } catch {
    return null;
  }
}
