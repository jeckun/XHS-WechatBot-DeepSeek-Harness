# XHS-WechatBot-DeepSeek-Harness

**把小红书视频口播文稿收进微信，整理成随时能翻看的个人资料库。**

看到好视频时，收藏了却常常在需要时找不到？把小红书链接发给微信 Bot，XHS-WechatBot-DeepSeek Harness 会借助小红书「点点」生成文稿，保存到本地并整理成清单。之后在微信里就能按分类浏览、阅读全文。

也能收 Ins 博主：发一个 Instagram 博主主页链接，记录 Bio 和主页链接，读最近 12 条视频后生成博主画像（内容风格、面向人群、可能的商业合作方向）。Ins 需要外网/VPN，不通时任务会排队，恢复后自动继续。

## 效果展示

在微信中发送「列表」，查看文稿清单；回复编号，阅读对应文稿。

![微信中浏览文稿清单和阅读全文的效果](docs/ec24eaf4-87c1-48fb-b505-1b14dca9bafc.png)

## 功能

- **链接采集**：向 Bot 发送小红书链接，自动排队、去重并生成口播文稿。
- **本地归档**：文稿以 Markdown 保存，文稿头记录原始链接与抓取时间；同时维护结构化清单（含 `url`），采集完成即按内容自动分类。
- **全文检索**：`Q 关键词` 只比标题、按匹配度排序；`Q+ 方向` 先按语义召回，再按标题匹配度排序。关键词与语义双路召回，向量模型在宿主机本地运行，检索不联网。
- **微信阅读**：查看清单、分类筛选、翻页，回复编号阅读全文（标题下附原始链接）；长文按段落分段推送，用「接着看」续读。
- **队列控制**：随时发「暂停」/「继续」启停采集，发「队列」查看新增与顺延合并后的执行顺序。
- **Ins 博主画像**：发 Ins 博主主页链接，记录 Bio、主页链接、外链与粉丝数，读最近 12 条视频的文案与互动后，让模型总结内容风格、面向人群和可能的商业合作方向；Bio 处同时标注账号类型 **真人 / AI**（结合 Ins 官方 AI 内容标注与 Bio 措辞，判断不准就不标）；发「Ins 清单」查看，回「Ins 编号」读全文。外网不通时先排队，恢复后自动重试，不占小红书任务。
- **过程可见**：容器内浏览器画面可通过网页版 VNC 查看（默认关闭，排查时再开），便于观察采集卡在哪一步。
- **后续规划**：在现有清单、分类和检索的基础上，继续完善个人知识库（如相关推荐、问答式检索）。

## 工作原理

```text
微信 → 腾讯 iLink → DSH ClawBot 插件
                         │ 消息日志（只读）
                         ▼
           XHS-WechatBot-DeepSeek Harness
              排队 → 小红书点点 → 文稿归档
                         │
                         ├→ 微信通知、清单与阅读
                         └→ 检索：容器内发问 → 宿主机本地向量服务（可选）
```

微信消息通过腾讯 iLink 和 DSH ClawBot 插件接入；XHS-WechatBot-DeepSeek Harness 只读取插件的消息日志和通知所需状态，不自行轮询 iLink，也不写入 DSH 数据，避免争抢消息游标。小红书文稿通过浏览器操作「点点」生成，并非直接调用文稿 API。

Ins 博主用同一个容器浏览器读取公开主页：Bio、主页链接和最近 12 条视频来自页面与内嵌数据，不下载视频或图片；画像由 DeepSeek 生成（`docker/.env` 里配 key），外网不可用时任务留在队列里，按 10 分钟退避重试。

检索的向量模型和索引放在**宿主机**（`host-tools/`），容器只负责发问与排版；模型与向量都不进镜像，检索过程不访问外网。

项目采用腾讯原生消息通道，不依赖微信客户端的逆向或模拟操作。使用时仍需遵守微信、小红书及相关内容的使用规则；请仅在有权使用的范围内采集和使用文稿。

## 快速开始

### 准备

1. 安装并运行 DSH（DeepSeek Harness），完成 ClawBot 插件与微信的绑定。
2. 为插件配置[消息落盘补丁](docs/plugin-patches.md)，并重启 DSH。插件升级或重装后需检查补丁是否仍在。
3. 准备可登录小红书的账号和可访问小红书的网络。
4. 想用 Ins 博主画像，需要能访问 Instagram 的外网/VPN，以及一个 DeepSeek API Key：Docker 运行写到 `docker/.env`（参考 `docker/.env.example`，文件已被 `.gitignore` 忽略）；本机运行设置环境变量 `XHS_LLM_API_KEY`。没有 key 也能采集 Bio 和视频数据，画像会自动降级为规则版。

