# 音源港湾 lx-harbor
# 单进程：猎手 Web 工作台（采集 / 沙箱检测 / 灌入） + 落雪音源 Subsonic 桥接
# 零 npm 运行时依赖，只使用 Node 22 内置模块；镜像不包含任何第三方音源脚本。
FROM node:22-alpine

LABEL org.opencontainers.image.title="lx-harbor" \
      org.opencontainers.image.description="音源港湾：自动搜集洛雪音源脚本，沙箱真实取链验证，并灌入内置 Subsonic 兼容桥接，供 TrackFerry 等客户端使用" \
      org.opencontainers.image.source="https://github.com/YunHair/lx-harbor" \
      org.opencontainers.image.url="https://github.com/YunHair/lx-harbor" \
      org.opencontainers.image.licenses="GPL-3.0-or-later"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7970 \
    DATA_DIR=/data \
    SUBSONIC_USER=trackferry \
    SUBSONIC_PASSWORD=trackferry \
    DEBUG_UI=1 \
    LOG_LEVEL=info \
    TZ=Asia/Shanghai

WORKDIR /app

# 运行所需：统一入口 + 猎手内核 + 桥接运行时 + 前端静态资源 + 评测样本（AI 复检报告读取）
COPY package.json server.mjs cli.mjs ./
COPY src ./src
COPY tests/eval-cases ./tests/eval-cases

RUN apk add --no-cache su-exec \
 && mkdir -p /data/sources \
 && chmod 0777 /data /data/sources \
 && chown -R node:node /data /app

# 入口脚本以 root 起步：先把挂载目录属主修正为 PUID:PGID（默认 1000:1000），再降权为 node 运行
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh

EXPOSE 7970
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||7970)+'/health').then(r=>r.ok?r.json():Promise.reject(new Error('http '+r.status))).then(j=>process.exit(j&&j.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.mjs"]
