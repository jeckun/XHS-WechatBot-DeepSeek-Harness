// 清单 url：新采集写入，旧调用不带 url 时也不能把已有链接冲掉
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCatalog, upsertItem } from "../src/catalog.mjs";

function withOutDir(fn) {
  const outDir = mkdtempSync(join(tmpdir(), "xhs-catalog-"));
  try {
    return fn({ outDir });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

test("upsertItem 记录原始链接并落盘", () => {
  withOutDir((cfg) => {
    upsertItem(cfg, {
      title: "标题",
      file: "标题.md",
      date: "2026-12-10",
      chars: 10,
      category: "测试",
      url: "https://xhslink.com/o/abc",
    });
    const cat = loadCatalog(cfg);
    assert.equal(cat.items[0].url, "https://xhslink.com/o/abc");
  });
});

test("再次更新不带 url 时保留已有链接", () => {
  withOutDir((cfg) => {
    upsertItem(cfg, {
      title: "标题",
      file: "标题.md",
      date: "2026-12-10",
      chars: 10,
      url: "https://xhslink.com/o/abc",
    });
    upsertItem(cfg, {
      title: "标题",
      file: "标题.md",
      date: "2026-12-11",
      chars: 20,
      category: "测试",
    });
    const cat = loadCatalog(cfg);
    assert.equal(cat.items.length, 1);
    assert.equal(cat.items[0].url, "https://xhslink.com/o/abc");
  });
});
