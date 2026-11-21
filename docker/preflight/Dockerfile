FROM docker.m.daocloud.io/library/node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# Debian 源换阿里云，装 Chromium + Xvfb + 中文字体
RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true \
 && sed -i 's|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium xvfb fonts-noto-cjk ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

# npm 走国内镜像
RUN npm config set registry https://registry.npmmirror.com \
 && mkdir -p /pf && cd /pf \
 && npm install playwright-core@1.65.1 --no-fund --no-audit

WORKDIR /pf
ENV DISPLAY=:99

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
