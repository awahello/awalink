// ============================================================
// 输入校验
//  - 目标链接：只放行 http / https，拒绝控制字符、账号密码、超长输入
//  - 选项：有效期（秒）与可打开次数
// 所有错误都抛 ValidationError，message 是给用户看的中文
// ============================================================

export const MAX_TARGET_LENGTH = 2048;

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** 规范化并校验目标链接，返回 URL.href；没写协议时自动补 https:// */
export function normalizeTarget(input) {
  if (typeof input !== 'string') throw new ValidationError('目标链接必须是文本');
  let raw = input.trim();
  if (!raw) throw new ValidationError('请填写目标链接');
  if (raw.length > MAX_TARGET_LENGTH) {
    throw new ValidationError(`目标链接太长（最多 ${MAX_TARGET_LENGTH} 个字符）`);
  }
  // 空白 / 控制字符：既防 HTTP 头注入，也避免奇怪的链接
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new ValidationError('目标链接里不能有空格、换行或控制字符');
  }
  // 没写「协议://」就当普通网址，补 https://（javascript: / data: 之类补完解析会失败或被拒）
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError('链接格式不正确，请检查是否写完整');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ValidationError('只支持 http:// 或 https:// 开头的链接');
  }
  if (!url.hostname) throw new ValidationError('链接缺少域名');
  if (url.username || url.password) throw new ValidationError('链接里不要带账号密码');
  if (url.href.length > MAX_TARGET_LENGTH) {
    throw new ValidationError(`目标链接太长（最多 ${MAX_TARGET_LENGTH} 个字符）`);
  }
  return url.href;
}

/** 校验整数型参数 */
function readInt(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${name}需为 ${min} ~ ${max} 之间的整数`);
  }
  return value;
}

/**
 * 解析创建链接的选项
 *  - ttlSeconds：不传 = 默认有效期；null = 永不过期；整数秒 = 自定义
 *  - maxClicks：不传 = 默认次数（1 次）；null = 不限次数；整数 = 自定义
 * 返回 { ttlSeconds, expiresAt, maxClicks }
 */
export function parseCreateOptions(body, config, now) {
  let ttlSeconds;
  if (body.ttlSeconds === undefined) {
    ttlSeconds = config.defaultTtlSeconds;
  } else if (body.ttlSeconds === null) {
    ttlSeconds = null; // 永不过期
  } else {
    ttlSeconds = readInt(body.ttlSeconds, '有效期（秒）', config.minTtlSeconds, config.maxTtlSeconds);
  }

  let maxClicks;
  if (body.maxClicks === undefined) {
    maxClicks = config.defaultMaxClicks;
  } else if (body.maxClicks === null) {
    maxClicks = null; // 不限次数
  } else {
    maxClicks = readInt(body.maxClicks, '可打开次数', 1, config.maxClicks);
  }

  const expiresAt = ttlSeconds === null ? null : now + ttlSeconds * 1000;
  return { ttlSeconds, expiresAt, maxClicks };
}
