// 浏览器生命周期：启动 / 清理锁 / 优雅关闭
import { chromium } from "playwright-core";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * 启动持久化浏览器。
 * 重要：必须 headed（headless 会被小红书风控拦截 300012）；
 * 容器里靠 Xvfb 提供虚拟屏，窗口坐标移到屏幕外，用户看不到。
 */
export async function launchBrowser(cfg, log) {
  mkdirSync(cfg.profileDir, { recursive: true });

  // 清理上次进程残留的锁，否则 Chromium 拒绝启动
  for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
    try { rmSync(join(cfg.profileDir, f), { force: true, recursive: true }); } catch {}
  }

  const opts = {
    headless: false,
    viewport: cfg.viewport,
    locale: "zh-CN",
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
      `--window-position=${cfg.windowPosition}`,
      `--window-size=${cfg.viewport.width},${cfg.viewport.height}`,
    ],
  };

  // 容器里用镜像自带的 Chromium；Windows 本地用已安装的 Chrome
  if (cfg.chromeExecutable && existsSync(cfg.chromeExecutable)) {
    opts.executablePath = cfg.chromeExecutable;
  } else if (cfg.chromeChannel) {
    opts.channel = cfg.chromeChannel;
  }

  const ctx = await launchWithRetry(cfg.profileDir, opts, log);
  const page = ctx.pages()[0] || (await ctx.newPage());
  log?.("browser.launched", { executable: opts.executablePath || opts.channel || "bundled" });
  return { ctx, page };
}

async function launchWithRetry(profileDir, opts, log, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await chromium.launchPersistentContext(profileDir, opts);
    } catch (e) {
      lastErr = e;
      log?.("browser.launch_failed", { attempt: i + 1, msg: String(e?.message || e).slice(0, 200) });
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr;
}

/** 优雅关闭：让 Chromium 把 cookie 落盘，否则重启后登录态会丢 */
export async function closeBrowser(ctx, log) {
  if (!ctx) return;
  try {
    await ctx.close();
    log?.("browser.closed", { graceful: true });
  } catch (e) {
    log?.("browser.close_failed", { msg: String(e?.message || e) });
  }
}
