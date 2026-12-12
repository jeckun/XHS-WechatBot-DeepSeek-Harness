// Instagram 页面文本解析（纯函数，便于单测）
// 数据来源：主页 header 文本、og:description、帖子页 og:description

const NUM = "[\\d.,]+\\s*[KMBkmb万千]?";

/** 计数行：204K followers / 2 following / 32 posts / 204K 粉丝 / 32 帖子 */
const COUNT_LINE_RE = new RegExp(
  `^(${NUM})\\s*(followers?|following|posts?|粉丝|关注|帖子|帖文)$`,
  "i",
);

const LINK_LINE_RE = /^(?:https?:\/\/)?(?:\S+\.)+[A-Za-z]{2,}(?:\/\S*)?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BUTTON_RE = /^(follow|following|message|contact|email|directions|get in touch|more|更多|关注|已关注|发消息|联系|联系我们|邮箱)$/i;

/** 把 "204K" / "1,511" / "20.4万" 这类展示值转成近似数字 */
export function countToNumber(v) {
  const s = String(v || "").trim().replace(/[,\s]/g, "");
  const m = s.match(/^([\d.]+)([KMBkmb万千]?)$/);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2].toLowerCase();
  const mul = unit === "k" ? 1e3 : unit === "m" ? 1e6 : unit === "b" ? 1e9 : unit === "万" ? 1e4 : unit === "千" ? 1e3 : 1;
  return Math.round(base * mul);
}

/**
 * 从 meta description / header 里解析粉丝、关注、帖子数。
 * 兼容英文与中文（中文页签数量词位置会变）：
 *   "186K Followers, 2 Following, 32 Posts"
 *   "186K 位粉丝、已关注 2 人、 32 篇帖子"
 */
export function parseIgCounts(text) {
  const out = { followers: null, following: null, posts: null };
  const s = String(text || "");
  const pick = (patterns) => {
    for (const re of patterns) {
      const m = s.match(re);
      if (m) return m[1].replace(/\s+/g, "");
    }
    return null;
  };
  out.followers = pick([
    new RegExp(`(${NUM})\\s*(?:位\\s*)?(?:followers?|粉丝)`, "i"),
    new RegExp(`(?:followers?|粉丝)\\s*(${NUM})`, "i"),
  ]);
  out.following = pick([
    new RegExp(`(${NUM})\\s*(?:人\\s*)?(?:following|关注)`, "i"),
    new RegExp(`(?:已)?关注\\s*(${NUM})`, "i"),
  ]);
  out.posts = pick([
    new RegExp(`(${NUM})\\s*(?:篇\\s*)?(?:posts?|帖子|帖文)`, "i"),
    new RegExp(`(?:posts?|帖子|帖文)\\s*(${NUM})`, "i"),
  ]);
  return out;
}

/**
 * 解析主页 header 文本：
 *   little_milobaby
 *   204K followers
 *   2 following
 *   little_milo
 *   Hi, I'm Milo! ...
 *   www.youtube.com/@Little_babymillo
 * 返回 { displayName, bio, externalUrl, counts }
 */
export function parseIgHeaderText(text) {
  const lines = String(text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const counts = parseIgCounts(text);
  if (!lines.length) return { displayName: "", bio: "", externalUrl: "", counts };

  // 计数行的位置：最后一条计数行之后就是昵称
  let lastCountIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (COUNT_LINE_RE.test(lines[i])) lastCountIdx = i;
  }

  const isCount = (l) => COUNT_LINE_RE.test(l);
  const isLink = (l) => LINK_LINE_RE.test(l) && !EMAIL_RE.test(l) && !/instagram\.com/i.test(l.replace(/^https?:\/\//, ""));

  let displayName = "";
  let bio = "";
  let externalUrl = "";

  if (lastCountIdx >= 0 && lines[lastCountIdx + 1]) {
    displayName = lines[lastCountIdx + 1];
    const bioLines = [];
    for (let i = lastCountIdx + 2; i < lines.length; i++) {
      const l = lines[i];
      if (isCount(l)) continue;
      if (!externalUrl && isLink(l)) {
        externalUrl = l;
        continue;
      }
      if (BUTTON_RE.test(l)) continue;
      if (/^more$/i.test(l)) continue;
      if (isLink(l) && l === displayName) continue;
      bioLines.push(l);
    }
    bio = bioLines.join("\n").trim();
  } else {
    // 老结构兜底：跳过用户名与计数行，剩下的当 bio
    const rest = lines.slice(1).filter((l) => !isCount(l) && !BUTTON_RE.test(l));
    displayName = rest.shift() || "";
    bio = rest.filter((l) => !isLink(l)).join("\n").trim();
    externalUrl = rest.find(isLink) || "";
  }

  // 链接统一补协议，便于直接点开
  if (externalUrl) {
    // IG 会把 Bio 里的多条链接折叠成「…和另外5条」「…and 3 others」，只取第一条真链接
    let u = externalUrl
      .replace(/\s*(?:和|及|等)?\s*(?:另外)?\s*\d+\s*(?:条|个)\s*$/u, "")
      .replace(/\s*and\s+\d+\s+others?\s*$/i, "")
      .replace(/[…\.]+$/u, "")
      .trim();
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    // URL 后面若粘了中文说明，截到第一个非 ASCII 字符
    const m = u.match(/^(https?:\/\/[^\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+)/);
    externalUrl = m ? m[1] : "";
  }

  return { displayName, bio, externalUrl, counts };
}

/**
 * 帖子页 og:description，兼容英文与中文：
 *   129K likes, 1,511 comments - little_milobaby on December 11, 2026: "文案". 
 *   132K likes, 1,541 comments -  little_milobaby，December 11, 2026 : "文案". 
 * 返回 { likes, comments, date, caption }
 */
export function parseIgOgDescription(desc) {
  const s = String(desc || "").replace(/\s+/g, " ").trim();
  const out = { likes: null, comments: null, date: null, caption: null };
  const D = "([A-Za-z]{3,9}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4})";
  const re = new RegExp(
    `^(${NUM})\\s*(?:likes?|次赞),\\s*(${NUM})\\s*(?:comments?|条评论|评论)\\s*-\\s*(.+?)(?:\\s+on\\s+|\\s*[，,]\\s*)${D}\\s*:\\s*"([\\s\\S]*)"\\.?\\s*$`,
    "i",
  );
  const m = s.match(re);
  if (m) {
    out.likes = m[1].replace(/\s+/g, "");
    out.comments = m[2].replace(/\s+/g, "");
    out.date = normalizeIgDate(m[4]);
    out.caption = m[5].trim();
    return out;
  }
  // 没有互动数的兜底：user on date: "caption"
  const m2 = s.match(new RegExp(`^(.+?)(?:\\s+on\\s+|\\s*[，,]\\s*)${D}\\s*:\\s*"([\\s\\S]*)"\\.?\\s*$`, "i"));
  if (m2) {
    out.date = normalizeIgDate(m2[2]);
    out.caption = String(m2[3] || "").trim();
  }
  return out;
}

/** "December 11, 2026" / "2026-12-11" → "2026-12-11"（按字面日期，不做时区换算） */
const MONTHS = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

export function normalizeIgDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
  if (m) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mon) return `${m[3]}-${mon}-${String(m[2]).padStart(2, "0")}`;
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 从 accessibility_caption 里取日期："Video by x on December 11, 2026. ..." */
export function parseIgAltDate(alt) {
  const m = String(alt || "").match(/\son\s+([A-Z][a-z]+ \d{1,2}, \d{4})/);
  return m ? normalizeIgDate(m[1]) : null;
}
