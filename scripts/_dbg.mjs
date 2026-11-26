// 临时调试：/debug/eval 客户端（代码从文件读，避免引号地狱）
import { readFileSync } from "node:fs";
const code = readFileSync(process.argv[2], "utf8");
const r = await fetch(`http://127.0.0.1:8080/debug/eval?code=${encodeURIComponent(code)}`);
console.log(await r.text());
