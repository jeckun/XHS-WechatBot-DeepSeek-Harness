// 标题检索：「Q 关键词」按标题匹配度排序，只认标题、不认正文
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeForMatch,
  titleScore,
  rankByTitle,
  rerankByTitle,
  mergeCandidates,
  interleaveByKeyword,
  keywordsOf,
  keywordScore,
} from "../src/titlematch.mjs";

const T = {
  bidding: "这是做投流必装的五个Skill。",
  amazonAds: "亚马逊广告越来越贵，怎么保住利润？",
  product: "产品页搭好了，谁来替你说话？",
  overseas: "海外投放到底怎么学？一张图讲透全链路",
};

test("归一化：标点、全半角、空格、大小写都不影响比较", () => {
  assert.equal(normalizeForMatch("产品页搭好了，谁来替你说话？"), "产品页搭好了谁来替你说话");
  assert.equal(normalizeForMatch("ＡＢＣ　测试！"), "abc测试");
  assert.equal(normalizeForMatch("Ocean Watch"), "oceanwatch");
});

test("归一化：中文数字与阿拉伯数字等价（五个 ↔ 5个）", () => {
  assert.equal(normalizeForMatch("五个Skill"), normalizeForMatch("5个Skill"));
  assert.equal(normalizeForMatch("十个"), "十个"); // 「十」不转换，避免「十五」变成 105
});

test("匹配度：完全相等 > 前缀 > 包含 > 词块覆盖", () => {
  const exact = titleScore("产品页搭好了，谁来替你说话？", T.product);
  const prefix = titleScore("产品页搭好了", T.product);
  const contains = titleScore("谁来替你说话", T.product);
  // 「投流必装Skill」不是连续子串，只按二元组覆盖（6/8 → 约 225 分）落档
  const coverage = titleScore("投流必装Skill", T.bidding);
  assert.equal(exact, 1000);
  assert.ok(exact > prefix && prefix > contains, `${exact} > ${prefix} > ${contains}`);
  assert.ok(contains > coverage && coverage > 0, `${contains} > ${coverage} > 0`);
});

test("前缀命中：查询词占标题比例越高越靠前", () => {
  const short = titleScore("产品页", T.product);
  const long = titleScore("产品页搭好了", T.product);
  assert.ok(long > short, `${long} > ${short}`);
});

test("覆盖面不足 50% 不算标题命中，交给 Q+", () => {
  // 「广告投流」= 广告 / 告投 / 投流 三个词块，标题只有「投流」→ 1/3
  assert.equal(titleScore("广告投流", T.bidding), 0);
  // 「五个Skill」与「5个Skill」等价，整段包含
  assert.ok(titleScore("五个Skill", T.bidding) >= 600);
});

test("中文数字查询能命中阿拉伯数字标题（反之亦然）", () => {
  assert.ok(titleScore("五个skill", T.bidding) >= 600);
  assert.ok(titleScore("5个Skill", T.bidding) >= 600);
});

test("rankByTitle 只保留命中的，同分按日期新的在前", () => {
  const items = [
    { title: T.amazonAds, file: "ads.md", date: "2026-11-28" },
    { title: T.bidding, file: "bidding.md", date: "2026-12-11" },
    { title: T.overseas, file: "overseas.md", date: "2026-12-11" },
  ];
  // 「广告」只命中标题里真有「广告」的那篇
  assert.deepEqual(
    rankByTitle(items, "广告").map((x) => x.file),
    ["ads.md"],
  );
  // 「投流」只命中有「投流」的那篇
  assert.deepEqual(
    rankByTitle(items, "投流").map((x) => x.file),
    ["bidding.md"],
  );
  // 同分（同长度、同样前缀）时日期新的在前
  const same = [
    { title: "选品A", file: "a.md", date: "2026-11-27" },
    { title: "选品B", file: "b.md", date: "2026-12-11" },
  ];
  assert.deepEqual(
    rankByTitle(same, "选品").map((x) => x.file),
    ["b.md", "a.md"],
  );
});

test("rankByTitle 的 limit 生效", () => {
  const items = [
    { title: "投流A", file: "1.md" },
    { title: "投流B", file: "2.md" },
    { title: "投流C", file: "3.md" },
  ];
  assert.equal(rankByTitle(items, "投流", 2).length, 2);
});

