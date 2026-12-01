// 登录模式：只负责出二维码并等待扫码，不处理业务
// 用途：切换账号时，生成一个干净的登录页
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { launchBrowser, closeBrowser } from "./browser.mjs";
import { ensureLogin } from "./auth.mjs";
import { createQrServer } from "./httpqr.mjs";
import { loadHttpToken } from "./http-auth.mjs";

const cfg = loadConfig();
const log = createLogger(join(cfg.dataDir, "logs"));
const httpToken = loadHttpToken(cfg.dataDir);

let ctx = null;
let server = null;

async function main() {
  server = createQrServer({
    port: cfg.httpPort,
    host: cfg.httpHost,
    token: httpToken,
    log: (e, x) => log.info(e, x),
    outDir: cfg.outDir,
  });
  const httpPort = await server.listen();
  log.info("login.http_ready", { httpPort, host: cfg.httpHost });

  const b = await launchBrowser(cfg, (e, x) => log.info(e, x));
  ctx = b.ctx;
  const page = b.page;

  server.setPhase("waiting-login");
  const ok = await ensureLogin(
    page,
    cfg,
    (e, x) => log.info(e, x),
    async (qrPath) => {
      try {
        server.setQr(readFileSync(qrPath));
      } catch {}
    },
    () => server.needsRefresh(),
  );

  if (ok) {
    server.setLoggedIn(true);
    log.info("login.ok", { hint: "登录成功，可以切回服务" });
  } else {
    log.error("login.failed", {});
  }

  // 保持存活，方便肉眼确认
  setInterval(() => {}, 1 << 30);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    log.info("login.shutdown", { sig });
    await closeBrowser(ctx, (e, x) => log.info(e, x));
    process.exit(0);
  });
}

main().catch(async (e) => {
  log.error("login.fatal", { msg: String(e?.message || e) });
  await closeBrowser(ctx, (e, x) => log.info(e, x));
  process.exit(1);
});
