# 标题清洗规则（v0.2，已实施 v1.48）

> 状态：**已实施**（2026-11-26，镜像 `xhs-dian:1.48`）。
>
> 2026-11-26 13:40 已完成**全量迁移**：`out/` 145 篇中 107 个含标点/emoji/`…` 的文件名
> 全部改为纯文字/数字，并同步 `catalog.json`、队列 `output_path`、`reader.json`、
> `view.json` 和检索索引。备份在 `data/migration-backup-*`。
>
> 背景：2026-11-26 08:09 一次标题清理按 UTF-16 截断，把 🔥 切成半个代理项；
> `catalog.json` 里出现孤立代理项，iLink 对含该标题的「清单」「G7」返回
> `invalid request`，整条回复发不出去。
>
> 目标：**任何来源的标题，经过本规则后都能安全用于微信文本、JSON、文件名和 Markdown。**

## 1. 已确认的口径

1. **文件名只保留文字、数字、字母**：`\p{L}` + `\p{N}`；空格、标点、符号、emoji 全部移除。
2. **文件名上限 100 个字符**；超过 100 不做简单截断，而是**重新获取标题**；
   重新获取仍拿不到合格标题，就按空标题处理。
3. **空标题根据正文生成简单标题**；正文也生成不出来，才用兜底标题。
4. **完整路径 ≤240 字符**。
5. **落盘前 Gate 强制执行**；不合格的数据不写盘。
6. 当前 `profile/` 做**无损清理**：只清浏览器缓存，保留所有账号登录态（另见磁盘清理记录）。

## 2. 字段与上限

| 字段 | 用途 | 上限 | 说明 |
|---|---|---|---|
| `rawTitle` | 页面/消息原始标题 | 不限 | 只做输入，不直接落盘 |
| `displayTitle` | 微信清单、`catalog.title` | **40 个码点**（含 `…`） | 列表可读性；可保留 emoji |
| `fileStem` | `out/<fileStem>.md`、`catalog.file/id` | **100 个字符**，且 ≤240 UTF-8 字节 | **只含 `\p{L}\p{N}`**，无 emoji/符号/空格 |
| `noteId` | 去重、冲突检测 | 24 位 hex 或 short key | 来自任务，不参与标题清洗 |

**码点不是 UTF-16 长度**：`"🔥".length === 2`，`Array.from("🔥").length === 1`。
所有截断必须用 `Array.from(s)` / `[...s]`，禁止对标题直接 `.slice()` / `.substring()`。

> `fileStem` 的 100 字符是字符上限；另加 240 UTF-8 字节是 Linux/Windows 文件名组件限制的保险。
> 两个上限任一超标，都走“重新获取 / 正文生成”，**不截断**。

## 3. 处理顺序

1. `String(raw ?? "")`。
2. **`toWellFormed()`**：把孤立代理项替换为 `U+FFFD`。Node 22+ 原生支持；低版本用正则兜底。
3. **NFC 归一化**：`normalize("NFC")`。
4. **去控制/不可见字符**：
   - C0/C1 控制字符、`\r\n\t` → 空格；
   - 零宽/双向控制：`U+200B–200F`、`U+202A–202E`、`U+2060–206F`、`U+FEFF`、`U+00AD` → 删除。
5. **空白折叠**：`\s+` → 一个空格，首尾 `trim()`。
6. **去包装噪音**：
   - 开头 Markdown 标题符：`^#{1,6}\s*`；
   - 结尾小红书后缀：`\s*[-–—|｜]\s*小红书$`；
   - 结尾话题标签块：`(\s*#[^\s#]+)+\s*$`（只去结尾，正文中间的 `#` 保留）。
7. **可用性判定**：见第 5 节；不可用则视为空标题。
8. **生成 `displayTitle`**：按码点截到 40；超长时取 39 个码点 + `…`。
9. **生成 `fileStem`**：只保留 `\p{L}`/`\p{N}`；超过 100 字符或 240 字节 → **重新获取 / 正文生成**，不截断。
10. **冲突检查**：见第 6 节。
11. **最终断言**：`isWellFormed()`、长度、字符集、路径长度全部通过，才允许落盘。

