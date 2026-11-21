# xhs-dian 实施方案 v2（file 模式，零冲突）

> 原则：**只读 DSH 的数据，绝不与它争抢任何资源**。
> 冲突面清零 → 结构简单 → 好排查。

## 1. 数据流（单向）

```
微信 → 腾讯 iLink → DSH ClawBot 插件（唯一的轮询者）
                        │
                        ├─ 写 ~/.dsh/clawbot/raw-debug.jsonl   ← 我们只读
                        └─ 写 ~/.dsh/clawbot/state.json        ← 我们只读（取 token 发消息）
                                    │
                            xhs-dian 服务
                                    │
              ┌─────────────────────┼──────────────────────┐
              ▼                     ▼                      ▼
         SQLite 队列           离屏浏览器             微信通知（sendmessage）
```

**关键约束**：DSH 必须常开、ClawBot 必须保持绑定。
**关键安全性**：我们从不调用 `getupdates`，不写任何 DSH 文件，不占 cursor。

## 2. 组件（6 个，全部单向）

| 组件 | 职责 | 读写 |
|---|---|---|
| `tail` | 跟踪 raw-debug.jsonl 新增行 | 只读 |
| `queue` | SQLite 状态机、去重 | 自有 |
| `auth` | 检查登录态、出二维码 | 自有 profile |
| `worker` | 点点五步 + 提取 | 自有 profile |
| `notifier` | 读 token 发文本 | 只读 DSH + 出站 HTTP |
| `scheduler` | 5 条 / 30 分钟循环 | — |

## 3. 运行循环

```
【空闲】每 5 秒检查 raw-debug.jsonl 是否有新行
   │
   ├─ 新行 → 解析出链接 → 入队（去重）
   ▼
【开工】
  1. 检查登录（cookie jar: web_session）
  2. 未登录：
       ├─ 有 context_token → 推二维码（文本+本地页面地址）→ 等待
       └─ 无 token → 静默等待，直到用户再次发消息
  3. 已登录：最新一条优先，其余按 id 升序（FIFO 清积压）
  4. 每批最多 5 条 → 静默 30 分钟 → 继续
  5. 队列空 → 回【空闲】
```

## 4. 通知（只发文本，不发图片）

**为什么不发二维码图片**：iLink 发图片要 `getuploadurl` + AES-128-ECB 加密 + CDN 上传，多三段逻辑和三类失败点。收益只是"少点一次链接"。

**改为**：发一条文本，带本地二维码页地址。

```
⚠️ 小红书登录已失效，请扫码：
http://192.168.1.23:8080/qr
（或在本机打开同一地址）

二维码会自动换新，扫到成功为止。
```

服务内置一个极简 HTTP：`GET /qr` 返回最新二维码 PNG，`GET /status` 返回队列概览。手机和电脑同一局域网即可打开。

## 5. 队列 schema（同 v1，微调）

```sql
tasks(id, note_id UNIQUE, url, title, status, attempts,
      error_kind, error_msg, raw_text, output_path,
      created_at, updated_at)
```

状态：`pending | processing | done | retry | deferred | needs_login | failed | ignored`

- `ignored`：消息里没有小红书链接（例如你随手发的"测试"）
- `deferred`：配额类，不计重试
- `needs_login`：登录失效，保持，等下次

## 6. 全面检查表（遗漏项逐一确认）

### A. 消息读取
| # | 风险 | 处理 |
|---|---|---|
| A1 | 文件被插件截断/重建 | 记录 `size`；检测到变小则重置 offset 并告警 |
| A2 | 首次启动读到历史积压 | 默认**从文件末尾开始**，只处理启动后的新消息（可配 `fromStart`） |
| A3 | 半行写入（写到一半） | 只处理以 `\n` 结尾的完整行；半行留到下次 |
| A4 | 同一条重复出现 | `note_id` 去重兜底 |
| A5 | 消息无链接 | 记为 `ignored`，不占队列 |

### B. 浏览器
| # | 风险 | 处理 |
|---|---|---|
| B1 | 纯 headless 被风控 | 强制 `headless:false` + 窗口移屏外 |
| B2 | profile 被上次进程占用（锁） | 启动前检测 `SingletonLock`，存在则清理或报错 |
| B3 | 浏览器崩溃 | 捕获，重启 context，最多 2 次 |
| B4 | 页面被风控拦截（300012） | 归类 `login`，走登录流程 |
| B5 | 登录态误判 | 只用 cookie jar，不用 `document.cookie` |
| B6 | 二维码过期 | 每 90 秒重新截取；通知里说明"会自动换新码" |

