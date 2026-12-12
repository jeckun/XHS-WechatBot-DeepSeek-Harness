// Ins 解析与渲染的纯函数测试
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseIgProfileUrl, igProfileUrl, igTaskKey, igUsernameFromTask } from "../src/ig/url.mjs";
import {
  parseIgCounts,
  parseIgHeaderText,
  parseIgOgDescription,
  normalizeIgDate,
  parseIgAltDate,
  countToNumber,
} from "../src/ig/parse.mjs";
import { renderIgMarkdown, igListLine } from "../src/ig/render.mjs";
import { analyzeFallback, detectAiSignals } from "../src/ig/analyze.mjs";

test("parseIgProfileUrl: 只收主页", () => {
  assert.equal(parseIgProfileUrl("https://www.instagram.com/little_milobaby/"), "little_milobaby");
  assert.equal(parseIgProfileUrl("https://instagram.com/little_milobaby?igsh=abc"), "little_milobaby");
  assert.equal(parseIgProfileUrl("https://www.instagram.com/little_milobaby/reels/"), "little_milobaby");
  assert.equal(parseIgProfileUrl("https://www.instagram.com/little_milobaby/reel/Dgzt0ZBSQvD/"), null);
  assert.equal(parseIgProfileUrl("https://www.instagram.com/p/Dgzt0ZBSQvD/"), null);
  assert.equal(parseIgProfileUrl("https://www.instagram.com/explore/tags/cat/"), null);
  assert.equal(parseIgProfileUrl("https://xhslink.cn/o/abc"), null);
  assert.equal(parseIgProfileUrl("not a url"), null);
});

test("igProfileUrl / igTaskKey / igUsernameFromTask", () => {
  assert.equal(igProfileUrl("@Little_Milo"), "https://www.instagram.com/Little_Milo/");
  assert.equal(igTaskKey("Little_Milo"), "ig:little_milo");
  assert.equal(igUsernameFromTask({ note_id: "ig:little_milobaby" }), "little_milobaby");
  assert.equal(
    igUsernameFromTask({ url: "https://www.instagram.com/little_milobaby/" }),
    "little_milobaby",
  );
});

test("parseIgCounts: 英文/中文计数", () => {
  assert.deepEqual(parseIgCounts("186K Followers, 2 Following, 32 Posts - See Instagram photos and videos"), {
    followers: "186K",
    following: "2",
    posts: "32",
  });
  assert.deepEqual(parseIgCounts("204K 粉丝 · 2 关注 · 32 帖子"), {
    followers: "204K",
    following: "2",
    posts: "32",
  });
  assert.deepEqual(parseIgCounts("186K 位粉丝、已关注 2 人、 32 篇帖子 - 查看 little_milo (@little_milobaby)"), {
    followers: "186K",
    following: "2",
    posts: "32",
  });
});

test("countToNumber: K/M/万", () => {
  assert.equal(countToNumber("204K"), 204000);
  assert.equal(countToNumber("1,511"), 1511);
  assert.equal(countToNumber("20.4万"), 204000);
  assert.equal(countToNumber("abc"), null);
});

