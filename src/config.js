// ============================================================
// 配置：全部来自环境变量，启动时读一次并冻结
// 所有数值都会钳制在合理区间，写错了也只是回落到默认值，不会把服务搞挂
// ============================================================

import path from 'node:path';

/** 把环境变量转成整数：非法值回落默认值，再钳制到 [min, max] */
function intEnv(value, fallback, min, max) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** 把「是/否」类环境变量转成布尔：只有明确写 0 / false / off / no 才算关 */
function boolEnv(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}

export function loadConfig(env = process.env) {
  const dataDir = (env.DATA_DIR || './data').trim() || './data';

  // 有效期边界：默认 10 秒 ~ 365 天；默认有效期 1 天
  const minTtlSeconds = intEnv(env.MIN_TTL_SECONDS, 10, 1, 86400);
  const maxTtlSeconds = intEnv(env.MAX_TTL_SECONDS, 365 * 86400, minTtlSeconds, 10 * 365 * 86400);
  const defaultTtlSeconds = Math.min(
    maxTtlSeconds,
    Math.max(minTtlSeconds, intEnv(env.DEFAULT_TTL_SECONDS, 86400, minTtlSeconds, maxTtlSeconds)),
  );

  // 可打开次数边界：默认最多 10 万次；不传时默认 1 次（一次性）
  const maxClicks = intEnv(env.MAX_CLICKS, 100000, 1, 1_000_000_000);
  const defaultMaxClicks = intEnv(env.DEFAULT_MAX_CLICKS, 1, 1, maxClicks);

  return Object.freeze({
    port: intEnv(env.PORT, 18321, 0, 65535), // 默认 18321：避开常见的 3000 / 8080
    host: (env.HOST || '0.0.0.0').trim() || '0.0.0.0',

    // 数据存储：SQLite 单文件
    dataDir,
    dbFile: (env.DB_FILE || '').trim() || path.join(dataDir, 'awalink.sqlite'),

    // 对外地址（生成短链时用）；留空则按请求的 Host / X-Forwarded-Proto 推导
    baseUrl: (env.BASE_URL || '').trim().replace(/\/+$/, ''),

    // 部署在 nginx / CDN 后面时保持 true（取 X-Forwarded-For 做限流）；裸奔暴露公网可设 0
    trustProxy: boolEnv(env.TRUST_PROXY, true),

    // 管理接口令牌；留空 = 关闭 /admin 管理接口
    adminToken: (env.ADMIN_TOKEN || '').trim(),

    // 有效期 / 次数限制
    minTtlSeconds,
    maxTtlSeconds,
    defaultTtlSeconds,
    maxClicks,
    defaultMaxClicks,

    // 限流（按 IP、固定窗口）
    rateCreateMax: intEnv(env.RATE_CREATE_MAX, 30, 1, 100000),
    rateCreateWindowMs: intEnv(env.RATE_CREATE_WINDOW_SECONDS, 600, 1, 86400) * 1000,
    rateMissMax: intEnv(env.RATE_MISS_MAX, 60, 1, 100000),
    rateMissWindowMs: intEnv(env.RATE_MISS_WINDOW_SECONDS, 60, 1, 86400) * 1000,
    // 限流表里最多记多少个 IP（防内存被打爆，超出时淘汰最早插入的）
    rateMaxKeys: intEnv(env.RATE_MAX_KEYS, 50000, 100, 1_000_000),

    // 请求体上限（创建链接的 JSON 很小，16KB 足够）
    maxBodyBytes: intEnv(env.MAX_BODY_BYTES, 16 * 1024, 256, 1024 * 1024),

    // 调试日志：设为 1 时每个请求打一行（排查「谁把我的链接点掉了」用）
    debug: boolEnv(env.DEBUG, false),

    // 失效链接的保留时长：过期/用完超过这个时间就清掉（页面依旧显示已失效）
    retentionMs: intEnv(env.RETENTION_DAYS, 7, 1, 3650) * 86400 * 1000,
    // 清理任务的执行间隔
    purgeIntervalMs: intEnv(env.PURGE_INTERVAL_SECONDS, 3600, 10, 86400) * 1000,
  });
}
