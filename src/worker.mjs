// 单任务处理：笔记 → 点点 → 口播文案
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { DEFAULT_PROMPT } from "./config.mjs";
import { stripPreamble } from "./clean-out.mjs";
import { upsertItem, loadCatalog } from "./catalog.mjs";
import { classify } from "./classify.mjs";
import { join } from "node:path";
import {
  displayTitle,
  fallbackTitle,
  fileStem,
  isUsableTitle,
  matchKey,
  normalizeTitle,
  onlyLettersNumbers,
  titleFromAnswer,
  titleFromCard,
  uniqueStem,
  validateStem,
} from "./title.mjs";
import { titleFromText } from "./links.mjs";

const AI_CHAT = "https://www.xiaohongshu.com/ai_chat";

// 只认"配额用完"的明确说法。之前带 "上限"/"稍后再试" 之类泛词，
// 页面正文里随便一句"字数上限"就会被误判成配额用完，导致明明能采却被顺延。
const QUOTA_RE = /今日(的)?(对话)?次数(已)?用完|次数已用完|对话次数已用完|请明日再试|明天再来|今日额度已用完/;

// 点点回答末尾的“猜你想问”按钮文字：本身是页面 UI，不是口播正文。
// 这些句子通常很短、没有句末标点，且以动作开头，比如“帮我精简到60秒以内”。
const SUGGEST_START =
  /^(帮我|帮我把|请帮我|给我|再帮我|再写|根据|基于|用这个|改写成|给这|这段|这篇|这个视频|能不能|可以帮|能否|继续帮我)/;
const SUGGEST_HINT =
  /(文案|口播|标题|笔记|改写|精简|润色|压缩|提炼|版本|封面|卖点|提纲|配文|逐字稿|朋友圈|英文|邮件|脚本|字幕|模板|规则|风格|节奏)/;

/** 把页面正文里的错误信息归类 */
export async function classifyPageError(page) {
  const txt = await page.evaluate(() => document.body.innerText || "").catch(() => "");
  if (/安全限制|网络存在风险|300012/.test(txt)) return "login";
  if (QUOTA_RE.test(txt)) return "quota";
  return null;
}

/** 判定为配额时，把证据（命中的那段正文）写进日志，避免再靠猜 */
export async function quotaEvidence(page) {
  try {
    const txt = await page.evaluate(() => document.body.innerText || "");
    const m = txt.match(QUOTA_RE);
    const at = m ? Math.max(0, txt.indexOf(m[0]) - 40) : 0;
    return { matched: m ? m[0] : null, snippet: txt.slice(at, at + 160).replace(/\n+/g, " | ") };
  } catch {
    return { matched: null, snippet: "" };
  }
}

/** 清理点点回复：去掉"复制"按钮文字与末尾推荐问题 */
export function cleanAnswer(raw) {
  const lines = String(raw || "").split("\n");
  const kept = lines.filter((l) => l.trim() !== "复制");

  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();

  let removed = 0;
  while (
    kept.length &&
    removed < 3 &&
    /[？?]$/.test(kept[kept.length - 1].trim()) &&
    kept[kept.length - 1].trim().length < 40
  ) {
    kept.pop();
    removed++;
    while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  }

  // 再去掉不带问号的推荐问题（“帮我精简到60秒以内”这类 UI 按钮文字）
  let removedSuggest = 0;
  while (kept.length && removedSuggest < 4) {
    const last = kept[kept.length - 1].trim();
    if (!last) { kept.pop(); continue; }
    const chars = Array.from(last).length;
    const isSuggestion =
      last === "继续" ||
      /^回答\s*\d+\s*个问题$/.test(last) ||
      (chars <= 40 &&
        !/[。！？!?]$/.test(last) &&
        SUGGEST_START.test(last) &&
        (SUGGEST_HINT.test(last) || chars <= 24));
    if (!isSuggestion) break;
    kept.pop();
    removedSuggest++;
    while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  }

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 兼容旧导出：只做归一化，不截断；新代码请用 title.mjs 的 displayTitle/fileStem。 */
export function cleanTitle(raw) {
  return normalizeTitle(raw);
}

/** 找到真正可用的聊天输入框：排除 aria-hidden，再按实际尺寸过滤掉 0×0 的幽灵节点 */
async function findChatInput(page) {
  const loc = page.locator('textarea:not([aria-hidden="true"])');
  const n = await loc.count();
  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    const box = await el.boundingBox().catch(() => null);
    if (box && box.width > 100 && box.height > 10) return el;
  }
  return null;
}