### 本机运行

需要 Node.js 22+ 和已安装的 Chrome：

```powershell
npm ci
node src/service.mjs
```

启动后，在微信中给 Bot 发送**文字形式**的小红书链接。首次处理需要登录时，在项目根目录运行 `node src/cli.mjs url`，打开输出的扫码页，用小红书扫码登录。直接转发卡片目前不支持，请复制链接后粘贴。

本机运行时，检索服务地址要指向 `http://127.0.0.1:7788`（容器里才用 `host.docker.internal`）：

```powershell
$env:XHS_SEARCH_URL = "http://127.0.0.1:7788"
node src/service.mjs
```

### Docker 运行

需要 Docker Desktop、Docker Compose 和 Node.js/npm。当前 Compose 配置以 Windows 宿主机为例：

1. 在项目根目录执行 `npm ci`，Docker 构建会复制本地 `node_modules`。
2. 启动服务：

```powershell
cd docker
docker compose up --build
```

默认只把 `8080` 和 `6080` 映射到宿主机 `127.0.0.1`，局域网访问不到。需要扫码登录时，在项目根目录运行 `node src/cli.mjs url`，打开输出的地址（地址里带访问令牌）。保持 `profile`、`data` 和 `out` 的目录挂载，以保留登录态、队列和文稿。停止时使用 `Ctrl+C` 或 `docker compose stop`，避免强制终止浏览器。

只有确实需要在手机/局域网打开扫码页时，才把 Compose 的端口改成 `"8080:8080"` 并设置 `XHS_PUBLIC_URL: "http://<宿主机IP>:8080"`；即使这样，所有页面仍然要令牌，登录链接会随微信通知发送。

容器内浏览器跑在虚拟屏上，网页版 VNC **默认关闭**（`XHS_VNC: "0"`）。需要看画面时设为 `"1"`，再打开 `http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale`；VNC 只监听宿主机回环地址。看画面用于排查采集流程，不要手动点击页面元素，否则会打断脚本操作。

Compose 已声明两个与检索相关的配置：`extra_hosts`（让容器用 `host.docker.internal` 找到宿主机）和 `XHS_SEARCH_URL`（默认 `http://host.docker.internal:7788`）。检索服务可不启动，此时会降级为纯关键词检索。

### 检索服务（宿主机，本地向量）

语义检索的模型与索引在宿主机运行，容器通过 HTTP 调用，检索不访问外网、也不产生调用费用。

1. 安装依赖（与主项目分开，不进镜像）：

```powershell
cd host-tools
npm install
```

2. 准备本地模型 `bge-small-zh-v1.5`，放到 `host-tools/models/bge-small-zh-v1.5/`，需要以下文件：

```text
config.json
tokenizer.json
tokenizer_config.json
special_tokens_map.json
vocab.txt
onnx/model_quantized.onnx   # 约 23MB
```

可从 Hugging Face 的 `Xenova/bge-small-zh-v1.5` 仓库下载（`resolve/main/<文件名>`）。网络可达时也可以直接用 PowerShell 拉取：

```powershell
$base = "https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main"
$dst  = "host-tools/models/bge-small-zh-v1.5"
New-Item -ItemType Directory -Force -Path "$dst\onnx" | Out-Null
foreach ($f in "config.json","tokenizer.json","tokenizer_config.json","special_tokens_map.json","vocab.txt","onnx/model_quantized.onnx") {
  Invoke-WebRequest "$base/$f" -OutFile (Join-Path $dst ($f -replace "/","\")) -UseBasicParsing
}
```

文件放好后，服务只读本地模型，不再联网；`host-tools/models/` 已在 `.gitignore` 中。

3. 启动检索服务：

```powershell
node host-tools/searchd.mjs          # 默认监听 127.0.0.1:7788
node src/cli.mjs search-index        # 手动触发一次全量重建（可选）
node src/cli.mjs search 选品         # 命令行试检索
```

服务启动后会扫描 `out/` 建立索引，之后每 20 秒增量扫描一次，新增文稿自动入库。健康检查：`http://127.0.0.1:7788/health`。

4. 开机自启（可选，二选一）：

