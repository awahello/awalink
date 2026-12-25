// ============================================================
// HTTP 入口逻辑（不直接监听端口，方便测试里注入 config / store / now）
//
// 路由：
//   GET  /               首页（生成短链的页面）
//   GET  /admin          管理页（默认令牌 awalink；ADMIN_TOKEN 可改，设 off 关闭）
//   GET  /healthz        健康检查
//   POST /api/links      创建短链  { url, ttlSeconds?, maxClicks? }
//   GET  /api/links/:code 查看某条短链状态（不扣次数、不返回目标地址）
//   GET  /api/admin/links 管理：统计 + 最近链接（需 Bearer 令牌；只给目标域名，不给完整地址）
//   DEL  /api/admin/links/:code 管理：删除某条
//   POST /api/admin/password 管理：修改管理密码（改完旧密码作废，新密码只存哈希进 SQLite）
//   GET  /:code          短链跳转（扣一次次数，302 到目标地址；HEAD / 预取只回 200 有效页，不透露目标）
//   GET  /style.css 等   静态资源（白名单映射，无路径拼接 → 不会被穿越）
// ============================================================

import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODE_LENGTH, CODE_RE, generateCode } from './codes.js';
import { MAX_TARGET_LENGTH, ValidationError, normalizeTarget, parseCreateOptions } from './validate.js';
import { RateLimiter } from './ratelimit.js';
import { renderNotice, renderRedirectBody } from './pages.js';
import { SETTING_ADMIN_TOKEN, adminState, checkAdminToken, hashPassword, verifyPassword } from './admin.js';
import { APP_VERSION } from './config.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

// 静态路由白名单：路径 → 文件名（写死映射，不做任何拼接，杜绝路径穿越）
const STATIC_ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/admin': 'admin.html',
  '/style.css': 'style.css',
  '/app.js': 'app.js',
  '/admin.js': 'admin.js',
  '/favicon.svg': 'favicon.svg',
  '/favicon.ico': 'favicon.svg',
  '/robots.txt': 'robots.txt',
};

// 页面 CSP：脚本/样式只允许同源，禁内联脚本与内联事件
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
// 提示页 / 跳转兜底页：完全自包含，不允许加载任何外部资源
const PLAIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// 302 响应体里的小页面
const REDIRECT_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// 所有响应都带的基础安全头
const COMMON_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/** 启动时把 public/ 下的页面与静态资源读进内存（小白文件，免每次读盘） */
function loadStaticFiles() {
  const routes = new Map();
  const files = new Map();
  for (const [route, name] of Object.entries(STATIC_ROUTES)) {
    let file = files.get(name);
    if (!file) {
      const body = readFileSync(join(PUBLIC_DIR, name));
      const type = MIME_TYPES[extname(name)] || 'application/octet-stream';
      file = {
        body,
        type,
        etag: `"${createHash('sha1').update(body).digest('base64url')}"`,
        csp: type.startsWith('text/html') ? PAGE_CSP : null,
      };
      files.set(name, file);
    }
    routes.set(route, file);
  }
  return routes;
}

/** 统一发响应：自动带安全头 + Content-Length（HEAD 不带 body） */
function send(res, status, headers, body, head = false) {
  const finalHeaders = { ...COMMON_HEADERS, ...headers };
  if (body !== undefined) finalHeaders['Content-Length'] = Buffer.byteLength(body);
  res.writeHead(status, finalHeaders);
  res.end(head || body === undefined ? undefined : body);
}

function sendJson(res, status, data, extra = {}, head = false) {
  const body = JSON.stringify(data);
  send(res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }, body, head);
}

function sendNotice(res, kind, head, extra = {}) {
  const { status, html } = renderNotice(kind);
  return send(res, status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': PLAIN_CSP,
    'X-Robots-Tag': 'noindex, nofollow',
    ...extra,
  }, html, head);
}

/** 取客户端 IP：只有明确信任反代时才看 X-Forwarded-For 的第一段 */
function clientIp(req, trustProxy) {
  let ip = '';
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) ip = xff.split(',')[0].trim();
  }
  if (!ip) ip = req.socket.remoteAddress || 'unknown';
  if (/^::ffff:/i.test(ip)) ip = ip.slice(7); // IPv4-mapped IPv6 → IPv4
  return ip.slice(0, 64);
}

