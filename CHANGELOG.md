# 更新日志

## v1.1.6 — 2026-12-26

- 首页「免责声明 · 使用须知」第 8 条由「违规举报（GitHub Issues 联系管理员）」改为**内容免责**：
  本服务只提供网址短链跳转的技术通道，不审核、不存储、不修改链接指向的内容；
  链接指向的作品 / 页面由原网站、原作者（原内容提供者）独立提供并承担全部责任，由此产生的纠纷、损失、法律责任均与本服务无关

## v1.1.5 — 2026-12-25

- 「修改管理密码」改完**立刻用新密码再请求一次验证**：成功显示「已修改，并用新密码验证通过（最后修改 HH:MM:SS）」，
  验证不过会红字报错（不再只相信接口返回 200）
- 后台密码卡片显示「最后修改时间」；`/api/admin/links` 增加 `adminPasswordUpdatedAt`；改密接口返回 `updatedAt`
- 新密码 / 确认密码输入框改为**明文显示**（type=text、autocomplete=off）——
  避免 Chrome / Edge 密码管理器自动填入随机「强密码」建议，导致设的密码跟你以为的不一样
- 测试 57 条（补 updatedAt 断言）

## v1.1.4 — 2026-12-25

- 新增管理密码命令行工具 `src/admin-cli.js`（容器里直接跑，读写服务器正在用的那份 SQLite）：
  - `docker compose exec awalink node src/admin-cli.js status` —— 看当前管理密码来源（default / env / db / off）、
    数据库里有没有后台密码（最后修改时间）、环境变量 ADMIN_TOKEN、RESET_ADMIN_PASSWORD、链接数
  - `... set-password <新密码>` —— 直接设置后台密码（绕过网页；写完立刻读回校验）
  - `... reset` —— 清掉后台密码（回到环境变量 / 默认 awalink）
- 后台改密码（POST /api/admin/password）写库后立刻读回校验，失败回 500 而不是假成功
- 启动横幅：后台密码生效、而环境变量 ADMIN_TOKEN 也设了时，提示「已被后台密码覆盖，不生效」
- README 新增「改了密码登不上？命令行救援」；测试 53 → 57 条

## v1.1.3 — 2026-12-25

- docker-compose 端口默认绑定从 `127.0.0.1:18321` 改为 **`0.0.0.0:18321`**（装完直接 `http://服务器IP:18321/` 就能访问，不用先配 nginx）
  - 只想给本机 nginx / Caddy 反代用（不对外暴露端口）：`.env` 设 `BIND_ADDR=127.0.0.1`
  - 端口直接暴露公网、前面没挂反代时，建议 `.env` 设 `TRUST_PROXY=0`（否则限流用的 IP 可被 `X-Forwarded-For` 伪造）
- 改完要生效：`docker compose up -d`（端口映射变了会重建容器；数据卷不受影响）

## v1.1.2 — 2026-12-25

- 登录页（/admin）新增「服务端当前密码来源」提示（读 /api/meta 的 adminTokenSource）：
  默认 awalink / 环境变量 ADMIN_TOKEN / 后台设置的密码 / 管理接口已关闭 ——
  改完密码登不上时一眼看出是「服务端还是默认密码（没保存上 / 被重置）」还是「密码输错了」
- /api/meta 增加 `adminTokenSource`（off / default / env / db）；后台改密码成功时服务端日志打一行「管理密码已在后台修改」
- 测试仍 53 条（补 adminTokenSource 断言）

## v1.1.1 — 2026-12-25

- 版本号显示：启动横幅 `awaLink v1.1.1 已启动`；`GET /healthz` → `{ "ok": true, "version": "1.1.1" }`（升级后一眼确认版本）
- **失效链接 5 分钟后整条删除**（原来留 7 天）：
  - 用完（最后一次）/ 过期 → 先清空目标地址；再过 `DEAD_RETENTION_MINUTES`（默认 5）分钟 → 整条记录从数据库删掉
  - 删掉后再打开 = 404「链接不存在」（不再显示「已经用过了」）；这 5 分钟内打开还是原来的 410 提示
  - 清理任务改为每 `PURGE_INTERVAL_SECONDS`（默认 60）秒扫一次；旧变量 `RETENTION_DAYS` 不再使用
  - 还在有效期 / 还有次数的链接不受影响
- 测试 50 → 53 条

## v1.1.0 — 2026-12-25

- 管理页默认令牌：不设 `ADMIN_TOKEN` 时用内置默认 **`awalink`**（管理页顶部红字提醒去改）；`ADMIN_TOKEN=off` 关闭管理接口
- **启动横幅**：服务起来后在日志里直接打印「首页地址 / 管理页地址 / 管理密码（或来源）/ 数据文件」——
  `docker compose logs awalink` 就能看到怎么访问、密码是什么
- **后台改密码**：`/admin` 页面底部「修改管理密码」（`POST /api/admin/password`），新密码 6~128 字符，
  scrypt 哈希存 SQLite settings 表，改完旧密码立刻作废、重启仍有效；后台密码优先于 `ADMIN_TOKEN`
  - 忘了密码：`RESET_ADMIN_PASSWORD=1` 重启一次 → 清掉后台密码（回到 `ADMIN_TOKEN` / 默认 `awalink`）
  - `/api/admin/links` 多返回 `tokenSource`（default / env / db）
- 隐私（真实链接只给第一次打开的人）：
  - `HEAD` / `Sec-Purpose: prefetch` 预取不再返回 302 + `Location`，改为 `200`「还有效」提示页 —— 拿 HEAD 探不出目标地址
  - 链接用完（最后一次）/ 过期 → 立即把数据库里的 `target` 清空；过期被访问或定时清理时同样清空
  - `/api/admin/links` 只返回 `targetHost`（域名），不再返回完整地址；失效后为空
- 安全：管理令牌猜错按 IP 限流（`RATE_ADMIN_MAX`=10 / 5 分钟，超了 429；猜对不受影响）；
  `/api/links/{code}` 查不存在的短码也走猜短码限流；响应头加 `Cross-Origin-Resource-Policy: same-origin`
- 首页新增「免责声明 · 使用须知」（服务性质 / 合法使用 / 链接失效 / 隐私说明 / 风险提示 / 管理权利 / 免责条款 / 举报）
- 修：本机记录里「链接已不存在」时显示 `undefined/undefined 次` 的小 bug
- 测试 37 → 50 条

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