- 启动文件夹放一个 `xhs-dian-searchd.vbs`，内容指向 `host-tools/start-searchd.ps1`（脚本自带防重复启动）；
- 或用计划任务：`schtasks /Create /SC ONLOGON /TN "xhs-dian-searchd" /TR "powershell -NoProfile -ExecutionPolicy Bypass -File <项目路径>\host-tools\start-searchd.ps1" /F`（需要管理员权限）。

## 微信指令

| 发送内容 | 作用 |
|---|---|
| 小红书链接 | 添加采集任务 |
| Ins 博主主页链接（`instagram.com/<用户名>`） | 采集 Bio/主页链接并生成博主画像；已是队列里的待处理项不会重复入队，已完成的会重新采集 |
| `Ins 清单`（也可发 `博主清单`） | 查看已收录的 Ins 博主，回复「Ins 编号」读画像 |
| `Ins 1` | 看第 1 位博主的 Bio（含真人/AI 标注）、主页链接、风格、受众、合作方向 |
| `清单` 或 `列表` | 查看文稿清单 |
| `全部分类` | 查看分类及编号 |
| 分类编号，如 `G1` | 查看指定分类 |
| `下一页` / `上一页` | 翻页（清单和搜索结果都适用） |
| 文稿编号，如 `3` | 阅读对应文稿（刚搜索过时按搜索结果编号） |
| `接着看` | 继续阅读长文（未读完时可用，游标会保存） |
| `Q 关键词`（`搜索 关键词`） | 只比标题：命中的关键词越多越靠前，同数按匹配质量（完全相等 > 以它开头 > 包含它 > 词块覆盖 ≥50%）、再按日期；标题里找不到会提示改用 `Q+` |
| `Q+ 方向`（`搜索+ 方向`） | 两轮：先按语义召回相关文稿（并上标题命中的，保证结果包含 `Q` 的所有命中），再按内容命中分重排：字面命中 1 分、只有语义命中 0.5 分，按关键词计、同词取高不叠加 |
| `队列` | 查看队列：新增与顺延合并，按执行顺序排列 |
| `暂停` / `继续` | 暂停采集 / 恢复采集队列 |
| `状态` | 查看队列状态 |
| `帮助` | 查看指令说明 |

所有指令都同时认**繁体写法**（如 `清單`、`狀態`、`暫停`、`繼續`、`佇列`、`下一頁`、`Ins 清單`）：识别前会把指令里的繁体字统一转成简体；已存文稿的正文和标题不受影响，检索关键词会随指令一起转成简体再匹配。

注意：「继续」用于**恢复采集队列**；长文续读请用「接着看」。发任意其它指令会结束当前阅读。

编号始终对应当前的「列表」：最近一次发「清单」或「Q 关键词」产生的那个列表就是当前列表，之后回复数字都按它解析——隔多久、服务是否重启过都成立；只有再发一次「清单」或新的查询才会替换。

两种检索的分工（按记忆清晰程度选）：

- **标题检索 `Q`**：只在标题上比对。先按「命中的关键词数」分档，同档再按匹配质量（完全相等 > 前缀命中 > 包含 > 词块覆盖 ≥50%），最后按采集日期新的在前。比较前会统一全半角、去标点空格、把中文数字换成阿拉伯数字，所以「五个Skill」能查到「5个Skill」。
- **内容检索 `Q+`**：标题里没印象时用。分两轮——第一轮只看语义，召回内容相关的文稿（并上标题命中的，保证 `Q+` 一定包含 `Q` 的结果）；第二轮按「关键词命中分」重排：某个词在**标题或正文**里出现（字面命中）记 1 分；只有在语义召回里、字面没出现的（语义命中）记 0.5 分；同一个词两者都中仍按 1 分算，按关键词累加、不按出现次数。分数相同的保持第一轮顺序。所以正文只谈“海关出口”没写“外贸”的稿子排 0.5 档，既提到海关又写了外贸的排 1 档。
- **多关键词**：用空格或中英文标点分隔都算多个关键词（`Q+ 外贸 选品`、`Q+ 外贸、选品` 一样）。每个词各自排一份候选（标题命中在前、语义召回在后），再按词轮流展开（A1、B1、A2、B2…），保证低频词不被篇幅多的词整页挤掉；`Q+` 再按命中词数收口，标题和正文都命中的稿子（如同时提到外贸、选品的那几篇）会浮到最前。
- 标题查不到时不会静默返回空，会提示改用 `Q+`；`Q+` 也查不到则建议换更宽泛的词。

降级说明：`Q+` 走宿主机的检索服务（`host-tools/searchd.mjs`，7788）；服务没起来时自动退回容器内的纯关键词检索，结果末尾会标注“检索服务未启动”。`Q` 只用本地清单，不受影响。

