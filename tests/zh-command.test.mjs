// 繁体指令兼容：同一套指令用繁体发送也能识别
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { openQueue } from "../src/queue.mjs";
import { handleCommand } from "../src/commands.mjs";
import { toSimplified, hasTraditional } from "../src/zh.mjs";

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "zhcmd-"));
  const cfg = loadConfig({
    dataDir: dir,
    outDir: join(dir, "out"),
    igOutDir: join(dir, "ig-out"),
  });
  const q = openQueue(join(dir, "queue.db"));
  return { cfg, q };
}

test("toSimplified: 指令常见繁体字", () => {
  assert.equal(toSimplified("清單"), "清单");
  assert.equal(toSimplified("狀態"), "状态");
  assert.equal(toSimplified("佇列"), "队列");
  assert.equal(toSimplified("暫停"), "暂停");
  assert.equal(toSimplified("繼續"), "继续");
  assert.equal(toSimplified("恢復"), "恢复");
  assert.equal(toSimplified("幫助"), "帮助");
  assert.equal(toSimplified("下一頁"), "下一页");
  assert.equal(toSimplified("全部分類"), "全部分类");
  assert.equal(toSimplified("Ins 清單"), "Ins 清单");
  assert.equal(toSimplified("简体原样"), "简体原样");
  assert.equal(toSimplified("Q 關鍵詞"), "Q 关键词");
});

test("hasTraditional: 只认指令字", () => {
  assert.equal(hasTraditional("清單"), true);
  assert.equal(hasTraditional("清单"), false);
  assert.equal(hasTraditional("Cafe 你好"), false);
});

test("繁体指令：清单 / 状态 / 队列 / 帮助", () => {
  const { cfg, q } = fresh();
  try {
    assert.match(handleCommand("清單", cfg, q, {}), /还没有收录任何文稿/);
    assert.match(handleCommand("狀態", cfg, q, {}), /队列状态/);
    const queue = handleCommand("佇列", cfg, q, {});
    const queueText = Array.isArray(queue) ? queue.join("\n") : queue;
    assert.match(queueText, /📥 队列/);
    assert.match(handleCommand("幫助", cfg, q, {}), /🤖 用法/);
    assert.match(handleCommand("全部分類", cfg, q, {}), /还没有分类/);
    assert.match(handleCommand("介紹", cfg, q, {}), /小红书口播文稿收集/);
  } finally {
    q.close();
  }
});

test("繁体指令：Ins 清單 / 暫停 / 繼續 / 下一頁 / 3 條", () => {
  const { cfg, q } = fresh();
  try {
    assert.match(handleCommand("Ins 清單", cfg, q, {}), /还没有收录 Ins 博主/);
    assert.match(handleCommand("下一頁", cfg, q, {}), /翻页要先有列表/);
    assert.match(handleCommand("3 條", cfg, q, {}), /没有第 3 条/);
    assert.match(handleCommand("暫停", cfg, q, {}), /已暂停采集/);
    assert.match(handleCommand("繼續", cfg, q, {}), /已继续采集/);
    assert.match(handleCommand("Q 投流", cfg, q, {}), /标题里没有/);
  } finally {
    q.close();
  }
});
