// 博主画像：让模型基于 Bio + 最近视频总结
// 风格 / 面向人群 / 可能的商业合作方向。没有配置模型时降级为规则版，不阻断采集。
import { countToNumber } from "./parse.mjs";

const UA = "xhs-dian/1.52 (ig-profile-analysis)";

const SYSTEM_PROMPT = `你是资深的 Instagram 内容与商单分析师。根据博主 Bio 和最近视频，输出严格 JSON（不要 markdown、不要解释）。
字段：
- tags: string[]，3-6 个中文内容标签（如 萌娃日常、亲子、家居）
- accountType: "真人" 或 "AI"，只在有把握时填；拿不准就填空字符串 ""（不要硬猜）
- accountTypeReason: string，≤40 字，说明判定依据（Bio 措辞、画面描述、AI 标注数量、评论互动等）；留空时也说明为什么看不出来
- style: string，一句话概括内容风格，≤40 字
- styleDetail: string，2-3 句说明拍摄形式、叙事方式、语言、更新节奏，≤120 字
- audience: string，一句话说明核心受众（地区/年龄/身份/兴趣），≤50 字
- audienceDetail: string，依据评论语言、互动量、标签说明为什么是这个受众，≤100 字
- collab: string[]，3-5 条可能的商业合作方向，每条包含品类 + 建议形式，≤28 字
- notes: string，数据不足或风险提示；没有就填空字符串
全部使用简体中文，只依据给定数据，不要编造粉丝数、地区等看不到的信息。
输入里会带 today（今天日期）；判断更新频率时以它为参照，不要把最近发布的日期当成"未来/异常数据"。
判断 AI/真人时重点看：aiLabelledPosts（最近 videosChecked 条里被 Ins 官方标注为 AI 内容的条数）、Bio 是否自称 AI/虚拟人、文案与画面是否像合成内容。证据不足时宁可留空，不要为了填满而猜。`;

function compactVideos(videos) {
  return videos.slice(0, 12).map((v, i) => ({
    n: i + 1,
    date: v.date || "",
    caption: String(v.caption || "").replace(/\s+/g, " ").slice(0, 220),
    likes: v.likes || null,
    comments: v.comments || null,
    type: v.productType || v.type || "",
  }));
}

export function buildPromptInput(raw) {
  return JSON.stringify(
    {
      today: new Date().toISOString().slice(0, 10),
      username: raw.username,
      displayName: raw.displayName,
      bio: raw.bio,
      externalUrl: raw.externalUrl || null,
      followers: raw.followers,
      following: raw.following,
      posts: raw.posts,
      aiLabelledPosts: raw.aiLabelledPosts ?? null,
      videosChecked: (raw.videos || []).length,
      aiProfileLabelled: !!raw.aiProfileLabelled,
      videos: compactVideos(raw.videos || []),
    },
    null,
    1,
  );
}

function asString(v, max) {
  const s = typeof v === "string" ? v.trim() : "";
  return s.length > max ? s.slice(0, max) : s;
}

function normalizeAnalysis(j) {
  const arr = (v, max, n) =>
    (Array.isArray(v) ? v : [])
      .map((x) => asString(x, max))
      .filter(Boolean)
      .slice(0, n);
  const typeRaw = asString(j?.accountType, 20);
  // 只认有把握的两种；其它（空字符串/不确定/未知）一律留空，不硬分类
  const accountType = /ai|人工智能|虚拟人|数字人|合成/i.test(typeRaw)
    ? "AI"
    : /真人|真实人物|实拍/i.test(typeRaw)
      ? "真人"
      : "";
  return {
    tags: arr(j?.tags, 16, 6),
    accountType,
    accountTypeReason: asString(j?.accountTypeReason, 80),
    style: asString(j?.style, 60),
    styleDetail: asString(j?.styleDetail, 160),
    audience: asString(j?.audience, 80),
    audienceDetail: asString(j?.audienceDetail, 160),
    collab: arr(j?.collab, 40, 5),
    notes: asString(j?.notes, 200),
    by: "llm",
  };
}

