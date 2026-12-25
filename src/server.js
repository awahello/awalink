#!/usr/bin/env node
// ============================================================
// 启动入口：读配置 → 开 SQLite → 起 HTTP 服务 → 打印「怎么访问 + 密码」横幅 → 定时清理
// ============================================================

import http from 'node:http';
import { APP_VERSION, loadConfig } from './config.js';
import { LinkStore } from './store.js';
import { createApp } from './app.js';
import { adminState, applyAdminReset } from './admin.js';

/** 启动横幅：安装 / 启动完成后，把「怎么访问、管理密码是什么」直接打在日志里 */
function printBanner(config, store) {
  const state = adminState(config, store);
  const base = config.baseUrl || `http://localhost:${config.port}`;
  const line = '─'.repeat(60);

  let passwordLine;
  if (state.source === 'off') passwordLine = '管理接口：已关闭（ADMIN_TOKEN=off）';
  else if (state.source === 'db') passwordLine = '管理密码：已在后台改过（忘了就设 RESET_ADMIN_PASSWORD=1 重启一次重置）';
  else if (state.source === 'env') passwordLine = '管理密码：由环境变量 ADMIN_TOKEN 指定';
  else passwordLine = `管理密码：${config.adminToken}   ← 默认密码，登录后请到后台「修改密码」改掉`;
  // 环境变量设了 ADMIN_TOKEN，但后台改过密码（以后台为准）→ 提示一下，免得以为 env 不生效是 bug
  if (state.source === 'db' && !config.adminUsingDefaultToken) {
    passwordLine += '；注意：环境变量 ADMIN_TOKEN 已被后台密码覆盖，不生效';
  }

  console.log(line);
  console.log(`  awaLink v${APP_VERSION} 已启动`);
  console.log(`  首页      ${base}/`);
  console.log(`  管理页    ${base}/admin`);
  console.log(`  ${passwordLine}`);
  console.log(`  数据文件  ${config.dbFile}`);
  console.log(line);
}

function main() {
  const config = loadConfig();
  const store = new LinkStore(config.dbFile);
  const app = createApp({ config, store });
  const server = http.createServer(app);

  // 反代（nginx 默认 keepalive 60s）后面，服务端的 keepalive 要更长，否则偶发 502
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  server.requestTimeout = 30_000;

  // RESET_ADMIN_PASSWORD=1：清掉后台改过的密码（忘了密码时用一次）
  if (applyAdminReset(config, store)) {
    console.log('[awalink] 已按 RESET_ADMIN_PASSWORD=1 重置管理密码（恢复为环境变量 / 默认令牌）');
  }

  // 清理已失效的链接：用完 / 过期超过 DEAD_RETENTION_MINUTES（默认 5 分钟）就整条删掉（启动时也清一次）
  const purge = () => {
    try {
      const removed = store.purge(Date.now(), config.deadRetentionMs);
      if (removed > 0) console.log(`[awalink] 已清理失效记录 ${removed} 条`);
    } catch (err) {
      console.error('[awalink] 清理失败:', err);
    }
  };
  purge();
  const timer = setInterval(purge, config.purgeIntervalMs);
  timer.unref();

  server.listen(config.port, config.host, () => {
    printBanner(config, store);
  });

  // 优雅退出：停止接收新连接 → 关掉空闲连接 → 关数据库
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`[awalink] 收到 ${signal}，正在退出…`);
    clearInterval(timer);
    server.close(() => {
      try { store.close(); } catch { /* 已关闭 */ }
      process.exit(0);
    });
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
