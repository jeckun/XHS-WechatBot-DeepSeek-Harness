// 容器内预演：验证 Linux Chromium(Xvfb, headed) 能否打开小红书
// 用法（容器内）：xvfb-run -a node /pf/probe.mjs
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";

const NOTE_URL =
  process.env.PROBE_URL ||
  "https://www.xiaohongshu.com/explore/6afd7975000000002b033c26?xsec_token=CBsuWFxFo1snre9WHB5NTvl-sIQOLzjzoTfMH2fm3_2yQ=&xsec_source=app_share";
const OUT = "/pf/out";
mkdirSync(OUT, { recursive: true });

const out = { env: { userAgent: "", display: process.env.DISPLAY || "" } };
let ctx;
try {
  ctx = await chromium.launchPersistentContext("/pf/profile", {
    executablePath: "/usr/bin/chromium-browser",
    headless: false, // 必须 headed：headless 会被风控拦
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
      "--window-position=-32000,-32000",
    ],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  out.env.userAgent = await page.evaluate(() => navigator.userAgent);

  // 1) 笔记页
  await page.goto(NOTE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(5000);
  out.note = {
    url: page.url(),
    title: await page.title(),
    blocked: /安全限制|网络存在风险|300012/.test(await page.evaluate(() => document.body.innerText)),
    bodyHead: (await page.evaluate(() => document.body.innerText)).slice(0, 150).replace(/\n+/g, " | "),
    h1: await page.evaluate(
      () =>
        Array.from(document.querySelectorAll("h1,.note-content .title,#detail-title"))
          .map((e) => e.textContent.trim())
          .filter((t) => t && t !== "手机号登录")[0] || "",
    ),
  };

  // 2) 点点页 + 登录二维码
  await page.goto("https://www.xiaohongshu.com/ai_chat", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4500);
  out.aiChat = await page.evaluate(() => ({
    url: location.href,
    composer: !!document.querySelector('textarea:not([aria-hidden="true"])'),
    plusBtn: !!document.querySelector("button.ai-input-action-btn"),
    bodyHead: document.body.innerText.slice(0, 120).replace(/\n+/g, " | "),
  }));

  const qr = await page.evaluate(() => {
    const img = document.querySelector("img.qrcode-img");
    return img && img.src ? img.src : null;
  });
  if (qr && qr.startsWith("data:image")) {
    writeFileSync(`${OUT}/qr.png`, Buffer.from(qr.split(",")[1], "base64"));
    out.qr = { ok: true, path: `${OUT}/qr.png` };
  } else {
    out.qr = { ok: false, found: !!qr };
  }
} catch (e) {
  out.error = String(e?.message || e);
} finally {
  if (ctx) await ctx.close().catch(() => {});
  console.log(JSON.stringify(out, null, 1));
}
