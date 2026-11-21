// 单任务处理：笔记 → 点点 → 口播文案
import { writeFileSync, mkdirSync } from "node:fs";
import { stripPreamble } from "./clean-out.mjs";
import { upsertItem, loadCatalog } from "./catalog.mjs";
import { classify } from "./classify.mjs";
import { join } from "node:path";

const AI_CHAT = "https://www.xiaohongshu.com/ai_chat";

const QUOTA_RE = /次数已用完|今日次数|上限|稍后再试|请求过于频繁|请明日再试/;

/** 把页面正文里的错误信息归类 */
export async function classifyPageError(page) {
  const txt = await page.evaluate(() => document.body.innerText || "").catch(() => "");
  if (QUOTA_RE.test(txt)) return "quota";
  if (/安全限制|网络存在风险|300012/.test(txt)) return "login";
  return null;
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

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 标题清洗：去掉话题标签里的 #，避免清单和文件名里冒出特殊符号 */
export function cleanTitle(raw) {
  let s = String(raw || "").trim();
  // 先去掉结尾整段话题标签（"… #开源 #Github #3D"）
  const noTags = s.replace(/(\s*#[^\s#]+)+\s*$/u, "").trim();
  s = noTags || s.replace(/#/g, "");
  return s.replace(/#/g, "").replace(/\s+/g, " ").trim() || "untitled";
}

function safeFileName(name) {
  return (
    String(name || "untitled")
      // # % + & 等字符在 Markdown/URL 语境里带特殊含义（#=锚点、%xx=转义、+=空格），
      // 留在文件名里会让清单链接点不开，统一去掉
      .replace(/[\\/:*?"<>|#%+&=;@$'`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\s+/g, "")
      .slice(0, 60) || "untitled"
  );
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

async function readNoteTitle(page) {
  const note = await page.evaluate(() => ({
    docTitle: document.title,
    h1:
      Array.from(document.querySelectorAll("h1,.note-content .title,#detail-title"))
        .map((e) => e.textContent.trim())
        .filter((t) => t && t !== "手机号登录")[0] || "",
  }));
  return (note.h1 || note.docTitle.replace(/\s*-\s*小红书$/, "")).trim();
}

/** 打开点点 → 上传笔记 → 历史浏览，返回卡片列表并选中匹配项
 * requireFirst=true 时，只接受"历史浏览第一条就是目标"的情况；
 * 不是第一条就返回 ok:false，让调用方重新打开视频再看几秒。 */
async function pickNoteInDian(page, titleKey, requireFirst = false) {
  await page.goto(AI_CHAT, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);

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

  const hit = cards.find((c) => titleKey && c.text.includes(titleKey));
  const firstIsTarget = !!(cards[0] && titleKey && cards[0].text.includes(titleKey));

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
  const title = cleanTitle(await readNoteTitle(page));
  result.title = title;

  // 从最终 URL 里取真实 noteId（短链会跳转），用于跨链接形式去重
  const noteId = (page.url().match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i) || [])[1] || null;
  if (noteId && q) q.setResolved(task.id, noteId.toLowerCase());
  log?.("worker.note", { id: task.id, title, noteId });

  // 去重检查：同一 noteId 或同名文稿已存在 → 跳过，不消耗点点配额
  if (q && noteId) {
    const dup = q.doneByNoteId(noteId.toLowerCase());
    if (dup && dup.id !== task.id) {
      log?.("worker.duplicate_note", { id: task.id, dupOf: dup.id, noteId });
      return { ...result, ok: true, skipped: true, title, reason: `已于 #${dup.id} 采集过` };
    }
  }
  const cat = loadCatalog(cfg);
  const sameTitle = cat.items.find((it) => it.title === title);
  if (sameTitle) {
    log?.("worker.duplicate_title", { id: task.id, title });
    return { ...result, ok: true, skipped: true, title, reason: "同名文稿已存在" };
  }

  const err1 = await classifyPageError(page);
  if (err1) return { ...result, errorKind: err1, errorMsg: "打开笔记页时被拦截" };

  const key = title.slice(0, 12);

  // 2) 点点选笔记：先要求"历史浏览第一条就是目标"；否则重新打开视频再看几秒
  let picked = await pickNoteInDian(page, key, true);
  if (!picked.ok) {
    log?.("worker.history_retry", {
      id: task.id,
      reason: picked.reason,
      cards: picked.cards.length,
    });
    await visitNote(page, task.url);   // 再打开一次，让它排到第一条
    await page.waitForTimeout(2500);
    picked = await pickNoteInDian(page, key, false); // 这次只要有匹配即可
  }
  if (!picked.ok) {
    return {
      ...result,
      errorKind: "permanent",
      errorMsg: `历史浏览里找不到《${key}》，重开一次后仍无（候选 ${picked.cards.length} 条）`,
    };
  }
  log?.("worker.imported", { id: task.id, matched: picked.hit.text });

  // 3) 发提示词
  const ta = page.locator('textarea:not([aria-hidden="true"])').last();
  await ta.click({ timeout: 15000 });
  await ta.fill(cfg.prompt || "文案");
  await page.waitForTimeout(400);
  await page.locator(".bottom-box-right-submit-button").first().click({ timeout: 15000 });
  log?.("worker.sent", { id: task.id });

  // 4) 等结果
  const deadline = Date.now() + (cfg.answerTimeoutSec || 300) * 1000;
  let raw = "";
  while (Date.now() < deadline) {
    await page.waitForTimeout(6000);
    const st = await page.evaluate(() => {
      const thinking = /正在思考|暂停生成/.test(document.body.innerText);
      const nodes = document.querySelectorAll(".ai-message-finished");
      const last = nodes[nodes.length - 1];
      return { thinking, text: last ? (last.innerText || "").trim() : "" };
    });
    if (!st.thinking && /口播文稿|文案/.test(st.text)) { raw = st.text; break; }
    const q = await classifyPageError(page);
    if (q === "quota") return { ...result, errorKind: "quota", errorMsg: "点点配额不足" };
  }

  if (!raw) return { ...result, errorKind: "ui", errorMsg: "等待文案超时" };

  // 去掉点点开场白与"标题｜口播文稿"包装行
  const answer = stripPreamble(cleanAnswer(raw));
  mkdirSync(cfg.outDir, { recursive: true });
  const path = join(cfg.outDir, `${safeFileName(title)}.md`);
  writeFileSync(
    path,
    `# ${title}\n\n> 来源：${task.url}\n> 抓取：${new Date().toISOString()}\n\n---\n\n${answer}\n`,
    "utf8",
  );
  // 顺手更新清单（分类在采集落地时自动判定）
  const category = classify({ title, text: answer });
  try {
    upsertItem(cfg, {
      title,
      file: `${safeFileName(title)}.md`,
      date: new Date().toISOString().slice(0, 10),
      chars: answer.replace(/\s/g, "").length,
      category,
      collectedAt: new Date().toISOString(),
    });
  } catch (e) {
    log?.("catalog.update_failed", { msg: String(e?.message || e) });
  }
  log?.("worker.classified", { id: task.id, category });

  log?.("worker.saved", { id: task.id, path, len: answer.length });
  return { ...result, ok: true, title, path, answer };
}
