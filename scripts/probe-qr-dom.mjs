// 排查登录弹窗里的二维码元素
import { chromium } from "playwright-core";

const ctx = await chromium.launchPersistentContext(
  "C:\\Users\\jecku\\Workspace\\xhs-dian\\.profile-b",
  {
    channel: "chrome",
    headless: false,
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    args: ["--window-position=-32000,-32000", "--window-size=1440,900"],
  },
);
const page = ctx.pages()[0] || (await ctx.newPage());
try {
  await page.goto("https://www.xiaohongshu.com/explore", { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(4000);

  const info = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll("img")).map((i) => {
      const b = i.getBoundingClientRect();
      return {
        cls: (typeof i.className === "string" ? i.className : "").slice(0, 60),
        srcHead: (i.src || "").slice(0, 40),
        w: Math.round(b.width),
        h: Math.round(b.height),
      };
    });
    const canvases = Array.from(document.querySelectorAll("canvas")).map((c) => {
      const b = c.getBoundingClientRect();
      return {
        cls: (typeof c.className === "string" ? c.className : "").slice(0, 60),
        w: Math.round(b.width),
        h: Math.round(b.height),
      };
    });
    const qrish = Array.from(document.querySelectorAll('[class*="qrcode"],[class*="qr-code"],[class*="login"]'))
      .slice(0, 12)
      .map((e) => ({
        tag: e.tagName,
        cls: (typeof e.className === "string" ? e.className : "").slice(0, 70),
        w: Math.round(e.getBoundingClientRect().width),
        h: Math.round(e.getBoundingClientRect().height),
      }));
    return { imgs: imgs.filter((i) => i.w > 40), canvases, qrish };
  });
  console.log(JSON.stringify(info, null, 1));
} finally {
  await ctx.close();
}
