#!/usr/bin/env node
// ============================================================
// 启动入口：读配置 → 开 SQLite → 起 HTTP 服务 → 定时清理失效记录
// ============================================================

import http from 'node:http';
import { loadConfig } from './config.js';
import { LinkStore } from './store.js';
import { createApp } from './app.js';

function main() {
  const config = loadConfig();
  const store = new LinkStore(config.dbFile);
  const app = createApp({ config, store });
  const server = http.createServer(app);

  // 反代（nginx 默认 keepalive 60s）后面，服务端的 keepalive 要更长，否则偶发 502
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  server.requestTimeout = 30_000;

  // 清理失效超过 RETENTION_DAYS 天的老记录（启动时也清一次）
  const purge = () => {
    try {
      const removed = store.purge(Date.now(), config.retentionMs);
      if (removed > 0) console.log(`[awalink] 已清理失效记录 ${removed} 条`);
    } catch (err) {
      console.error('[awalink] 清理失败:', err);
    }
  };
  purge();
  const timer = setInterval(purge, config.purgeIntervalMs);
  timer.unref();

  server.listen(config.port, config.host, () => {
    console.log(`[awalink] 服务已启动  http://${config.host}:${config.port}`);
    console.log(`[awalink] 数据文件    ${config.dbFile}`);
    console.log(`[awalink] 对外地址    ${config.baseUrl || '（未设 BASE_URL，按请求 Host 自动生成）'}`);
    console.log(`[awalink] 管理接口    ${config.adminToken ? '已开启 /admin' : '已关闭（未设 ADMIN_TOKEN）'}`);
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
