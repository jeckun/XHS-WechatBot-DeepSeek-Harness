// 无界面探测：headless Chrome + 独立 profile
// 目的：验证 1) headless 能否正常打开小红书；2) 未登录时能否取到登录二维码
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const PROFILE = process.argv[2] || "C:\\Users\\jecku\\Workspace\\xhs-dian\\.profile-test";
const OUT = "C:\\Users\\jecku\\Workspace\\xhs-dian\\out";
mkdirSync(OUT, { recursive: true });

const noteUrl = "https://xhslink.cn/o/98zdJ99wNKW";

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: "chrome",
  headless: true,
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  args: ["--disable-blink-features=AutomationControlled"],
});

const result = { steps: [] };
try {
  const page = ctx.pages()[0] || (await ctx.newPage());

  // 1) 打开笔记
  await page.goto(noteUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(3500);
  result.steps.push({
    step: "note",
    url: page.url(),
    title: await page.title(),
    h1: await page.evaluate(
      () =>
        Array.from(document.querySelectorAll("h1,.note-content .title,#detail-title"))
          .map((e) => e.textContent.trim())
          .filter((t) => t && t !== "手机号登录")[0] || "",
    ),
  });

  // 2) 打开点点
  await page.goto("https://www.xiaohongshu.com/ai_chat", {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  await page.waitForTimeout(4000);

  const ui = await page.evaluate(() => {
    const has = (sel) => !!document.querySelector(sel);
    return {
      url: location.href,
      composer: has('textarea:not([aria-hidden="true"])'),
      plusBtn: has("button.ai-input-action-btn"),
      loginBtnText: Array.from(document.querySelectorAll("button,div,span"))
        .map((e) => (e.textContent || "").trim())
        .filter((t) => t === "登录")
        .length,
      hasSession: document.cookie.includes("web_session"),
      bodyHead: document.body.innerText.slice(0, 200),
    };
  });
  result.steps.push({ step: "ai_chat", ui });

  // 3) 若未登录，尝试取二维码（不截屏，取元素本身）
  if (!ui.composer || ui.loginBtnText > 0) {
    // 尝试点开登录
    try {
      await page.getByText("登录", { exact: true }).first().click({ timeout: 5000 });
      await page.waitForTimeout(2500);
    } catch {}
    const qr = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      if (canvas) {
        try { return { kind: "canvas", data: canvas.toDataURL("image/png") }; } catch {}
      }
      const img = Array.from(document.querySelectorAll("img")).find(
        (i) => /qrcode|qr/i.test(i.src) || /qrcode|qr/i.test(i.className),
      );
      if (img && img.src) return { kind: "img", data: img.src };
      return null;
    });
    if (qr && qr.data && qr.data.startsWith("data:image")) {
      const b64 = qr.data.split(",")[1];
      const path = join(OUT, "login-qr.png");
      writeFileSync(path, Buffer.from(b64, "base64"));
      result.steps.push({ step: "qr", kind: qr.kind, path });
    } else if (qr && qr.data) {
      result.steps.push({ step: "qr", kind: qr.kind, src: qr.data.slice(0, 120) });
    } else {
      result.steps.push({ step: "qr", kind: "none" });
    }
  }
} finally {
  result.profile = PROFILE;
  await ctx.close();
  console.log(JSON.stringify(result, null, 1));
}
