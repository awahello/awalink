// ============================================================
// 配置：全部来自环境变量，启动时读一次并冻结
// 所有数值都会钳制在合理区间，写错了也只是回落到默认值，不会把服务搞挂
// ============================================================

import path from 'node:path';
import { readFileSync } from 'node:fs';

// 版本号：直接读 package.json —— 升级后看启动横幅或 /healthz 就知道版本变没变
export const APP_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// 内置默认管理令牌（用户 2026-12-25 要求：/admin 不配置也能用默认密码进）
// ⚠ 这个值是公开写在代码里的，任何知道它的人都能进管理页 → 管理页会提示去改 ADMIN_TOKEN
export const DEFAULT_ADMIN_TOKEN = 'awalink';

// ADMIN_TOKEN 设成这些值 = 关闭管理接口
const ADMIN_OFF_VALUES = ['off', 'none', 'disabled', 'false', '0'];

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

  // 管理令牌：ADMIN_TOKEN 没设 → 用内置默认 awalink；
  //          设成 off / none / disabled → 关闭管理接口；其它值 → 用设置的值
  const rawAdminToken = (env.ADMIN_TOKEN || '').trim();
  const adminDisabled = ADMIN_OFF_VALUES.includes(rawAdminToken.toLowerCase());
  const adminToken = adminDisabled ? '' : (rawAdminToken || DEFAULT_ADMIN_TOKEN);
  const adminUsingDefaultToken = !adminDisabled && !rawAdminToken;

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

    // 管理接口令牌（默认 awalink；ADMIN_TOKEN=off 关闭管理接口）
    adminToken,
    adminUsingDefaultToken,
    // 设 RESET_ADMIN_PASSWORD=1 重启一次：清掉后台改过的密码（忘了密码时用）
    resetAdminPassword: boolEnv(env.RESET_ADMIN_PASSWORD, false),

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
    // 管理令牌猜错限流（防暴力破解）
    rateAdminMax: intEnv(env.RATE_ADMIN_MAX, 10, 1, 100000),
    rateAdminWindowMs: intEnv(env.RATE_ADMIN_WINDOW_SECONDS, 300, 1, 86400) * 1000,
    // 限流表里最多记多少个 IP（防内存被打爆，超出时淘汰最早插入的）
    rateMaxKeys: intEnv(env.RATE_MAX_KEYS, 50000, 100, 1_000_000),

    // 请求体上限（创建链接的 JSON 很小，16KB 足够）
    maxBodyBytes: intEnv(env.MAX_BODY_BYTES, 16 * 1024, 256, 1024 * 1024),

    // 调试日志：设为 1 时每个请求打一行（排查「谁把我的链接点掉了」用）
    debug: boolEnv(env.DEBUG, false),

    // 失效链接保留多久：用完 / 过期超过这么多分钟就整条从数据库删掉（默认 5 分钟，不长期保存数据）
    deadRetentionMs: intEnv(env.DEAD_RETENTION_MINUTES, 5, 1, 525600) * 60 * 1000,
    // 清理任务的执行间隔（默认 60 秒扫一次，保证失效链接 5 分钟左右就被删掉）
    purgeIntervalMs: intEnv(env.PURGE_INTERVAL_SECONDS, 60, 5, 86400) * 1000,
  });
}
