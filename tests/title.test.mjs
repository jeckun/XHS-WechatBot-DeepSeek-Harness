import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  displayTitle,
  fallbackTitle,
  fileStem,
  isWellFormed,
  matchKey,
  normalizeTitle,
  titleFromAnswer,
  titleFromCard,
  uniqueStem,
  validateStem,
  wellFormed,
} from "../src/title.mjs";
import { stripPreamble } from "../src/clean-out.mjs";

const ONLY = /^[\p{L}\p{N}]+$/u;

test("normalizeTitle 去包装、去话题标签、折叠空白", () => {
  assert.equal(normalizeTitle("  # 标题 #开源 #Github  "), "标题");
  assert.equal(normalizeTitle("标题 - 小红书"), "标题");
  assert.equal(normalizeTitle("A\nB\tC"), "A B C");
  assert.equal(normalizeTitle(normalizeTitle("  # 标题 #tag  ")), "标题");
  assert.equal(normalizeTitle("\ud83d"), "�");
});

test("wellFormed / isWellFormed 处理孤立代理项", () => {
  assert.equal(wellFormed("\ud83d"), "�");
  assert.equal(isWellFormed("\ud83d"), false);
  assert.equal(isWellFormed("🔥"), true);
});

test("displayTitle 最多 40 码点，保留 emoji，不切出半个字符", () => {
  const raw = "🔥".repeat(20) + "中".repeat(40);
  const d = displayTitle(raw);
  assert.equal(Array.from(d).length, 40);
  assert.ok(d.endsWith("…"));
  assert.equal(isWellFormed(d), true);
  assert.equal(displayTitle("🔥 选品"), "🔥 选品");
  assert.equal(displayTitle("\ud83d"), "");
});

test("fileStem 只保留文字/数字/字母", () => {
  assert.deepEqual(fileStem('A/B:C*D?E"F<G>H|I'), { ok: true, reason: null, stem: "ABCDEFGHI" });
  assert.deepEqual(fileStem("Codex+MCP：AI自动完成跨境选品"), {
    ok: true,
    reason: null,
    stem: "CodexMCPAI自动完成跨境选品",
  });
  assert.deepEqual(fileStem("🔥 选品 🔥"), { ok: true, reason: null, stem: "选品" });
  assert.equal(fileStem("CON").stem, "笔记CON");
  assert.equal(ONLY.test(fileStem("🔥 选品 🔥").stem), true);
});

test("fileStem 超长不截断，返回可重取/重生成的原因", () => {
  assert.equal(fileStem("a".repeat(100)).ok, true);
  assert.equal(Array.from(fileStem("a".repeat(100)).stem).length, 100);
  assert.deepEqual(fileStem("a".repeat(101)), {
    ok: false,
    reason: "too_long",
    stem: "a".repeat(101),
  });
  assert.equal(fileStem("中".repeat(100)).reason, "too_many_bytes");
  assert.equal(fileStem("🔥".repeat(10)).ok, false);
});

test("titleFromAnswer 跳过开场白，生成 30 字内简单标题", () => {
  const t = titleFromAnswer(
    "大家好，今天教亚马逊卖家如何用 Codex 搭建关键词库。后面还有很多内容。",
    "6b0267df000000002b010b05",
  );
  assert.equal(t, "今天教亚马逊卖家如何用Codex搭建关键词库");
  assert.ok(Array.from(t).length <= 30);
  assert.equal(ONLY.test(t), true);
  assert.match(titleFromAnswer("", "6b0267df000000002b010b05"), /^未命名笔记6b0267df$/);
});

test("titleFromAnswer 跳过点点模板句", () => {
  const t = titleFromAnswer(
    "视频里的完整口播文案如下：\n\n完整口播文案\n\n各位老板一定要注意了啊，全球最顶尖的AI公司之一Anthropic，罕见地把内部数据摊开了。",
    "6b0267df000000002b010b05",
  );
  assert.equal(t, "全球最顶尖的AI公司之一Anthropic");
});

test("titleFromCard 从点点卡片文本取笔记标题", () => {
  assert.equal(
    titleFromCard("碾压GPT-6.2Astra和Fable5.2，霸榜神秘模型Gestalt被认领 | 赛博奇 | 223"),
    "碾压GPT-6.2Astra和Fable5.2，霸榜神秘模型Gestalt被认领",
  );
  assert.equal(titleFromCard("🔥 选品 🔥\n作者 | 12"), "🔥 选品 🔥");
  assert.equal(titleFromCard(" | 作者 | 12"), "");
  assert.equal(titleFromCard("笔记 | 作者 | 1"), "");
});

test("stripPreamble 去掉点点模板行", () => {
  assert.equal(
    stripPreamble("视频里的完整口播文案如下：\n\n完整口播文案\n\n正文第一段\n正文第二段"),
    "正文第一段\n正文第二段",
  );
});

test("fallbackTitle 只含文字/数字", () => {
  const f = fallbackTitle("6b0267df000000002b010b05");
  assert.equal(f, "未命名笔记6b0267df");
  assert.equal(ONLY.test(f), true);
});

test("matchKey 取前 12 个文字/数字", () => {
  assert.equal(
    matchKey("选品还在一个类目一个类目翻？老司机早就换玩法了🔥 一套通用词选品法"),
    "选品还在一个类目一个类目",
  );
  assert.equal(matchKey("🔥🔥"), "");
});

test("validateStem 只接受文字/数字、长度和路径合格", () => {
  assert.equal(validateStem("abc", "./out").ok, true);
  assert.equal(validateStem("A_B", "./out").ok, false);
  assert.equal(validateStem("CON", "./out").reason, "reserved");
  assert.equal(validateStem("a".repeat(101), "./out").reason, "too_long");
});

test("uniqueStem 同 noteId 复用，不同 noteId 加后缀", () => {
  const dir = mkdtempSync(join(tmpdir(), "xhs-title-"));
  writeFileSync(join(dir, "abc.md"), "x");
  assert.equal(uniqueStem(dir, "abc", "n1", [{ file: "abc.md", noteId: "n1" }]), "abc");
  const other = uniqueStem(dir, "abc", "6b0267df000000002b010b05", [{ file: "abc.md", noteId: "n1" }]);
  assert.notEqual(other, "abc");
  assert.ok(other.startsWith("abc6b0267d"));
  assert.equal(ONLY.test(other), true);
});
