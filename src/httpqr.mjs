// 极简 HTTP：扫码页 + 状态页
// 页面行为：未登录显示二维码与倒计时；登录成功后整页替换为「登录成功！」
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "./catalog.mjs";

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function createQrServer({ port = 8080, log, outDir, inspect } = {}) {
  const state = {
    phase: "idle",
    loggedIn: false,
    qrPng: null,
    qrVersion: 0,
    qrAt: 0,
    ttlSec: 60,
    refreshAt: 0, // 手动请求刷新的时间戳
  };

  function html() {
    return `<!doctype html><meta charset="utf-8">
<title>小红书登录</title>
<style>
 body{font-family:-apple-system,"Segoe UI",sans-serif;background:#f6f6f6;margin:0;padding:24px;text-align:center}
 .card{background:#fff;max-width:420px;margin:0 auto;padding:24px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
 img{width:300px;height:300px;image-rendering:pixelated;border:1px solid #eee;border-radius:8px}
 .tip{color:#999;font-size:12px;margin-top:10px}
 .big{font-size:18px;font-weight:600;margin-bottom:10px}
 #age{font-size:14px;color:#0a7cff;margin-top:8px;min-height:20px}
 .warn{color:#d33}
</style>
<div class="card">
  <div class="big">用小红书 App 扫码登录</div>
  <img id="q" src="/qr.png" style="visibility:hidden">
  <div id="age">正在取码…</div>
  <div class="tip">
    <a href="#" id="refresh" style="color:#0a7cff">刷新二维码</a>
    <span style="color:#ccc">|</span>
    <span style="color:#999">二维码由小红书签发</span>
  </div>
</div>
<script>
  let cur = -1, finished = false;
  const img = document.getElementById('q'), age = document.getElementById('age');
  async function tick(){
    if (finished) return;
    try{
      const s = await (await fetch('/status')).json();
      if (s.loggedIn){
        finished = true;
        document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:-apple-system,\\'Segoe UI\\',sans-serif;font-size:26px;font-weight:600;color:#0a7cff">登录成功！</div>';
        return;
      }
      if (s.qrVersion !== cur){
        cur = s.qrVersion;
        img.src = '/qr.png?v=' + cur;
        img.style.visibility = 'visible';
      }
      const left = Math.max(0, s.ttlSec - s.ageSec);
      if (s.expired || left <= 0){ age.className='warn'; age.textContent='⚠️ 已过期，正在换新码…'; }
      else { age.className=''; age.textContent='请在 ' + s.ttlSec + ' 秒内扫码 · 剩余 ' + left + ' 秒'; }
    } catch(e){ age.textContent = '连接中断，请刷新页面'; }
  }
  document.getElementById('refresh').addEventListener('click', async (ev) => {
    ev.preventDefault();
    age.className = 'warn';
    age.textContent = '正在换新码…';
    try { await fetch('/refresh', { method: 'POST' }); } catch(e){}
  });
  tick(); setInterval(tick, 1000);
</script>`;
  }

  const server = createServer((req, res) => {
    // 调试：把当前页面状态 dump 出来（排查点点的对话框用）
    if (req.url.startsWith("/debug/")) {
      const u = new URL(req.url, "http://127.0.0.1");
      const kind = u.pathname.slice(7);
      void (async () => {
        try {
          const data = inspect ? await inspect(kind, u.searchParams) : { error: "inspect 未注入" };
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(JSON.stringify(data, null, 1));
        } catch (e) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: String(e?.message || e) }));
        }
      })();
      return;
    }
    // 文稿索引页
    if (req.url === "/docs" || req.url.startsWith("/docs?")) {
      const cat = outDir ? loadCatalog({ outDir }) : { items: [] };
      const rows = cat.items
        .map(
          (it) =>
            `<li><a href="/doc/${encodeURIComponent(it.id)}">${escapeHtml(it.title)}</a>` +
            `<div class="meta">${it.date} · ${escapeHtml(it.category || "（待分类）")} · ${it.chars} 字</div></li>`,
        )
        .join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>口播文稿</title>
<style>
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;padding:16px;background:#f7f7f7;color:#222}
h1{font-size:18px;margin:8px 0 16px}
ul{list-style:none;padding:0;margin:0}
li{background:#fff;border-radius:10px;padding:12px 14px;margin-bottom:10px;box-shadow:0 1px 4px rgba(0,0,0,.06)}
a{color:#0a7cff;text-decoration:none;font-size:15px;font-weight:600}
.meta{color:#999;font-size:12px;margin-top:6px}
</style>
<h1>口播文稿（${cat.items.length}）</h1><ul>${rows}</ul>`);
      return;
    }

    // 单篇文稿
    if (req.url.startsWith("/doc/")) {
      const id = decodeURIComponent(req.url.slice(5).split("?")[0]);
      const cat = outDir ? loadCatalog({ outDir }) : { items: [] };
      const item = cat.items.find((it) => it.id === id);
      const file = item ? join(outDir, item.file) : outDir ? join(outDir, `${id}.md`) : null;
      if (!file || !existsSync(file)) {
        res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<h1>文稿不存在</h1>");
        return;
      }
      const raw = readFileSync(file, "utf8");
      const body = raw.split(/^---\s*$/m).slice(1).join("---").trim();
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(item ? item.title : id)}</title>
<style>
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;padding:18px;background:#fff;color:#222;line-height:1.85;font-size:16px}
h1{font-size:19px;margin:0 0 6px}
.meta{color:#999;font-size:12px;margin-bottom:18px}
pre{white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0}
a.back{display:inline-block;margin-top:24px;color:#0a7cff;text-decoration:none;font-size:14px}
</style>
<h1>${escapeHtml(item ? item.title : id)}</h1>
<div class="meta">${item ? item.date + " · " + escapeHtml(item.category || "（待分类）") : ""}</div>
<pre>${escapeHtml(body)}</pre>
<a class="back" href="/docs">← 返回目录</a>`);
      return;
    }
    if (req.url.startsWith("/refresh")) {
      state.refreshAt = Date.now();
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, requestedAt: state.refreshAt }));
      return;
    }
    if (req.url.startsWith("/qr.png")) {
      if (!state.qrPng) { res.writeHead(503); res.end("no qr"); return; }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      res.end(state.qrPng);
      return;
    }
    if (req.url.startsWith("/status")) {
      const ageSec = state.qrAt ? Math.round((Date.now() - state.qrAt) / 1000) : 0;
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        phase: state.phase,
        loggedIn: state.loggedIn,
        qrVersion: state.qrVersion,
        ageSec,
        ttlSec: state.ttlSec,
        expired: state.qrAt > 0 && ageSec > state.ttlSec,
      }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    });
    res.end(html());
  });

  const api = {
    state,
    setQr(buffer) {
      state.qrPng = buffer;
      state.qrVersion += 1;
      state.qrAt = Date.now();
    },
    /** 是否该换新码：自然过期，或用户点了"刷新二维码" */
    needsRefresh() {
      if (!state.qrAt) return false;
      const agedOut = Date.now() - state.qrAt > state.ttlSec * 1000;
      const manual = state.refreshAt > state.qrAt;
      return agedOut || manual;
    },
    setLoggedIn(v) {
      state.loggedIn = v;
      if (v) state.phase = "logged-in";
    },
    setPhase(p) { state.phase = p; },
    listen() {
      return new Promise((resolve) => {
        server.listen(port, "0.0.0.0", () => {
          log?.("http.listen", { port });
          resolve();
        });
      });
    },
    close() { try { server.close(); } catch {} },
  };
  return api;
}
