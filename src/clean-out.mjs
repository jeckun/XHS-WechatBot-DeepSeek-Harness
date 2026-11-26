// 清理点点包装行：开场白 + "标题｜口播文稿" 行 + 前置空行
export function stripPreamble(body) {
  const lines = String(body || "").split("\n");
  let i = 0;

  const isWrapper = (l) => {
    const t = l.trim();
    if (!t) return true; // 吃掉前置空行
    if (/视频口播文稿|视频里的完整口播文案|完整口播文案|口播文案如下|口播文稿整理|整理好了|直接复制|断句|术语做了校正|语音识别/.test(t)) return true;
    if (/｜口播文稿$/.test(t) || /\|口播文稿$/.test(t)) return true;
    if (t === "复制") return true;
    return false;
  };

  while (i < lines.length && isWrapper(lines[i])) i++;
  const kept = lines.slice(i);

  // 结尾再收一下空白
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// 直接执行：清理 out/ 下所有文稿
if (process.argv[1] && process.argv[1].endsWith("clean-out.mjs")) {
  const { readFileSync, writeFileSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");

  const dir = process.argv[2] || "out";
  let n = 0;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".md") || f === "answer.md") continue;
    const p = join(dir, f);
    const raw = readFileSync(p, "utf8");
    const m = raw.split(/^---\s*$/m);
    if (m.length < 2) continue;
    const head = m[0];
    const body = m.slice(1).join("---");
    const cleaned = stripPreamble(body);
    writeFileSync(p, `${head}---\n\n${cleaned}\n`, "utf8");
    n++;
  }
  console.log(`cleaned ${n} files`);
}