## 4. 文件名字符策略

**只保留**：

- Unicode 文字：中文、英文、日文、韩文等 `\p{L}`；
- 数字：`\p{N}`。

**全部移除**：

- 空格、换行、Tab；
- 标点：`，。！？；：、（）【】《》“”‘’…·—～` 以及 ASCII 标点；
- 符号：`# % + & = ; @ $ ' \``、`\ / : * ? " < > |`；
- emoji、图形符号、装饰符；
- 控制字符、零宽字符、双向控制字符。

**保留名处理**：`CON/PRN/AUX/NUL/COM1-9/LPT1-9`（不区分大小写）如果恰好成为文件名，
前缀“笔记”两个字（仍是文字），例如 `笔记CON`；不引入 `_` 等符号。

**空结果**：移除后为空 → 走正文生成或兜底标题。

## 5. 可用性、重新获取与正文标题

### 5.1 可用性

清洗后必须至少包含一个 `\p{L}` 或 `\p{N}`。以下视为不可用：

```text
untitled, 未命名, 未知, unknown, null, undefined, -, …, ...
小红书, 手机号登录, 登录, 首页, 发现, 视频, 笔记
```

纯 emoji、纯标点、纯空白也视为不可用。

### 5.2 重新获取（超过 100 字符时）

当清洗后的完整标题超过 **100 字符**，或生成的 `fileStem` 超过 **240 UTF-8 字节**：

1. **不截断**。
2. 重新加载笔记页一次（`page.reload`，等待 DOM 稳定）。
3. 重新读取候选标题：`og:title`、`document.title`（去掉 ` - 小红书`）、`h1`。
4. 从中选一个“可用 + ≤100 字符 + ≤240 字节”的候选。
5. 仍拿不到 → 按**空标题**处理，进入 5.3。
6. 记录 `worker.title_refetch`：原长度、重取结果、失败原因。

> 用于 点点“历史浏览”匹配的 `matchKey` 不受此限制：取原标题前 12 个
> `\p{L}\p{N}` 字符即可，保证还能定位到笔记。若连 `matchKey` 都没有，
> 允许选历史浏览第一张卡片（刚访问过的笔记应排第一），并记录 `worker.title_no_key`。

### 5.3 正文生成简单标题

当标题为空、不可用、或重新获取失败：

1. 取已清洗的正文 `answer`。
2. 按 `。！？!?\n，,：:；;` 切成短句/短 clause。
3. 跳过开场白（`大家好`、`哈喽`、`hello`、`我是`、`欢迎`、`这期视频`、`本期视频`、`我们来看`）。
4. 取第一个含 ≥6 个 `\p{L}\p{N}` 的 clause。
5. 只保留 `\p{L}\p{N}`，截到 **30 个字符**（正文标题不需要 100）。
6. 仍为空 → 兜底标题。

示例：

```text
正文：大家好，今天教亚马逊卖家如何用 Codex 搭建关键词库。……
标题：今天教亚马逊卖家如何用Codex搭建关键词库
```

### 5.4 兜底

```text
未命名笔记<noteId 前 8 位>
```

不带 `_`，保持“只含文字/数字/字母”。没有 `noteId` 时用时间戳数字。
**禁止**只写 `untitled`：它不唯一，且 #102 的失败信息就是“找不到《untitled》”。

## 6. 冲突与去重

- 同一 `noteId`：复用已有 `file/id`，更新标题和正文（重新采集不新建文件）。
- 不同 `noteId`、同一 `fileStem`：追加 `noteId` 前 8 位（纯字母/数字，无分隔符）；
  仍冲突则追加 `2`、`3`。
- **禁止覆盖其他笔记的文件**。落盘前若目标文件已存在，必须确认它属于同一 `noteId`。
- 建议在 `catalog.json` 条目里增加 `noteId` 字段（向后兼容；旧条目没有则按“未知”处理）。

## 7. 落盘前 Gate

