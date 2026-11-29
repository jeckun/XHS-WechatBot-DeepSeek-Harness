// 容器内：实时二维码页 + 登录后自动跑点点
// 访问 http://localhost:8080/qr —— 页面上的码每 2 秒从浏览器里取一次最新值
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync, appendFileSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:http";

// 清理上次进程留下的 profile 锁，否则 Chromium 拒绝启动
const PROFILE_DIR = "/pf/profile";
mkdirSync(PROFILE_DIR, { recursive: true });
for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
  try { rmSync(`${PROFILE_DIR}/${f}`, { force: true, recursive: true }); } catch {}
}

const NOTE_URL =
  "https://www.xiaohongshu.com/explore/6afd7975000000002b033c26?xsec_token=CBsuWFxFo1snre9WHB5NTvl-sIQOLzjzoTfMH2fm3_2yQ=&xsec_source=app_share";
const TITLE_KEY = "亚马逊产品线索多到根本选不完";
const OUT = "/pf/out";
const PORT = 8080;
mkdirSync(OUT, { recursive: true });

const log = (o) => {
  console.log(JSON.stringify(o));
  try { appendFileSync("/pf/out/flow.log", JSON.stringify(o) + "\n"); } catch {}
};

let latestQr = null;   // Buffer
let lastQrAt = 0;
let qrVersion = 0;     // 只在二维码内容真的变化时 +1
let qrChanges = [];    // 每次换码的时间戳，用于实测周期
let qrExpired = false; // 页面自己说这个码失效了
let loggedIn = false;
let phase = "waiting-login";

/** 实测换码周期（取最近几次间隔的中位数），未知返回 null */
function measuredIntervalSec() {
  if (qrChanges.length < 2) return null;
  const diffs = [];
  for (let i = 1; i < qrChanges.length; i++) diffs.push((qrChanges[i] - qrChanges[i - 1]) / 1000);
  diffs.sort((a, b) => a - b);
  return Math.round(diffs[Math.floor(diffs.length / 2)]);
}

