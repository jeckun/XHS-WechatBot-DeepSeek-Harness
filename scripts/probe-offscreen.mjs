// 变种 B：headed 但窗口移到屏幕外（视觉不可见，指纹为真实浏览器）
import { chromium } from "playwright-core";

const PROFILE = process.argv[2] || "C:\\Users\\jecku\\Workspace\\xhs-dian\\.profile-b";
const noteUrl =
  "https://www.xiaohongshu.com/explore/6afd7975000000002b033c26?xsec_token=CBsuWFxFo1snre9WHB5NTvl-sIQOLzjzoTfMH2fm3_2yQ=&xsec_source=app_share";

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: "chrome",
  headless: false,
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  args: [
    "--window-position=-32000,-32000",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ],
});

const out = {};
try {
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(noteUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(4000);
  out.note = {
    url: page.url(),
    title: await page.title(),
    h1: await page.evaluate(
      () =>
        Array.from(document.querySelectorAll("h1,.note-content .title,#detail-title"))
          .map((e) => e.textContent.trim())
          .filter((t) => t && t !== "手机号登录")[0] || "",
    ),
  };
  const bodyHead = await page.evaluate(() => document.body.innerText.slice(0, 120));
  out.note.bodyHead = bodyHead;

  await page.goto("https://www.xiaohongshu.com/ai_chat", { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(4000);
  out.aiChat = await page.evaluate(() => ({
    url: location.href,
    composer: !!document.querySelector('textarea:not([aria-hidden="true"])'),
    plusBtn: !!document.querySelector("button.ai-input-action-btn"),
    loginBtn: Array.from(document.querySelectorAll("button,div,span"))
      .filter((e) => (e.textContent || "").trim() === "登录").length,
    hasSession: document.cookie.includes("web_session"),
    bodyHead: document.body.innerText.slice(0, 150),
  }));
} finally {
  await ctx.close();
  console.log(JSON.stringify(out, null, 1));
}
