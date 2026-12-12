// Ins 博主采集：Bio / 粉丝 / 外链 + 最近 N 条视频（文案、互动、日期）
// 说明：全程用真实浏览器读取页面文本与内嵌 JSON，不下载视频/图片。
import {
  igProfileUrl,
  normalizeIgUsername,
} from "./url.mjs";
import {
  parseIgCounts,
  parseIgHeaderText,
  parseIgOgDescription,
  parseIgAltDate,
} from "./parse.mjs";

export class IgCollectError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "IgCollectError";
    this.igKind = kind; // network | permanent | ui
  }
}

function navErrorKind(e) {
  const msg = String(e?.message || e);
  if (/net::ERR_|Timeout|timed out|ECONNRESET|ERR_NAME_NOT_RESOLVED/i.test(msg)) return "network";
  return "ui";
}

const PRIVATE_RE = /this account is private|此账号为私密账号|该账号不公开/i;
const NOTFOUND_RE = /sorry, this page isn't available|链接可能已失效|页面无法显示|page not found/i;
const LOGIN_WALL_RE = /\/accounts\/login|登录.*Instagram|Log in to Instagram/i;

/** 从页面内嵌 JSON 里找博主帖子列表（SSR prefetch） */
function findTimelineEdges(scripts) {
  for (const txt of scripts) {
    if (!txt.includes("xig_user_by_username")) continue;
    let json;
    try {
      json = JSON.parse(txt);
    } catch {
      continue;
    }
    const hit = deepFind(json, "xig_user_by_username");
    const edges = hit?.polaris_ordered_timeline_connection?.edges;
    if (Array.isArray(edges) && edges.length) return edges;
  }
  return [];
}

function deepFind(obj, key) {
  const stack = [obj];
  const seen = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object" || seen.has(cur)) continue;
    seen.add(cur);
    if (cur[key]) return cur[key];
    for (const v of Object.values(cur)) {
      if (v && typeof v === "object") stack.push(v);
    }
  }
  return null;
}

function isVideoNode(n) {
  return (
    n?.media_type === 2 ||
    n?.product_type === "clips" ||
    /Video/i.test(String(n?.__typename || ""))
  );
}

function toVideo(node) {
  return {
    code: node.code || null,
    url: node.code ? `https://www.instagram.com/p/${node.code}/` : null,
    caption: node.caption?.text ? String(node.caption.text).trim() : "",
    alt: node.accessibility_caption || "",
    date: parseIgAltDate(node.accessibility_caption),
    type: node.__typename || "",
    mediaType: node.media_type ?? null,
    productType: node.product_type || null,
    likes: null,
    comments: null,
  };
}

/** 页面正文里的 AI 标注：Ins 会给 AI 生成的内容打「AI 内容 / AI content / Made with AI」 */
export function detectAiLabel(text) {
  return /AI\s*内容|AI\s*content|Made with AI|AI\s*生成|AI-generated|生成式\s*AI/i.test(String(text || ""));
}

