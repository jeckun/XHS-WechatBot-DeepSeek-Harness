// HTTP 访问令牌：生成/读取、请求校验、限速
// 设计：所有 HTTP 路由默认要求令牌；令牌只存本地 data 目录，不进日志、不进仓库。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MIN_TOKEN_LEN = 16;
const COOKIE_NAME = "xd_token";

function digest(s) {
  return createHash("sha256").update(String(s)).digest();
}

/** 定时安全比较：先哈希，避免长度差异和逐字节时间差 */
export function tokenMatches(got, expected) {
  if (!got || !expected) return false;
  try {
    return timingSafeEqual(digest(got), digest(expected));
  } catch {
    return false;
  }
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

/** 令牌来源：?t= → Authorization: Bearer → cookie */
export function extractToken(req, url) {
  const q = url.searchParams.get("t");
  if (q) return { token: q, source: "query" };
  const h = String(req.headers.authorization || "");
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (m) return { token: m[1].trim(), source: "header" };
  const c = parseCookies(req.headers.cookie);
  if (c[COOKIE_NAME]) return { token: c[COOKIE_NAME], source: "cookie" };
  return { token: "", source: "none" };
}

/** 首次带 ?t= 访问后种下的 HttpOnly cookie；HTTP 环境不加 Secure，否则本机打不开 */
export function authCookie(token) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`;
}

/**
 * 读取或生成安装级令牌。
 * 优先级：显式 env > data/http-token 文件 > 新生成。
 * 生成的文件权限 0600；Windows 上靠 data 目录本身的用户 ACL。
 */
export function loadHttpToken(dataDir, envToken = process.env.XHS_HTTP_TOKEN) {
  const tokenPath = join(dataDir, "http-token");

  const persist = (t) => {
    try {
      mkdirSync(dirname(tokenPath), { recursive: true });
      writeFileSync(tokenPath, `${t}\n`, { mode: 0o600 });
    } catch {
      // 写不进去也不影响本次运行，只是下次重启会换新令牌
    }
  };

  const env = String(envToken || "").trim();
  if (env) {
    if (env.length < MIN_TOKEN_LEN) throw new Error("XHS_HTTP_TOKEN 太短（至少 16 字符）");
    persist(env);
    return env;
  }

  if (existsSync(tokenPath)) {
    try {
      const t = readFileSync(tokenPath, "utf8").trim();
      if (t.length >= MIN_TOKEN_LEN) return t;
      throw new Error(`令牌文件 ${tokenPath} 内容太短（至少 ${MIN_TOKEN_LEN} 字符）`);
    } catch (e) {
      if (e && String(e.message || "").includes("太短")) throw e;
      // 读失败：当成没有，重新生成
    }
  }

  const t = randomBytes(32).toString("base64url");
  persist(t);
  return t;
}

/** 简单的失败限速：同一 IP 在窗口内失败太多次就 429 */
export function createRateLimiter({ max = 10, windowMs = 5 * 60_000 } = {}) {
  const hits = new Map();

  function sweep(now) {
    if (hits.size < 1000) return;
    for (const [ip, v] of hits) if (now - v.start > windowMs) hits.delete(ip);
  }

  return {
    /** 记录一次失败并返回是否仍允许重试 */
    allow(ip) {
      const key = ip || "unknown";
      const now = Date.now();
      sweep(now);
      let v = hits.get(key);
      if (!v || now - v.start > windowMs) {
        v = { start: now, n: 0 };
        hits.set(key, v);
      }
      v.n += 1;
      return v.n <= max;
    },
    reset(ip) {
      hits.delete(ip || "unknown");
    },
  };
}
