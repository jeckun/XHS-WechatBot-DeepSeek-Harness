import { chromium } from "playwright-core";
const ctx = await chromium.launchPersistentContext("C:\\Users\\jecku\\Workspace\\xhs-dian\\.profile-b", {
  channel: "chrome", headless: false, viewport: { width: 1440, height: 900 }, locale: "zh-CN",
  args: ["--window-position=-32000,-32000", "--window-size=1440,900"],
});
try {
  const cookies = await ctx.cookies("https://www.xiaohongshu.com");
  const names = cookies.map(c => c.name);
  const has = names.includes("web_session");
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto("https://www.xiaohongshu.com/ai_chat", { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(3500);
  const ui = await page.evaluate(() => ({
    url: location.href,
    composer: !!document.querySelector('textarea:not([aria-hidden="true"])'),
    plus: !!document.querySelector("button.ai-input-action-btn"),
    bodyHead: document.body.innerText.slice(0, 80),
  }));
  console.log(JSON.stringify({ cookieCount: cookies.length, hasWebSession: has, cookieNames: names.slice(0, 12), ui }, null, 1));
} finally { await ctx.close(); }