/**
 * 开一个全新的点点对话。
 * 目的：点点对话框每篇都应该干净——只包含"这一篇的笔记卡片 + 一句提示词"，
 * 不能把前面几十篇的问答都留在上下文里（会串味、也会显得很乱）。
 */
export async function startNewChat(page, log, tag = "") {
  try {
    // 调用方已经打开 /ai_chat，这里只负责点「新对话」
    const btn = page.locator('button[aria-label="新对话"]').first();
    const n = await btn.count();
    if (!n) {
      log?.("worker.new_chat_missing", { tag });
      return false;
    }
    await btn.click({ timeout: 8000 });
    await page.waitForTimeout(1800);
    const url = page.url();
    const fresh = url.includes("/ai_chat") && !url.includes("conversationId");
    log?.("worker.new_chat", { tag, url, fresh });
    return fresh;
  } catch (e) {
    log?.("worker.new_chat_failed", { tag, msg: String(e?.message || e).slice(0, 120) });
    return false;
  }
}

/**
 * 访问笔记页并停留足够久。
 * 关键：停留太短时小红书不会写入"历史浏览"，后面的导入就找不到这条笔记。
 */
async function visitNote(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 500).catch(() => {});
  await page.waitForTimeout(3000);
}

async function readTitleCandidates(page) {
  const cands = await page.evaluate(() => {
    const cut = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const out = [];
    const og = document.querySelector('meta[property="og:title"]');
    if (og && og.content) out.push(cut(og.content));
    out.push(cut(document.title));
    for (const e of document.querySelectorAll("h1,.note-content .title,#detail-title")) {
      const t = cut(e.textContent);
      if (t && t !== "手机号登录") out.push(t);
    }
    return out;
  });

  const clean = cands
    .map((s) => normalizeTitle(s.replace(/\s*-\s*小红书$/, "").trim()))
    .filter((s) => isUsableTitle(s));
  return [...new Set(clean)];
}

/** 只返回候选，不截断；超长由 processTask 决定重取还是按正文生成。 */
async function readNoteTitle(page) {
  const cands = await readTitleCandidates(page);
  if (!cands.length) return "";
  cands.sort((a, b) => Array.from(a).length - Array.from(b).length);
  return cands[0];
}

/** 标题超长时重新获取：重载笔记页一次，选一个合格且不超限的候选。 */
async function refetchNoteTitle(page) {
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2500);
  } catch {}
  const cands = await readTitleCandidates(page);
  const ok = cands
    .filter((c) => fileStem(c).ok)
    .sort((a, b) => Array.from(a).length - Array.from(b).length);
  return ok[0] || "";
}

/** 打开点点 → 上传笔记 → 历史浏览，返回卡片列表并选中匹配项
 * requireFirst=true 时，只接受"历史浏览第一条就是目标"的情况；
 * 不是第一条就返回 ok:false，让调用方重新打开视频再看几秒。 */
