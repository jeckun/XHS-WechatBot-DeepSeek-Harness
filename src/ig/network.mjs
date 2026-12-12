// Ins 外网可用性预检
// 用户网络需要代理/VPN 才能访问 Ins；没开时任务要排队，不能直接判定失败。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * 轻量探测：拉 instagram.com/robots.txt（约 6KB，不触发登录墙）。
 * ok=false 表示外网不通，原因写进 reason（timeout / dns / refused ...）。
 */
export async function checkIgNetwork(cfg) {
  const timeoutMs = Math.max(2000, Number(cfg.igNetTimeoutSec || 8) * 1000);
  const url = cfg.igCheckUrl || "https://www.instagram.com/robots.txt";
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      headers: { "user-agent": UA, "cache-control": "no-cache" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    // 4xx 也说明网络是通的（只是路径/权限问题），只有 5xx/异常算不可用
    const ok = r.status < 500;
    return { ok, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    const name = String(e?.name || "");
    const msg = String(e?.message || e);
    const reason = /timeout|aborted/i.test(`${name} ${msg}`)
      ? "timeout"
      : /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)
        ? "dns"
        : /ECONNREFUSED/i.test(msg)
          ? "refused"
          : "unreachable";
    return { ok: false, reason, msg: msg.slice(0, 160), ms: Date.now() - t0 };
  }
}

export function igNetStatePath(cfg) {
  return join(cfg.dataDir, "ig-net.json");
}

export function loadIgNetState(cfg) {
  const fallback = { backoffUntil: 0, lastNotifyAt: 0, checkedAt: 0, ok: null };
  try {
    const j = JSON.parse(readFileSync(igNetStatePath(cfg), "utf8"));
    return { ...fallback, ...j };
  } catch {
    return fallback;
  }
}

export function saveIgNetState(cfg, state) {
  try {
    mkdirSync(dirname(igNetStatePath(cfg)), { recursive: true });
    writeFileSync(igNetStatePath(cfg), JSON.stringify(state), "utf8");
  } catch {}
}