## 配置与管理

默认配置位于 `src/config.mjs`；可在项目根目录创建 `config.json`，也可使用环境变量覆盖。环境变量优先于配置文件。

| 环境变量 | 用途 |
|---|---|
| `XHS_PROFILE_DIR` | 浏览器登录态目录 |
| `XHS_DATA_DIR` | 队列和日志目录 |
| `XHS_OUT_DIR` | 文稿和清单目录 |
| `XHS_IG_OUT_DIR` | Ins 博主档案目录，默认 `ig-out/` |
| `XHS_IG_MAX_VIDEOS` | 每个 Ins 博主最多看多少条内容，默认 `12` |
| `XHS_IG_ENGAGEMENT` | `0` 关闭逐条读取点赞/评论（更快，但画像少了互动依据） |
| `XHS_IG_NET_RETRY_MIN` | 外网不通时的重试间隔（分钟），默认 `10` |
| `XHS_LLM_API_KEY` | 画像模型 key（DeepSeek） |
| `XHS_LLM_BASE_URL` | 画像模型地址，默认 `https://api.deepseek.com` |
| `XHS_LLM_MODEL` | 画像模型名，默认 `deepseek-chat` |
| `XHS_RAW_DEBUG` | ClawBot 消息日志路径 |
| `XHS_CHROME_EXEC` | 浏览器可执行文件路径 |
| `XHS_HTTP_PORT` | 扫码页端口，默认 `8080` |
| `XHS_HTTP_HOST` | HTTP 监听地址，默认 `127.0.0.1`；容器内用 `0.0.0.0`，由宿主机端口映射限制访问范围 |
| `XHS_HTTP_TOKEN` | 自定义访问令牌（可选，至少 16 字符）；默认自动生成到 `data/http-token` |
| `XHS_PUBLIC_URL` | 局域网扫码页对外地址（不含 `/qr`）；留空表示只在本机访问 |
| `XHS_NOTIFY` | `1` 开启主动通知，`0` 关闭 |
| `XHS_FROM_START` | 设为 `1` 时首次从头读取消息日志；默认从末尾开始 |
| `XHS_WINDOW_POS` | 浏览器窗口位置，默认 `0,0`（VNC 可见）；设为 `-32000,-32000` 可隐藏 |
| `XHS_VNC` | 容器内设为 `1` 开启网页版 VNC（默认 `0` 关闭） |
| `XHS_SEARCH_URL` | 检索服务地址，容器默认 `http://host.docker.internal:7788` |

点点提示词不在环境变量表里，默认值是 `src/config.mjs` 的 `DEFAULT_PROMPT`：

```text
修正同音错别字，数字读音的用数值，按语义上下文更正行业英文缩写，最后输出口播文案，仅输出口播文稿
```

本机运行可用 `config.json` 的 `prompt` 覆盖；Docker 运行需重建镜像（或在容器内放 `config.json`），改完重启服务才生效。

常用命令：

```powershell
node src/cli.mjs list                    # 查看队列
node src/cli.mjs stats                   # 统计各状态
node src/cli.mjs report                  # 完成/失败/待处理（失败带原因）
node src/cli.mjs search "选品"           # 命令行试检索（需检索服务在跑）
node src/cli.mjs search-index            # 触发一次全量重建索引
node src/cli.mjs pause                   # 暂停采集队列
node src/cli.mjs resume                  # 恢复采集队列
node src/cli.mjs requeue deferred        # 把顺延任务放回队列
node src/cli.mjs catalog                 # 查看文稿清单
node src/cli.mjs classify-all            # 重新自动分类全部文稿
node src/cli.mjs enqueue "<小红书链接>"  # 手动入队
node src/cli.mjs ig "<Ins主页链接>"      # 手动入队 Ins 博主（也可直接给用户名）
node src/cli.mjs ig-list                 # 看已收录的 Ins 博主
node src/cli.mjs ig-show <用户名>        # 打印某位博主的 Markdown 档案
node src/cli.mjs ig-analyze <用户名>     # 用已保存的数据重跑画像（换模型/改提示词）
node src/cli.mjs ig-check                # 检查外网能不能访问 Ins
node src/cli.mjs url                     # 打印带令牌的扫码页地址（在本机打开）
```

服务默认每 5 秒检查新消息，每批最多处理 5 条，批内和批间有随机等待；队列为空时不启动浏览器。主动通知默认在 22:00–08:00 静默。