/** 读帖子页 og:description，补互动数与文案（主页内嵌 JSON 里没有点赞/评论） */
async function readPostMeta(page, href) {
  const url = href.startsWith("http") ? href : `https://www.instagram.com${href}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => null);
    if (!resp) return null;
    // og:description 是首屏 HTML 里就有的；没等到说明页面被登录墙/风控替换了，重载一次
    await page
      .waitForSelector('meta[property="og:description"]', { timeout: 6000 })
      .catch(() => {});
    const meta = await page
      .evaluate(() => {
        const og = document.querySelector('meta[property="og:description"]');
        const t = document.querySelector("time[datetime]");
        return {
          desc: og?.content || "",
          datetime: t?.getAttribute("datetime") || null,
          body: (document.body.innerText || "").slice(0, 3000),
        };
      })
      .catch(() => ({ desc: "", datetime: null, body: "" }));
    const parsed = parseIgOgDescription(meta.desc);
    parsed.aiLabel = detectAiLabel(meta.body);
    if (parsed.caption) {
      if (!parsed.date && meta.datetime) parsed.date = meta.datetime.slice(0, 10);
      return parsed;
    }
    if (!parsed.date && meta.datetime) parsed.date = meta.datetime.slice(0, 10);
    if (attempt === 0) await page.waitForTimeout(1200); // 再试一次
  }
  return null;
}

/**
 * 采集一个 Ins 博主。
 * @returns {{username,profileUrl,displayName,bio,externalUrl,followers,following,posts,videos,notes,collectedAt}}
 */
export async function collectIgProfile(page, username, cfg, log) {
  const user = normalizeIgUsername(username);
  const profileUrl = igProfileUrl(user);
  const notes = [];

  let resp;
  try {
    resp = await page.goto(profileUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch (e) {
    throw new IgCollectError(navErrorKind(e), `打开主页失败：${String(e?.message || e).slice(0, 160)}`);
  }
  if (resp && resp.status() === 404) {
    throw new IgCollectError("permanent", "主页不存在（404），用户名可能有误");
  }
  await page.waitForTimeout(Number(cfg.igWaitMs || 6000));

  // 展开截断的 Bio（"more"）
  await page
    .evaluate(() => {
      const header = document.querySelector("header");
      if (!header) return;
      const btn = [...header.querySelectorAll('button, div[role="button"]')].find((b) =>
        /^(more|更多)$/i.test((b.textContent || "").trim()),
      );
      if (btn) btn.click();
    })
    .catch(() => {});
  await page.waitForTimeout(700);

  const pageData = await page
    .evaluate(() => {
      const header = document.querySelector("header");
      const scripts = [...document.querySelectorAll("script[type='application/json']")].map((s) => s.textContent);
      return {
        headerText: header ? header.innerText : "",
        bodyText: (document.body.innerText || "").slice(0, 4000),
        metaDesc: document.querySelector('meta[property="og:description"]')?.content || "",
        scripts,
      };
    })
    .catch(() => ({ headerText: "", bodyText: "", metaDesc: "", scripts: [] }));

  if (LOGIN_WALL_RE.test(page.url()) || PRIVATE_RE.test(pageData.bodyText)) {
    throw new IgCollectError("permanent", "该账号是私密账号或需要登录才能查看");
  }
  if (NOTFOUND_RE.test(pageData.bodyText) && !pageData.headerText) {
    throw new IgCollectError("permanent", "主页不存在或已被封禁");
  }
  if (!pageData.headerText) {
    throw new IgCollectError("ui", "主页没有渲染出内容（可能是网络或页面结构变化）");
  }

  const header = parseIgHeaderText(pageData.headerText);
  const metaCounts = parseIgCounts(pageData.metaDesc);
  const counts = {
    followers: metaCounts.followers || header.counts.followers || null,
    following: metaCounts.following || header.counts.following || null,
    posts: metaCounts.posts || header.counts.posts || null,
  };

  // 帖子：优先内嵌 JSON（一次拿全文案），没有再退回网格链接逐条打开
  const jsonNodes = findTimelineEdges(pageData.scripts).map((e) => e?.node || e);
  const jsonPosts = jsonNodes.map(toVideo).filter((v) => v.code);
  let videos = jsonPosts.filter((v) => isVideoNodeByType(v));
  log?.("ig.timeline", {
    scripts: pageData.scripts.length,
    posts: jsonPosts.length,
    videos: videos.length,
    fallback: jsonPosts.length === 0,
  });
  if (!videos.length && jsonPosts.length) {
    // 没有视频时保留图文帖，避免画像完全空
    videos = jsonPosts;
    notes.push("最近内容里没有视频，已按图文帖分析");
  }

  if (!videos.length) {
    const hrefs = await page
      .evaluate(() =>
        [...new Set([...document.querySelectorAll('a[href*="/reel/"], a[href*="/p/"]')]
          .map((a) => a.getAttribute("href"))
          .filter(Boolean))],
      )
      .catch(() => []);
    videos = hrefs.slice(0, Number(cfg.igMaxVideos || 12)).map((href) => ({
      code: (href.match(/\/(?:reel|p)\/([^/?#]+)/) || [])[1] || null,
      url: `https://www.instagram.com${href}`,
      caption: "",
      alt: "",
      date: null,
      type: "",
      mediaType: null,
      productType: null,
      likes: null,
      comments: null,
    }));
    if (!videos.length) notes.push("主页上没看到可读的帖子（可能被登录墙挡住）");
  }

  videos = videos.slice(0, Number(cfg.igMaxVideos || 12));

  // 逐条打开补互动数与文案（可关：XHS_IG_ENGAGEMENT=0）
  let aiLabelledPosts = 0;
  const aiLabelCodes = [];
  if (cfg.igFetchEngagement !== false) {
    for (const v of videos) {
      if (!v.url) continue;
      try {
        const meta = await readPostMeta(page, v.url);
        if (meta) {
          if (meta.likes) v.likes = meta.likes;
          if (meta.comments) v.comments = meta.comments;
          if (!v.date && meta.date) v.date = meta.date;
          if (!v.caption && meta.caption) v.caption = meta.caption;
          v.aiLabelled = !!meta.aiLabel;
          if (meta.aiLabel) {
            aiLabelledPosts++;
            if (v.code) aiLabelCodes.push(v.code);
          }
        }
      } catch (e) {
        log?.("ig.post_meta_failed", { code: v.code, msg: String(e?.message || e).slice(0, 120) });
      }
      await page.waitForTimeout(600);
    }
  }

  videos.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  return {
    username: user,
    profileUrl,
    displayName: header.displayName || user,
    bio: header.bio || "",
    externalUrl: header.externalUrl || "",
    followers: counts.followers,
    following: counts.following,
    posts: counts.posts,
    videos,
    // AI 判定信号：Ins 对 AI 生成内容打的标注（没抓互动时未知，用 null 区分"0 条"和"没查"）
    aiLabelledPosts: cfg.igFetchEngagement !== false ? aiLabelledPosts : null,
    aiLabelCodes,
    aiProfileLabelled: detectAiLabel(pageData.bodyText),
    notes,
    collectedAt: new Date().toISOString(),
  };
}

function isVideoNodeByType(v) {
  return (
    v.mediaType === 2 ||
    v.productType === "clips" ||
    /Video/i.test(String(v.type || ""))
  );
}
