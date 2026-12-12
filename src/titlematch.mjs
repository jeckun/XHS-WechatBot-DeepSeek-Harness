// 标题检索：只比标题字面，按匹配度排序（「Q 关键词」用）。
// 纯函数、不碰 IO，便于测试。
//
// 为什么单独一套归一化：微信里发来的词和清单里的标题经常只差标点、全半角、
// 空格或中文数字（「五个」vs「5个」），直接 indexOf 会让本该命中的标题落选。

/** 中文数字 → 阿拉伯数字，让「五个」和「5个」对得上（「十」不转，避免「十五」变「105」） */
const CN_DIGIT = { 零: "0", 一: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };

/**
 * 归一化：全半角统一（NFKC）、转小写、去空白与标点、中文数字转阿拉伯数字。
 * 只会留下汉字、字母、数字，所以「广告投流的5个Skill」和「广告投流的5个skill。」
 * 在比较时是同一个串。
 */
export function normalizeForMatch(raw) {
  return String(raw ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[零一二两三四五六七八九]/g, (c) => CN_DIGIT[c])
    .replace(/[^\p{Script=Han}a-z0-9]/gu, "");
}

function bigrams(s) {
  if (s.length <= 1) return s ? [s] : [];
  const out = [];
  for (let i = 0; i + 1 < s.length; i++) out.push(s.slice(i, i + 2));
  return out;
}

/**
 * 查询拆词：空格和中英文标点都算分隔符（「外贸、选品」「外贸 选品」「广告投流，怎么投」都拆开）。
 * 不拆的话「外贸选品」会多出「贸选」这种跨词二元组，把两段词粘成一个短语。
 * Q 和 Q+ 用同一套拆词。
 */
export function keywordsOf(query) {
  return String(query || "")
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .map((t) => normalizeForMatch(t))
    .filter(Boolean);
}

/** 标题里命中了几个关键词（严格档：整段包含，或二元组覆盖 ≥50%） */
export function matchCount(keywords, title) {
  let n = 0;
  for (const k of keywords || []) {
    if (titleScore(k, title || "", { strict: true }) > 0) n += 1;
  }
  return n;
}

/**
 * 内容命中打分（Q+ 第二轮）：按「关键词」计，不按出现次数。
 *   字面命中（标题或正文出现该词）→ 1 分
 *   只有语义命中（该词召回的相关文稿里有这篇）→ 0.5 分
 * 同一个词两者都命中仍按 1 分算（字面优先）；多个词相加。
 * semanticHit(i) 返回第 i 个关键词是否算语义命中。
 */
export function keywordScore(keywords, text, semanticHit = null) {
  const t = normalizeForMatch(text);
  let s = 0;
  (keywords || []).forEach((k, i) => {
    if (!k) return;
    if (t.includes(k)) s += 1;
    else if (semanticHit && semanticHit(i) === true) s += 0.5;
  });
  return s;
}

/**
 * 标题匹配度打分（0 = 不匹配）：
 *   1000        完全相等
 *   800–900     标题以查询词开头（查询词占标题比例越高越前）
 *   501–700     标题包含查询词（出现位置越靠前越高）
 *   150–300     词组覆盖率达到 50% 及以上（二元组命中比例）
 * 覆盖不足 50% 时：strict 视为不匹配（「Q」用，交给 Q+）；
 * strict=false 保留 0–100 的弱相关分（「Q+」第二轮排序用，避免大量并列）。
 */
export function titleScore(query, title, { strict = true } = {}) {
  const q = normalizeForMatch(query);
  const t = normalizeForMatch(title);
  if (!q || !t) return 0;
  if (q === t) return 1000;

  const cover = Math.min(1, q.length / t.length);
  if (t.startsWith(q)) return 800 + Math.round(100 * cover);

  const at = t.indexOf(q);
  if (at >= 0) return 600 + Math.round(100 * cover) - Math.min(99, at);

  const grams = bigrams(q);
  const hit = grams.filter((g) => t.includes(g)).length;
  const cov = hit / grams.length;
  if (cov >= 0.5) return Math.round(300 * cov);
  return strict ? 0 : Math.round(100 * cov);
}

/**
 * 「Q+」第二轮：按「同时命中的关键词数」重排，越多越靠前。
 * 命中数相同的保持第一轮的语义顺序（稳定排序），所以多关键词时
 * 两个方向会交替出现，而不是被篇数多的那个词占满。
 */
export function rerankByTitle(hits, query) {
  const kws = keywordsOf(query);
  return (hits || [])
    .map((h, i) => ({ h, i, matched: matchCount(kws, h.title || "") }))
    .sort((a, b) => b.matched - a.matched || a.i - b.i)
    .map(({ h, matched }) => ({ ...h, matched }));
}

/**
 * 多关键词排序：每个词各有一份有序候选（标题命中在前、语义召回在后），
 * 1) 标题同时含全部关键词的置顶；
 * 2) 其余按词轮流取（A1、B1、A2、B2…），保证每个词都有位置。
 * 如果合并成一个总榜，高频词（如「选品」21 篇标题）会把低频词（「外贸」5 篇）整页挤掉。
 */
export function interleaveByKeyword(lists, keywords) {
  const kws = keywords || [];
  const seen = new Set();
  const out = [];
  const push = (h) => {
    if (!h?.file || seen.has(h.file)) return;
    seen.add(h.file);
    out.push(h);
  };

  // 1) 标题同时含所有关键词的，置顶（同类按匹配质量排）
  const all = (lists || []).flat();
  if (kws.length > 1) {
    const full = all
      .filter((h) => matchCount(kws, h.title || "") === kws.length)
      .map((h) => ({
        h,
        s: kws.reduce((n, k) => n + titleScore(k, h.title || "", { strict: true }), 0),
      }))
      .sort((a, b) => b.s - a.s);
    for (const { h } of full) push(h);
  }

  // 2) 按词轮流
  const max = Math.max(0, ...(lists || []).map((l) => (l || []).length));
  for (let i = 0; i < max; i++) {
    for (const list of lists || []) push((list || [])[i]);
  }
  return out;
}

/**
 * 「Q+」第一轮候选合并：语义召回 + 严格标题命中，按 file 去重。
 * 语义召回偶尔会漏掉标题完全对得上的文稿（短查询尤其明显），
 * 并上标题命中才能保证「Q+」真的是「Q 查得更多」。
 */
export function mergeCandidates(primary, extra) {
  const out = [...(primary || [])];
  const seen = new Set(out.map((h) => h.file));
  for (const h of extra || []) {
    if (!h?.file || seen.has(h.file)) continue;
    seen.add(h.file);
    out.push(h);
  }
  return out;
}

/** 按标题排序（Q）：命中关键词数多的在前，同数按匹配质量、再按采集日期。多关键词按词拆 */
export function rankByTitle(items, query, limit = 50) {
  const kws = keywordsOf(query);
  if (!kws.length) return [];
  const scored = [];
  for (const it of items || []) {
    const title = it.title || it.id || "";
    let matched = 0;
    let quality = 0;
    for (const k of kws) {
      const s = titleScore(k, title, { strict: true });
      if (s > 0) {
        matched += 1;
        quality += s;
      }
    }
    if (matched > 0) scored.push({ ...it, score: matched * 10000 + quality, matched });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      String(b.date || "").localeCompare(String(a.date || "")) ||
      String(a.title || "").localeCompare(String(b.title || "")),
  );
  return scored.slice(0, limit);
}