test("parseIgHeaderText: 昵称、Bio、外链", () => {
  const text = [
    "little_milobaby",
    "204K followers",
    "2 following",
    "little_milo",
    "Hi, I'm Milo! 👶🏻💙",
    "Just a little boy growing up with Mommy & Daddy.",
    "📩For collabs & Paid Promotion",
    "Shubhamgahlout@gmail.com",
    "www.youtube.com/@Little_babymillo",
  ].join("\n");
  const r = parseIgHeaderText(text);
  assert.equal(r.displayName, "little_milo");
  assert.match(r.bio, /Hi, I'm Milo/);
  assert.match(r.bio, /Shubhamgahlout@gmail\.com/);
  assert.equal(r.externalUrl, "https://www.youtube.com/@Little_babymillo");
  assert.equal(r.counts.followers, "204K");
});

test("parseIgHeaderText: 多条 Bio 链接只留第一条", () => {
  const text = [
    "syifa_in_switzerland",
    "3M followers",
    "821 following",
    "SYIFA",
    "Swiss nature beauty",
    "https://syifainswitzerland.com/product-category/swiss-guide和另外5条",
  ].join("\n");
  const r = parseIgHeaderText(text);
  assert.equal(r.externalUrl, "https://syifainswitzerland.com/product-category/swiss-guide");
});

test("parseIgOgDescription: 互动数、日期、文案", () => {
  const desc =
    '129K likes, 1,511 comments - little_milobaby on December 11, 2026: "Daddy look at mommy 😂mommy carry big basket 😂😅". ';
  const r = parseIgOgDescription(desc);
  assert.equal(r.likes, "129K");
  assert.equal(r.comments, "1,511");
  assert.equal(r.date, "2026-12-11");
  assert.match(r.caption, /Daddy look at mommy/);
});

test("parseIgOgDescription: 中文页面格式", () => {
  const desc =
    '132K likes, 1,541 comments -  little_milobaby，December 11, 2026 : "Daddy look at mommy 😂mommy carry big basket 😂😅". ';
  const r = parseIgOgDescription(desc);
  assert.equal(r.likes, "132K");
  assert.equal(r.comments, "1,541");
  assert.equal(r.date, "2026-12-11");
  assert.match(r.caption, /Daddy look at mommy/);
});

test("normalizeIgDate / parseIgAltDate", () => {
  assert.equal(normalizeIgDate("December 11, 2026"), "2026-12-11");
  assert.equal(parseIgAltDate("Video by little_milo on December 09, 2026. May be a selfie."), "2026-12-09");
});

test("renderIgMarkdown: Bio 与画像都在", () => {
  const raw = {
    username: "little_milobaby",
    displayName: "little_milo",
    profileUrl: "https://www.instagram.com/little_milobaby/",
    bio: "Hi, I'm Milo!",
    followers: "204K",
    following: "2",
    posts: "32",
    externalUrl: "",
    collectedAt: "2026-12-12T04:00:00.000Z",
    videos: [{ date: "2026-12-11", caption: "Daddy look at mommy", likes: "129K", comments: "1,511" }],
  };
  const md = renderIgMarkdown(raw, {
    tags: ["萌娃"],
    style: "萌娃日常",
    styleDetail: "第一视角记录",
    audience: "宝妈",
    audienceDetail: "评论多为家长",
    collab: ["母婴品牌"],
    notes: "",
  });
  assert.match(md, /# little_milo（@little_milobaby）/);
  assert.match(md, /## Bio/);
  assert.match(md, /\*\*内容风格\*\*：萌娃日常/);
  assert.match(md, /母婴品牌/);
  assert.match(md, /\| 2026-12-11 \|/);
});

test("igListLine: 一行摘要", () => {
  const line = igListLine({ username: "abc", name: "ABC", followers: "1K", tags: ["萌娃", "亲子"] }, 2);
  assert.equal(line, "2. ABC（@abc）· 1K 粉 · 萌娃/亲子");
});

test("analyzeFallback: 没有模型时也能出标签与保守画像", () => {
  const raw = {
    username: "x",
    bio: "",
    followers: "1K",
    videos: [{ caption: "带娃日常 #萌娃 #亲子", likes: "100", comments: "3" }],
  };
  const a = analyzeFallback(raw, "no_api_key");
  assert.equal(a.by, "fallback");
  assert.deepEqual(a.tags, ["萌娃", "亲子"]);
  assert.match(a.notes, /no_api_key/);
  // 没有 AI 证据时不硬判真人
  assert.equal(a.accountType, "");
});

test("AI/真人：只有明确信号才判 AI，其余留空", () => {
  assert.deepEqual(detectAiSignals({ bio: "virtual influencer 🤖", aiLabelledPosts: 0 }).hints.length > 0, true);
  assert.deepEqual(detectAiSignals({ bio: "Just a boy", aiLabelledPosts: 0 }).hints, []);
  assert.equal(
    detectAiSignals({ bio: "", aiLabelledPosts: 12 }).hints[0],
    "最近内容 12 条带 AI 标注",
  );
  assert.equal(analyzeFallback({ bio: "", videos: [], aiLabelledPosts: 5 }).accountType, "AI");
  assert.equal(analyzeFallback({ bio: "", videos: [], aiLabelledPosts: 0 }).accountType, "");
});

test("renderIgMarkdown: Bio 带 真人/AI 标签", () => {
  const raw = {
    username: "x",
    displayName: "X",
    profileUrl: "https://www.instagram.com/x/",
    bio: "hello",
    collectedAt: "2026-12-12T00:00:00.000Z",
    videos: [],
  };
  const ai = renderIgMarkdown(raw, { accountType: "AI", accountTypeReason: "内容带 AI 标注" });
  assert.match(ai, /## Bio — AI/);
  assert.match(ai, /> 判定：内容带 AI 标注/);
  const real = renderIgMarkdown(raw, { accountType: "真人", accountTypeReason: "实拍" });
  assert.match(real, /## Bio — 真人/);
  const unknown = renderIgMarkdown(raw, { accountType: "", accountTypeReason: "证据不足" });
  assert.match(unknown, /## Bio\n/);
});

test("igListLine: 类型只在该判定出现时才显示", () => {
  assert.equal(
    igListLine({ username: "a", name: "A", followers: "1K", accountType: "AI", tags: ["萌娃"] }, 1),
    "1. A（@a）· 1K 粉 · AI · 萌娃",
  );
  assert.equal(
    igListLine({ username: "a", name: "A", followers: "1K", accountType: "", tags: ["萌娃"] }, 1),
    "1. A（@a）· 1K 粉 · 萌娃",
  );
});