/** 生成给用户看的短链前缀（协议 + 主机） */
function publicBase(req, config) {
  if (config.baseUrl) return config.baseUrl;
  const host = String(req.headers.host || '');
  if (!/^[A-Za-z0-9.\-:[\]]{1,255}$/.test(host)) return `http://localhost:${config.port}`;
  let proto = 'http';
  if (config.trustProxy) {
    const xf = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (xf === 'https') proto = 'https';
  } else if (req.socket && req.socket.encrypted) {
    proto = 'https';
  }
  return `${proto}://${host}`;
}

/** 是否浏览器的预取 / 预渲染请求（这种请求只看状态，不消耗次数） */
function isPrefetch(req) {
  const purpose = `${req.headers['sec-purpose'] || ''} ${req.headers['purpose'] || ''}`.toLowerCase();
  return purpose.includes('prefetch') || purpose.includes('prerender');
}

/** 读取 JSON 请求体，超过 maxBytes 直接拒绝（413） */
function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const fail = (code) => reject(Object.assign(new Error(code), { code }));

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) return fail('TOO_LARGE');

    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        return fail('TOO_LARGE');
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (size === 0) return fail('BAD_JSON');
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        fail('BAD_JSON');
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/** 列表行里的状态（与 store 的口径一致：过期优先，其次用完） */
function linkStatus(link, now) {
  if (link.expiresAt !== null && link.expiresAt <= now) return 'expired';
  if (link.maxClicks !== null && link.clicks >= link.maxClicks) return 'used';
  return 'active';
}

/**
 * 创建请求处理函数
 * @param {{config: object, store: import('./store.js').LinkStore, now?: () => number}} deps
 */
