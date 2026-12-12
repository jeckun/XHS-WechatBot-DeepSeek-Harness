// Ins 博主档案渲染：Markdown 落盘 + 微信阅读文本
import { igProfileUrl } from "./url.mjs";

const DIVIDER = "━━━━━━━━━━━━━━";

function mdCell(s) {
  return String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function shortDate(iso) {
  return iso ? String(iso).slice(0, 10) : "-";
}

export function renderIgMarkdown(raw, analysis) {
  const a = analysis || {};
  const type = a.accountType || "";
  const tags = (a.tags || []).join("、");
  const lines = [
    `# ${raw.displayName || raw.username}（@${raw.username}）`,
    "",
    `> 主页：${raw.profileUrl}`,
    `> 粉丝：${raw.followers || "-"} ｜ 关注：${raw.following || "-"} ｜ 帖子：${raw.posts || "-"}`,
    `> 采集：${raw.collectedAt}（最近 ${raw.videos?.length || 0} 条）`,
  ];
  if (type) lines.push(`> 类型：${type}`);
  if (raw.externalUrl) lines.push(`> 外链：${raw.externalUrl}`);
  lines.push("", type ? `## Bio — ${type}` : "## Bio", "", raw.bio || "（空）");
  if (a.accountTypeReason) lines.push("", `> 判定：${a.accountTypeReason}`);
  lines.push("");
  lines.push("## 博主画像", "");
  lines.push(`**内容风格**：${a.style || "-"}`);
  if (a.styleDetail) lines.push("", a.styleDetail);
  lines.push("", `**面向人群**：${a.audience || "-"}`);
  if (a.audienceDetail) lines.push("", a.audienceDetail);
  if (a.collab?.length) {
    lines.push("", "**商业合作方向**", "");
    for (const c of a.collab) lines.push(`- ${c}`);
  }
  if (tags) lines.push("", `**标签**：${tags}`);
  if (a.notes) lines.push("", `> 备注：${a.notes}`);

  lines.push("", `## 最近内容（画像依据）`, "");
  lines.push("| 发布日期 | 文案 | 点赞 | 评论 |");
  lines.push("| --- | --- | --- | --- |");
  for (const v of raw.videos || []) {
    const cap = mdCell(v.caption || v.alt || "").slice(0, 160) || "-";
    lines.push(`| ${shortDate(v.date)} | ${cap} | ${v.likes || "-"} | ${v.comments || "-"} |`);
  }
  lines.push("");
  return lines.join("\n");
}

/** 微信里的一行摘要（清单用） */
export function igListLine(item, index) {
  const tags = (item.tags || []).slice(0, 2).join("/");
  let name = item.name || item.username;
  if (Array.from(name).length > 24) name = `${Array.from(name).slice(0, 24).join("")}…`;
  const type = item.accountType ? ` · ${item.accountType}` : "";
  return `${index}. ${name}（@${item.username}）· ${item.followers || "?"} 粉${type}${tags ? ` · ${tags}` : ""}`;
}

/**
 * 微信阅读：Bio + 画像 + 依据，按 1100 字左右切段。
 * 返回字符串数组，服务会逐条发送。
 */
export function renderIgWechat(item) {
  const lines = [
    `📸 ${item.name || item.username}（@${item.username}）`,
    `🔗 ${item.url || igProfileUrl(item.username)}`,
    `👥 ${item.followers || "?"} 粉丝 · ${item.posts || "?"} 帖 · 采集于 ${shortDate(item.collectedAt)}`,
  ];
  if (item.externalUrl) lines.push(`🌐 外链：${item.externalUrl}`);
  const type = item.accountType || "";
  lines.push("");
  lines.push(type ? `📝 Bio（${type}）` : "📝 Bio");
  if (item.bio) lines.push(item.bio);
  if (item.accountTypeReason) lines.push("", `（判定依据：${item.accountTypeReason}）`);
  lines.push("");
  lines.push("🎯 内容风格", item.style || "-");
  if (item.styleDetail) lines.push(item.styleDetail);
  lines.push("", "👥 面向人群", item.audience || "-");
  if (item.audienceDetail) lines.push(item.audienceDetail);
  if (item.collab?.length) {
    lines.push("", "💼 可能的合作方向");
    for (const c of item.collab) lines.push(`- ${c}`);
  }
  if (item.tags?.length) lines.push("", `🏷 ${item.tags.join("、")}`);
  lines.push("", DIVIDER, "", `📊 依据：最近 ${item.videoCount || 0} 条视频${item.avgLikes ? ` · 平均点赞 ${item.avgLikes}` : ""}`);
  if (item.analysisNote) lines.push(`⚠️ ${item.analysisNote}`);

  const parts = [];
  let cur = "";
  for (const l of lines) {
    if (cur && cur.length + l.length + 1 > 1100) {
      parts.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur) parts.push(cur);
  return parts;
}
