// 链接解析：从微信文本里提取 URL，并给出稳定去重键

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
