# awaLink · 一次性 / 限时短链

> 生成一条会「自己消失」的链接：对方点开就跳到你填的真实网址，**打开次数用完或到期后自动失效**。

[![ci](https://github.com/awahello/awalink/actions/workflows/ci.yml/badge.svg)](https://github.com/awahello/awalink/actions/workflows/ci.yml)
[![docker](https://github.com/awahello/awalink/actions/workflows/docker-image.yml/badge.svg)](https://github.com/awahello/awalink/actions/workflows/docker-image.yml)

**目录**：[快速开始](#快速开始) · [升级 / 更新版本](#升级--更新版本) · [卸载](#卸载) · [怎么用](#怎么用) · [环境变量](#环境变量) · [API](#api) · [部署](#部署https-反代示例) · [FAQ](#faq)

- 输入网址 → 生成短链（形如 `https://你的域名/k7m2pqx9d`）
- 默认 **一次性**：第一个人点开 302 跳转后，第二个人再点只看到「这条链接已经用过了」
- 也可以设 **N 次**、**有效期**（5 分钟 ~ 365 天，或永不过期），两者同时生效、先到先失效
- 一个 `docker compose up -d` 就能跑：**Node 22 内置 SQLite，零 npm 依赖**
- 自带管理页（`/admin`，默认令牌 `awalink`，可用 `ADMIN_TOKEN` 修改或 `off` 关闭）看统计 / 删除链接
- **真实链接只给第一次打开的人**：`HEAD` / 预取拿不到目标地址；链接用完或过期后目标地址立即从数据库清除
- 首页带完整的**免责声明 · 使用须知**
- 单个小页面，手机 / 电脑都能用；浅色 / 深色自动跟随系统

### 界面预览

| 首页（生成结果 + 本机记录） | 失效提示页（410） |
|---|---|
| ![首页](docs/screenshot-home.jpg) | ![已失效](docs/screenshot-expired.jpg) |

---

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/awahello/awalink.git
cd awalink
cp .env.example .env          # 按需改：BASE_URL、ADMIN_TOKEN（不填也行，默认密码 awalink）
docker compose up -d --build
docker compose logs awalink   # ★ 看启动横幅：首页地址 / 管理页地址 / 管理密码
```

启动横幅长这样（装完就能看到密码和入口，不用翻文档）：

```
────────────────────────────────────────────────────────────
  awaLink 已启动
  首页      http://localhost:18321/
  管理页    http://localhost:18321/admin
  管理密码：awalink   ← 默认密码，登录后请到后台「修改密码」改掉
  数据文件  /data/awalink.sqlite
────────────────────────────────────────────────────────────
```

打开 `http://服务器IP:18321/` 就能用（默认映射 `0.0.0.0:18321`，直接可访问；也可以 `curl http://127.0.0.1:18321/healthz` 自检）。
只想让本机 nginx 反代用、不对外暴露端口：`.env` 里设 `BIND_ADDR=127.0.0.1`；
端口直接暴露公网、前面没挂反代时，建议再设 `TRUST_PROXY=0`（否则限流用的 IP 可被 `X-Forwarded-For` 伪造）。

### 方式二：直接 docker run

```bash
docker run -d --name awalink --restart unless-stopped \
  -p 18321:18321 \
  -e BASE_URL=https://l.example.com \
  -e ADMIN_TOKEN=换成你自己的长随机串 \
  -e TRUST_PROXY=1 \
  -v awalink_data:/data \
  ghcr.io/awahello/awalink:latest
```

> 镜像由 GitHub Actions 推到 ghcr.io。若 `docker pull` 提示 `unauthorized`，
> 说明这个包还是私有的：GitHub → 右上角头像 → **Packages** → `awalink` → **Package settings** →
> Change visibility → Public（点一次就好）。不想折腾就直接用方式一，`docker compose up -d --build` 本地构建、不依赖 ghcr。

### 方式三：不用 Docker（本机 Node ≥ 22.13）

```bash
node --disable-warning=ExperimentalWarning src/server.js
# 或者
npm start
```

打开 `http://localhost:18321/`。

> 需要 Node ≥ 22.13（内置 `node:sqlite`）。不需要 `npm install`，没有第三方依赖。

---

## 升级 / 更新版本

在服务器的部署目录（比如 `~/awalink`）执行：

```bash
cd ~/awalink
git pull                                  # ① 拉最新代码
docker compose up -d --build              # ② 重新构建镜像并重启容器
docker compose logs awalink | tail -20    # ③ 看启动横幅：awaLink vX.Y.Z 已启动
curl -s http://127.0.0.1:18321/healthz    # ④ {"ok":true,"version":"X.Y.Z"} 就是升级成功
```

- **数据不丢**：短链、打开次数、后台改过的管理密码都在 docker 卷 `awalink_awalink_data` 里，重建容器不受影响（只要部署目录还叫 `awalink`）。
- **以后每次升级都是这两步**：`git pull` → `docker compose up -d --build`。
- **怎么知道当前版本**：`curl -s http://127.0.0.1:18321/healthz` 看 `version`，或 `docker compose logs awalink | head -3` 看启动横幅。
- **别用 `docker compose down -v`**：`-v` 会删掉数据卷（短链和后台密码全没）。
- **`.env` 不会被覆盖**：新版本新增的环境变量都是可选的，不填用默认值；想用新变量照 `.env.example` 加。
- **回退到旧版本**：`git log --oneline` 找到旧提交号 → `git checkout <提交号>` → `docker compose up -d --build`；回退完再 `git checkout main` 回到最新。
- **当初是下载 zip 不是 git clone 的**（`git pull` 报 `not a git repository`）：

```bash
cd ~
git clone https://github.com/awahello/awalink.git awalink-new
cp awalink/.env awalink-new/.env 2>/dev/null || true
cd awalink && docker compose down
cd ~ && mv awalink awalink-old && mv awalink-new awalink
cd awalink && docker compose up -d --build
```

> 目录名保持 `awalink`，数据卷 `awalink_awalink_data` 才认得上（compose 的卷名带目录名）。

---

## 卸载

```bash
cd ~/awalink
docker compose down            # 停容器、删容器（数据卷保留）

# 想连数据一起删干净：
docker compose down -v         # 删掉数据卷 awalink_awalink_data（短链 + 后台密码全没）
# 或者手动删卷：docker volume rm awalink_awalink_data
# 顺手删掉本地镜像：docker image rm ghcr.io/awahello/awalink:latest

cd ~ && rm -rf awalink         # 删掉代码目录
```

- 之前配过 nginx 反代：把 `/etc/nginx/conf.d/awalink.conf` 删掉（或注释掉），`nginx -t && nginx -s reload`。
- 用 `docker run` 装的：`docker rm -f awalink`、`docker volume rm awalink_data`、`docker image rm ghcr.io/awahello/awalink:latest`。
- 忘了卷叫什么：`docker volume ls | grep awalink`。
- 卸载完 18321 端口就空出来了：`ss -lntp | grep 18321` 应该没输出。

---

## 怎么用

1. 打开首页，填「目标链接」（`https://…` 或直接写 `example.com/xxx`，没写协议自动补 `https://`）
2. 选「有效期」（5 分钟 / 1 小时 / 1 天 / 7 天 / 30 天 / 自定义 / 永不过期）
3. 选「可打开次数」（默认 **1 次**，也可 3 次 / 10 次 / 自定义 / 不限）
4. 点「生成短链接」→ 复制短链发给对方

对方打开短链 → 302 跳转到你的真实网址（同时扣掉 1 次）。
次数用完 / 过期 / 被管理员删除后再访问，会看到对应的失效页（HTTP 410 / 404）。

**本机生成记录**：首页下方会记下你在当前浏览器生成过的链接（localStorage，不上传服务器），
点短链文字可复制，状态（还剩几次 / 还剩多久 / 已失效）会在打开页面时自动刷新。

**管理页**（`/admin`）：默认密码 **`awalink`**。进去后可以看统计、最近 200 条链接、删除某条（删除后立刻失效），
页面底部「**修改管理密码**」可以直接改密码。列表里**只显示目标域名，不显示完整地址**；
还在用默认密码时，页面顶部会有红字警告提醒你去改。

### 管理密码怎么改 / 忘了怎么办

| 想干嘛 | 怎么做 |
|---|---|
| 改密码（推荐） | 登录 `/admin` → 页面底部「修改管理密码」→ 输新密码（6~128 个字符）→ 改完**立刻生效、旧密码马上作废**，重启容器也还在（scrypt 哈希存在数据库里） |
| 用环境变量指定 | `.env` 里设 `ADMIN_TOKEN=你的密码` 再 `docker compose up -d`。**后台改过密码后以后台的为准**（页面会显示当前密码来源） |
| 忘了密码 | 服务器上设 `RESET_ADMIN_PASSWORD=1` 重启一次（`RESET_ADMIN_PASSWORD=1 docker compose up -d`），后台改的密码会被清掉，回到 `ADMIN_TOKEN` / 默认 `awalink`；重置完把这一行去掉 |
| 关掉管理接口 | `.env` 设 `ADMIN_TOKEN=off`（`/admin`、`/api/admin/*` 全部 403） |

### 改了密码登不上？命令行救援

在服务器部署目录跑（读写的 SQLite 就是服务器进程正在用的那一份）：

```bash
docker compose exec awalink node src/admin-cli.js status
```

会打印：当前管理密码来源（`default` / `env` / `db` / `off`）、数据库里有没有后台密码（最后修改时间）、
`ADMIN_TOKEN` 环境变量、`RESET_ADMIN_PASSWORD`、链接数。

```bash
# 直接把密码改成新的（绕过网页，写的就是服务器正在用的库）
docker compose exec awalink node src/admin-cli.js set-password 你的新密码

# 清掉后台密码，回到环境变量 / 默认 awalink
docker compose exec awalink node src/admin-cli.js reset
```

登不上的常见原因（`status` 一眼能看出来）：

| 现象 | 原因 / 解决 |
|---|---|
| 来源是 `default`（改完怎么又回默认了） | `.env` 里 `RESET_ADMIN_PASSWORD=1` 没去掉（每次重启都重置）；或者数据卷被重建过（`docker compose down -v` / 换了目录名 / 1Panel 里新建了编排） |
| 来源是 `db`，但你输的是 `.env` 里 `ADMIN_TOKEN` 的值 | 后台改过密码后**以后台密码为准**，`ADMIN_TOKEN` 不生效（启动横幅会提示）→ 用后台密码登录，或 `admin-cli.js reset` 清掉后台密码 |
| 启动横幅版本号不是最新的 | 升级没加 `--build`，容器还是旧镜像：`docker compose up -d --build` |
| 网页改完密码提示什么？ | 成功会显示「已修改，并用新密码验证通过（最后修改 HH:MM:SS）」——页面会立刻拿新密码再请求一次确认；显示红字就把红字发给开发者。输入框是明文显示，别让浏览器密码管理器自动填 |
| 输对了还是 401 | 看有没有大小写 / 复制带了不可见字符；用 `admin-cli.js set-password` 重设一个简单的再试 |

### 两个贴心细节

| 情况 | 行为 |
|---|---|
| `HEAD` 请求、`Sec-Purpose: prefetch` 预取（浏览器预加载、部分聊天软件预览） | **只回 200「还有效」提示页**：不扣次数，也不带 `Location` 头、不透露目标地址 —— 既不会把一次性链接提前「用掉」，也没法拿 HEAD 把真实链接探出来 |
| 爬虫 / 搜索引擎 | 全站 `X-Robots-Tag: noindex` + `robots.txt` 全禁止，短链不会被收录 |

> 注意：如果某个聊天软件用普通 GET 抓链接预览（不带头），仍会消耗一次。发一次性链接前可以先自己 HEAD 一下确认状态。

### 真实链接谁能看到

- 只有**真正打开（消耗一次机会的 GET）**的人，才会在 `302 Location` 里拿到目标地址
- `HEAD` / 预取 → 只有 200 提示页，没有目标地址
- `GET /api/links/{code}` → 只有状态（剩几次 / 还剩多久），没有目标地址
- `/api/admin/links` → 只给目标**域名**（`targetHost`），不给路径和参数
- 链接用完 / 过期后 → 数据库里的 `target` 立即清空（`''`），谁也查不回来；过期链接被访问或定时清理时同样会清空
- 跳转时 `Referrer-Policy: no-referrer`，不会把短链地址带给目标网站

---

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `BASE_URL` | 空 | 对外地址，生成短链时拼在短码前面（如 `https://l.example.com`）。不填则按请求的 `Host` / `X-Forwarded-Proto` 自动推导 |
| `ADMIN_TOKEN` | `awalink` | 管理令牌（`/admin` 与 `/api/admin/*`）。**不设置 = 用内置默认令牌 `awalink`**（代码公开，谁都知道，管理页会红字提醒）；设成 `off` / `none` / `disabled` = 关闭管理接口；设成其它值 = 用你自己的令牌（**在后台「修改密码」改过之后，以后台密码为准**） |
| `RESET_ADMIN_PASSWORD` | 空 | 设 `1` 重启一次：清掉后台「修改密码」改过的密码，回到 `ADMIN_TOKEN` / 默认令牌（忘了密码时用，用完记得去掉） |
| `TRUST_PROXY` | `1` | 是否信任反代的 `X-Forwarded-For` / `X-Forwarded-Proto`。在 nginx / CDN 后面保持 1；**直接暴露公网请设 0** |
| `PORT` | `18321` | 监听端口（容器内 / 本地运行都默认 18321） |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data` | 数据目录（SQLite 文件 `awalink.sqlite` 放这里） |
| `DB_FILE` | `$DATA_DIR/awalink.sqlite` | 直接指定数据库文件路径（可选） |
| `MIN_TTL_SECONDS` | `10` | 有效期下限（秒） |
| `MAX_TTL_SECONDS` | `31536000` | 有效期上限（秒，默认 365 天） |
| `DEFAULT_TTL_SECONDS` | `86400` | 不传 `ttlSeconds` 时的默认有效期（1 天） |
| `MAX_CLICKS` | `100000` | 可打开次数上限 |
| `DEFAULT_MAX_CLICKS` | `1` | 不传 `maxClicks` 时的默认次数（1 = 一次性） |
| `RATE_CREATE_MAX` | `30` | 创建接口限流：每窗口每个 IP 最多 N 次 |
| `RATE_CREATE_WINDOW_SECONDS` | `600` | 创建限流窗口（秒） |
| `RATE_MISS_MAX` | `60` | 猜不存在短码的限流（跳转和 `/api/links/{code}` 都算）：每窗口每个 IP 最多 N 次 |
| `RATE_MISS_WINDOW_SECONDS` | `60` | 猜短码限流窗口（秒） |
| `RATE_ADMIN_MAX` | `10` | 管理令牌**猜错**的限流：每窗口每个 IP 最多错 N 次（超过回 429；猜对不受影响） |
| `RATE_ADMIN_WINDOW_SECONDS` | `300` | 管理令牌猜错限流窗口（秒） |
| `DEAD_RETENTION_MINUTES` | `5` | 失效链接保留分钟数：**用完 / 过期超过这么多分钟就整条从数据库删掉**（默认 5 分钟；删掉后再打开是 404「链接不存在」） |
| `PURGE_INTERVAL_SECONDS` | `60` | 清理任务多久扫一次（秒）。默认 60，保证失效链接 5 分钟左右就被删掉 |
| `DEBUG` | `0` | `1` = 每个请求打一行日志（排查「谁把链接点掉了」） |

Docker Compose 会读同目录 `.env`（照 `.env.example` 抄一份）。**`.env` 不要提交到 git。**

---

## API

所有接口都在同一个域名下，JSON 进 JSON 出。错误统一是 `{ "error": "…", "message": "中文说明" }`。

### 创建短链

```http
POST /api/links
Content-Type: application/json

{ "url": "https://example.com/page", "ttlSeconds": 3600, "maxClicks": 1 }
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `url` | 是 | 目标链接，只接受 `http` / `https`；不写协议自动补 `https://`；最长 2048 字符 |
| `ttlSeconds` | 否 | 有效期（秒）。不传 = 默认 1 天；`null` = 永不过期；范围 `MIN_TTL_SECONDS` ~ `MAX_TTL_SECONDS` |
| `maxClicks` | 否 | 可打开次数。不传 = 1 次；`null` = 不限次数；范围 1 ~ `MAX_CLICKS` |

响应 `201`：

```json
{
  "code": "k7m2pqx9d",
  "shortUrl": "https://l.example.com/k7m2pqx9d",
  "target": "https://example.com/page",
  "createdAt": 1798195786177,
  "expiresAt": 1798199386177,
  "ttlSeconds": 3600,
  "maxClicks": 1
}
```

```bash
curl -sS -X POST https://l.example.com/api/links \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/page","ttlSeconds":3600,"maxClicks":1}'
```

### 打开短链

```http
GET /{code}
```

| 结果 | 响应 |
|---|---|
| 有效 | `302 Found`，`Location: 目标地址`，`Cache-Control: no-store`（不缓存，避免「第二次失效」被缓存吞掉） |
| 次数用完 | `410 Gone`，中文提示页「这条链接已经用过了」 |
| 已过期 | `410 Gone`，中文提示页「这条链接已过期」 |
| 不存在 / 被删 | `404 Not Found`，中文提示页「链接不存在」 |
| 短码探测太频繁 | `429 Too Many Requests` |
| `HEAD` 请求 / `Sec-Purpose: prefetch` 预取（还有效时） | `200 OK`，只回「这条链接还有效」提示页，**不扣次数、不带 `Location`、不透露目标地址** |

### 查看状态（不扣次数，也不返回目标地址）

```http
GET /api/links/{code}
```

```json
{ "code": "k7m2pqx9d", "status": "active", "clicks": 0, "maxClicks": 1, "remainingClicks": 1,
  "createdAt": 1798195786177, "expiresAt": 1798199386177, "expiresInMs": 3599900 }
```

`status`：`active` / `used` / `expired`。

### 管理接口（需 `Authorization: Bearer <令牌>`，默认令牌 `awalink`）

```http
GET    /api/admin/links?limit=200     # { stats: {total, active, used, expired}, links: [...], usingDefaultToken: false, tokenSource: "default|env|db" }
DELETE /api/admin/links/{code}        # { ok: true, deleted: "k7m2pqx9d" }

POST   /api/admin/password            # 修改管理密码 { "newPassword": "新密码" } → { ok: true, tokenSource: "db" }
                                      # 改完旧密码立刻作废；新密码 6~128 字符、不能带空格；只存 scrypt 哈希
```

- `links[]` 每项：`code` / `targetHost`（**只有域名**，没有完整地址）/ `status` / `clicks` / `maxClicks` /
  `remainingClicks` / `createdAt` / `expiresAt` / `lastClickAt`；链接失效后 `targetHost` 为空字符串
- `usingDefaultToken: true` 表示当前用的是默认令牌 `awalink`（管理页会亮红字警告）
- `ADMIN_TOKEN=off` 关闭管理接口 → `403 admin_disabled`；令牌不对 → `401`；令牌猜错太多次 → `429`（`Retry-After`）

### 其它

| 路径 | 说明 |
|---|---|
| `GET /healthz` | `{"ok":true,"version":"1.1.2"}`，Docker HEALTHCHECK 用；**升级后看 version 就知道成没成** |
| `GET /api/meta` | 前端用的参数（有效期 / 次数上下限、`adminEnabled`、`adminUsingDefaultToken`、`adminTokenSource`: off/default/env/db） |
| `GET /robots.txt` | 全站 Disallow |

---

## 部署（HTTPS 反代示例）

容器默认映射 `0.0.0.0:18321`，前面挂 nginx 即可（同机 `proxy_pass http://127.0.0.1:18321`）。
不想对外暴露 18321：`.env` 设 `BIND_ADDR=127.0.0.1`（只绑本机，由 nginx 对外）。示例见 [`deploy/nginx.conf.example`](deploy/nginx.conf.example)：

```nginx
server {
    listen 443 ssl http2;
    server_name l.example.com;

    ssl_certificate     /etc/letsencrypt/live/l.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/l.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:18321;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

然后在 `.env` 里写 `BASE_URL=https://l.example.com`、`TRUST_PROXY=1`。

**上 CDN / Cloudflare 时**：不要给短链路径开缓存（`Cache-Control: no-store` 已经声明了，但有的 CDN 会忽略 —— 在缓存规则里把 `/*` 设为「不缓存 / 绕过」即可），否则「第二次就失效」可能被边缘缓存挡住。

**备份**：整个 `awalink.sqlite`（含 `-wal` / `-shm`）就是全部数据，停容器后拷走即可。

---

## 设计细节（为什么不会「一次链接被两个人同时打开」）

- 扣次数是一条 SQL 原子完成的：

  ```sql
  UPDATE links SET clicks = clicks + 1, last_click_at = ?
   WHERE code = ?
     AND (expires_at IS NULL OR expires_at > ?)
     AND (max_clicks IS NULL OR clicks < max_clicks)
  RETURNING target, clicks, max_clicks, expires_at
  ```

  SQLite 写操作串行，`UPDATE … RETURNING` 要么改到 1 行（成功跳转）要么 0 行（失败后再查原因）。
  20 个请求同时点一条一次性链接，只有 1 个拿到 302（测试里覆盖了）。
- 短码：31 个字符的字母表（去掉了容易看错的 `i l o 0 1`），9 位，约 `31^9 ≈ 2.6×10¹³` 种；
  随机数用 `crypto.randomInt`。猜不存在的短码会被限流（默认 60 次 / 分钟 / IP）。
- 短码撞车：`INSERT OR IGNORE`，撞了就换一个重试，不会覆盖别人的链接。
- 安全：目标链接只放行 `http/https`（`javascript:` / `data:` / 带账号密码的链接都拒绝）；
  全站 CSP、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Cross-Origin-Resource-Policy: same-origin`、`Referrer-Policy: no-referrer`；
  跳转响应 `no-store`；静态资源走白名单映射（不存在路径穿越）；所有页面文本都经过转义 / `textContent`。
- 隐私（真实链接只给第一次打开的人）：
  - `HEAD` / 预取只回 `200` 提示页（无 `Location`、无目标地址）—— 堵掉「拿 HEAD 探出真实链接」的路
  - 用完最后一次 / 过期 → 立即 `UPDATE links SET target = ''`，数据库里只留短码和计数
  - 管理接口只给 `targetHost`（域名），不给完整地址（路径 / 查询参数里可能有 token 之类的敏感信息）
  - 跳转带 `Referrer-Policy: no-referrer`，短链地址不会泄露给目标网站
- 限流三件套：创建接口（30 次 / 10 分钟 / IP）、猜不存在的短码（跳转 + `/api/links/{code}` 都算，60 次 / 分钟 / IP）、
  管理令牌猜错（10 次 / 5 分钟 / IP；猜对了不受影响，不会把自己锁在外面）。
- 清理：每 60 秒扫一次，**用完 / 过期超过 `DEAD_RETENTION_MINUTES`（默认 5 分钟）的链接整条删除**（不长期保存数据）；
  `/healthz` 给容器探活并返回版本号。

---

## 开发与测试

```bash
npm test          # node --test：50 条测试（校验 / 存储 / 限流 / 口令 / 接口全流程）
npm run dev       # --watch 改代码自动重启
sh scripts/secret-guard.sh --all   # 密钥扫描（CI 也跑）
```

测试覆盖：URL 校验与协议白名单、次数 / 有效期边界、并发点一次性链接只成功一次、
HEAD / 预取不扣次数也不泄露目标地址、过期与用完的状态、用完 / 过期后目标地址被清除、
限流 429（创建 / 猜短码 / 管理令牌）、默认令牌与 `ADMIN_TOKEN=off`、后台改密码（旧密码作废 / 只存哈希 / 优先级）、
`RESET_ADMIN_PASSWORD`、管理接口 401/403/删除、CSP 与安全头、ETag 304、路径穿越、XSS 转义。

```
.
├── src/
│   ├── server.js      入口：读配置 → 开 SQLite → 起 HTTP → 定时清理
│   ├── app.js         路由与全部接口逻辑
│   ├── store.js       SQLite 数据层（原子扣次数、失效抹目标、settings 表）
│   ├── admin.js       管理口令：来源解析 / scrypt 哈希校验 / 重置
│   ├── validate.js    目标链接 / 选项校验
│   ├── ratelimit.js   内存限流器
│   ├── pages.js       失效提示页（服务端渲染，自包含样式）
│   ├── codes.js       短码生成
│   └── config.js      环境变量 → 配置
├── public/            首页 / 管理页 / 样式 / 脚本 / 图标（无构建步骤）
├── test/              node:test 测试
├── deploy/            nginx 反代示例
├── scripts/           secret-guard.sh（提交前密钥扫描）
├── Dockerfile · docker-compose.yml · docker-entrypoint.sh
└── .github/workflows/ ci.yml（测试）· docker-image.yml（推 ghcr.io）
```

---

## FAQ

**Q：链接能「撤回」吗？**
能。`/admin` 里删除，或 `DELETE /api/admin/links/{code}`，删完立刻 404。

**Q：谁能看到短链指向的真实网址？**
只有真正打开（消耗一次机会的 GET）的人 —— 302 的 `Location` 里才有目标地址。`HEAD` / 预取只回「还有效」提示页；
状态接口不返回地址；管理接口只有目标域名；链接用完或过期后数据库里的目标地址立刻清空。

**Q：`/admin` 的默认密码是什么？**
`awalink`（环境变量 `ADMIN_TOKEN` 可改；设 `ADMIN_TOKEN=off` 关闭管理接口）。默认令牌写在公开代码里，**部署后请尽快改掉** ——
管理页顶部会有红字提醒，登录也按 IP 限流防暴力猜。

**Q：为什么「永不过期 + 不限次数」也能生成？**
可以，那就是一条普通短链。想临时就用「次数」或「有效期」任意一个限制。

**Q：数据存在哪？**
SQLite 单文件（默认 `/data/awalink.sqlite`，WAL 模式）。没有任何外部依赖。

**Q：支持自定义短码 / 自定义域名吗？**
不支持自定义短码（防碰撞、防钓鱼占用）。自定义域名用 `BASE_URL` 即可（反代到同一个服务）。

**Q：Node 报 `node:sqlite` 找不到？**
Node 版本太低，需要 ≥ 22.13。

---

## License

[MIT](LICENSE)
