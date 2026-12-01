// 配置派生：tail 状态文件必须跟随 dataDir，避免临时实例污染真实偏移
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";

function withEnv(patch, fn) {
  const old = {};
  for (const [k, v] of Object.entries(patch)) {
    old[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("tailStatePath 跟随 XHS_DATA_DIR", () => {
  withEnv({ XHS_DATA_DIR: "C:\\tmp\\xhs-data-test" }, () => {
    const cfg = loadConfig();
    assert.equal(cfg.tailStatePath, join("C:\\tmp\\xhs-data-test", "tail-state.json"));
  });
});

test("XHS_HTTP_HOST 覆盖监听地址", () => {
  withEnv({ XHS_HTTP_HOST: "0.0.0.0" }, () => {
    assert.equal(loadConfig().httpHost, "0.0.0.0");
  });
  assert.equal(loadConfig().httpHost, "127.0.0.1");
});
