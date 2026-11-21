// 登录：检测 + 出二维码 + 等待扫码（支持立即换码）
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const AI_CHAT = "https://www.xiaohongshu.com/ai_chat";
const EXPLORE = "https://www.xiaohongshu.com/explore";

/** 是否已登录：以点点页面能否出现输入框为准（cookie 与"登录"按钮都不可靠） */
export async function isLoggedIn(page) {
  try {
    await page.goto(AI_CHAT, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(3000);
    return await page.evaluate(
      () => !!document.querySelector('textarea:not([aria-hidden="true"])'),
    );
  } catch {
    return false;
  }
}

async function pageState(page) {
  return page.evaluate(() => {
    const hasQr = !!document.querySelector("img.qrcode-img");
    const hasLoginBtn = Array.from(document.querySelectorAll("button,div,span")).some(
      (e) => (e.textContent || "").trim() === "登录",
    );
    return { hasQr, hasLoginBtn };
  });
}

/** 打开登录弹窗并抓二维码图片（取页面里的 img，不是截屏） */
export async function captureLoginQr(page, outDir) {
  mkdirSync(outDir, { recursive: true });

  const here = page.url().includes("/explore");
  if (!here) await page.goto(EXPLORE, { waitUntil: "domcontentloaded", timeout: 45000 });

  let src = null;
  for (let attempt = 0; attempt < 6 && !src; attempt++) {
    await page.waitForTimeout(2000);
    src = await page.evaluate(() => {
      const img = document.querySelector("img.qrcode-img");
      return img && img.src ? img.src : null;
    });
    if (!src && attempt === 1) {
      await page.getByText("登录", { exact: true }).first().click({ timeout: 5000 }).catch(() => {});
    }
  }
  if (!src || !src.startsWith("data:image")) return null;

  const path = join(outDir, "qr.png");
  writeFileSync(path, Buffer.from(src.split(",")[1], "base64"));
  return path;
}

/** 强制换一张新码：整页重载 → 等二维码元素出现就抓（无固定等待） */
async function refreshQr(page, outDir, log, onQr) {
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});

  let src = null;
  try {
    await page.waitForSelector("img.qrcode-img", { timeout: 6000, state: "attached" });
  } catch {
    // 弹窗没自动出现，点一次登录
    await page.getByText("登录", { exact: true }).first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForSelector("img.qrcode-img", { timeout: 5000, state: "attached" }).catch(() => {});
  }
  src = await page.evaluate(() => {
    const img = document.querySelector("img.qrcode-img");
    return img && img.src ? img.src : null;
  });

  if (!src || !src.startsWith("data:image")) {
    log?.("auth.qr_refreshed", { ok: false });
    return null;
  }
  const path = join(outDir, "qr.png");
  writeFileSync(path, Buffer.from(src.split(",")[1], "base64"));
  log?.("auth.qr_refreshed", { ok: true });
  try { onQr?.(path); } catch {}
  return path;
}

/**
 * 确保已登录。
 * shouldRefresh() 由外部提供：过期或用户点了「刷新二维码」时返回 true，
 * 于是 2 秒内立刻换码，不用等固定周期。
 */
export async function ensureLogin(page, cfg, log, onQr, shouldRefresh) {
  if (await isLoggedIn(page)) {
    log?.("auth.already", {});
    return true;
  }

  const qrPath = await captureLoginQr(page, cfg.outDir);
  if (!qrPath) {
    log?.("auth.qr_failed", {});
    return false;
  }
  log?.("auth.qr_ready", { path: qrPath });
  try { onQr?.(qrPath); } catch {}

  const startedAt = Date.now();
  let lastRefreshAt = Date.now();

  for (;;) {
    await page.waitForTimeout(2000);

    const st = await pageState(page);
    if (!st.hasQr && !st.hasLoginBtn) {
      log?.("auth.success", { waitedSec: Math.round((Date.now() - startedAt) / 1000) });
      return true;
    }

    const want = typeof shouldRefresh === "function" ? shouldRefresh() : false;
    if (want && Date.now() - lastRefreshAt > 3000) {
      lastRefreshAt = Date.now();
      await refreshQr(page, cfg.outDir, log, onQr);
    }
  }
}