在 `worker.save` 写文件之前、`catalog.upsertItem` 写清单之前执行：

1. `isWellFormed(displayTitle) && isWellFormed(fileStem) && isWellFormed(id)`。
2. `displayTitle`：1–40 码点；无控制/换行/零宽；至少一个字母或数字；不在黑名单。
3. `fileStem`：1–100 字符；UTF-8 字节 ≤240；**只含 `\p{L}\p{N}`**；非保留名。
4. 完整路径 `resolve(outDir, fileStem + ".md").length <= 240`。
5. 目标文件不存在，或属于同一 `noteId`。
6. `JSON.stringify({ id, title, file })` 可序列化；
   `Buffer.from(s, "utf8").toString("utf8") === s`；无孤立代理项。
7. 任一条失败：
   - 记 `title.invalid`，字段 `{ raw, displayTitle, fileStem, reason }`；
   - 先尝试正文标题；仍失败则用兜底标题；
   - 兜底仍失败 → 任务记 `permanent` 失败，**不写任何坏数据**。
8. `catalog.saveCatalog` 保存前再校验一次“合法 Unicode/JSON”，
   但**不**用新文件名规则去否定历史条目（历史 145 篇已迁移，保留兼容）。

**最后一道防线**：`notifier.sendWechatText` 在 JSON 序列化前对整条文本做 `toWellFormed()`。
它不能替代源头清洗，但能保证“即使混进半个字符，也只是显示 `�`，不会整条发不出去”。

## 8. 测试矩阵（`tests/title.test.mjs`）

| 输入 | 期望 |
|---|---|
| 101 个字符的标题 | 不截断；触发重新获取；仍超长则空 → 正文标题 |
| 100 个中文字 | 文件名 100 字符但 300 字节 → 触发重新获取/正文标题（不截断） |
| `A/B:C*D?E"F<G>H|I` | 文件名 `ABCDEFGHI` |
| `Codex+MCP：AI自动完成…` | 文件名 `CodexMCPAI自动完成` |
| `🔥 选品 🔥` | 文件名 `选品` |
| `CON`、`con.txt`、`NUL`、`COM1` | 文件名 `笔记CON` 等 |
| 空、纯空白、`untitled`、`小红书`、纯 emoji | 正文标题或 `未命名笔记<noteId8>` |
| 正文首句 `大家好，今天…` | 跳过开场白，取 `今天…` |
| 同标题、不同 noteId | 第二个文件追加 noteId8 |
| 同标题、同 noteId | 复用文件，不新增 |
| 任意输入连续清洗两次 | 结果相同（幂等） |
| 完整路径 >240 | 触发正文标题/兜底，不写超长路径 |

## 9. 实施位置

- 新增 `src/title.mjs`：`normalizeTitle` / `displayTitle` / `fileStem` / `titleFromAnswer` /
  `fallbackTitle` / `matchKey` / `validateStem`。
- `src/worker.mjs`：`readNoteTitle` 不再 `.slice(0,60)`；超长时重载页面重取；
  空标题在拿到 `answer` 后用 `titleFromAnswer` 生成；落盘前走 Gate。
- `src/commands.mjs`：队列标题统一走 `displayTitle`，不再 `.slice(0,40)`。
- `src/links.mjs`：`titleFromText` 走码点截断/统一清洗。
- `src/catalog.mjs`：`upsertItem` 接收/保存 `noteId`；`saveCatalog` 做 Unicode 校验。
- `src/notifier.mjs`：发送前 `toWellFormed()`。
- 新增 `tests/title.test.mjs`；`package.json` 增加 `"test": "node --test tests"`。

## 10. 验收标准

- 任意标题落盘后，`catalog.json` 和文件名无孤立代理项、无非法字符；
- 文件名只含 `\p{L}\p{N}`，长度 ≤100，完整路径 ≤240；
- 超长标题不会被静默截断，能在日志里看到 `title_refetch` / `title_generated`；
- 空标题能根据正文生成可读标题，不再出现 `untitled`；
- 微信「清单」「G7」不再因标题内容返回 `invalid request`。
