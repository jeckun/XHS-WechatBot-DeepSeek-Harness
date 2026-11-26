// 微信通知：只读 DSH 的 state.json 取凭证，发文本消息
// 设计原则：绝不写 DSH 文件、绝不轮询 iLink（不与 ClawBot 插件抢 cursor）
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { isQuietHours } from "./config.mjs";
import { wellFormed } from "./title.mjs";

export function readDshState(dshHome) {
  try {
    return JSON.parse(readFileSync(join(dshHome, "clawbot", "state.json"), "utf8"));
  } catch {
    return null;
  }
}

function authHeaders(token) {
  const uin = String(Math.floor(Math.random() * 1e10));
  return {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": uin,
    Authorization: `Bearer ${token}`,
  };
}

/**
 * 发一条微信文本。失败原因会返回，不抛异常（通知失败不该阻塞主流程）。
 * 静默时段（默认 22:00–08:00）直接跳过。
 */
export async function sendWechatText(cfg, text, log, opts = {}) {
  // force=true 时跳过静默时段（用于回应用户主动发来的指令）
  if (!opts.force && isQuietHours(cfg)) {
    log?.("notify.skip_quiet", {});
    return { ok: false, reason: "quiet_hours" };
  }
  const st = readDshState(cfg.dshHome);
  if (!st || !st.token) {
    log?.("notify.no_token", {});
    return { ok: false, reason: "no_token" };
  }
  if (!st.contextToken) {
    log?.("notify.no_context_token", {});
    return { ok: false, reason: "no_context_token" };
  }

  const base = String(st.baseUrl || "https://ilinkai.weixin.qq.com").replace(/\/+$/, "");
  // 最后一道防线：即使上游混进孤立代理项，也只显示 �，不让整条消息被 iLink 拒绝。
  const safeText = wellFormed(text);
  const body = JSON.stringify({
    msg: {
      from_user_id: "",
      to_user_id: st.scannedUser,
      client_id: `xd-${randomBytes(6).toString("hex")}`,
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text: safeText } }],
      context_token: st.contextToken,
    },
    base_info: { channel_version: "clawbot/1.0" },
  });

  try {
    const r = await fetch(`${base}/ilink/bot/sendmessage`, {
      method: "POST",
      headers: authHeaders(st.token),
      body,
      signal: AbortSignal.timeout(20000),
    });
    const txt = await r.text();
    let j = {};
    try { j = JSON.parse(txt); } catch {}
    const rets = [j.ret, j.errcode].filter((n) => typeof n === "number");
    const bad = rets.some((n) => n !== 0);
    const ok = r.status === 200 && !bad;
    if (!ok) {
      const tokenStale = rets.includes(-2) || /prepare failed/i.test(String(j.errmsg || ""));
      log?.("notify.failed", { status: r.status, ret: j.ret, errcode: j.errcode, errmsg: j.errmsg, tokenStale });
      return { ok: false, reason: tokenStale ? "token_stale" : "ilink_error", ret: j.ret };
    }
    log?.("notify.sent", { len: safeText.length });
    return { ok: true };
  } catch (e) {
    log?.("notify.error", { msg: String(e?.message || e) });
    return { ok: false, reason: "network" };
  }
}
