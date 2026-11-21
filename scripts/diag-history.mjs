// 诊断：打开指定笔记后，点点「历史浏览」里到底有什么
// 用法：node scripts/diag-history.mjs <笔记URL>
import { chromium } from "playwright-core";
import { rmSync } from "node:fs";

// 清理上次进程残留的 profile 锁
for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
  try { rmSync(`/app/profile/${f}`, { force: true, recursive: true }); } catch {}
}

const URL_ARG = process.argv[2];
if (!URL_ARG) { console.error("需要一个 URL"); process.exit(1); }

const ctx = await chromium.launchPersistentContext("/app/profile", {
  executablePath: "/usr/bin/chromium-browser",
  headless: false,
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--window-position=-32000,-32000"],
});
const page = ctx.pages()[0] || (await ctx.newPage());
const out = {};

try {
  await page.goto(URL_ARG, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(5000);
  out.note = await page.evaluate(() => ({
    url: location.href,
    docTitle: document.title,
    h1: Array.from(document.querySelectorAll("h1,.note-content .title,#detail-title"))
      .map((e) => e.textContent.trim()).filter((t) => t && t !== "手机号登录")[0] || "",
  }));

  // 稍微滚动，触发浏览记录
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);

  await page.goto("https://www.xiaohongshu.com/ai_chat", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);
  await page.locator("button.ai-input-action-btn").first().click({ timeout: 15000 });
  await page.waitForTimeout(1200);
  await page.locator(".ai-input-action-dropdown .dropdown-item").filter({ hasText: "上传笔记" }).first().click({ timeout: 15000 });
  await page.waitForTimeout(2000);
  await page.locator(".xhs-ai-note-import-modal__tab").filter({ hasText: "历史浏览" }).first().click({ timeout: 15000 });
  await page.waitForTimeout(3500);

  out.cards = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".xhs-ai-note-select-layer__checkbox")).map((cb, i) => {
      let box = cb, txt = "";
      for (let d = 0; d < 6 && box; d++) {
        box = box.parentElement;
        if (!box) break;
        const t = (box.innerText || "").trim();
        if (t.length > 6) { txt = t; break; }
      }
      return { i, text: txt.replace(/\n+/g, " | ").slice(0, 90) };
    }),
  );

  // 有没有"搜索笔记"按钮
  out.hasSearch = await page.evaluate(() => !!document.querySelector(".xhs-ai-note-import-modal__search-btn"));
} catch (e) {
  out.error = String(e?.message || e);
} finally {
  console.log(JSON.stringify(out, null, 1));
  await ctx.close().catch(() => {});
}