### C. 点点
| # | 风险 | 处理 |
|---|---|---|
| C1 | 历史浏览里找不到目标笔记 | 先按标题匹配；失败则用弹窗「搜索笔记」按标题搜；再失败 → `failed` |
| C2 | 输入框双实体 | 必须 `textarea:not([aria-hidden="true"])` |
| C3 | 配额耗尽 | 文案匹配"次数/上限/稍后再试" → `deferred` |
| C4 | 生成超时 | 轮询上限 5 分钟，超时记 `ui` 重试 |
| C5 | 回复里混入按钮文字 | 剔除 `复制` 行、剔除末尾推荐问题 |

### D. 通知
| # | 风险 | 处理 |
|---|---|---|
| D1 | token 过期 | 每次发送前重读 state.json；失败则只写本地，不阻塞 |
| D2 | DSH 未运行 | 读不到 state.json → 跳过通知并记日志，任务照常处理 |
| D3 | 外部 IP 拿不到 | `/qr` 页面用本机内网 IP；取不到就退化为 localhost |
| D4 | 静默时段 | 22:00–08:00 不发送任何主动消息（硬编码） |
| D5 | 刷屏 | 登录提醒首次 + 每 10 分钟，静默时段不发 |

### E. 运行与恢复
| # | 风险 | 处理 |
|---|---|---|
| E1 | 两个实例同时跑 | 启动时抢占 `data/worker.lock`（写 pid），已存在且进程活着则拒绝启动 |
| E2 | 进程被杀，任务卡 processing | 启动时 `recoverStuck()` 回滚为 pending |
| E3 | 断电重启 | 队列、profile、输出都在磁盘，自动恢复 |
| E4 | 输出文件重名 | 文件名带 noteId 前 8 位 + 标题清洗 |
| E5 | 失败快照过大 | `page.content()` 截断到 200KB |
| E6 | 日志无限增长 | 按天分文件 |

### F. 配置
| # | 项 | 默认 |
|---|---|---|
| F1 | 批次大小 | 5 |
| F2 | 批次冷却 | 30 分钟 |
| F3 | 条间隔 | 3–5 分钟随机 |
| F4 | 静默时段 | 22:00–08:00 |
| F5 | 首次从末尾开始 | true |

## 7. 目录结构

```
xhs-dian/
  SPEC.md  PLAN.md  FINDINGS.md  README.md
  config.json              # 用户可改，不在代码里
  src/
    index.mjs              # 主循环
    config.mjs  log.mjs  queue.mjs  links.mjs
    tail.mjs               # 读 raw-debug.jsonl 新增行
    auth.mjs               # 登录检查 + 二维码
    worker.mjs             # 点点五步
    notifier.mjs           # 读 token 发文本
    httpqr.mjs             # /qr /status 小服务
    lock.mjs               # 单实例锁
  data/ queue.db worker.lock logs/
  profile/                 # 浏览器登录态（原 .profile-b 迁移）
  out/                     # *.md  qr.png
```

## 8. 里程碑

| 阶段 | 内容 | 验收 |
|---|---|---|
| M1 ✅ | queue / config / links / log / cli | 去重、顺序、统计通过 |
| M2 ✅ | tail + 主循环骨架 | 往 raw-debug 追加一行，能自动入队 |
| M3 ✅ | auth + worker（离屏浏览器） | 队列 3 条逐条出文案 |
| M4 ✅ | notifier + /qr + 单实例锁 | 扫码/通知/重入保护 |
| M5 ✅ | 错误分类 + 恢复 + 日志 | 人为造错，状态机正确 |
| M6 ✅ | Docker（Node22-alpine + Chromium + Xvfb） | 容器内跑通全链路 |
| M7 ✅ | README + 部署说明 | 换机器能复现 |

## 9. 明确不做

- 不做 `ilink` 轮询（避免与 DSH 抢 cursor）
- 不做微信图片推送（省三段协议逻辑）
- 不做 Web 管理界面（CLI + `/status` 够用）
- 不做每日定时（事件驱动即可）