/** 调 DeepSeek（OpenAI 兼容）生成画像；失败抛错由调用方降级 */
export async function analyzeWithLlm(cfg, raw, log) {
  const key = cfg.llmApiKey || process.env.XHS_LLM_API_KEY || "";
  if (!key) throw new Error("no_api_key");
  const base = String(cfg.llmBaseUrl || "https://api.deepseek.com").replace(/\/+$/, "");
  const model = cfg.llmModel || "deepseek-chat";
  const body = {
    model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildPromptInput(raw) },
    ],
    response_format: { type: "json_object" },
    temperature: 0.4,
    max_tokens: 900,
  };
  const t0 = Date.now();
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "user-agent": UA },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`llm_http_${r.status}: ${text.slice(0, 160)}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("llm_bad_json");
  }
  const content = json?.choices?.[0]?.message?.content;
  if (!content) throw new Error("llm_empty");
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    const m = String(content).match(/\{[\s\S]*\}/);
    if (!m) throw new Error("llm_content_not_json");
    parsed = JSON.parse(m[0]);
  }
  const out = normalizeAnalysis(parsed);
  out.ms = Date.now() - t0;
  out.model = model;
  log?.("ig.llm_ok", { ms: out.ms, model });
  return out;
}

/** AI/真人 的规则信号：只在有明确证据时判 AI，其余留空 */
export function detectAiSignals(raw) {
  const bio = String(raw.bio || "");
  const hints = [];
  const bioRe =
    /(?:^|[^a-z0-9])(?:ai|a\.i\.)(?:[^a-z0-9]|$)|artificial intelligence|virtual influencer|ai influencer|虚拟人|数字人|生成式|computer-generated|ai-generated|ai model/i;
  if (bioRe.test(bio)) hints.push("Bio 提到 AI/虚拟");
  const labelled = Number(raw.aiLabelledPosts || 0);
  if (labelled > 0) hints.push(`最近内容 ${labelled} 条带 AI 标注`);
  if (raw.aiProfileLabelled) hints.push("主页带 AI 标注");
  const checked = raw.aiLabelledPosts !== null && raw.aiLabelledPosts !== undefined;
  return { hints, labelled, checked };
}

/** 规则降级：标签来自话题标签与关键词，风格/受众给保守描述 */
export function analyzeFallback(raw, reason = "") {
  const text = (raw.videos || []).map((v) => v.caption || "").join("\n") + "\n" + (raw.bio || "");
  const hashtags = [...text.matchAll(/#([\p{L}\p{N}_]{2,20})/gu)].map((m) => m[1]);
  const freq = new Map();
  for (const h of hashtags) freq.set(h, (freq.get(h) || 0) + 1);
  const topTags = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h]) => h);

  const likes = (raw.videos || []).map((v) => countToNumber(v.likes)).filter((n) => Number.isFinite(n));
  const avgLikes = likes.length ? Math.round(likes.reduce((a, b) => a + b, 0) / likes.length) : null;
  const signals = detectAiSignals(raw);

  return {
    tags: topTags,
    // 规则版只在有明确信号时判 AI；判真人证据不足，留空
    accountType: signals.hints.length ? "AI" : "",
    accountTypeReason: signals.hints.length
      ? signals.hints.join("；")
      : signals.checked
        ? "最近内容未见 AI 标注，但不足以确认真人"
        : "未检查 AI 标注，暂不分类",
    style: raw.videos?.length ? "以日常记录和短片段为主的内容账号" : "内容暂不可读",
    styleDetail: raw.videos?.length
      ? `最近 ${raw.videos.length} 条内容多为短视频记录，文案偏口语化。`
      : "",
    audience: raw.followers ? `与 ${raw.followers} 粉丝体量大致对应的关注者` : "暂无法判断",
    audienceDetail: avgLikes ? `最近视频平均点赞约 ${avgLikes}。` : "",
    collab: [],
    notes: reason ? `模型分析不可用（${reason}），当前为规则版画像` : "模型分析不可用，当前为规则版画像",
    by: "fallback",
  };
}

export async function analyzeIgProfile(cfg, raw, log) {
  try {
    return await analyzeWithLlm(cfg, raw, log);
  } catch (e) {
    const reason = String(e?.message || e).slice(0, 80);
    log?.("ig.llm_failed", { reason });
    return analyzeFallback(raw, reason);
  }
}