async function pickNoteInDian(page, titleKey, requireFirst = false, log = null, tag = "") {
  await page.goto(AI_CHAT, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);

  // 每篇都在全新对话里上传：对话框只留这一篇的卡片 + 一句提示词
  await startNewChat(page, log, tag);

  await page.locator("button.ai-input-action-btn").first().click({ timeout: 15000 });
  await page.waitForTimeout(1200);
  await page
    .locator(".ai-input-action-dropdown .dropdown-item")
    .filter({ hasText: "上传笔记" })
    .first()
    .click({ timeout: 15000 });
  await page.waitForTimeout(2000);
  await page
    .locator(".xhs-ai-note-import-modal__tab")
    .filter({ hasText: "历史浏览" })
    .first()
    .click({ timeout: 15000 });
  await page.waitForTimeout(2500);

  const cards = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".xhs-ai-note-select-layer__checkbox")).map((cb, i) => {
      let box = cb,
        txt = "";
      for (let d = 0; d < 6 && box; d++) {
        box = box.parentElement;
        if (!box) break;
        const t = (box.innerText || "").trim();
        if (t.length > 6) { txt = t; break; }
      }
      const b = cb.getBoundingClientRect();
      return { i, x: Math.round(b.x), y: Math.round(b.y), text: txt.replace(/\n+/g, " | ").slice(0, 90) };
    }),
  );

  // 卡片标题与 titleKey 都可能带标点/空格；比较前统一只留文字/数字，
  // 否则 "19岁靠AI+3D打印，4步" 这种标题会被切成对不上的片段。
  const norm = (s) => onlyLettersNumbers(s);
  const keyNorm = norm(titleKey);
  const hit = keyNorm ? cards.find((c) => norm(c.text).includes(keyNorm)) : cards[0];
  const firstIsTarget = keyNorm ? !!(cards[0] && norm(cards[0].text).includes(keyNorm)) : !!cards[0];

  if (requireFirst && !firstIsTarget) {
    await page.locator(".xhs-ai-note-import-modal__close").first().click({ timeout: 5000 }).catch(() => {});
    return { ok: false, reason: "not-first", cards, hitExists: !!hit };
  }
  if (!hit) {
    await page.locator(".xhs-ai-note-import-modal__close").first().click({ timeout: 5000 }).catch(() => {});
    return { ok: false, reason: "not-found", cards };
  }

  await page.mouse.click(hit.x + 6, hit.y + 6);
  await page.waitForTimeout(900);
  await page
    .locator(".xhs-ai-note-import-modal__btn")
    .filter({ hasText: "导入" })
    .first()
    .click({ timeout: 15000 });
  await page.waitForTimeout(2200);
  return { ok: true, hit, cards };
}

/**
 * 处理一条任务。
 * 返回 { ok, title, path, answer, errorKind, errorMsg }
 */
