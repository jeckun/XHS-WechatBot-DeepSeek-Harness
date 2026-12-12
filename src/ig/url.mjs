// Instagram 链接解析：只认「博主主页」，不把帖子/Reels/探索页当主页
const RESERVED = new Set([
  "p", "reel", "reels", "tv", "explore", "accounts", "stories", "direct",
  "about", "developer", "legal", "directory", "challenges", "api", "graphql",
  "web", "session", "emails", "help", "privacy", "terms", "login", "signup",
  "reels_audio", "audio", "ar", "nametag", "lite",
]);

const USER_RE = /^[A-Za-z0-9._]{1,40}$/;

/** 从 URL 里取 Ins 博主用户名；不是博主主页返回 null */
export function parseIgProfileUrl(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host !== "instagram.com" && !host.endsWith(".instagram.com")) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (!parts.length) return null;

  const first = parts[0];
  if (RESERVED.has(first.toLowerCase())) return null;
  if (!USER_RE.test(first)) return null;

  // 允许 /<user>、/<user>/、/<user>/reels、/<user>/tagged；
  // /<user>/p/<code>、/<user>/reel/<code> 属于单条帖子，不收。
  if (parts.length > 1) {
    const sub = parts[1].toLowerCase();
    if (!["reels", "tagged", "channel"].includes(sub)) return null;
  }
  return first;
}

export function isIgUrl(url) {
  return /instagram\.com/i.test(String(url || ""));
}

export function isIgProfileUrl(url) {
  return parseIgProfileUrl(url) !== null;
}

/** 归一化用户名（Ins 用户名大小写不敏感，但显示保留原样） */
export function normalizeIgUsername(name) {
  return String(name || "").trim().replace(/^@/, "").replace(/\/+$/, "");
}

export function igProfileUrl(username) {
  const u = normalizeIgUsername(username);
  return `https://www.instagram.com/${encodeURIComponent(u)}/`;
}

/** 队列去重键 */
export function igTaskKey(username) {
  return `ig:${normalizeIgUsername(username).toLowerCase()}`;
}

/** 从队列任务里还原用户名：优先 note_id（ig:<name>），退回 URL 解析 */
export function igUsernameFromTask(task) {
  const noteId = String(task?.note_id || "");
  if (noteId.startsWith("ig:")) return noteId.slice(3);
  return parseIgProfileUrl(task?.url) || "";
}
