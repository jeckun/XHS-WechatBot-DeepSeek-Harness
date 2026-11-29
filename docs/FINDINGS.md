# 无界面可行性实验结论

日期：2026-11-19
环境：Windows + 本机 Chrome 157 + playwright-core（未下载浏览器二进制）

## 实验矩阵

| 方式 | 结果 | 证据 |
|---|---|---|
| `headless: true` | ❌ **被风控拦截** | 跳转 `/website-login/error`，`error_code=300012`，提示"当前网络存在风险，请切换可靠网络后重试"，`rejectUrl=edith.xiaohongshu.com/api/sns/web/v1/login/activate` |
| `headless: false` + 窗口移至 `-32000,-32000` | ✅ **正常** | 笔记页标题/H1 正确，点点输入框与「+」均可用 |

**结论：纯无头不可行；"有界面但窗口在屏幕外"可行。**
这不是登录问题，是自动化特征检测——`headless` 在指纹层面就暴露，连登录页都不给到。

## 登录链路（已验证）

1. 访问 `/explore` → 出现登录弹窗
2. 二维码元素：**`img.qrcode-img`**（128×128）
   - 不能靠 `canvas` 通用扫描：会抓到别的 canvas
   - 不能靠 `img[src*=qr]`：会抓到小红书 logo（205×96 的红色图标）
3. 取 `img.src`（`data:image/...`）→ base64 解码存 PNG，**不是截图**
4. 手机小红书 App 扫码确认
5. 登录态持久化到 profile 目录，重启浏览器仍有效

### 关键陷阱：`web_session` 是 HttpOnly

```js
document.cookie.includes("web_session")   // ❌ 永远是 false
(await ctx.cookies("https://www.xiaohongshu.com")).some(c => c.name === "web_session")  // ✅
```

用 `document.cookie` 判断登录态会导致"扫码成功但脚本一直以为没登录"，白等 15 分钟。

## 全流程离屏跑通

```
打开笔记 → 写入历史浏览
→ /ai_chat → 「+」→ 上传笔记 → 历史浏览 → 按标题匹配 → 导入
→ 输入提示词（纠正同音错别字、数字用数值、按上下文更正行业英文缩写，最后输出口播文案，仅输出口播文稿）→ 提交 → 等待 → 提取 .ai-message-finished
```

实测耗时：从发送到拿到 1209 字文稿 **< 8 秒**（远快于此前的 40 秒，页面已热）。

## 对容器方案的影响

| 项 | 原计划 | 修正 |
|---|---|---|
| 容器内浏览器 | headless Chromium | **必须 Xvfb + headed Chromium**（`headless: true` 会被拒） |
| noVNC | 仅调试用 | 仍需保留：登录/验证码要人看画面 |
| 登录检测 | 未定 | 必须用 cookie jar，不能用 `document.cookie` |
| 二维码推送 | 未定 | 取 `img.qrcode-img` 的 src，存 PNG 推微信 |

Xvfb 方案下"用户看不到浏览器"依然成立——虚拟屏只有 noVNC 才看得到，宿主机桌面不会出现窗口。
