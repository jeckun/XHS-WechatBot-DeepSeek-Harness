// M2 自测：tail 的增量/半行/截断语义
import { writeFileSync, appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert";
import { createTail } from "../src/tail.mjs";

const TMP = join(process.cwd(), "data", "test-tail");
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
const file = join(TMP, "raw.jsonl");
const stateFile = join(TMP, "state.json");

const rec = (seq, text) =>
  JSON.stringify({ seq, from_user_id: "u@im.wechat", item_list: [{ type: 1, text_item: { text } }] }) + "\n";

let pass = 0;
const ok = (cond, name) => {
  assert.ok(cond, name);
  console.log("  ✓", name);
  pass++;
};

// 1) 首次启动 fromStart=true，读到已有内容
writeFileSync(file, rec(1, "hello https://xhslink.cn/o/AAA"));
let t = createTail({ file, stateFile, fromStart: true });
let got = t.readNew();
ok(got.length === 1 && got[0].seq === 1, "fromStart 读到已有 1 行");

// 2) 没有新内容时返回空
ok(t.readNew().length === 0, "无新增返回空数组");

// 3) 追加完整行 → 只返回新增
appendFileSync(file, rec(2, "https://xhslink.cn/o/BBB"));
got = t.readNew();
ok(got.length === 1 && got[0].seq === 2, "增量只返回新增 1 行");

// 4) 半行（无换行）→ 不消费
appendFileSync(file, '{"seq":3,"item_list":[{"type":1,"text_item":{"text":"半行');
ok(t.readNew().length === 0, "半行不被消费");

// 5) 补全换行与剩余字符 → 该行被消费
appendFileSync(file, '"}}]}\n');
got = t.readNew();
ok(got.length === 1 && got[0].seq === 3, "半行补全后被正确消费");

// 6) 进程重启（新 tail 实例）→ 从状态文件续读
appendFileSync(file, rec(4, "https://xhslink.cn/o/DDD"));
t = createTail({ file, stateFile, fromStart: true });
got = t.readNew();
ok(got.length === 1 && got[0].seq === 4, "重启后从上次偏移续读");

// 7) 文件被截断重建 → 归零并重读
writeFileSync(file, rec(9, "https://xhslink.cn/o/EEE"));
got = t.readNew();
ok(got.length === 1 && got[0].seq === 9, "文件截断后自动归零重读");

// 8) 坏 JSON 行 → 跳过不抛错
appendFileSync(file, "not-json\n");
appendFileSync(file, rec(10, "https://xhslink.cn/o/FFF"));
got = t.readNew();
ok(got.length === 1 && got[0].seq === 10, "坏行被跳过，后续行正常");

console.log(`\nM2 tail: ${pass}/8 通过`);
