// ============================================================
// 管理口令：当前生效的令牌来源 + 哈希 / 校验
//
// 令牌来源优先级（谁生效）：
//   1) ADMIN_TOKEN=off / none / disabled → 管理接口关闭（最高优先，谁也进不去）
//   2) 后台「修改密码」改过的密码（存 SQLite settings 表，scrypt 哈希）—— 优先于环境变量
//   3) 环境变量 ADMIN_TOKEN
//   4) 内置默认令牌 awalink
//
// 忘了后台密码：设 RESET_ADMIN_PASSWORD=1 重启一次，会把后台改的密码清掉（回到环境变量/默认令牌）
// ============================================================

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

// settings 表里存后台密码哈希的 key
export const SETTING_ADMIN_TOKEN = 'admin_token';

const KEY_LENGTH = 32; // scrypt 输出 32 字节

/**
 * 看当前管理令牌是什么状态
 * @returns {{source:'off'}|{source:'db',hash:string}|{source:'default'|'env',token:string}}
 */
export function adminState(config, store) {
  if (!config.adminToken) return { source: 'off' }; // ADMIN_TOKEN=off
  const hash = store.getSetting(SETTING_ADMIN_TOKEN);
  if (hash) return { source: 'db', hash };
  if (config.adminUsingDefaultToken) return { source: 'default', token: config.adminToken };
  return { source: 'env', token: config.adminToken };
}

/** 生成 scrypt 哈希，格式：scrypt$<salt hex>$<hash hex> */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** 校验密码是否匹配存好的哈希（恒定时间比较） */
export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length === 0 || expected.length !== KEY_LENGTH) return false;
  const actual = scryptSync(password, salt, KEY_LENGTH);
  return timingSafeEqual(actual, expected);
}

/** 两个字符串恒定时间比较（长度不同直接 false） */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 候选令牌对不对（按当前来源校验） */
export function checkAdminToken(state, candidate) {
  if (!candidate) return false;
  if (state.source === 'db') return verifyPassword(candidate, state.hash);
  if (state.source === 'default' || state.source === 'env') return safeEqual(candidate, state.token);
  return false; // off
}

/** 启动时处理 RESET_ADMIN_PASSWORD=1：清掉后台改的密码，返回是否清了 */
export function applyAdminReset(config, store) {
  if (!config.resetAdminPassword) return false;
  return store.deleteSetting(SETTING_ADMIN_TOKEN);
}
