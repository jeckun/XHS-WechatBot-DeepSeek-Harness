// IG 任务：采集 → 画像 → 落盘
import { collectIgProfile, IgCollectError } from "./collect.mjs";
import { analyzeIgProfile, analyzeWithLlm } from "./analyze.mjs";
import { saveIgRecord, readIgRaw } from "./catalog.mjs";
import { igUsernameFromTask } from "./url.mjs";

/**
 * 处理一条 Ins 博主任务。
 * 返回 { ok, path, item, errorKind, errorMsg }
 * errorKind: network（外网不通，服务会排队重试）/ permanent（账号不可读）/ ui
 */
export async function processIgTask(page, task, cfg, log) {
  const username = igUsernameFromTask(task);
  if (!username) {
    return { ok: false, errorKind: "permanent", errorMsg: "链接里没有 Ins 用户名" };
  }
  const t0 = Date.now();
  log?.("ig.begin", { id: task.id, username });

  try {
    const raw = await collectIgProfile(page, username, cfg, log);
    const analysis = await analyzeIgProfile(cfg, raw, log);
    const saved = saveIgRecord(cfg, raw, analysis);
    log?.("ig.saved", {
      id: task.id,
      username,
      path: saved.path,
      videos: raw.videos.length,
      by: analysis.by,
      ms: Date.now() - t0,
    });
    return { ok: true, path: saved.path, item: saved.item, analysis };
  } catch (e) {
    const kind = e instanceof IgCollectError ? e.igKind : "ui";
    log?.("ig.failed", { id: task.id, username, kind, msg: String(e?.message || e).slice(0, 200) });
    return { ok: false, errorKind: kind, errorMsg: String(e?.message || e).slice(0, 200) };
  }
}

/** 用已落盘的原始数据重跑画像（换模型/改提示词后不必重新采集）
 *  注意：这里不用规则版兜底 —— 模型失败就抛错，避免把已有画像覆盖成降级版 */
export async function reanalyzeIgProfile(cfg, username, log) {
  const raw = readIgRaw(cfg, username);
  if (!raw) throw new Error(`找不到 ${username}.json，先采集一次`);
  const analysis = await analyzeWithLlm(cfg, raw, log);
  return saveIgRecord(cfg, raw, analysis);
}
