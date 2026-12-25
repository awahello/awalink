#!/bin/sh
# ============================================================
# 容器入口：
#   · 以 root 启动时，先把数据目录交给 node 用户（bind mount 的宿主目录常是 root 属主，
#     不 chown 的话 node 用户写不了 SQLite），再降权到 node 跑服务
#   · 以普通用户启动（docker run --user）时直接执行
# ============================================================
set -e

if [ "$(id -u)" = "0" ]; then
  DATA_DIR="${DATA_DIR:-/data}"
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR" 2>/dev/null || true
  exec su-exec node "$@"
fi

exec "$@"
