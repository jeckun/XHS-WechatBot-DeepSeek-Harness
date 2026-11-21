# XHS-WechatBot-DeepSeek-Harness

**把小红书视频口播文稿收进微信，整理成随时能翻看的个人资料库。**

看到好视频时，收藏了却常常在需要时找不到？把小红书链接发给微信 Bot，XHS-WechatBot-DeepSeek Harness 会借助小红书「点点」生成文稿，保存到本地并整理成清单。之后在微信里就能按分类浏览、阅读全文。

## 效果展示

在微信中发送「列表」，查看文稿清单；回复编号，阅读对应文稿。

![微信中浏览文稿清单和阅读全文的效果](docs/ec24eaf4-87c1-48fb-b505-1b14dca9bafc.png)

## 功能

- **链接采集**：向 Bot 发送小红书链接，自动排队、去重并生成口播文稿。
- **本地归档**：文稿以 Markdown 保存，同时维护结构化清单和分类。
- **微信阅读**：查看清单、分类筛选、翻页，回复编号阅读全文。
- **任务管理**：查看队列状态；遇到登录失效、配额不足等情况时提示或顺延。
- **后续规划**：在现有清单和分类浏览的基础上，继续完善查询能力，构建个人知识库。

## 工作原理

```text
微信 → 腾讯 iLink → DSH ClawBot 插件
                         │ 消息日志（只读）
                         ▼
           XHS-WechatBot-DeepSeek Harness
              排队 → 小红书点点 → 文稿归档
                         │
                         └→ 微信通知、清单与阅读
```

微信消息通过腾讯 iLink 和 DSH ClawBot 插件接入；XHS-WechatBot-DeepSeek Harness 只读取插件的消息日志和通知所需状态，不自行轮询 iLink，也不写入 DSH 数据，避免争抢消息游标。小红书文稿通过浏览器操作「点点」生成，并非直接调用文稿 API。

项目采用腾讯原生消息通道，不依赖微信客户端的逆向或模拟操作。使用时仍需遵守微信、小红书及相关内容的使用规则；请仅在有权使用的范围内采集和使用文稿。

## 快速开始

### 准备

1. 安装并运行 DSH（DeepSeek Harness），完成 ClawBot 插件与微信的绑定。
2. 为插件配置[消息落盘补丁](docs/plugin-patches.md)，并重启 DSH。插件升级或重装后需检查补丁是否仍在。
3. 准备可登录小红书的账号和可访问小红书的网络。

### 本机运行

需要 Node.js 22+ 和已安装的 Chrome：

```powershell
npm ci
node src/service.mjs
```

启动后，在微信中给 Bot 发送**文字形式**的小红书链接。首次处理需要登录时，打开日志中的扫码页，用小红书扫码登录。直接转发卡片目前不支持，请复制链接后粘贴。

### Docker 运行

需要 Docker Desktop、Docker Compose 和 Node.js/npm。当前 Compose 配置以 Windows 宿主机为例：

1. 在项目根目录执行 `npm ci`，Docker 构建会复制本地 `node_modules`。
2. 将 `docker/docker-compose.yml` 中的 `XHS_PUBLIC_URL` 改为手机能访问的宿主机地址，例如 `http://192.168.1.10:8080`。
3. 启动服务：

```powershell
cd docker
docker compose up --build
```

发送链接后，如需登录，打开 `http://<宿主机IP>:8080/qr` 扫码。保持 `profile`、`data` 和 `out` 的目录挂载，以保留登录态、队列和文稿。停止时使用 `Ctrl+C` 或 `docker compose stop`，避免强制终止浏览器。

## 微信指令

| 发送内容 | 作用 |
|---|---|
| 小红书链接 | 添加采集任务 |
| `清单` 或 `列表` | 查看文稿清单 |
| `全部分类` | 查看分类及编号 |
| 分类编号，如 `G1` | 查看指定分类 |
| `下一页` / `上一页` | 翻页 |
| 文稿编号，如 `3` | 阅读对应文稿 |
| `继续` | 继续阅读长文 |
| `状态` | 查看队列状态 |
| `帮助` | 查看指令说明 |

## 配置与管理

默认配置位于 `src/config.mjs`；可在项目根目录创建 `config.json`，也可使用环境变量覆盖。环境变量优先于配置文件。

| 环境变量 | 用途 |
|---|---|
| `XHS_PROFILE_DIR` | 浏览器登录态目录 |
| `XHS_DATA_DIR` | 队列和日志目录 |
| `XHS_OUT_DIR` | 文稿和清单目录 |
| `XHS_RAW_DEBUG` | ClawBot 消息日志路径 |
| `XHS_CHROME_EXEC` | 浏览器可执行文件路径 |
| `XHS_HTTP_PORT` | 扫码页端口，默认 `8080` |
| `XHS_PUBLIC_URL` | 扫码页对外地址，不含 `/qr` |
| `XHS_NOTIFY` | `1` 开启主动通知，`0` 关闭 |
| `XHS_FROM_START` | 设为 `1` 时首次从头读取消息日志；默认从末尾开始 |

常用命令：

```powershell
node src/cli.mjs list                    # 查看队列
node src/cli.mjs stats                   # 统计各状态
node src/cli.mjs catalog                 # 查看文稿清单
node src/cli.mjs enqueue "<小红书链接>"  # 手动入队
node src/cli.mjs requeue                 # 查看可重新入队的任务
```

服务默认每 5 秒检查新消息，每批最多处理 5 条，批内和批间有随机等待；队列为空时不启动浏览器。主动通知默认在 22:00–08:00 静默。

## 数据与注意事项

- `out/`：Markdown 文稿及 `catalog.json` 清单。
- `data/`：SQLite 队列、日志和阅读状态。
- `profile/`：小红书浏览器登录态。请妥善保管，删除后需要重新登录。
- ClawBot 消息日志可能包含微信消息原文，DSH 状态和浏览器 profile 可能包含凭证。请限制文件及扫码页的访问范围，不要公开或提交这些数据。
- `.gitignore` 排除了数据、文稿、浏览器登录态和本地配置；发布前仍应检查待提交文件。已被 Git 跟踪的文件不会因新增忽略规则而自动移除。
- 生成结果由小红书「点点」提供，可能存在遗漏或错误；建议对照原视频核验。项目不下载视频或图片。
- 小红书页面改版、登录失效或账号配额限制都可能影响采集；插件补丁被覆盖时也会导致无法接收消息。

## 故障排查

| 现象 | 检查方法 |
|---|---|
| 发链接没有反应 | 确认 DSH 和 ClawBot 正在运行、微信已绑定，检查[消息落盘补丁](docs/plugin-patches.md)和日志路径 |
| 收不到微信通知 | 在微信中再给 Bot 发一条消息，刷新会话；同时检查 `XHS_NOTIFY` 和静默时段 |
| 登录后仍需重复扫码 | 确认 `profile/` 已持久化，并优雅停止服务 |
| 出现网络风险提示 `300012` | 使用有界面浏览器；Docker 内通过 Xvfb 运行，避免使用 headless |
| 提示点点配额用完 | 任务会顺延，配额恢复后再处理 |

更多实现记录见 [docs/PLAN.md](docs/PLAN.md)、[docs/SPEC.md](docs/SPEC.md) 和 [docs/FINDINGS.md](docs/FINDINGS.md)；这些文档可能包含历史设计，以当前实现和本 README 为准。
