// 手工模式：只启动浏览器并保持，不跑任何自动化逻辑
// 用途：登录失效、页面异常时，通过 VNC 手动操作
import { join } from "node:path";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { launchBrowser, closeBrowser } from "./browser.mjs";

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));

let ctx = null;

async function main() {
  const b = await launchBrowser(cfg, (e, x) => log.info(e, x));
  ctx = b.ctx;
  const page = b.page;
  await page.goto("https://www.xiaohongshu.com/explore", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  }).catch(() => {});
  log.info("manual.ready", { hint: "浏览器已就绪，请在 VNC 中操作；改完告知助手切回服务" });

  // 保持进程存活，不退出
  setInterval(() => {}, 1 << 30);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    log.info("manual.shutdown", { sig });
    await closeBrowser(ctx, (e, x) => log.info(e, x));
    process.exit(0);
  });
}

main().catch(async (e) => {
  log.error("manual.fatal", { msg: String(e?.message || e) });
  await closeBrowser(ctx, (e, x) => log.info(e, x));
  process.exit(1);
});
