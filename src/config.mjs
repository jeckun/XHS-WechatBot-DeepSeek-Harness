// 配置：默认值 + config.json + 环境变量覆盖
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = process.env.USERPROFILE || process.env.HOME || homedir();

/**
 * 提交给「点点」的提示词（唯一来源，勿在别处另写一份）。
 * 点点先按笔记生成口播稿，再纠正同音错别字、把读出来的数字写成数值、
 * 按上下文还原行业英文缩写，最后只输出口播文稿（不要修改说明）。
 */
export const DEFAULT_PROMPT =
  "修正同音错别字，数字读音的用数值，按语义上下文更正行业英文缩写，最后输出口播文案，仅输出口播文稿";

export const DEFAULTS = {
  dataDir: join(ROOT, "data"),
  profileDir: join(ROOT, "profile"),
  outDir: join(ROOT, "out"),

  // 消息来源（只读 DSH 插件写的调试日志，绝不写、不轮询 iLink）
  rawDebugPath: join(HOME, ".dsh", "clawbot", "raw-debug.jsonl"),
  tailStatePath: "",      // 留空则由 loadConfig 放到 dataDir 下，跟随 XHS_DATA_DIR 走
  pollSec: 5,             // 空闲时检查新消息的间隔（秒）
  fromStart: false,       // 首次启动是否从头读；false = 只处理启动后的新消息

  // 浏览器
  chromeChannel: "chrome",        // 用本机已装 Chrome；容器里改 "chromium"
  chromeExecutable: process.env.XHS_CHROME_EXEC || "", // 容器内 /usr/bin/chromium-browser
  headless: false,                // 必须 false：headless 会被小红书风控拦截(300012)
  windowPosition: process.env.XHS_WINDOW_POS || "0,0", // 0,0 才能被 VNC 看到；要隐藏就设 "-32000,-32000"
  viewport: {
    width: Number(process.env.XHS_VIEWPORT_W || 1280),
    height: Number(process.env.XHS_VIEWPORT_H || 720),
  },
  prompt: DEFAULT_PROMPT,           // 点点提示词（见上方 DEFAULT_PROMPT）
  answerTimeoutSec: 300,          // 等待点点出结果的超时

  // 运行循环
  batchSize: 5,          // 单批最多处理几条
  batchCooldownMin: 8,   // 批间静默最短（分钟）
  batchCooldownMax: 16,  // 批间静默最长（分钟），取区间内随机
  itemDelayMin: 2,       // 批内每条之间最小间隔（分钟）
  itemDelayMax: 5,       // 批内每条之间最大间隔（分钟）
  quotaBackoffMin: 30,   // 真配额用完后暂停重排的退避时长（分钟），防止顺延→重排空转

  // 通知
  quietStartHour: 22,    // 静默时段开始（含）
  quietEndHour: 8,       // 静默时段结束（不含）
  qrResendMin: 10,       // 二维码重发间隔

  // 登录
  loginPollSec: 10,      // 轮询登录态间隔
  qrRefreshSec: 90,      // 二维码刷新间隔（过期重截）

  // 通知（只读 DSH 的 state.json，绝不轮询 iLink）
  dshHome: join(HOME, ".dsh"),
  notifyEnabled: true,
  httpHost: process.env.XHS_HTTP_HOST || "127.0.0.1", // 默认只监听本机；要在局域网访问必须显式改
  httpPort: 8080,          // 扫码页端口
  publicUrl: process.env.XHS_PUBLIC_URL || "", // 扫码页对外地址（局域网模式才需要）

  // 重试
  maxUiRetries: 2,
};

export function loadConfig(overrides = {}) {
  let fileCfg = {};
  const p = join(ROOT, "config.json");
  if (existsSync(p)) {
    try {
      fileCfg = JSON.parse(readFileSync(p, "utf8"));
    } catch (e) {
      throw new Error(`config.json 解析失败: ${e.message}`);
    }
  }
  const env = {};
  if (process.env.XHS_DATA_DIR) env.dataDir = process.env.XHS_DATA_DIR;
  if (process.env.XHS_OUT_DIR) env.outDir = process.env.XHS_OUT_DIR;
  if (process.env.XHS_RAW_DEBUG) env.rawDebugPath = process.env.XHS_RAW_DEBUG;
  if (process.env.XHS_PROFILE_DIR) env.profileDir = process.env.XHS_PROFILE_DIR;
  if (process.env.XHS_FROM_START) env.fromStart = process.env.XHS_FROM_START === "1";
  if (process.env.XHS_POLL_SEC) env.pollSec = Number(process.env.XHS_POLL_SEC);
  if (process.env.XHS_NOTIFY) env.notifyEnabled = process.env.XHS_NOTIFY === "1";
  if (process.env.XHS_HTTP_PORT) env.httpPort = Number(process.env.XHS_HTTP_PORT);
  if (process.env.XHS_HTTP_HOST) env.httpHost = process.env.XHS_HTTP_HOST;
  const merged = { ...DEFAULTS, ...fileCfg, ...env, ...overrides };
  if (!merged.tailStatePath) merged.tailStatePath = join(merged.dataDir, "tail-state.json");
  return merged;
}

/** 当前是否处于静默时段（不发主动消息） */
export function isQuietHours(cfg, date = new Date()) {
  const h = date.getHours();
  const { quietStartHour: s, quietEndHour: e } = cfg;
  return s <= e ? h >= s && h < e : h >= s || h < e;
}
