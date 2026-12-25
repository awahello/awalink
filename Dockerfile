# syntax=docker/dockerfile:1
# ============================================================
# awaLink 镜像
#   · Node 22（内置 node:sqlite，零 npm 依赖 —— 不用 npm install，镜像小、构建快）
#   · 以 node 用户运行（入口脚本先修 /data 属主再降权）
#   · 数据落在 /data/awalink.sqlite（挂卷持久化）
# ============================================================
FROM node:22-alpine

# su-exec：入口脚本从 root 降权到 node 用户用
RUN apk add --no-cache su-exec

ENV NODE_ENV=production \
    PORT=18321 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

WORKDIR /app

# 只拷运行需要的文件（测试 / 文档 / CI 不进镜像）
COPY package.json ./
COPY src ./src
COPY public ./public
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p /data \
 && chown -R node:node /data /app

EXPOSE 18321
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||18321)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
