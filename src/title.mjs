// 标题清洗与落盘前校验。
// 规则见 docs/title-rules.md：文件名只保留 \p{L}\p{N}，超过 100 字符不截断，
// 由调用方重新获取标题；空标题由正文生成。这里只做纯函数，便于测试。
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const ONLY_LETTER_OR_NUMBER = /^[\p{L}\p{N}]+$/u;
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const BLACKLIST = new Set([
  "untitled", "未命名", "未知", "unknown", "null", "undefined", "-", "…", "...",
  "小红书", "手机号登录", "登录", "首页", "发现", "视频", "笔记",
]);
const MAX_STEM_CHARS = 100;
const MAX_STEM_BYTES = 240;
const MAX_DISPLAY_CHARS = 40;
const MAX_PATH_CHARS = 240;
const MAX_CONTENT_TITLE_CHARS = 30;

/** 把孤立代理项换成 U+FFFD；Node 22+ 直接 toWellFormed()。 */
export function wellFormed(value) {
  const s = String(value ?? "");
  if (typeof s.toWellFormed === "function") return s.toWellFormed();
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        out += s[i] + s[i + 1];
        i++;
      } else {
        out += "\uFFFD";
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += s[i];
    }
  }
  return out;
}

export function isWellFormed(value) {
  const s = String(value ?? "");
  if (typeof s.isWellFormed === "function") return s.isWellFormed();
  return wellFormed(s) === s;
}

