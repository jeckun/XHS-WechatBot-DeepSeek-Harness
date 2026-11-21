# 对 dsh-clawbot 插件的本地补丁

`~/.dsh/profiles/desktop/node_modules/dsh-clawbot/index.js` 是第三方插件，本项目对它做了两处修改。
**插件升级或重装会覆盖这些补丁**，届时必须重新应用，否则采集链路或消息去噪会失效。

备份文件：同目录下 `index.js.bak-diag`、`index.js.bak-notifyfix`。

---

## 补丁 1：消息落盘（采集链路依赖它）

**位置**：`pollOnce()` 的消息循环内，`const text = describeIlinkMessage(m)` 之前。

```js
try { mkdirSync(STATE_DIR, { recursive: true }); appendFileSync(DEBUG_RAW_LOG, JSON.stringify(m) + '\n') } catch (e) {}
```

配套常量：

```js
const DEBUG_RAW_LOG = join(STATE_DIR, 'raw-debug.jsonl')
```

**作用**：把每条收到的微信消息原文追加到 `~/.dsh/clawbot/raw-debug.jsonl`。
xhs-dian 服务正是靠读这个文件获取链接，**没有它服务收不到任何消息**。

## 补丁 2：关闭"任务完成"通知（去噪）

**位置**：`ctx.on('agent/status', ...)` 中 `turnHasUser && ...` 分支开头。

```js
// [patch] 原实现漏了开关判断：即使用户关闭"任务完成后自动通知"仍会发送
if (!state.notifyOnComplete) {
  turnHasUser = false
  turnAgent = null
  lastUserText = ''
  lastAssistantText = ''
  return
}
```

**原因**：插件在每轮对话结束时**无条件**发「✅ 任务完成 / 任务: / 结果: / 耗时:」模板消息，
完全不检查 `notifyOnComplete`。用户在设置里把开关关到底也照样发，且「结果」字段会塞进整段回复，非常吵。

---

## 如何确认补丁还在

```powershell
Select-String -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-clawbot\index.js" `
  -Pattern "raw-debug.jsonl|\[patch\]"
```

两条都应命中。若只命中一条或都不命中，说明插件被覆盖，需按上文重新打补丁，然后重启 DSH。

## 重新打补丁后

必须**重启 DSH**（host 侧模块不热加载），补丁才生效。
