# xhs-dian — 微信链接 → 小红书口播文案 自动化

## 目标

微信 ClawBot 收到小红书链接后，**不要求实时**，由常驻服务在每天固定时间批量处理：
逐条打开笔记 → 点点生成口播文案 → 存盘 → 回传微信概要。

## 运行形态

本机 Docker Desktop，Linux 容器。容器内自带 Chromium，**不使用宿主机 Tabbit**。

```
docker-compose
  xhs-dian      常驻：intake + scheduler + worker
  novnc (可选)  仅调试/登录时开启
volumes
  /data/browser-profile   登录态持久化
  /data/queue.db          队列与状态
  /data/out               文案输出（宿主机可读）
```

## 组件

| 组件 | 职责 |
|---|---|
| `intake` | 收链接。adapter: `ilink`（自轮询，默认）/ `file`（读 DSH 落盘） |
| `queue` | SQLite：状态机 + 重试计数 + 去重（noteId） |
| `auth` | 登录态检查；失效时截二维码并推送 |
| `worker` | 逐条执行点点五步，提取文案 |
| `notifier` | 回传微信；异常告警 |
| `scheduler` | 每天 HH:MM 触发一次批处理 |

## 状态机

```
pending → processing → done
                     ↘ retry(≤2) → processing
                     ↘ deferred        (配额类，顺延次日)
                     ↘ needs_login     (登录类，整批暂停)
                     ↘ failed          (永久类，跳过)
```

## 失败分类（按页面文案识别，点点无 API）

| 类别 | 判定依据 | 策略 |
|---|---|---|
| 瞬时/UI | 元素超时、点击被拦截 | 重试 ≤2 次 |
| 配额 | "次数""上限""稍后再试" | 立即 `deferred`，不重试 |
| 登录 | 未登录、会话失效 | 截二维码推送，整批暂停 |
| 永久 | 笔记删除、标题匹配不到 | `failed`，跳过 |

## 点点五步（已验证）

1. 打开笔记页（写入「历史浏览」）
2. 切 `https://www.xiaohongshu.com/ai_chat`
3. `button.ai-input-action-btn` → `.ai-input-action-dropdown .dropdown-item`（上传笔记）
4. `.xhs-ai-note-import-modal__tab`（历史浏览）→ **按标题匹配卡片** → `.xhs-ai-note-import-modal__btn`（导入）
5. `textarea:not([aria-hidden="true"])` 填提示词 → `.bottom-box-right-submit-button`

提示词默认值见 `src/config.mjs` 的 `DEFAULT_PROMPT`：

```
修正同音错别字，数字读音的用数值，按语义上下文更正行业英文缩写，最后输出口播文案，仅输出口播文稿
```

即：点点先按笔记生成口播稿，再纠正语音识别造成的同音错别字、把读出来的数字写成数值、
按语义还原行业英文缩写（如 ASIN、ROI 之类），最后只输出口播文稿（不要修改说明）。

结果：`.ai-message-finished` 最后一个节点的 `innerText`。

## HTTP 暴露面（v1.50 起）

- 默认只监听 `127.0.0.1`；Docker 端口也只映射到宿主机回环地址。
- 扫码页、`/docs`、`/status`、`/qr.png` 等所有路由都要求访问令牌；令牌存 `data/http-token`，首次访问用 `?t=` 换 HttpOnly cookie 后跳转去掉令牌。
- `/debug/*` 全部移除（包括可在登录态页面执行 JS 的 `/debug/eval`）；`/doc/:id` 只接受 catalog 里的 id，不再回退拼路径。
- `/refresh` 只允许 POST；未授权请求有 10 次/5 分钟/IP 限速；页面带 CSP、`X-Frame-Options`、`Referrer-Policy` 等响应头。
- 网页版 VNC 默认关闭；开启时 x11vnc 只监听容器回环，Compose 也只映射宿主机 `127.0.0.1`。
- 局域网访问必须显式开启：`XHS_HTTP_HOST=0.0.0.0`、Compose 端口改回 `"8080:8080"`、设置 `XHS_PUBLIC_URL`；此时微信登录通知里的链接带令牌。

## 已知陷阱

- **两个 `textarea[placeholder="发消息..."]`**：第一个 `aria-hidden="true"` 是隐藏搜索框，点到会卡 30 秒。必须用 `:not([aria-hidden="true"])`。
- **历史浏览不要盲选第一条**：必须按标题匹配，否则多任务时会取错笔记。
- **导出按钮会混入正文**：`复制` 二字来自按钮，需剔除；末尾两个"推荐问题"也要剔除。
- **点点追加的点评**与口播正文要分开存，别混进素材。

## 节奏与配额

- 每条间隔 3–5 分钟随机抖动
- 单次上限 10 条（可配）
- 点点配额是**账号级**，与人工使用共享
- 建议时段：09:00 或 13:30

## 登录

- 持久化 `/data/browser-profile`，正常情况无需重复登录
- 失效检测：直接调 `www.xiaohongshu.com/user/me` 看返回，不靠页面按钮
- 失效处理：打开登录弹窗 → 截二维码 → 推送微信 → 轮询等待 ≤10 分钟 → 超时则本轮跳过
- noVNC（6080）仅作兜底，处理滑块等必须人工的环节

## 尚未决定

- intake 默认 `ilink`；若选 `ilink`，需停用 DSH ClawBot 的轮询以免抢 cursor
