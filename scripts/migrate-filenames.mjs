// 一次性迁移：把所有 out/*.md 文件名统一为 \p{L}\p{N}，并同步 catalog/queue/view/reader。
// 用法：
//   node scripts/migrate-filenames.mjs           # 只打印计划，不写盘
//   node scripts/migrate-filenames.mjs --apply   # 执行（会先备份 out/data 的小文件）
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, cpSync, renameSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileStem, displayTitle, onlyLettersNumbers, validateStem, fallbackTitle, isWellFormed } from "../src/title.mjs";

const ROOT = process.cwd();
const OUT = join(ROOT, "out");
const DATA = join(ROOT, "data");
const APPLY = process.argv.includes("--apply");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const BACKUP = join(DATA, `migration-backup-${stamp}`);

const catPath = join(OUT, "catalog.json");
const cat = JSON.parse(readFileSync(catPath, "utf8"));
const items = cat.items || [];
const files = readdirSync(OUT).filter((f) => f.endsWith(".md"));

if (items.length !== files.length) {
  console.error(`目录与清单不匹配：catalog ${items.length} 条 / 磁盘 ${files.length} 个 .md`);
  process.exit(1);
}
const fileSet = new Set(files);
for (const it of items) {
  if (!fileSet.has(it.file)) {
    console.error(`清单里的文件不存在：${JSON.stringify(it.file)}`);
    process.exit(1);
  }
}

function chooseStem(it, idx) {
  const fs1 = fileStem(it.title);
  if (fs1.ok) return fs1.stem;
  const short = fileStem(displayTitle(it.title));
  if (short.ok) return short.stem;
  return fallbackTitle(it.noteId || String(idx + 1));
}

// 1) 先算出所有目标名，处理重名（同标题/去符号后同名）
const used = new Set();
const plans = [];
for (let i = 0; i < items.length; i++) {
  const it = items[i];
  let stem = chooseStem(it, i);
  let candidate = stem;
  if (used.has(candidate)) {
    const suffix = onlyLettersNumbers(it.noteId || "").slice(0, 8) || String(i + 1);
    candidate = `${stem}${suffix}`;
    if (used.has(candidate)) {
      let n = 2;
      while (used.has(`${candidate}${n}`)) n++;
      candidate = `${candidate}${n}`;
    }
  }
  const v = validateStem(candidate, OUT);
  if (!v.ok) {
    candidate = fallbackTitle(it.noteId || String(i + 1));
    const f = fileStem(candidate);
    if (!f.ok) {
      console.error(`无法生成合法文件名：${JSON.stringify(it.title)} (${v.reason})`);
      process.exit(1);
    }
    candidate = f.stem;
  }
  used.add(candidate);
  plans.push({
    item: it,
    oldFile: it.file,
    newFile: `${candidate}.md`,
    newId: candidate,
    title: displayTitle(it.title) || it.title,
  });
}

const changed = plans.filter((p) => p.oldFile !== p.newFile);
console.log(`catalog ${items.length} 条，磁盘 ${files.length} 个；需改名 ${changed.length} 个，保持 ${items.length - changed.length} 个。`);
for (const p of changed.slice(0, 30)) {
  console.log(`  ${JSON.stringify(p.oldFile)}  ->  ${JSON.stringify(p.newFile)}`);
}
if (changed.length > 30) console.log(`  ... 其余 ${changed.length - 30} 个`);

// 2) 预演同步目标
const map = new Map(plans.map((p) => [p.oldFile, p]));
const viewPath = join(DATA, "view.json");
const readerPath = join(DATA, "reader.json");
const view = existsSync(viewPath) ? JSON.parse(readFileSync(viewPath, "utf8")) : null;
const reader = existsSync(readerPath) ? JSON.parse(readFileSync(readerPath, "utf8")) : null;

function findPlanByOldFile(file) {
  if (map.has(file)) return map.get(file);
  return null;
}
function findPlanByTitle(title) {
  const n = onlyLettersNumbers(title);
  if (!n) return null;
  let best = null;
  let bestLen = 0;
  for (const p of plans) {
    const q = onlyLettersNumbers(p.item.title);
    if (!q) continue;
    const a = n.slice(0, 20);
    const b = q.slice(0, 20);
    const len = a.startsWith(b) ? b.length : b.startsWith(a) ? a.length : 0;
    if (len >= 10 && len > bestLen) {
      best = p;
      bestLen = len;
    }
  }
  return best;
}