test("非严格打分：覆盖不足时仍给弱相关分，供 Q+ 第二轮排序", () => {
  const strict = titleScore("广告投流", T.bidding);
  const loose = titleScore("广告投流", T.bidding, { strict: false });
  assert.equal(strict, 0);
  assert.ok(loose > 0 && loose < 150, `loose=${loose}`);
});

test("Q+ 第二轮：命中关键词的排在没命中的前面，同档保持语义顺序", () => {
  // 语义顺序：0 无标题命中 → 1 标题含「投流」 → 2 无命中 → 3 无命中
  const semantic = [
    { file: "a.md", title: T.overseas },
    { file: "b.md", title: T.bidding }, // 这是做投流必装的五个Skill。
    { file: "c.md", title: T.amazonAds },
    { file: "d.md", title: T.product },
  ];
  const out = rerankByTitle(semantic, "投流");
  assert.deepEqual(
    out.map((x) => x.file),
    ["b.md", "a.md", "c.md", "d.md"],
  );
  assert.equal(out[0].matched, 1);
  // a/c/d 都没命中，保持原语义顺序
  assert.deepEqual(
    out.slice(1).map((x) => x.matched),
    [0, 0, 0],
  );
});

test("内容命中打分：字面 1 分、仅语义 0.5 分，同词取高不叠加", () => {
  const kws = ["外贸", "选品"];
  // 字面命中：标题或正文出现即 1 分
  assert.equal(keywordScore(kws, "外贸工具导航站"), 1);
  assert.equal(keywordScore(kws, "外贸选品实战"), 2);
  // 出现多次也只算 1（按关键词，不按次数）
  assert.equal(keywordScore(kws, "外贸，外贸，外贸"), 1);
  // 只有语义命中：0.5
  const semantic = (i) => i === 0; // 只对「外贸」有语义命中
  assert.equal(keywordScore(kws, "海关出口报关全流程", semantic), 0.5);
  // 字面 + 语义都命中同一个词：仍按 1 分算（字面优先）
  assert.equal(keywordScore(kws, "外贸出口报关", semantic), 1);
  // 一词字面 + 另一词语义：1（选品）+ 0.5（外贸）= 1.5
  assert.equal(keywordScore(kws, "跨境选品实战", semantic), 1.5);
  // 两词都字面：2（即使其中一词也有语义命中）
  assert.equal(keywordScore(kws, "外贸出口报关，讲讲选品", semantic), 2);
  // 完全无关且无语义命中
  assert.equal(keywordScore(kws, "咖啡机测评", null), 0);
});

test("Q+ 第二轮：命中两个词的排在只命中一个的前面，保留第一轮顺序", () => {
  const out = rerankByTitle(
    [
      { file: "x.md", title: "亚马逊选品指南" }, // 只有「选品」
      { file: "y.md", title: "外贸选品实战" }, // 两个词都命中
      { file: "z.md", title: "无关标题" },
    ],
    "外贸 选品",
  );
  assert.deepEqual(
    out.map((x) => x.file),
    ["y.md", "x.md", "z.md"],
  );
  assert.deepEqual(
    out.map((x) => x.matched),
    [2, 1, 0],
  );
});

test("Q+ 第二轮：语义顺序为空时原样返回空", () => {
  assert.deepEqual(rerankByTitle([], "投流"), []);
});

test("Q+ 第一轮合并：语义候选与标题命中取并集、按 file 去重", () => {
  const semantic = [
    { file: "a.md", title: "语义A" },
    { file: "b.md", title: "语义B" },
  ];
  const titled = [
    { file: "b.md", title: "语义B" },
    { file: "t.md", title: "产品页搭好了，谁来替你说话？" },
  ];
  assert.deepEqual(
    mergeCandidates(semantic, titled).map((x) => x.file),
    ["a.md", "b.md", "t.md"],
  );
  // 没有语义结果时也能只用标题命中撑起候选
  assert.deepEqual(
    mergeCandidates([], titled).map((x) => x.file),
    ["b.md", "t.md"],
  );
});

