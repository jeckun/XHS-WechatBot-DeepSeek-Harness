FROM docker.1panel.live/library/node:22-alpine

# Chromium + Xvfb：headed 浏览器需要虚拟屏（headless 会被小红书风控拒绝）
# Alpine 3.24 默认源即可，无需换镜像
RUN apk add --no-cache chromium xvfb tini tzdata \
 && rm -rf /var/cache/apk/*

WORKDIR /app

# 依赖从构建上下文复制（容器内 npm 拉包常超时）
COPY package.json ./
COPY node_modules ./node_modules
COPY src ./src
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV DISPLAY=:99 \
    TZ=Asia/Shanghai \
    XHS_CHROME_EXEC=/usr/bin/chromium-browser \
    HOME=/root

EXPOSE 8080

ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
