// 全链路探测：离屏浏览器 → 未登录等待扫码 → 点点取文案
// 输出 JSON 行到 stdout，便于轮询
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const PROFILE = "C:\\Users\\jecku\\Workspace\\xhs-dian\\.profile-b";
const OUT = "C:\\Users\\jecku\\Workspace\\xhs-dian\\out";
const NOTE_URL =
  "https://www.xiaohongshu.com/explore/6afd7975000000002b033c26?xsec_token=CBsuWFxFo1snre9WHB5NTvl-sIQOLzjzoTfMH2fm3_2yQ=&xsec_source=app_share";
const TITLE_KEY = "亚马逊产品线索多到根本选不完";
mkdirSync(OUT, { recursive: true });

const log = (o) => console.log(JSON.stringify(o));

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

const page = ctx.pages()[0] || (await ctx.newPage());

async function isLoggedIn() {
  await page.goto("https://www.xiaohongshu.com/ai_chat", {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  await page.waitForTimeout(2500);
  return await page.evaluate(
    () => !!document.querySelector('textarea:not([aria-hidden="true"])'),
  );
}

try {
  // 1) 先进登录页取二维码
  await page.goto("https://www.xiaohongshu.com/explore", {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  await page.waitForTimeout(3000);

  const qr = await page.evaluate(async () => {
    // 首选：小红书登录弹窗里的二维码图片
    const qrImg = document.querySelector("img.qrcode-img");
    if (qrImg && qrImg.src) return { kind: "qrcode-img", data: qrImg.src };
    const qrBox = document.querySelector(".qrcode");
    if (qrBox) {
      const c = qrBox.querySelector("canvas");
      if (c) {
        try {
          return { kind: "qrcode-canvas", data: c.toDataURL("image/png") };
        } catch {}
      }
      const i = qrBox.querySelector("img");
      if (i && i.src) return { kind: "qrcode-box-img", data: i.src };
    }
    return null;
  });

  if (qr && qr.data && qr.data.startsWith("data:image")) {
    const path = join(OUT, "login-qr.png");
    writeFileSync(path, Buffer.from(qr.data.split(",")[1], "base64"));
    log({ ev: "qr", kind: qr.kind, path });
  } else {
    log({ ev: "qr", kind: "none", src: qr && qr.data ? String(qr.data).slice(0, 100) : "" });
  }

  // 2) 轮询等待登录（最长 15 分钟）
  let logged = false;
  for (let i = 0; i < 90; i++) {
    await page.waitForTimeout(10000);
    const cookie = await page.evaluate(() => document.cookie.includes("web_session"));
    if (cookie) {
      logged = await isLoggedIn();
      if (logged) break;
    }
    if (i % 6 === 0) log({ ev: "waiting", sec: (i + 1) * 10, cookie });
  }
  log({ ev: "login", logged });
  if (!logged) {
    log({ ev: "abort", reason: "login timeout" });
    process.exit(2);
  }

  // 3) 重新访问笔记，写入历史浏览
  await page.goto(NOTE_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(4000);
  log({
    ev: "note",
    title: await page.title(),
    h1: await page.evaluate(
      () =>
        Array.from(document.querySelectorAll("h1,.note-content .title,#detail-title"))
          .map((e) => e.textContent.trim())
          .filter((t) => t && t !== "手机号登录")[0] || "",
    ),
  });

  // 4) 点点
  await page.goto("https://www.xiaohongshu.com/ai_chat", {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  });
  await page.waitForTimeout(4000);

  await page.locator("button.ai-input-action-btn").first().click();
  await page.waitForTimeout(1000);
  await page
    .locator(".ai-input-action-dropdown .dropdown-item")
    .filter({ hasText: "上传笔记" })
    .first()
    .click();
  await page.waitForTimeout(1800);
  await page
    .locator(".xhs-ai-note-import-modal__tab")
    .filter({ hasText: "历史浏览" })
    .first()
    .click();
  await page.waitForTimeout(2000);

  const cards = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".xhs-ai-note-select-layer__checkbox")).map((cb, i) => {
      let box = cb,
        txt = "";
      for (let d = 0; d < 6 && box; d++) {
        box = box.parentElement;
        if (!box) break;
        const t = (box.innerText || "").trim();
        if (t.length > 6) {
          txt = t;
          break;
        }
      }
      const b = cb.getBoundingClientRect();
      return { i, x: Math.round(b.x), y: Math.round(b.y), text: txt.replace(/\n+/g, " | ").slice(0, 70) };
    }),
  );
  const hit = cards.find((c) => c.text.includes(TITLE_KEY));
  if (!hit) {
    log({ ev: "import", ok: false, cards: cards.slice(0, 6) });
    process.exit(3);
  }
  await page.mouse.click(hit.x + 6, hit.y + 6);
  await page.waitForTimeout(900);
  await page
    .locator(".xhs-ai-note-import-modal__btn")
    .filter({ hasText: "导入" })
    .first()
    .click();
  await page.waitForTimeout(2200);
  log({ ev: "import", ok: true, matched: hit.text });

  // 5) 发送文案
  const ta = page.locator('textarea:not([aria-hidden="true"])').last();
  await ta.click();
  await ta.fill("修正同音错别字，数字读音的用数值，按语义上下文更正行业英文缩写，最后输出口播文案，仅输出口播文稿");
  await page.waitForTimeout(500);
  await page.locator(".bottom-box-right-submit-button").first().click();
  log({ ev: "sent" });

  // 6) 等回答
  let text = "";
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(8000);
    const st = await page.evaluate(() => {
      const thinking = /正在思考|暂停生成/.test(document.body.innerText);
      const nodes = document.querySelectorAll(".ai-message-finished");
      const last = nodes[nodes.length - 1];
      return { thinking, text: last ? (last.innerText || "").trim() : "" };
    });
    if (!st.thinking && st.text.includes("口播文稿")) {
      text = st.text;
      break;
    }
    if (i % 3 === 0) log({ ev: "generating", sec: (i + 1) * 8 });
  }
  if (text) {
    const path = join(OUT, "answer.md");
    writeFileSync(path, text, "utf8");
    log({ ev: "answer", len: text.length, path, head: text.slice(0, 120) });
  } else {
    log({ ev: "answer", ok: false, reason: "no answer" });
  }
} catch (e) {
  log({ ev: "error", msg: String(e && e.message) });
} finally {
  await ctx.close();
  log({ ev: "done" });
}
