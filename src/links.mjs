// 链接解析：从微信文本里提取 URL，并给出稳定去重键
import { displayTitle } from "./title.mjs";

/** 从任意文本中抽出第一个小红书相关 URL（含短链/口令混排） */
export function extractUrl(text) {
  if (!text) return null;
  const m = String(text).match(/https?:\/\/[^\s，。；、"']+/);
  return m ? m[0] : null;
}

/**
 * 去重键：
 *  - 已解析的笔记页 → 24 位 noteId
 *  - 短链 → 短链码（解析后可用 setNoteId 升级为 noteId）
 */
export function extractKey(url) {
  if (!url) return null;
  const note = url.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i);
  if (note) return note[1].toLowerCase();
  const short = url.match(/xhslink\.(?:cn|com)\/[a-z]\/([A-Za-z0-9]+)/i);
  if (short) return `short:${short[1]}`;
  return `url:${url}`;
}

export function isXhsUrl(url) {
  return /xiaohongshu\.com|xhslink\.(cn|com)/i.test(url || "");
}

// 微信分享文本里，短链前面那一段就是笔记标题，后面跟着一堆 App 引导语：
// "... 复制这段，去【小红书】发现更多好内容~" / "快戳【小红书】..." / "存好这段..."
const BOILER_RE =
  /(复制|拷走|存好|存下|保存|先复制|把文本复制|戳进|快戳|快看|来【小红书】|去【小红书】|进【小红书】|打开【小红书】|直达【小红书】|前往【小红书】|保留这段|长按|进入【小红书】|【小红书】|这篇笔记|这篇分享|这篇内容|等你来)/;

const TRAILING_RE = /[\s…\.~、，,]+$/u;
const TAIL_VERB_RE = /(快戳|快看|戳进|前往|打开|直达|保留|存好|存下|复制|拷走|欢迎交流|来|去|进)$/;

/** 从整条分享文本里抠出标题（没有就返回 null） */
export function titleFromText(text) {
  if (!text) return null;
  let t = String(text).replace(/https?:\/\/\S+/g, " ");
  const cut = t.search(BOILER_RE);
  if (cut > 0) t = t.slice(0, cut);
  t = t.replace(/\s+/g, " ").trim();
  t = t.replace(TRAILING_RE, "").trim();
  t = t.replace(TAIL_VERB_RE, "").trim();
  t = t.replace(TRAILING_RE, "").trim();
  return displayTitle(t) || null;
}