export function createApp({ config, store, now = Date.now }) {
  const files = loadStaticFiles();

  // 三个独立限流器：创建接口 / 猜测不存在的短码 / 管理令牌猜错
  const createLimiter = new RateLimiter({
    max: config.rateCreateMax, windowMs: config.rateCreateWindowMs, now, maxKeys: config.rateMaxKeys,
  });
  const missLimiter = new RateLimiter({
    max: config.rateMissMax, windowMs: config.rateMissWindowMs, now, maxKeys: config.rateMaxKeys,
  });
  const adminLimiter = new RateLimiter({
    max: config.rateAdminMax, windowMs: config.rateAdminWindowMs, now, maxKeys: config.rateMaxKeys,
  });

  /** 管理接口鉴权：管理接口关闭 → 403；令牌错 → 401（猜错多了 429）；对 → true */
  function adminGate(req, res, ip) {
    const state = adminState(config, store);
    if (state.source === 'off') {
      sendJson(res, 403, { error: 'admin_disabled', message: '管理接口已关闭（ADMIN_TOKEN=off）' });
      return false;
    }
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (checkAdminToken(state, token)) return true;

    // 令牌不对：按 IP 限流，防止暴力猜（正确令牌不受影响）
    const rl = adminLimiter.take(ip);
    if (!rl.allowed) {
      sendJson(res, 429, { error: 'rate_limited', message: `令牌尝试太频繁，请 ${rl.retryAfterSeconds} 秒后再试` }, { 'Retry-After': String(rl.retryAfterSeconds) });
      return false;
    }
    sendJson(res, 401, { error: 'unauthorized', message: '管理令牌不正确' }, { 'WWW-Authenticate': 'Bearer' });
    return false;
  }

  // ---------- 创建短链 ----------
  async function handleCreate(req, res, ip, t) {
    // 1) 限流（防刷）
    const rl = createLimiter.take(ip);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: 'rate_limited', message: `生成太频繁了，请 ${rl.retryAfterSeconds} 秒后再试` }, { 'Retry-After': String(rl.retryAfterSeconds) });
    }
    // 2) 只接 JSON
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return sendJson(res, 415, { error: 'unsupported_media_type', message: '请求需要 application/json' });
    }
    // 3) 读并解析请求体
    let body;
    try {
      body = await readJsonBody(req, config.maxBodyBytes);
    } catch (err) {
      if (err && err.code === 'TOO_LARGE') {
        sendJson(res, 413, { error: 'payload_too_large', message: '请求内容太大了' });
        req.resume(); // 把剩下的数据读掉，连接还能正常关闭
        return;
      }
      return sendJson(res, 400, { error: 'bad_json', message: '请求内容不是合法的 JSON' });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { error: 'bad_json', message: '请求内容需要是一个 JSON 对象' });
    }
    // 4) 校验目标链接与选项
    let target;
    let options;
    try {
      target = normalizeTarget(body.url);
      options = parseCreateOptions(body, config, t);
    } catch (err) {
      if (err instanceof ValidationError) return sendJson(res, 400, { error: 'invalid_input', message: err.message });
      throw err;
    }
    // 5) 生成短码并写库（短码撞了换一个重试，最多 5 次）
    let code = '';
    for (let i = 0; i < 5; i += 1) {
      const candidate = generateCode();
      if (store.create({ code: candidate, target, now: t, expiresAt: options.expiresAt, maxClicks: options.maxClicks })) {
        code = candidate;
        break;
      }
    }
    if (!code) return sendJson(res, 503, { error: 'code_unavailable', message: '生成失败，请再试一次' });

    const base = publicBase(req, config);
    const shortUrl = `${base}/${code}`;
    return sendJson(res, 201, {
      code,
      shortUrl,
      target,
      createdAt: t,
      expiresAt: options.expiresAt,
      ttlSeconds: options.ttlSeconds,
      maxClicks: options.maxClicks,
    }, { Location: shortUrl });
  }

  // ---------- 302 跳转 ----------
  function redirect302(res, target, head) {
    const body = renderRedirectBody(target);
    res.writeHead(302, {
      ...COMMON_HEADERS,
      Location: target,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      // 跳转结果绝不缓存：否则「第二次就失效」会被浏览器/CDN 的缓存吞掉
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      Pragma: 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Content-Security-Policy': REDIRECT_CSP,
    });
    res.end(head ? undefined : body);
  }

  // ---------- 打开短链 ----------
  function handleRedirect(req, res, code, ip, head, t) {
    // 链接预览 / 预取（HEAD、Sec-Purpose: prefetch）只看状态、不扣次数，也**不返回目标地址**：
    //   只回 200「这条链接还有效」提示页（没有 Location 头）——避免聊天软件/浏览器预取
    //   把「一次性链接」提前用掉，也避免别人拿 HEAD 探出真实链接。
    //   真实地址只在真正打开（GET 消耗一次）的 302 里给出。
    if (head || isPrefetch(req)) {
      const peek = store.peek(code, t);
      if (!peek) return sendNotice(res, 'missing', head);
      if (peek.status === 'expired') return sendNotice(res, 'expired', head);
      if (peek.status === 'used') return sendNotice(res, 'used', head);
      return sendNotice(res, 'alive', head);
    }

    const result = store.consume(code, t);
    if (result.outcome === 'ok') return redirect302(res, result.target, head);

    // 「不存在」的探测单独限流，防枚举短码
    if (result.outcome === 'missing') {
      const rl = missLimiter.take(ip);
      if (!rl.allowed) {
        return sendNotice(res, 'throttled', head, { 'Retry-After': String(rl.retryAfterSeconds) });
      }
      return sendNotice(res, 'missing', head);
    }
    if (result.outcome === 'expired') return sendNotice(res, 'expired', head);
    return sendNotice(res, 'used', head);
  }

  // ---------- 静态资源 ----------
  function serveFile(req, res, file, head) {
    // 用 ETag 做协商缓存（内容没变回 304）
    const inm = req.headers['if-none-match'];
    if (typeof inm === 'string' && inm.split(',').map((s) => s.trim()).includes(file.etag)) {
      const headers = { ETag: file.etag, 'Cache-Control': 'no-cache' };
      if (file.csp) headers['Content-Security-Policy'] = file.csp;
      return send(res, 304, headers, undefined);
    }
    const headers = {
      'Content-Type': file.type,
      'Cache-Control': 'no-cache',
      ETag: file.etag,
    };
    if (file.csp) headers['Content-Security-Policy'] = file.csp;
    if (file.type.startsWith('text/html')) headers['X-Robots-Tag'] = 'noindex, nofollow';
    res.writeHead(200, { ...COMMON_HEADERS, ...headers, 'Content-Length': file.body.length });
    res.end(head ? undefined : file.body);
  }

  // ---------- 路由 ----------
  async function route(req, res) {
    const method = req.method || 'GET';
    const head = method === 'HEAD';
    const url = new URL(req.url || '/', 'http://awalink.internal');
    const pathname = url.pathname;
    const t = now();
    const ip = clientIp(req, config.trustProxy);
    if (config.debug) {
      const ua = String(req.headers['user-agent'] || '').slice(0, 80);
      const purpose = String(req.headers['sec-purpose'] || req.headers['purpose'] || '');
      console.log(`[awalink] ${method} ${pathname} ip=${ip} ua="${ua}"${purpose ? ` purpose=${purpose}` : ''}`);
    }

    // 健康检查（给 Docker HEALTHCHECK / 探活用）；顺手带上版本号，方便确认升级成功
    if (pathname === '/healthz') {
      if (method !== 'GET' && !head) return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      return sendJson(res, 200, { ok: true, version: APP_VERSION }, {}, head);
    }

    // 前端用到的参数（上限 / 默认值），改环境变量后页面自动跟着变
    if (pathname === '/api/meta') {
      if (method !== 'GET' && !head) return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      const admin = adminState(config, store);
      return sendJson(res, 200, {
        codeLength: CODE_LENGTH,
        minTtlSeconds: config.minTtlSeconds,
        maxTtlSeconds: config.maxTtlSeconds,
        defaultTtlSeconds: config.defaultTtlSeconds,
        maxClicks: config.maxClicks,
        defaultMaxClicks: config.defaultMaxClicks,
        maxTargetLength: MAX_TARGET_LENGTH,
        adminEnabled: admin.source !== 'off',
        adminUsingDefaultToken: admin.source === 'default',
        adminTokenSource: admin.source, // off / default / env / db（登录页用来提示「服务端当前密码是哪来的」）
      }, {}, head);
    }

    // 创建短链
    if (pathname === '/api/links') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed', message: '仅支持 POST' }, { Allow: 'POST' });
      return handleCreate(req, res, ip, t);
    }

    // 查看短链状态（不扣次数、不返回目标地址）
    if (pathname.startsWith('/api/links/')) {
      if (method !== 'GET' && !head) return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      const code = pathname.slice('/api/links/'.length);
      const status = CODE_RE.test(code) ? store.peek(code, t) : undefined;
      if (!status) {
        // 查不存在的短码也走限流，防枚举
        const rl = missLimiter.take(ip);
        if (!rl.allowed) return sendJson(res, 429, { error: 'rate_limited', message: `请求太频繁，请 ${rl.retryAfterSeconds} 秒后再试` }, { 'Retry-After': String(rl.retryAfterSeconds) });
        return sendJson(res, 404, { error: 'not_found' });
      }
      return sendJson(res, 200, status, {}, head);
    }

    // 管理接口（需管理令牌：默认 awalink，可用 ADMIN_TOKEN 改）
    if (pathname === '/api/admin/links') {
      if (!adminGate(req, res, ip)) return;
      if (method !== 'GET' && !head) return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      const rawLimit = Number(url.searchParams.get('limit'));
      const limit = Number.isInteger(rawLimit) ? Math.min(500, Math.max(1, rawLimit)) : 100;
      // 隐私：管理接口也只给目标「域名」，不给完整地址（路径/参数里可能有敏感信息）
      const links = store.list(limit).map((link) => {
        let targetHost = '';
        try { targetHost = link.target ? new URL(link.target).host : ''; } catch { targetHost = ''; }
        const { target, ...rest } = link; // target 字段丢掉，不外传
        return {
          ...rest,
          targetHost,
          remainingClicks: link.maxClicks === null ? null : Math.max(0, link.maxClicks - link.clicks),
          status: linkStatus(link, t),
        };
      });
      const state = adminState(config, store);
      const hashRow = store.getSettingRow(SETTING_ADMIN_TOKEN);
      return sendJson(res, 200, {
        stats: store.stats(t),
        links,
        usingDefaultToken: state.source === 'default',
        tokenSource: state.source, // default / env / db
        adminPasswordUpdatedAt: hashRow ? hashRow.updatedAt : null, // 后台密码最后修改时间（毫秒）
      }, {}, head);
    }

    if (pathname.startsWith('/api/admin/links/')) {
      if (!adminGate(req, res, ip)) return;
      if (method !== 'DELETE') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'DELETE' });
      const code = pathname.slice('/api/admin/links/'.length);
      if (!CODE_RE.test(code)) return sendJson(res, 400, { error: 'bad_code', message: '短码格式不对' });
      if (!store.remove(code)) return sendJson(res, 404, { error: 'not_found' });
      return sendJson(res, 200, { ok: true, deleted: code });
    }

    // 后台修改管理密码（要带当前令牌；改完旧密码立刻作废，新密码存 scrypt 哈希进 SQLite）
    if (pathname === '/api/admin/password') {
      if (!adminGate(req, res, ip)) return;
      if (method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
        return sendJson(res, 415, { error: 'unsupported_media_type', message: '请求需要 application/json' });
      }
      let body;
      try {
        body = await readJsonBody(req, config.maxBodyBytes);
      } catch (err) {
        if (err && err.code === 'TOO_LARGE') {
          sendJson(res, 413, { error: 'payload_too_large', message: '请求内容太大了' });
          req.resume();
          return;
        }
        return sendJson(res, 400, { error: 'bad_json', message: '请求内容不是合法的 JSON' });
      }
      const next = body && typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
      if (next.length < 6 || next.length > 128) {
        return sendJson(res, 400, { error: 'invalid_input', message: '新密码长度需为 6 ~ 128 个字符' });
      }
      if (/\s/.test(next)) {
        return sendJson(res, 400, { error: 'invalid_input', message: '新密码里不能有空格' });
      }
      if (['off', 'none', 'disabled', 'false', '0'].includes(next.toLowerCase())) {
        return sendJson(res, 400, { error: 'invalid_input', message: '这个密码会被当成「关闭管理接口」，请换一个' });
      }
      store.setSetting(SETTING_ADMIN_TOKEN, hashPassword(next), t);
      // 写完立刻读回来校验一遍：确认真的落库了、也能校验通过（防止「提示成功但其实没保存」）
      if (!verifyPassword(next, store.getSetting(SETTING_ADMIN_TOKEN) || '')) {
        console.error('[awalink] 管理密码写入后校验失败：数据库可能不可写');
        return sendJson(res, 500, { error: 'password_save_failed', message: '密码保存后校验失败，请重试；还不行就看容器日志' });
      }
      console.log('[awalink] 管理密码已在后台修改（新密码立即生效，旧密码作废）');
      const row = store.getSettingRow(SETTING_ADMIN_TOKEN);
      return sendJson(res, 200, { ok: true, tokenSource: 'db', updatedAt: row ? row.updatedAt : t });
    }

    // 其余 /api/* → JSON 404
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not_found' });

    // 静态页面 / 资源
    const file = files.get(pathname);
    if (file) {
      if (method !== 'GET' && !head) {
        return send(res, 405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }, 'Method Not Allowed');
      }
      return serveFile(req, res, file, head);
    }

    // 短链跳转：/短码
    if (method === 'GET' || head) {
      const code = pathname.slice(1);
      if (!pathname.includes('/', 1) && CODE_RE.test(code)) {
        return handleRedirect(req, res, code, ip, head, t);
      }
    }

    // 其它一切路径 → 404 提示页
    return sendNotice(res, 'missing', head);
  }

  return async function handler(req, res) {
    try {
      await route(req, res);
    } catch (err) {
      // 兜底：不把异常堆栈漏给用户
      console.error('[awalink] 未处理异常:', err);
      if (!res.headersSent) {
        if (String(req.url || '').startsWith('/api/')) {
          sendJson(res, 500, { error: 'server_error', message: '服务出错了，请稍后再试' });
        } else {
          sendNotice(res, 'error', false);
        }
      } else {
        try { res.end(); } catch { /* 已断开 */ }
      }
    }
  };
}
