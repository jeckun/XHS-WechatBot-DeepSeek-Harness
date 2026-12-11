// 给 catalog.json 补齐原始链接（url）：从每篇文稿头的 `> 来源：` 读取。
// 老文稿同样适用，用来补上清单里缺失的出处；新采集由 worker 直接写入。
// 用法：node scripts/backfill-catalog-url.mjs [--dry-run]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { loadCatalog, saveCatalog } from "../src/catalog.mjs";

const dry = process.argv.includes("--dry-run");
const cfg = loadConfig();
const cat = loadCatalog(cfg);

let filled = 0;
let already = 0;
const missing = [];

for (const it of cat.items) {
  if (it.url) {
    already++;
    continue;
  }
  let url = null;
  try {
    const head = readFileSync(join(cfg.outDir, it.file), "utf8").split(/^---\s*$/m)[0];
    url = (head.match(/^>\s*来源[:：]\s*(\S+)\s*$/m) || [])[1] || null;
  } catch {}
  if (url) {
    it.url = url;
    filled++;
  } else {
    missing.push(it.file);
  }
}

if (!dry && filled) saveCatalog(cfg, cat);

console.log(
  JSON.stringify(
    { total: cat.items.length, filled, already, missing: missing.length, dry, catalog: cfg.outDir },
    null,
    2,
  ),
);
if (missing.length) console.log(missing.join("\n"));