/** 归一化：只做清洗，不截断，保留 emoji 供 displayTitle 使用。 */
export function normalizeTitle(raw) {
  let s = wellFormed(raw).normalize("NFC");
  s = s.replace(/[\u0000-\u001F\u007F-\u009F]/g, " "); // 控制字符、换行、Tab
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, ""); // 零宽/双向
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^#{1,6}\s*/, ""); // 开头 Markdown 标题符
  s = s.replace(/\s*[-–—|｜]\s*小红书\s*$/, ""); // 页面标题后缀
  const noTags = s.replace(/(\s*#[^\s#]+)+\s*$/u, "").trim(); // 结尾话题标签
  s = noTags || s.replace(/#/g, "").trim();
  return s.replace(/\s+/g, " ").trim();
}

export function isUsableTitle(value) {
  const t = normalizeTitle(value);
  if (!t) return false;
  if (BLACKLIST.has(t.toLowerCase())) return false;
  return LETTER_OR_NUMBER.test(t);
}

function countLettersNumbers(value) {
  return Array.from(String(value ?? "")).filter((ch) => LETTER_OR_NUMBER.test(ch)).length;
}

/** 只保留文字/数字/字母；空格、标点、符号、emoji 全去掉。 */
export function onlyLettersNumbers(value) {
  return Array.from(wellFormed(value).normalize("NFC"))
    .filter((ch) => LETTER_OR_NUMBER.test(ch))
    .join("");
}

/** 显示标题：最多 40 码点，可保留 emoji。 */
export function displayTitle(value) {
  const t = normalizeTitle(value);
  if (!isUsableTitle(t)) return "";
  const cp = Array.from(t);
  return cp.length <= MAX_DISPLAY_CHARS ? t : cp.slice(0, MAX_DISPLAY_CHARS - 1).join("") + "…";
}

/**
 * 文件 stem：只含 \p{L}\p{N}。
 * 超长/字节超限返回 ok:false，由调用方重新获取或按正文生成，绝不静默截断。
 */
export function fileStem(value) {
  const t = normalizeTitle(value);
  if (!isUsableTitle(t)) return { ok: false, reason: "not_usable", stem: "" };
  let stem = onlyLettersNumbers(t);
  if (!stem) return { ok: false, reason: "empty", stem: "" };
  if (RESERVED.test(stem)) stem = `笔记${stem}`;
  if (Array.from(stem).length > MAX_STEM_CHARS) return { ok: false, reason: "too_long", stem };
  if (Buffer.byteLength(stem, "utf8") > MAX_STEM_BYTES) return { ok: false, reason: "too_many_bytes", stem };
  return { ok: true, reason: null, stem };
}

/** 正文标题：第一个可用的短句/短 clause，只保留文字/数字，最多 30 字。 */
export function titleFromAnswer(answer, noteId = "") {
  const text = wellFormed(answer).normalize("NFC");
  const clauses = text
    .split(/[。！？!?\n，,：:；;]+/u)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const intro = /^(大家好|哈喽|hello|hi|我是[^，。！？\s]{0,20}|欢迎|这期视频|本期视频|我们来看|各位老板|视频里的完整口播文案如下|完整口播文案|口播文案如下|以下是)/i;
  const picked =
    clauses.find((s) => !intro.test(s) && countLettersNumbers(s) >= 6) ||
    clauses.find((s) => countLettersNumbers(s) >= 6) ||
    "";
  let title = onlyLettersNumbers(picked);
  if (!title) {
    const noIntro = text.replace(
      /^(大家好|哈喽|hello|hi|我是[^，。！？\s]{0,20}|欢迎|这期视频|本期视频|我们来看|各位老板|视频里的完整口播文案如下|完整口播文案|口播文案如下|以下是)[，。！？\s]*/i,
      "",
    );
    title = onlyLettersNumbers(noIntro);
  }
  const cp = Array.from(title);
  if (cp.length > MAX_CONTENT_TITLE_CHARS) title = cp.slice(0, MAX_CONTENT_TITLE_CHARS).join("");
  return title || fallbackTitle(noteId);
}

export function fallbackTitle(noteId = "") {
  const id = onlyLettersNumbers(noteId).slice(0, 8);
  if (id) return `未命名笔记${id}`;
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  return `未命名笔记${stamp}`;
}

/** 点点「历史浏览」卡片文本里的笔记标题；卡片形如「标题 | 作者 | 字数」。 */
export function titleFromCard(text) {
  const first = wellFormed(text).split(/\s*(?:\||\n)\s*/)[0] || "";
  const t = normalizeTitle(first);
  return isUsableTitle(t) ? t : "";
}

/** 点点“历史浏览”匹配用的短键：前 12 个文字/数字。 */
export function matchKey(value) {
  const t = onlyLettersNumbers(normalizeTitle(value));
  return Array.from(t).slice(0, 12).join("");
}

/** 落盘前校验一个 stem；返回 { ok, reason, path }。 */
export function validateStem(stem, outDir) {
  if (!stem) return { ok: false, reason: "empty" };
  if (!isWellFormed(stem)) return { ok: false, reason: "ill_formed" };
  if (!ONLY_LETTER_OR_NUMBER.test(stem)) return { ok: false, reason: "illegal_char" };
  if (Array.from(stem).length > MAX_STEM_CHARS) return { ok: false, reason: "too_long" };
  if (Buffer.byteLength(stem, "utf8") > MAX_STEM_BYTES) return { ok: false, reason: "too_many_bytes" };
  if (RESERVED.test(stem)) return { ok: false, reason: "reserved" };
  const path = resolve(outDir, `${stem}.md`);
  if (path.length > MAX_PATH_CHARS) return { ok: false, reason: "path_too_long", path };
  return { ok: true, reason: null, path };
}

/** 目标文件已存在时：同 noteId 复用；不同 noteId 追加 id；仍冲突用兜底标题。 */
export function uniqueStem(outDir, stem, noteId, items = []) {
  const exists = (s) => existsSync(join(outDir, `${s}.md`));
  if (!exists(stem)) return stem;
  const same = (items || []).find((it) => it.file === `${stem}.md` && noteId && it.noteId === noteId);
  if (same) return stem;

  const id = onlyLettersNumbers(noteId).slice(0, 8) || String(Date.now()).slice(-8);
  let candidate = `${stem}${id}`;
  if (!validateStem(candidate, outDir).ok) candidate = fallbackTitle(noteId);
  if (!exists(candidate)) return candidate;
  for (let i = 2; i < 100; i++) {
    const next = `${candidate}${i}`;
    if (!exists(next)) return next;
  }
  return `${fallbackTitle(noteId)}${String(Date.now()).slice(-4)}`;
}
