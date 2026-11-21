# Docker 预演：当前进度与下次接手

## 已确认

| 项 | 结果 |
|---|---|
| Docker daemon | ✅ 可用（Linux 容器，4GB 内存） |
| 容器 → 小红书网络 | ✅ 可达（`www.xiaohongshu.com` 302、`xhslink.cn` 307） |
| Docker Hub 直连 | ❌ 被墙（`EOF`） |
| `docker.m.daocloud.io` 代理 | ✅ 可用（alpine 11.6MB 拉取成功） |
| `mcr.microsoft.com` | ❌ 极慢，已放弃 |

## 上次失败原因

用 `node:22-bookworm-slim` + 阿里云 apt 源自己装 Chromium，卡在最后一步：

```
Ign -> Err: chromium 156.0.8078.79-1~deb12u1  Connection failed [IP: 111.7.88.43 80]
Fetched 191 MB in 7min 2s (453 kB/s)
```

两个问题：
1. **`mirrors.aliyun.com/debian-security` 对 chromium 这个包连接失败**（其他 190MB 都下成功了，就它挂）；
2. **`fonts-noto-cjk` 占 56MB**，纯属浪费——自动化不需要完整 CJK 字体。

## 下次的三个候选方案（按优先级）

### 方案 A：现成镜像（首选，省时间）
```powershell
docker pull docker.m.daocloud.io/zenika/alpine-chrome:with-playwright
```
`zenika/alpine-chrome` 自带 Chromium + 字体，镜像约 200–300MB，比 apt 装稳。

### 方案 B：换 tuna 源 + 去掉 CJK 大字体
改 Dockerfile：
- `mirrors.tuna.tsinghua.edu.cn` 替换阿里云
- 删掉 `fonts-noto-cjk`，改 `fonts-wqy-zenhei`（约 15MB）
- `apt-get` 加 `--fix-missing` 并重试一次

### 方案 C：不用 Debian chromium，用 Playwright 的 Chromium
```powershell
docker run --rm -v "$PWD:/pf" docker.m.daocloud.io/zenika/alpine-chrome:with-playwright ...
```
Playwright 官方镜像在 mcr，太慢，不用。

## 验证脚本已就绪

`docker/preflight/probe.mjs` —— 已写好，直接挂载运行即可，回答一个问题：

> 容器里的 Chromium（Xvfb, headed）能否打开小红书，还是被 30090/300012 风控拦截？

运行（方案 A 拉完后）：
```powershell
docker run --rm -v "${PWD}\docker\preflight:/pf" `
  docker.m.daocloud.io/zenika/alpine-chrome:with-playwright `
  xvfb-run -a node /pf/probe.mjs
```

## 镜像源偏好（用户明确要求）

**以后所有拉镜像操作，优先国内源**：
- 基础镜像：`docker.m.daocloud.io/library/<name>:<tag>`
- npm：`https://registry.npmmirror.com`
- apt：`mirrors.aliyun.com` 或 `mirrors.tuna.tsinghua.edu.cn`
- 不用 `mcr.microsoft.com`、不直连 `docker.io`

## 交互约定（用户要求）

- 触发扫码登录时，**链接必须给成可点击的超链接**，不要用代码块包住整段 URL，省掉复制粘贴。
  - Chat 里：`[打开扫码页](http://localhost:8080/qr)`
  - 微信里：URL 单独一行（微信会自动识别成可点链接）
- 登录成功后页面显示「登录成功！」，不再显示二维码。