test("Q+ 端到端：语义漏掉的标题命中会补进来，并排到最前", () => {
  // 语义只召回了「CLP页面…」，标题精确命中的「产品页搭好了…」完全没被召回
  const semantic = [{ file: "clp.md", title: "CLP页面一开，你的卖点经得起同屏对比吗" }];
  const titled = [
    { file: "clp.md", title: "CLP页面一开，你的卖点经得起同屏对比吗" },
    { file: "pp.md", title: "产品页搭好了，谁来替你说话？" },
  ];
  const out = rerankByTitle(mergeCandidates(semantic, titled), "产品页");
  assert.deepEqual(
    out.map((x) => x.file),
    ["pp.md", "clp.md"],
  );
});

test("多关键词：空格和标点都拆词（Q 与 Q+ 同一套）", () => {
  assert.deepEqual(keywordsOf("外贸 选品"), ["外贸", "选品"]);
  assert.deepEqual(keywordsOf("外贸、选品"), ["外贸", "选品"]);
  assert.deepEqual(keywordsOf("外贸，选品！"), ["外贸", "选品"]);
  assert.deepEqual(keywordsOf("广告投流（千川）"), ["广告投流", "千川"]);
  assert.deepEqual(keywordsOf("外贸选品"), ["外贸选品"]);
  assert.deepEqual(keywordsOf("  "), []);
});

test("多关键词标题检索：标题同时含两词的排最前，按命中词数分档", () => {
  const items = [
    { title: "亚马逊如何选品", file: "a.md", date: "2026-12-10" },
    { title: "外贸工具导航站，你想要的这里都有", file: "b.md", date: "2026-12-09" },
    { title: "外贸选品实战：从 0 到 1", file: "c.md", date: "2026-11-01" },
  ];
  const out = rankByTitle(items, "外贸 选品");
  assert.deepEqual(
    out.map((x) => x.file),
    ["c.md", "b.md", "a.md"],
  );
  assert.ok(out[0].score > out[1].score);
});

test("多关键词重排：按命中词数分档，同档保持原语义顺序", () => {
  const hits = [
    { file: "a.md", title: "亚马逊如何选品" },
    { file: "b.md", title: "外贸工具导航站" },
    { file: "c.md", title: "外贸选品实战" },
    { file: "d.md", title: "完全无关" },
  ];
  const out = rerankByTitle(hits, "外贸 选品");
  assert.deepEqual(
    out.map((x) => x.file),
    ["c.md", "a.md", "b.md", "d.md"],
  );
  assert.deepEqual(
    out.map((x) => x.matched),
    [2, 1, 1, 0],
  );
});

test("多关键词轮流：A1、B1、A2、B2，保证每个词都露头", () => {
  const listA = [{ file: "a1.md" }, { file: "a2.md" }, { file: "a3.md" }];
  const listB = [{ file: "b1.md" }, { file: "b2.md" }];
  const out = interleaveByKeyword([listA, listB], ["外贸", "选品"]);
  assert.deepEqual(
    out.map((x) => x.file),
    ["a1.md", "b1.md", "a2.md", "b2.md", "a3.md"],
  );
});

test("多关键词轮流：两路都有的稿子只出现一次，且标题全命中的置顶", () => {
  const listA = [{ file: "a1.md", title: "外贸A" }, { file: "x.md", title: "外贸选品实战" }];
  const listB = [{ file: "b1.md", title: "选品B" }, { file: "x.md", title: "外贸选品实战" }];
  const out = interleaveByKeyword([listA, listB], ["外贸", "选品"]);
  assert.equal(out.filter((h) => h.file === "x.md").length, 1);
  assert.equal(out[0].file, "x.md");
  assert.deepEqual(
    out.slice(1).map((h) => h.file),
    ["a1.md", "b1.md"],
  );
});

test("多关键词轮流：某一词的结果先耗尽时，另一个词接着占位", () => {
  const listA = [{ file: "a1.md" }];
  const listB = [{ file: "b1.md" }, { file: "b2.md" }, { file: "b3.md" }];
  const out = interleaveByKeyword([listA, listB], ["外贸", "选品"]);
  assert.deepEqual(
    out.map((x) => x.file),
    ["a1.md", "b1.md", "b2.md", "b3.md"],
  );
  assert.deepEqual(interleaveByKeyword([], ["外贸"]), []);
});