「新增」任务跑完后，顺延任务会自动接进队列继续执行；只有确实配额用尽时才退避 30 分钟（`quotaBackoffMin`），避免空转。

## 安全（默认只在本机暴露）

- HTTP 页面和接口（扫码页、`/docs`、`/status` 等）**全部要求访问令牌**。令牌在首次启动时生成到 `data/http-token`，也可用 `XHS_HTTP_TOKEN` 指定。
- 本机打开扫码页用 `node src/cli.mjs url`，地址里的 `?t=` 首次访问后会换成 HttpOnly cookie，后续地址栏不再带令牌。
- 默认只监听 `127.0.0.1`；Docker 也只在宿主机回环地址上映射端口。要局域网访问必须显式改 Compose 端口并设置 `XHS_PUBLIC_URL`。
- 网页版 VNC 默认关闭；开启后也只监听宿主机 `127.0.0.1`。不要在不可信网络上把 6080 映射出去。
- 原来的 `/debug/*` 调试接口已移除（包括可在登录态页面执行 JS 的 `/debug/eval`）。
- 令牌、登录态和微信消息原文都在本机 `data/`、`profile/` 下，不要分享或提交；怀疑泄露时删除 `data/http-token` 并重启服务即可换新令牌。

## 数据与注意事项

- `out/`：Markdown 文稿及 `catalog.json` 清单。文件名只保留文字/数字/字母；标题超过 100 字符会重新获取，仍取不到时先用点点导入卡片里的笔记标题，再不行才按正文生成简单标题；完整路径 ≤240 字符。历史 145 篇已统一迁移为纯文字/数字文件名。
- `ig-out/`：Ins 博主档案，每位博主一份 `<用户名>.md`（Bio、画像、最近视频表）和 `<用户名>.json`（原始数据，供重跑画像），`index.json` 是清单。与 `out/` 分开，不会混进小红书检索。
- `data/`：SQLite 队列 `queue.db`、检索索引 `search.db`、日志、暂停开关 `paused.json`、阅读状态 `reader.json`、访问令牌 `http-token`、扫码页地址 `qr-url.txt`，以及当前列表 `view.json`（清单/搜索共用，重启后仍生效）。
- `host-tools/`：宿主机侧的检索服务与本地模型（`models/`，约 23MB），**不打进容器镜像**，也不应提交到仓库。
- `profile/`：小红书浏览器登录态。请妥善保管，删除后需要重新登录。
- ClawBot 消息日志可能包含微信消息原文，DSH 状态和浏览器 profile 可能包含凭证。请限制文件及扫码页、VNC 页面的访问范围，不要公开或提交这些数据；扫码页/VNC 默认只对本机开放。
- `.gitignore` 排除了数据、文稿、浏览器登录态和本地配置；发布前仍应检查待提交文件。已被 Git 跟踪的文件不会因新增忽略规则而自动移除。
- 生成结果由小红书「点点」提供，可能存在遗漏或错误；建议对照原视频核验。项目不下载视频或图片。
- 小红书页面改版、登录失效或账号配额限制都可能影响采集；插件补丁被覆盖时也会导致无法接收消息。
- 检索索引与文稿内容一致：文稿被删除后，索引会在下一次扫描时保持旧数据，需手动重建（`search-index`）或删除 `data/search.db` 后重启检索服务。

## 虚拟屏与视口（重要）

浏览器跑在容器内的 Xvfb 虚拟屏上，**虚拟屏必须比网页视口高出一截**（留出地址栏/标签栏）：

| 参数 | 固化值 | 位置 |
|---|---|---|
| `SCREEN_W` × `SCREEN_H` | 1280 × 820 | `docker/docker-compose.yml` environment |
| `XHS_VIEWPORT_W` × `XHS_VIEWPORT_H` | 1280 × 720 | 同上 |

视口高度 + 浏览器工具栏若超过屏幕高度，页面底部会被裁到屏幕外，表现为：

- 点点输入框"消失"（其实在视口外）；
- 退出登录菜单显示一半；
- 底部按钮点不到，任务莫名超时。

改分辨率**必须重启容器**（Xvfb 尺寸在启动时确定）。VNC 默认关闭；需要看画面时把 Compose 的 `XHS_VNC` 设为 `"1"`，再用带缩放的地址：
`http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale`

另一个常见误判：容器缺中文字体时，画面里中文全是方块，但 `.md` 文稿内容正常
（采集读 DOM 文本，不依赖字形）。排查详见 `docs/troubleshooting.md`。