// ---- 迷你 HTTP ----
const server = createServer((req, res) => {
  if (req.url.startsWith("/qr.png")) {
    if (!latestQr) { res.writeHead(503); res.end("no qr yet"); return; }
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
    res.end(latestQr);
    return;
  }
  if (req.url.startsWith("/status")) {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      phase,
      loggedIn,
      version: qrVersion,
      ageSec: Math.round((Date.now() - lastQrAt) / 1000),
      intervalSec: measuredIntervalSec(),
      expired: qrExpired,
    }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta charset="utf-8">
<title>小红书登录</title>
<style>
 body{font-family:-apple-system,"Segoe UI",sans-serif;background:#f6f6f6;margin:0;padding:24px;text-align:center}
 .card{background:#fff;max-width:420px;margin:0 auto;padding:24px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
 img{width:300px;height:300px;image-rendering:pixelated;border:1px solid #eee;border-radius:8px}
 .tip{color:#666;font-size:13px;line-height:1.8;margin-top:12px}
 .big{font-size:18px;font-weight:600;margin-bottom:8px}
 #age{font-size:14px;color:#0a7cff;margin-top:6px;min-height:20px}
 .warn{color:#d33}
</style>
<div class="card">
  <div class="big">用小红书 App 扫码登录</div>
  <img id="q" src="/qr.png?v=0">
  <div id="age">正在取码…</div>
  <div class="tip">二维码由小红书签发</div>
</div>
<script>
  let cur = 0;
  let ttl = 0;
  let finished = false;
  const img = document.getElementById('q');
  const age = document.getElementById('age');
  function showSuccess() {
    finished = true;
    document.body.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:center;height:100vh;' +
      'font-family:-apple-system,\\'Segoe UI\\',sans-serif;font-size:26px;font-weight:600;color:#0a7cff">' +
      '登录成功！</div>';
  }
  async function tick() {
    if (finished) return;
    try {
      const s = await (await fetch('/status')).json();
      if (s.loggedIn) { showSuccess(); return; }
      if (s.version !== cur) {
        cur = s.version;
        img.src = '/qr.png?v=' + cur;
        ttl = 60 - (s.ageSec || 0);
      } else {
        ttl = 60 - (s.ageSec || 0);
      }
      if (s.expired || ttl <= 0) {
        age.className = 'warn';
        age.textContent = '⚠️ 已过期，正在换新码…';
        return;
      }
      age.className = '';
      age.textContent = '请在 60 秒内扫码 · 剩余 ' + ttl + ' 秒';
    } catch (e) {
      age.textContent = '连接中断，请刷新页面';
    }
  }
  tick();
  setInterval(tick, 1000);
</script>`);
});
server.listen(PORT, "0.0.0.0", () => log({ ev: "http", url: `http://localhost:${PORT}/qr` }));

// ---- 浏览器 ----
const ctx = await chromium.launchPersistentContext("/pf/profile", {
  executablePath: "/usr/bin/chromium-browser",
  headless: false,
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--window-position=-32000,-32000"],
});
const page = ctx.pages()[0] || (await ctx.newPage());

// 优雅关闭：让 Chromium 把 cookie 落盘，否则重启后登录态会丢
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    log({ ev: "shutdown", sig });
    try { await ctx.close(); } catch {}
    process.exit(0);
  });
}

const state = () =>
  page.evaluate(() => {
    const hasQr = !!document.querySelector("img.qrcode-img");
    const hasLoginBtn = Array.from(document.querySelectorAll("button,div,span")).some(
      (e) => (e.textContent || "").trim() === "登录",
    );
    const expired = /已失效|二维码已过期|点击刷新|刷新二维码/.test(document.body.innerText);
    return { hasQr, hasLoginBtn, expired };
  });

async function grabQr() {
  try {
    const src = await page.evaluate(() => {
      const img = document.querySelector("img.qrcode-img");
      return img && img.src ? img.src : null;
    });
    if (src && src.startsWith("data:image")) {
      const buf = Buffer.from(src.split(",")[1], "base64");
      if (!latestQr || !buf.equals(latestQr)) {
        latestQr = buf;
        lastQrAt = Date.now();
        qrVersion++;
        qrChanges.push(lastQrAt);
        if (qrChanges.length > 6) qrChanges.shift();
      }
    }
  } catch {}
}

try {
  await page.goto("https://www.xiaohongshu.com/explore", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(5000);

  // 先判断是否已登录（容器 profile 可能已存有登录态）
  let st = await state();
  loggedIn = !st.hasQr && !st.hasLoginBtn;
  log({ ev: "initial", ...st, loggedIn });

  if (!loggedIn) {
    // 确保弹窗（必要时点一下登录）
    if (!st.hasQr) {
      await page.getByText("登录", { exact: true }).first().click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(2500);
    }
    await grabQr();
    log({ ev: "qr", ok: !!latestQr && latestQr.length > 0 });

    // 等待登录：每 2 秒刷新快照；到 55 秒强制换新码（不依赖页面上的"刷新"按钮）
    for (let i = 0; i < 300 && !loggedIn; i++) {
      await page.waitForTimeout(2000);
      st = await state();
      qrExpired = st.expired;
      if (!st.hasQr && !st.hasLoginBtn) { loggedIn = true; break; }

      const ageMs = Date.now() - lastQrAt;
      if (ageMs > 55000 || st.expired) {
        log({ ev: "qr_expiring", ageSec: Math.round(ageMs / 1000), pageExpired: st.expired });
        await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        await page.waitForTimeout(3000);
        // 重载后若弹窗没自动出现，点一次登录
        const s2 = await state();
        if (!s2.hasQr && s2.hasLoginBtn) {
          await page.getByText("登录", { exact: true }).first().click({ timeout: 4000 }).catch(() => {});
          await page.waitForTimeout(2000);
        }
        await grabQr();
        log({ ev: "qr_refresh", version: qrVersion, ok: !!latestQr });
        continue;
      }
      await grabQr();
      if (i % 15 === 0) log({ ev: "waiting", sec: i * 2, ...st, hasQrPng: !!latestQr });
    }
  }

  log({ ev: "login", ok: loggedIn });
  if (!loggedIn) { phase = "timeout"; }

  phase = "running";
  await page.goto(NOTE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);
  log({ ev: "note", title: await page.title() });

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
  if (!hit) { log({ ev: "import", ok: false, cards: cards.slice(0, 6) }); phase = "import-empty"; throw new Error("history list empty"); }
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
    const s = await page.evaluate(() => {
      const thinking = /正在思考|暂停生成/.test(document.body.innerText);
      const nodes = document.querySelectorAll(".ai-message-finished");
      const last = nodes[nodes.length - 1];
      return { thinking, text: last ? (last.innerText || "").trim() : "" };
    });
    if (!s.thinking && s.text.includes("口播文稿")) { text = s.text; break; }
    if (i % 3 === 0) log({ ev: "generating", sec: (i + 1) * 8 });
  }
  if (text) {
    writeFileSync(`${OUT}/answer.md`, text, "utf8");
    log({ ev: "answer", ok: true, len: text.length });
  } else {
    log({ ev: "answer", ok: false });
  }
  phase = "done";
} catch (e) {
  log({ ev: "error", msg: String(e?.message || e) });
  if (phase === "waiting-login") phase = "error";
} finally {
  // 保持进程存活：HTTP 服务继续提供二维码/状态，便于观察和人工介入
  log({ ev: "done", phase });
}