export async function processTask(page, task, cfg, log, q) {
  const result = { ok: false, title: null, path: null, answer: null };

  // 1) 打开笔记（多停留，确保写入历史浏览）
  await visitNote(page, task.url);
  const rawTitle = await readNoteTitle(page);
  let fullTitle = normalizeTitle(rawTitle);
  if (!isUsableTitle(fullTitle)) fullTitle = "";

  // 标题超过 100 字符或 240 字节：不截断，重载页面重取；仍取不到就按空标题，
  // 等点点正文出来后再生成标题。
  let fileTitle = fullTitle;
  if (fullTitle) {
    const f0 = fileStem(fullTitle);
    if (!f0.ok) {
      const refetched = await refetchNoteTitle(page);
      const refTitle = normalizeTitle(refetched);
      if (isUsableTitle(refTitle) && fileStem(refTitle).ok) {
        fullTitle = refTitle;
        fileTitle = refTitle;
        log?.("worker.title_refetch", {
          id: task.id,
          rawLen: Array.from(rawTitle).length,
          newLen: Array.from(refTitle).length,
          ok: true,
        });
      } else {
        fullTitle = "";
        fileTitle = "";
        log?.("worker.title_refetch", {
          id: task.id,
          rawLen: Array.from(rawTitle).length,
          reason: f0.reason,
          ok: false,
        });
      }
    }
  }

  const shownTitle = displayTitle(fullTitle);
  result.title = shownTitle;

  // 从最终 URL 里取真实 noteId（短链会跳转），用于跨链接形式去重
  const noteId = (page.url().match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i) || [])[1] || null;
  if (noteId && q) q.setResolved(task.id, noteId.toLowerCase());
  log?.("worker.note", {
    id: task.id,
    title: shownTitle,
    noteId,
    titleLen: fullTitle ? Array.from(fullTitle).length : 0,
  });

  // 去重检查：同一 noteId 或同名文稿已存在 → 跳过，不消耗点点配额
  if (q && noteId) {
    const dup = q.doneByNoteId(noteId.toLowerCase());
    if (dup && dup.id !== task.id) {
      log?.("worker.duplicate_note", { id: task.id, dupOf: dup.id, noteId });
      return {
        ...result,
        ok: true,
        skipped: true,
        title: shownTitle || fallbackTitle(noteId),
        reason: `已于 #${dup.id} 采集过`,
      };
    }
  }
  const cat = loadCatalog(cfg);
  const sameTitle = shownTitle ? cat.items.find((it) => it.title === shownTitle) : null;
  if (sameTitle) {
    log?.("worker.duplicate_title", { id: task.id, title: shownTitle });
    return { ...result, ok: true, skipped: true, title: shownTitle, reason: "同名文稿已存在" };
  }

  const err1 = await classifyPageError(page);
  if (err1) return { ...result, errorKind: err1, errorMsg: "打开笔记页时被拦截" };

  // 匹配键不受 100 字符限制：取原标题前 12 个文字/数字，保证还能定位到笔记。
  const keySource =
    (isUsableTitle(rawTitle) ? rawTitle : "") || fullTitle || titleFromText(task.raw_text) || "";
  const key = matchKey(keySource);
  if (!key) log?.("worker.title_no_key", { id: task.id, noteId });

  // 2) 点点选笔记：先要求"历史浏览第一条就是目标"；否则重新打开视频再看几秒
  let picked = await pickNoteInDian(page, key, true, log, `task#${task.id}`);
  if (!picked.ok) {
    log?.("worker.history_retry", {
      id: task.id,
      reason: picked.reason,
      cards: picked.cards.length,
    });
    await visitNote(page, task.url);   // 再打开一次，让它排到第一条
    await page.waitForTimeout(2500);
    picked = await pickNoteInDian(page, key, false, log, `task#${task.id}-retry`); // 这次只要有匹配即可
  }
  if (!picked.ok) {
    const label = key ? `《${key}》` : "（无标题键，按第一张卡片尝试）";
    return {
      ...result,
      errorKind: "permanent",
      errorMsg: `历史浏览里找不到${label}，重开一次后仍无（候选 ${picked.cards.length} 条）`,
    };
  }
  log?.("worker.imported", { id: task.id, matched: picked.hit.text });

  // 页面标题为空/超长且重取失败时，点点「历史浏览」卡片里往往还带着完整笔记标题，
  // 优先用它；比按正文第一句生成更贴近原始标题，也不容易让清单/搜索认不出来。
  if (!fullTitle) {
    const cardTitle = titleFromCard(picked.hit.text);
    if (cardTitle && fileStem(cardTitle).ok) {
      fullTitle = cardTitle;
      fileTitle = cardTitle;
      result.title = displayTitle(cardTitle);
      log?.("worker.title_from_card", { id: task.id, title: cardTitle });
    }
  }

  // 3) 发提示词
  // 注意：页面上有多个 textarea，其中一个是 0×0 的隐藏框（aria-hidden 之外还有幽灵节点），
  // 用 .last() 会点到它 → click 超时。这里按"有实际尺寸"挑真正可输入的那个。
  const ta = await findChatInput(page);
  if (!ta) return { ...result, errorKind: "permanent", errorMsg: "找不到可用的输入框（textarea 全都不可见）" };
  await ta.click({ timeout: 15000 });
  await ta.fill(cfg.prompt || DEFAULT_PROMPT);
  await page.waitForTimeout(500);

  // 提交：先点发送按钮；按钮可能因框架状态没变而点不动，退回回车键发送
  let how = "button";
  try {
    await page.locator(".bottom-box-right-submit-button").first().click({ timeout: 8000 });
  } catch {
    how = "enter";
    await ta.press("Enter").catch(() => {});
    await page.waitForTimeout(300);
  }
  log?.("worker.sent", { id: task.id, how });

  // 4) 等结果
  // 不能一看有字就收：点点是流式输出，早抓只会拿到半截。
  // 判据：没有"正在思考/停止生成" + 有内容 + 连续两轮（约 12 秒）文本不再变化。
  const deadline = Date.now() + (cfg.answerTimeoutSec || 300) * 1000;
  let raw = "";
  let prevText = "";
  let stableRounds = 0;
  while (Date.now() < deadline) {
    await page.waitForTimeout(6000);
    const st = await page.evaluate(() => {
      const thinking = /正在思考|暂停生成|停止生成|生成中/.test(document.body.innerText);
      const nodes = document.querySelectorAll(".ai-message-finished");
      const last = nodes[nodes.length - 1];
      return { thinking, text: last ? (last.innerText || "").trim() : "" };
    });
    if (st.text && st.text === prevText) stableRounds++;
    else stableRounds = 0;
    prevText = st.text;

    const looksDone = !st.thinking && st.text.length > 60 && stableRounds >= 2;
    if (looksDone) { raw = st.text; break; }
    const q = await classifyPageError(page);
    if (q === "quota") {
      const ev = await quotaEvidence(page);
      log?.("worker.quota_evidence", { id: task.id, ...ev });
      return { ...result, errorKind: "quota", errorMsg: `点点提示配额用完（${ev.matched || "未定位到原句"}）` };
    }
    if (q === "login") return { ...result, errorKind: "login", errorMsg: "等待生成时被要求登录" };
  }

  if (!raw) {
    // 超时也要留证据：到底停在「正在思考」还是根本没发出去
    const ev = await page
      .evaluate(() => (document.body.innerText || "").replace(/\n+/g, " | ").slice(0, 200))
      .catch(() => "");
    log?.("worker.timeout_evidence", { id: task.id, snippet: ev });
    return { ...result, errorKind: "ui", errorMsg: "等待文案超时" };
  }

  // 去掉点点开场白与"标题｜口播文稿"包装行
  const answer = stripPreamble(cleanAnswer(raw));
  mkdirSync(cfg.outDir, { recursive: true });

  const taskNoteId = noteId || task.note_id || "";
  const existing = taskNoteId ? cat.items.find((it) => it.noteId === taskNoteId) : null;
  let stem = "";
  let finalDisplay = "";

  if (existing && existsSync(join(cfg.outDir, existing.file))) {
    // 同一篇重新采集：复用原文件，不因标题变化另建一份。
    stem = existing.file.replace(/\.md$/, "");
    finalDisplay = displayTitle(existing.title) || fallbackTitle(taskNoteId);
    fileTitle = existing.title;
  } else {
    let finalTitle = fileTitle;
    let f = finalTitle ? fileStem(finalTitle) : { ok: false, reason: "empty" };

    // 页面标题为空/超长/重取失败：按正文生成简单标题。
    if (!f.ok) {
      finalTitle = titleFromAnswer(answer, taskNoteId);
      f = fileStem(finalTitle);
      log?.("worker.title_generated", {
        id: task.id,
        title: finalTitle,
        reason: f.reason || "empty",
      });
    }
    if (!f.ok) {
      finalTitle = fallbackTitle(taskNoteId);
      f = fileStem(finalTitle);
    }
    if (!f.ok) {
      return { ...result, errorKind: "permanent", errorMsg: `标题落盘失败：${f.reason}` };
    }

    fileTitle = finalTitle;
    stem = uniqueStem(cfg.outDir, f.stem, taskNoteId, cat.items);
    let v = validateStem(stem, cfg.outDir);
    if (!v.ok) {
      // 冲突后缀把长度顶超了：退回兜底标题，绝不写超长/非法路径。
      const fb = fallbackTitle(taskNoteId);
      const ff = fileStem(fb);
      if (!ff.ok) {
        return { ...result, errorKind: "permanent", errorMsg: `标题落盘失败：${v.reason}` };
      }
      fileTitle = fb;
      stem = uniqueStem(cfg.outDir, ff.stem, taskNoteId, cat.items);
      v = validateStem(stem, cfg.outDir);
      if (!v.ok) {
        return { ...result, errorKind: "permanent", errorMsg: `标题落盘失败：${v.reason}` };
      }
    }
    finalDisplay = displayTitle(fileTitle);
    if (!finalDisplay) finalDisplay = displayTitle(fallbackTitle(taskNoteId));
  }

  const h1 = normalizeTitle(fileTitle) || finalDisplay;
  const path = join(cfg.outDir, `${stem}.md`);
  writeFileSync(
    path,
    `# ${h1}\n\n> 来源：${task.url}\n> 抓取：${new Date().toISOString()}\n\n---\n\n${answer}\n`,
    "utf8",
  );
  // 顺手更新清单（分类在采集落地时自动判定）
  const category = classify({ title: finalDisplay, text: answer });
  try {
    upsertItem(cfg, {
      title: finalDisplay,
      file: `${stem}.md`,
      date: new Date().toISOString().slice(0, 10),
      chars: Array.from(answer.replace(/\s/g, "")).length,
      category,
      collectedAt: new Date().toISOString(),
      noteId: taskNoteId || null,
      url: task.url || null,
    });
  } catch (e) {
    log?.("catalog.update_failed", { msg: String(e?.message || e) });
  }
  log?.("worker.classified", { id: task.id, category });

  log?.("worker.saved", { id: task.id, path, len: answer.length, title: finalDisplay });
  return { ...result, ok: true, title: finalDisplay, path, answer };
}

