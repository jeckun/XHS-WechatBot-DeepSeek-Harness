// HTTP 安全收口：令牌、cookie、限速、调试接口移除、路径穿越
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createQrServer } from "../src/httpqr.mjs";
import { loadHttpToken, tokenMatches } from "../src/http-auth.mjs";

const TOKEN = "test-token-0123456789abcdef";

async function withServer(fn) {
  const outDir = mkdtempSync(join(tmpdir(), "xhs-http-"));
  const srv = createQrServer({ port: 0, host: "127.0.0.1", token: TOKEN, outDir });
  const port = await srv.listen();
  try {
    await fn({ base: `http://127.0.0.1:${port}`, srv });
  } finally {
    await srv.close();
    rmSync(outDir, { recursive: true, force: true });
  }
}

const bearer = { authorization: `Bearer ${TOKEN}` };

test("没有令牌：401，且带安全响应头", async () => {
  await withServer(async ({ base }) => {
    const r = await fetch(`${base}/status`);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.match(r.headers.get("content-security-policy") || "", /default-src 'self'/);
    assert.match(r.headers.get("cache-control") || "", /no-store/);
  });
});

test("错误令牌：401", async () => {
  await withServer(async ({ base }) => {
    const r = await fetch(`${base}/status?t=wrong-token`);
    assert.equal(r.status, 401);
  });
});

test("?t= 首次访问：种 HttpOnly cookie 并 302 去掉令牌", async () => {
  await withServer(async ({ base }) => {
    const r = await fetch(`${base}/status?t=${encodeURIComponent(TOKEN)}`, { redirect: "manual" });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), "/status");
    const setCookie = r.headers.get("set-cookie") || "";
    assert.match(setCookie, /xd_token=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);

    const cookie = setCookie.split(";")[0];
    const r2 = await fetch(`${base}/status`, { headers: { cookie } });
    assert.equal(r2.status, 200);
    const st = await r2.json();
    assert.equal(st.phase, "idle");
  });
});

test("Bearer 令牌可访问 /qr.js 与 /docs", async () => {
  await withServer(async ({ base }) => {
    const js = await fetch(`${base}/qr.js`, { headers: bearer });
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") || "", /javascript/);

    const docs = await fetch(`${base}/docs`, { headers: bearer });
    assert.equal(docs.status, 200);
    assert.match(await docs.text(), /口播文稿/);
  });
});

test("/debug/* 已移除：带令牌也 404", async () => {
  await withServer(async ({ base }) => {
    const r = await fetch(`${base}/debug/eval?code=1`, { headers: bearer });
    assert.equal(r.status, 404);
  });
});

test("/doc/:id 不再回退拼路径：路径穿越 404", async () => {
  await withServer(async ({ base }) => {
    for (const p of ["/doc/..%2f..%2fREADME", "/doc/%2e%2e%2f%2e%2e%2fREADME"]) {
      const r = await fetch(base + p, { headers: bearer });
      assert.equal(r.status, 404, p);
    }
  });
});

test("/refresh 只允许 POST", async () => {
  await withServer(async ({ base }) => {
    const g = await fetch(`${base}/refresh`, { headers: bearer });
    assert.equal(g.status, 405);
    assert.equal(g.headers.get("allow"), "POST");

    const p = await fetch(`${base}/refresh`, { method: "POST", headers: bearer });
    assert.equal(p.status, 200);
  });
});

test("同一 IP 连续失败达到上限后返回 429", async () => {
  await withServer(async ({ base }) => {
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${base}/status`);
      assert.equal(r.status, 401, `第 ${i + 1} 次`);
    }
    const blocked = await fetch(`${base}/status`);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "300");
  });
});

test("loadHttpToken：本地生成、幂等、可被 env 覆盖", () => {
  const dir = mkdtempSync(join(tmpdir(), "xhs-token-"));
  try {
    const a = loadHttpToken(dir, "");
    assert.ok(a.length >= 16);
    assert.ok(existsSync(join(dir, "http-token")));
    assert.equal(loadHttpToken(dir, ""), a);

    const b = loadHttpToken(dir, "env-token-0123456789");
    assert.equal(b, "env-token-0123456789");
    assert.equal(readFileSync(join(dir, "http-token"), "utf8").trim(), b);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tokenMatches：正确/错误/空值", () => {
  assert.equal(tokenMatches("abc", "abc"), true);
  assert.equal(tokenMatches("abc", "abd"), false);
  assert.equal(tokenMatches("", "abc"), false);
  assert.equal(tokenMatches(undefined, "abc"), false);
});
