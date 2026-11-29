// 容器内全链路（修正版）：出码后不再导航，避免把二维码刷失效
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";

const NOTE_URL =
  "https://www.xiaohongshu.com/explore/6afd7975000000002b033c26?xsec_token=CBsuWFxFo1snre9WHB5NTvl-sIQOLzjzoTfMH2fm3_2yQ=&xsec_source=app_share";
const TITLE_KEY = "亚马逊产品线索多到根本选不完";
const OUT = "/pf/out";
mkdirSync(OUT, { recursive: true });
const log = (o) => {
  console.log(JSON.stringify(o));
  try { appendFileSync("/pf/out/flow.log", JSON.stringify(o) + "\n"); } catch {}
};

const ctx = await chromium.launchPersistentContext("/pf/profile", {
  executablePath: "/usr/bin/chromium-browser",
  headless: false,
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--window-position=-32000,-32000"],
});
const page = ctx.pages()[0] || (await ctx.newPage());

/** 当前页是否已登录：登录弹窗消失 + 出现个人主页入口 */
async function pageLoggedIn() {
  return await page.evaluate(() => {
    const hasQr = !!document.querySelector("img.qrcode-img");
    const hasProfile = !!document.querySelector('a[href*="/user/profile"]');
    const hasLoginBtn = Array.from(document.querySelectorAll("button,div,span")).some(
      (e) => (e.textContent || "").trim() === "登录",
    );
    return { hasQr, hasProfile, hasLoginBtn };
  });
}

try {
  await page.goto("https://www.xiaohongshu.com/explore", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(5000);

  // 出码：最多尝试 6 轮，必要时点一次「登录」
  let qrSrc = null;
  for (let attempt = 0; attempt < 6 && !qrSrc; attempt++) {
    if (attempt === 1) {
      await page
        .getByText("登录", { exact: true })
        .first()
        .click({ timeout: 5000 })
        .catch(() => {});
      await page.waitForTimeout(2000);
    }
    qrSrc = await page.evaluate(() => {
      const img = document.querySelector("img.qrcode-img");
      return img && img.src ? img.src : null;
    });
    if (!qrSrc) await page.waitForTimeout(2000);
  }
  if (qrSrc && qrSrc.startsWith("data:image")) {
    writeFileSync(`${OUT}/qr.png`, Buffer.from(qrSrc.split(",")[1], "base64"));
    log({ ev: "qr", ok: true, path: `${OUT}/qr.png` });
  } else {
    log({ ev: "qr", ok: false, note: "no qr element found" });
  }

  // 只轮询页面状态，绝不主动导航；过期才刷新
  let logged = false;
  for (let i = 0; i < 120; i++) {
    await page.waitForTimeout(5000);
    const st = await pageLoggedIn();
    const expired = await page.evaluate(() =>
      /已失效|二维码已过期|点击刷新|刷新二维码/.test(document.body.innerText),
    );
    if (!st.hasQr && !st.hasLoginBtn) { logged = true; break; }
    if (expired) {
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForTimeout(3000);
      const src2 = await page.evaluate(() => {
        const img = document.querySelector("img.qrcode-img");
        return img && img.src ? img.src : null;
      });
      if (src2 && src2.startsWith("data:image")) {
        writeFileSync(`${OUT}/qr.png`, Buffer.from(src2.split(",")[1], "base64"));
        log({ ev: "qr_refresh", ok: true });
      } else {
        log({ ev: "qr_refresh", ok: false });
      }
      continue;
    }
    if (i % 6 === 0) log({ ev: "waiting", sec: (i + 1) * 5, ...st, expired });
  }
  log({ ev: "login", ok: logged });
  if (!logged) {
    log({ ev: "abort", reason: "login timeout" });
    process.exit(2);
  }

  // 笔记 → 历史浏览
  await page.goto(NOTE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);
  log({ ev: "note", title: await page.title() });

  // 点点
  await page.goto("https://www.xiaohongshu.com/ai_chat", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4500);

  await page.locator("button.ai-input-action-btn").first().click();
  await page.waitForTimeout(1200);
  await page.locator(".ai-input-action-dropdown .dropdown-item").filter({ hasText: "上传笔记" }).first().click();
  await page.waitForTimeout(2000);
  await page.locator(".xhs-ai-note-import-modal__tab").filter({ hasText: "历史浏览" }).first().click();
  await page.waitForTimeout(2500);

  const cards = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".xhs-ai-note-select-layer__checkbox")).map((cb, i) => {
      let box = cb, txt = "";
      for (let d = 0; d < 6 && box; d++) {
        box = box.parentElement;
        if (!box) break;
        const t = (box.innerText || "").trim();
        if (t.length > 6) { txt = t; break; }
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
  await page.waitForTimeout(1000);
  await page.locator(".xhs-ai-note-import-modal__btn").filter({ hasText: "导入" }).first().click();
  await page.waitForTimeout(2500);
  log({ ev: "import", ok: true, matched: hit.text });

  const ta = page.locator('textarea:not([aria-hidden="true"])').last();
  await ta.click();
  await ta.fill("修正同音错别字，数字读音的用数值，按语义上下文更正行业英文缩写，最后输出口播文案，仅输出口播文稿");
  await page.waitForTimeout(500);
  await page.locator(".bottom-box-right-submit-button").first().click();
  log({ ev: "sent" });

  let text = "";
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(8000);
    const st = await page.evaluate(() => {
      const thinking = /正在思考|暂停生成/.test(document.body.innerText);
      const nodes = document.querySelectorAll(".ai-message-finished");
      const last = nodes[nodes.length - 1];
      return { thinking, text: last ? (last.innerText || "").trim() : "" };
    });
    if (!st.thinking && st.text.includes("口播文稿")) { text = st.text; break; }
    if (i % 3 === 0) log({ ev: "generating", sec: (i + 1) * 8 });
  }

  if (text) {
    writeFileSync(`${OUT}/answer.md`, text, "utf8");
    log({ ev: "answer", ok: true, len: text.length, path: `${OUT}/answer.md` });
  } else {
    log({ ev: "answer", ok: false });
  }
} catch (e) {
  log({ ev: "error", msg: String(e?.message || e) });
} finally {
  await ctx.close().catch(() => {});
  log({ ev: "done" });
}
