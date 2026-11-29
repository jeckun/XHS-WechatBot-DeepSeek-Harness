// 点点回答清理：模板行、导出标题、末尾推荐问题
import test from "node:test";
import assert from "node:assert/strict";
import { stripPreamble } from "../src/clean-out.mjs";
import { cleanAnswer } from "../src/worker.mjs";

test("cleanAnswer 去掉末尾不带问号的推荐问题", () => {
  const raw =
    "你刷到的那个变帅博主，可能根本不是真人。\n\n" +
    "一个20岁左右的小伙，同时养了40个AI帅哥账号。\n\n" +
    "帮我精简到60秒以内\n帮我润色成更有网感的版本";
  assert.equal(
    cleanAnswer(raw),
    "你刷到的那个变帅博主，可能根本不是真人。\n\n一个20岁左右的小伙，同时养了40个AI帅哥账号。",
  );
});

test("cleanAnswer 不误删正常结尾，继续删 UI 标签", () => {
  const raw = "正文最后一句。\n\n帮我改写成小红书图文笔记文案\n回答 1 个问题";
  assert.equal(cleanAnswer(raw), "正文最后一句。");
});

test("stripPreamble 去掉独占一行的口播文稿标题", () => {
  assert.equal(stripPreamble("口播文稿\n\n正文第一段\n正文第二段"), "正文第一段\n正文第二段");
  assert.equal(stripPreamble("口播文稿：\n\n正文第一段"), "正文第一段");
});

test("stripPreamble 从「以下是…口播文案」分隔行之后开始", () => {
  const raw =
    "已根据视频 ASR 原始转写完成修正，主要改动如下：\n\n" +
    "数字：中文数字全部转为阿拉伯数字（40、20）\n\n" +
    "以下是修正后的完整口播文案：\n\n口播文案\n复制\n\n你刷到的那个变帅博主，可能根本不是真人。";
  assert.equal(stripPreamble(raw), "你刷到的那个变帅博主，可能根本不是真人。");
});

test("整条管线：新提示词的真实回答只剩口播正文", () => {
  const raw =
    "口播文稿\n复制\n\n" +
    "你刷到的那个变帅博主，可能根本不是真人。\n\n\n\n\n" +
    "一个20岁左右的小伙，同时养了40个这样的AI帅哥账号，靠它们推自己的App，已经进账29万美元。\n\n\n\n\n" +
    "帮我精简到60秒以内\n帮我润色成更有网感的版本";
  const out = stripPreamble(cleanAnswer(raw));
  assert.equal(out.split("\n")[0], "你刷到的那个变帅博主，可能根本不是真人。");
  assert.ok(out.includes("已经进账29万美元。"));
  assert.ok(!out.includes("口播文稿"));
  assert.ok(!out.includes("帮我精简"));
  assert.ok(!out.includes("帮我润色"));
});
