// 文稿清单（catalog.json）
// 结构：{ version, updatedAt, items: [{ id, title, file, date, chars, category, classifiedAt, collectedAt, url, noteId }] }
// url 记录采集时的原始链接（与文稿头 `> 来源：` 同源），供清单/检索/导出带出处。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { isWellFormed } from "./title.mjs";

export function catalogPath(cfg) {
  return join(cfg.outDir, "catalog.json");
}

export function loadCatalog(cfg) {
  const p = catalogPath(cfg);
  if (!existsSync(p)) return { version: 1, updatedAt: null, items: [], categories: [] };
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    if (!Array.isArray(j.items)) j.items = [];
    if (!Array.isArray(j.categories)) j.categories = [];
    // 迁移：把已有条目的分类登记进编码表（按出现顺序，只做一次）
    for (const it of j.items) {
      if (it.category && !j.categories.some((c) => c.name === it.category)) {
        j.categories.push({ code: `G${j.categories.length + 1}`, name: it.category });
      }
    }
    return j;
  } catch {
    return { version: 1, updatedAt: null, items: [], categories: [] };
  }
}

function assertCatalogWellFormed(cat) {
  for (const it of cat.items || []) {
    for (const key of ["id", "title", "file", "category"]) {
      const v = it[key];
      if (v != null && !isWellFormed(String(v))) {
        throw new Error(`catalog.${key} 含非法 Unicode（孤立代理项）: ${JSON.stringify(v)}`);
      }
    }
  }
}

export function saveCatalog(cfg, cat) {
  assertCatalogWellFormed(cat);
  mkdirSync(cfg.outDir, { recursive: true });
  cat.updatedAt = new Date().toISOString();
  writeFileSync(catalogPath(cfg), JSON.stringify(cat, null, 2) + "\n", "utf8");
  return cat;
}

/** 新增或更新一条；category 留空表示待人工/助手补分类 */
export function upsertItem(cfg, { title, file, date, chars, category = null, collectedAt = null, noteId = null, url = null }) {
  const cat = loadCatalog(cfg);
  const id = file.replace(/\.md$/, "");
  const prev = cat.items.find((it) => it.id === id);
  const item = {
    id,
    title,
    file,
    date,
    chars,
    category: category ?? prev?.category ?? null,
    classifiedAt: category ? new Date().toISOString() : prev?.classifiedAt ?? null,
    collectedAt: collectedAt ?? prev?.collectedAt ?? new Date().toISOString(),
    noteId: noteId ?? prev?.noteId ?? null,
    url: url ?? prev?.url ?? null,
  };
  if (item.category && !cat.categories.some((c) => c.name === item.category)) {
    cat.categories.push({ code: `G${cat.categories.length + 1}`, name: item.category });
  }
  if (prev) Object.assign(prev, item);
  else cat.items.push(item);
  cat.items.sort((a, b) => (a.date === b.date ? a.title.localeCompare(b.title) : a.date.localeCompare(b.date)));
  saveCatalog(cfg, cat);
  return item;
}

/** 给某条设置分类 */
export function setCategory(cfg, idOrTitle, category) {
  const cat = loadCatalog(cfg);
  const hit =
    cat.items.find((it) => it.id === idOrTitle) ||
    cat.items.find((it) => it.title === idOrTitle) ||
    cat.items.find((it) => it.id.includes(idOrTitle) || it.title.includes(idOrTitle));
  if (!hit) return null;
  hit.category = category;
  hit.classifiedAt = new Date().toISOString();
  if (!cat.categories.some((c) => c.name === category)) {
    cat.categories.push({ code: `G${cat.categories.length + 1}`, name: category });
  }
  saveCatalog(cfg, cat);
  return hit;
}

export function pendingItems(cfg) {
  return loadCatalog(cfg).items.filter((it) => !it.category);
}