let viewHits = 0;
if (view && Array.isArray(view.hits)) {
  const next = [];
  for (const h of view.hits) {
    const p = findPlanByOldFile(h.file) || findPlanByTitle(h.title);
    if (!p) continue;
    next.push({
      ...h,
      file: p.newFile,
      title: p.title,
      date: p.item.date || h.date,
      category: p.item.category || h.category,
    });
    viewHits++;
  }
  view.hits = next;
}
const readerPlan = reader?.file ? findPlanByOldFile(reader.file) || findPlanByTitle(reader.title) : null;

const queuePath = join(DATA, "queue.db");
let queueRows = [];
if (existsSync(queuePath)) {
  const db = new DatabaseSync(queuePath, { readOnly: true });
  queueRows = db.prepare("SELECT id, output_path FROM tasks WHERE output_path IS NOT NULL").all();
  db.close();
}
let queueHits = 0;
for (const r of queueRows) {
  const base = String(r.output_path).split(/[\\/]/).pop();
  if (map.has(base)) queueHits++;
}

console.log(`view.hits 可映射 ${viewHits} 条；reader ${readerPlan ? "可映射" : "无需/无法映射"}；queue output_path 可映射 ${queueHits} 条。`);

if (!APPLY) {
  console.log("dry-run 结束；加 --apply 执行。");
  process.exit(0);
}

// 3) 备份（out 全量 + data 里的小状态文件）
mkdirSync(BACKUP, { recursive: true });
cpSync(OUT, join(BACKUP, "out"), { recursive: true });
for (const f of ["view.json", "reader.json", "queue.db", "search.db"]) {
  const src = join(DATA, f);
  if (existsSync(src)) cpSync(src, join(BACKUP, f));
}
console.log(`备份：${BACKUP}`);

// 4) 先全部改成临时名，避免 old/new 互相覆盖
const tmp = [];
for (let i = 0; i < changed.length; i++) {
  const p = changed[i];
  const tmpName = `.__migrate_${i}.md`;
  renameSync(join(OUT, p.oldFile), join(OUT, tmpName));
  tmp.push({ ...p, tmpName });
}
for (const p of tmp) {
  renameSync(join(OUT, p.tmpName), join(OUT, p.newFile));
}

// 5) 更新 catalog
for (const p of plans) {
  p.item.id = p.newId;
  p.item.file = p.newFile;
}
cat.updatedAt = new Date().toISOString();
writeFileSync(catPath, JSON.stringify(cat, null, 2) + "\n", "utf8");

// 6) 更新 queue output_path
if (queueRows.length) {
  const db = new DatabaseSync(queuePath);
  const upd = db.prepare("UPDATE tasks SET output_path=? WHERE id=?");
  for (const r of queueRows) {
    const base = String(r.output_path).split(/[\\/]/).pop();
    const p = map.get(base);
    if (!p) continue;
    const sep = String(r.output_path).includes("\\") ? "\\" : "/";
    const next = String(r.output_path).slice(0, -base.length) + p.newFile;
    upd.run(next, r.id);
  }
  db.close();
}

// 7) 更新 view/reader
if (view) writeFileSync(viewPath, JSON.stringify(view), "utf8");
if (reader && readerPlan) {
  reader.file = readerPlan.newFile;
  reader.title = readerPlan.title;
  writeFileSync(readerPath, JSON.stringify(reader), "utf8");
}

// 8) 校验
const afterFiles = new Set(readdirSync(OUT).filter((f) => f.endsWith(".md")));
let bad = 0;
for (const it of cat.items) {
  if (!afterFiles.has(it.file)) { console.error(`missing: ${it.file}`); bad++; }
  if (!/^[\p{L}\p{N}]+\.md$/u.test(it.file)) { console.error(`illegal: ${it.file}`); bad++; }
  if (!isWellFormed(it.title) || !isWellFormed(it.file)) { console.error(`not well formed: ${it.file}`); bad++; }
  const v = validateStem(it.file.replace(/\.md$/, ""), OUT);
  if (!v.ok) { console.error(`invalid: ${it.file} (${v.reason})`); bad++; }
}
for (const f of afterFiles) if (!cat.items.some((it) => it.file === f)) { console.error(`orphan: ${f}`); bad++; }
console.log(`校验：${cat.items.length} 条 / ${afterFiles.size} 个文件；问题 ${bad} 个。`);
process.exit(bad ? 1 : 0);
