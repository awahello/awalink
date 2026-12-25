# 更新日志

## v1.0.1 — 2026-12-25

- 默认端口统一改成 **18321**（原来容器内 3000 / 宿主机映射 8080 都是容易冲突的常用端口）：
  `PORT` 默认值、Dockerfile `EXPOSE` / `HEALTHCHECK`、docker-compose 映射（`HOST_PORT` 默认 18321）一起改
- 想换端口：`.env` 里设 `HOST_PORT=xxxx`（宿主机）和/或 `PORT=xxxx`（容器内）

## v1.0.0 — 2026-12-25

首个版本。

- 生成短链：`POST /api/links`，支持 `ttlSeconds`（有效期，`null` = 永不过期）与 `maxClicks`（可打开次数，`null` = 不限）
- 短链跳转 `GET /{code}`：302 到目标地址；次数用完 / 过期 → 410 提示页；不存在 → 404 提示页
- 一次性链接原子扣次数（`UPDATE … RETURNING`，并发只成功一次）
- `HEAD` / `Sec-Purpose: prefetch` 预取不消耗次数
- 内存限流：创建接口（默认 30 次 / 10 分钟 / IP）、猜短码（默认 60 次 / 分钟 / IP）
- 首页：表单生成 + 复制 + 本机生成记录（localStorage，自动刷新状态）
- 管理页 `/admin` + `/api/admin/links`（`ADMIN_TOKEN` 鉴权）：统计、列表、删除
- SQLite（`node:sqlite`，零依赖）+ WAL；定时清理失效超过 7 天的记录
- 安全：协议白名单、CSP、安全响应头、no-store、静态路由白名单、HTML 转义
- Dockerfile（非 root 运行、healthcheck）、docker-compose.yml、GitHub Actions（ci + 推 ghcr.io）
- 37 条 `node:test` 测试