## 文档命名规范

`docs/` 下的文档分两类，命名规则不同：

| 类型 | 命名 | 说明 |
|---|---|---|
| **交接清单** | `YYYY-MM-DD-交接清单-vX.Y.md` | 日期 = 生成当天，版本 = 当时的镜像 tag（如 `v1.47`）。**旧的不要删**，按文件名排序即是时间线 |
| **长期文档** | 固定名，不按日期 | 持续更新，见下表 |

| 文件 | 内容 |
|---|---|
| `docs/troubleshooting.md` | 故障排查（字体、视口等已踩过的坑） |
| `docs/title-rules.md` | 标题清洗与落盘前 Gate 规则（文件名只保留文字/数字/字母） |
| `docs/plugin-patches.md` | 对 dsh-clawbot 插件打的补丁 |
| `docs/SPEC.md` / `docs/PLAN.md` / `docs/FINDINGS.md` | 设计、计划、实验结论 |

**为什么交接清单要带日期和版本**：多份并存时，文件名排序就是时间顺序；版本号能对上当时跑的是哪个镜像，
排查历史问题不会张冠李戴。

## 故障排查

| 现象 | 检查方法 |
|---|---|
| 发链接没有反应 | 确认 DSH 和 ClawBot 正在运行、微信已绑定，检查[消息落盘补丁](docs/plugin-patches.md)和日志路径 |
| 收不到微信通知 | 在微信中再给 Bot 发一条消息，刷新会话；同时检查 `XHS_NOTIFY` 和静默时段 |
| 登录后仍需重复扫码 | 确认 `profile/` 已持久化，并优雅停止服务 |
| 出现网络风险提示 `300012` | 使用有界面浏览器；Docker 内通过 Xvfb 运行，避免使用 headless |
| 提示点点配额用完 | 任务会顺延；「新增」跑完后会自动接上顺延任务。若确认没用到配额，查看日志里的 `worker.quota_evidence` 命中句 |
| `Q+ 方向` 结果末尾报“检索服务未启动” | 检索服务没启动：`node host-tools/searchd.mjs`，并检查 `http://127.0.0.1:7788/health` |
| 搜索有结果但排序怪 | 先 `node src/cli.mjs search-index` 重建索引；新文稿入库有 20 秒延迟 |
| 发「暂停」后还在跑 | 正在处理的那条会收尾才停；要立刻停用 `docker compose stop`（会中断当前任务） |
| Ins 任务一直不动 | 先跑 `node src/cli.mjs ig-check`；外网不通时任务会排队（默认 10 分钟重试一次），微信只按 30 分钟限频提醒 |
| Ins 画像显示「规则版」 | 模型没配好：检查 `docker/.env` 的 `XHS_LLM_API_KEY` 是否注入容器（`docker exec xhs-dian env | grep XHS_LLM`），再看日志里的 `ig.llm_failed` |
| Ins 只拿到 Bio 没有文案 | 该账号被登录墙挡住或主页结构变化；日志看 `ig.timeline` 的 `fallback` 与 `ig.post_meta_failed` |
| 长文没有续读 | 「继续」现在是恢复采集，长文续读用「接着看」；游标存在 `data/reader.json` |
| 扫码页打不开/返回 401 | 地址必须带令牌：在项目根目录运行 `node src/cli.mjs url` 打开；令牌在 `data/http-token`，删除后重启会换新 |
| 微信收到登录链接但手机打不开 | 默认只映射到宿主机 `127.0.0.1`；要用手机打开，按 README 的局域网步骤改端口并设置 `XHS_PUBLIC_URL` |
| VNC 页面打不开 | 默认关闭；把 Compose 的 `XHS_VNC` 设为 `"1"`，且只能从本机 `http://127.0.0.1:6080/vnc.html` 访问 |
| 采集卡住想看现场 | 开启 VNC 后打开 `http://127.0.0.1:6080/vnc.html`；只在旁观，别操作页面 |

排查采集失败时优先看 `data/logs/run-YYYY-MM-DD.log` 里的事件：`worker.sent` 的 `how`（button/enter）、`worker.quota_evidence`、`worker.timeout_evidence`、`task.failed` 的 `msg`。

更多实现记录见 [docs/PLAN.md](docs/PLAN.md)、[docs/SPEC.md](docs/SPEC.md) 和 [docs/FINDINGS.md](docs/FINDINGS.md)；这些文档可能包含历史设计，以当前实现和本 README 为准。
