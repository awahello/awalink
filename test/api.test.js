// 接口集成测试：起一个真的 HTTP 服务（随机端口 + 临时数据目录），用 fetch 打全流程
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { LinkStore } from '../src/store.js';

/** 起一个测试服务：env 可以覆盖配置（如 RATE_CREATE_MAX、ADMIN_TOKEN） */
async function startServer(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'awalink-api-'));
  const config = loadConfig({
    DATA_DIR: dir,
    TRUST_PROXY: '0',
    MIN_TTL_SECONDS: '1',
    ...env,
  });
  const store = new LinkStore(config.dbFile);
  const server = http.createServer(createApp({ config, store }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const close = async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { base, close, store, config };
}

async function createLink(base, body, headers = {}) {
  const res = await fetch(`${base}/api/links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

/** 打开短链（不自动跟随跳转，方便看 302 本身） */
function openShort(shortUrl, init = {}) {
  return fetch(shortUrl, { redirect: 'manual', ...init });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('完整流程：生成 → 第一次 302 跳转 → 第二次 410 已用过', async () => {
  const s = await startServer();
  try {
    const { res, data } = await createLink(s.base, { url: 'example.com/hello' });
    assert.equal(res.status, 201);
    assert.match(data.code, /^[a-z0-9]{9}$/);
    assert.equal(data.shortUrl, `${s.base}/${data.code}`);
    assert.equal(data.target, 'https://example.com/hello');
    assert.equal(data.maxClicks, 1);
    assert.equal(typeof data.expiresAt, 'number');
    assert.ok(data.expiresAt > data.createdAt);

    const r1 = await openShort(data.shortUrl);
    assert.equal(r1.status, 302);
    assert.equal(r1.headers.get('location'), 'https://example.com/hello');
    assert.match(r1.headers.get('cache-control') || '', /no-store/);
    assert.equal(r1.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r1.headers.get('x-robots-tag') || '', /noindex/);
    assert.match(await r1.text(), /example\.com/);

    const r2 = await openShort(data.shortUrl);
    assert.equal(r2.status, 410);
    assert.match(await r2.text(), /已经用过/);
  } finally {
    await s.close();
  }
});

test('3 次的链接：恰好能打开 3 次', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com', maxClicks: 3, ttlSeconds: null });
    assert.equal(data.maxClicks, 3);
    assert.equal(data.expiresAt, null);

    for (let i = 0; i < 3; i += 1) {
      const r = await openShort(data.shortUrl);
      assert.equal(r.status, 302, `第 ${i + 1} 次应成功`);
    }
    const r4 = await openShort(data.shortUrl);
    assert.equal(r4.status, 410);
  } finally {
    await s.close();
  }
});

test('到期失效：ttl 1 秒，1.1 秒后变成 410 已过期（且不扣次数）', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com', ttlSeconds: 1, maxClicks: 5 });
    await sleep(1100);
    const r = await openShort(data.shortUrl);
    assert.equal(r.status, 410);
    assert.match(await r.text(), /已过期/);
    assert.equal(s.store.find(data.code).clicks, 0);
  } finally {
    await s.close();
  }
});

test('HEAD 与预取不消耗次数，也拿不到目标地址（不泄露真实链接）', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com/secret-path', maxClicks: 1 });

    // HEAD：只回 200「还有效」，没有 Location 头，也没有目标地址
    const h = await openShort(data.shortUrl, { method: 'HEAD' });
    assert.equal(h.status, 200);
    assert.equal(h.headers.get('location'), null);

    // 预取 GET：同样 200，页面里不能出现真实地址
    const p = await openShort(data.shortUrl, { headers: { 'Sec-Purpose': 'prefetch' } });
    assert.equal(p.status, 200);
    assert.equal(p.headers.get('location'), null);
    const pBody = await p.text();
    assert.ok(!pBody.includes('secret-path'), '预取页面不能包含目标地址');
    assert.ok(!pBody.includes('example.com'));

    assert.equal(s.store.find(data.code).clicks, 0); // 两次都没扣

    // 真正 GET 打开：才 302 到目标地址
    const real = await openShort(data.shortUrl);
    assert.equal(real.status, 302);
    assert.equal(real.headers.get('location'), 'https://example.com/secret-path');
    assert.equal(s.store.find(data.code).clicks, 1);

    const after = await openShort(data.shortUrl, { method: 'HEAD' });
    assert.equal(after.status, 410); // 用完了，HEAD 也显示失效
  } finally {
    await s.close();
  }
});

test('并发点一次性链接 20 次：只成功 1 次', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com', maxClicks: 1 });
    const responses = await Promise.all(Array.from({ length: 20 }, () => openShort(data.shortUrl)));
    const statuses = responses.map((r) => r.status);
    assert.equal(statuses.filter((x) => x === 302).length, 1);
    assert.equal(statuses.filter((x) => x === 410).length, 19);
    assert.equal(s.store.find(data.code).clicks, 1);
  } finally {
    await s.close();
  }
});

test('输入校验：坏链接 / 坏参数 / 坏 JSON / 坏 Content-Type', async () => {
  const s = await startServer();
  try {
    for (const url of ['', 'javascript:alert(1)', 'ftp://example.com/x', 'https://user:pw@example.com/', 'https://a b.com/']) {
      const { res } = await createLink(s.base, { url });
      assert.equal(res.status, 400, `应拒绝 url=${JSON.stringify(url)}`);
    }
    for (const body of [{ url: 'https://example.com', ttlSeconds: 0 }, { url: 'https://example.com', maxClicks: 0 }, { url: 'https://example.com', ttlSeconds: '60' }]) {
      const { res } = await createLink(s.base, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }

    // 不是 JSON 的 Content-Type → 415
    const r415 = await fetch(`${s.base}/api/links`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(r415.status, 415);

    // 坏 JSON → 400
    const r400 = await fetch(`${s.base}/api/links`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.equal(r400.status, 400);

    // JSON 数组 → 400
    const rArr = await fetch(`${s.base}/api/links`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' });
    assert.equal(rArr.status, 400);
  } finally {
    await s.close();
  }
});

test('请求方法不对 → 405；未知短码 / 未知路径 → 404 页面', async () => {
  const s = await startServer();
  try {
    const r405 = await fetch(`${s.base}/api/links`);
    assert.equal(r405.status, 405);
    assert.equal(r405.headers.get('allow'), 'POST');

    const r404 = await openShort(`${s.base}/zzzzzzzz9`);
    assert.equal(r404.status, 404);
    assert.match(await r404.text(), /链接不存在/);

    const rUnknown = await fetch(`${s.base}/no/such/path`);
    assert.equal(rUnknown.status, 404);

    const rPostHome = await fetch(`${s.base}/`, { method: 'POST' });
    assert.equal(rPostHome.status, 405);
  } finally {
    await s.close();
  }
});

test('状态接口：不扣次数、不返回目标地址', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com/secret-path', maxClicks: 2 });

    const r1 = await fetch(`${s.base}/api/links/${data.code}`);
    assert.equal(r1.status, 200);
    const st1 = await r1.json();
    assert.equal(st1.status, 'active');
    assert.equal(st1.clicks, 0);
    assert.equal(st1.remainingClicks, 2);
    assert.equal(st1.target, undefined); // 不泄露目标地址
    assert.equal(s.store.find(data.code).clicks, 0);

    await openShort(data.shortUrl);
    const st2 = await (await fetch(`${s.base}/api/links/${data.code}`)).json();
    assert.equal(st2.clicks, 1);
    assert.equal(st2.remainingClicks, 1);

    const missing = await fetch(`${s.base}/api/links/zzzzzzzz9`);
    assert.equal(missing.status, 404);
  } finally {
    await s.close();
  }
});

test('创建接口限流：超过上限回 429 + Retry-After', async () => {
  const s = await startServer({ RATE_CREATE_MAX: '2' });
  try {
    const a = await createLink(s.base, { url: 'https://example.com' });
    const b = await createLink(s.base, { url: 'https://example.com' });
    assert.equal(a.res.status, 201);
    assert.equal(b.res.status, 201);

    const c = await createLink(s.base, { url: 'https://example.com' });
    assert.equal(c.res.status, 429);
    assert.ok(Number(c.res.headers.get('retry-after')) >= 1);
    assert.equal(c.data.error, 'rate_limited');
  } finally {
    await s.close();
  }
});

test('猜测不存在的短码有限流；信任反代时按 X-Forwarded-For 分 IP', async () => {
  const s = await startServer({ RATE_MISS_MAX: '2' });
  try {
    assert.equal((await openShort(`${s.base}/zzzzzzzz1`)).status, 404);
    assert.equal((await openShort(`${s.base}/zzzzzzzz2`)).status, 404);
    const third = await openShort(`${s.base}/zzzzzzzz3`);
    assert.equal(third.status, 429);
    assert.match(await third.text(), /太频繁/);
  } finally {
    await s.close();
  }

  // 信任反代（默认）：不同 X-Forwarded-For 各算各的
  const s2 = await startServer({ RATE_MISS_MAX: '1', TRUST_PROXY: '1' });
  try {
    assert.equal((await openShort(`${s2.base}/zzzzzzzz1`, { headers: { 'X-Forwarded-For': '1.1.1.1' } })).status, 404);
    assert.equal((await openShort(`${s2.base}/zzzzzzzz1`, { headers: { 'X-Forwarded-For': '1.1.1.1' } })).status, 429);
    assert.equal((await openShort(`${s2.base}/zzzzzzzz1`, { headers: { 'X-Forwarded-For': '2.2.2.2' } })).status, 404);
  } finally {
    await s2.close();
  }
});

const ADMIN_TOKEN_VALUE = ['test', 'admin', 'token'].join('-');

test('管理接口：默认令牌 awalink；ADMIN_TOKEN 可改；off 关闭；列表只给域名', async () => {
  // 1) 没配 ADMIN_TOKEN → 用内置默认令牌 awalink
  const s1 = await startServer();
  try {
    const noAuth = await fetch(`${s1.base}/api/admin/links`);
    assert.equal(noAuth.status, 401);

    const dflt = await fetch(`${s1.base}/api/admin/links`, { headers: { Authorization: 'Bearer awalink' } });
    assert.equal(dflt.status, 200);
    const listing = await dflt.json();
    assert.equal(listing.usingDefaultToken, true);

    const meta = await (await fetch(`${s1.base}/api/meta`)).json();
    assert.equal(meta.adminEnabled, true);
    assert.equal(meta.adminUsingDefaultToken, true);
    assert.equal(meta.adminTokenSource, 'default');
  } finally {
    await s1.close();
  }

  // 2) ADMIN_TOKEN=off → 管理接口关闭
  const sOff = await startServer({ ADMIN_TOKEN: 'off' });
  try {
    const r = await fetch(`${sOff.base}/api/admin/links`);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'admin_disabled');
  } finally {
    await sOff.close();
  }

  // 3) 配了自己的令牌
  const auth = { Authorization: `Bearer ${ADMIN_TOKEN_VALUE}` };
  const s2 = await startServer({ ADMIN_TOKEN: ADMIN_TOKEN_VALUE });
  try {
    const noAuth = await fetch(`${s2.base}/api/admin/links`);
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.headers.get('www-authenticate'), 'Bearer');

    const wrong = await fetch(`${s2.base}/api/admin/links`, { headers: { Authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);

    // 默认令牌不再生效
    const oldDefault = await fetch(`${s2.base}/api/admin/links`, { headers: { Authorization: 'Bearer awalink' } });
    assert.equal(oldDefault.status, 401);

    const { data } = await createLink(s2.base, { url: 'https://example.com/admin-test/secret' });
    const ok = await fetch(`${s2.base}/api/admin/links?limit=10`, { headers: auth });
    assert.equal(ok.status, 200);
    const listing = await ok.json();
    assert.equal(listing.usingDefaultToken, false);
    assert.equal(listing.stats.total, 1);
    assert.equal(listing.stats.active, 1);
    assert.equal(listing.links[0].code, data.code);
    assert.equal(listing.links[0].target, undefined); // 不返回完整地址
    assert.equal(listing.links[0].targetHost, 'example.com'); // 只给域名
    assert.ok(!JSON.stringify(listing).includes('secret'));
    assert.equal(listing.links[0].status, 'active');

    const delNoAuth = await fetch(`${s2.base}/api/admin/links/${data.code}`, { method: 'DELETE' });
    assert.equal(delNoAuth.status, 401);

    const del = await fetch(`${s2.base}/api/admin/links/${data.code}`, { method: 'DELETE', headers: auth });
    assert.equal(del.status, 200);
    assert.equal((await openShort(data.shortUrl)).status, 404); // 删了就打不开了

    const delAgain = await fetch(`${s2.base}/api/admin/links/${data.code}`, { method: 'DELETE', headers: auth });
    assert.equal(delAgain.status, 404);
  } finally {
    await s2.close();
  }
});

test('真实链接只在第一次打开时给出：用完立刻从库里抹掉，接口都不再返回', async () => {
  const auth = { Authorization: `Bearer ${ADMIN_TOKEN_VALUE}` };
  const s = await startServer({ ADMIN_TOKEN: ADMIN_TOKEN_VALUE });
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com/secret-page?token=abc', maxClicks: 1 });

    // 打开前：状态接口 / 管理接口都拿不到完整目标
    const st = await (await fetch(`${s.base}/api/links/${data.code}`)).json();
    assert.equal(st.target, undefined);
    assert.ok(!JSON.stringify(st).includes('secret-page'));

    const admin1 = await (await fetch(`${s.base}/api/admin/links`, { headers: auth })).json();
    assert.equal(admin1.links[0].target, undefined);
    assert.equal(admin1.links[0].targetHost, 'example.com');
    assert.ok(!JSON.stringify(admin1).includes('secret-page'));

    // 第一次打开：302 才拿到真实地址
    const r1 = await openShort(data.shortUrl);
    assert.equal(r1.status, 302);
    assert.equal(r1.headers.get('location'), 'https://example.com/secret-page?token=abc');

    // 用完：库里的目标地址被抹掉
    assert.equal(s.store.find(data.code).target, '');

    // 管理接口也只剩空域名
    const admin2 = await (await fetch(`${s.base}/api/admin/links`, { headers: auth })).json();
    assert.equal(admin2.links[0].target, undefined);
    assert.equal(admin2.links[0].targetHost, '');
    assert.ok(!JSON.stringify(admin2).includes('secret-page'));
  } finally {
    await s.close();
  }
});

test('过期后目标地址同样被清除', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com/expiring', ttlSeconds: 1, maxClicks: 5 });
    await sleep(1100);
    const r = await openShort(data.shortUrl);
    assert.equal(r.status, 410);
    assert.match(await r.text(), /已过期/);
    assert.equal(s.store.find(data.code).target, '');
  } finally {
    await s.close();
  }
});

test('管理令牌猜错有限流（401 → 429）', async () => {
  const s = await startServer({ ADMIN_TOKEN: ADMIN_TOKEN_VALUE, RATE_ADMIN_MAX: '2' });
  try {
    const bad = () => fetch(`${s.base}/api/admin/links`, { headers: { Authorization: 'Bearer wrong' } });
    assert.equal((await bad()).status, 401);
    assert.equal((await bad()).status, 401);
    const third = await bad();
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) >= 1);

    // 猜错超限不影响真正的管理员：正确令牌照样能进（不锁死自己）
    const good = await fetch(`${s.base}/api/admin/links`, { headers: { Authorization: `Bearer ${ADMIN_TOKEN_VALUE}` } });
    assert.equal(good.status, 200);
  } finally {
    await s.close();
  }
});

test('/api/links/:code 查不存在的短码也限流（防枚举）', async () => {
  const s = await startServer({ RATE_MISS_MAX: '2' });
  try {
    assert.equal((await fetch(`${s.base}/api/links/zzzzzzzz1`)).status, 404);
    assert.equal((await fetch(`${s.base}/api/links/zzzzzzzz2`)).status, 404);
    assert.equal((await fetch(`${s.base}/api/links/zzzzzzzz3`)).status, 429);
  } finally {
    await s.close();
  }
});


test('页面与静态资源：CSP / 安全头 / ETag 304 / 路径穿越无效', async () => {
  const s = await startServer();
  try {
    const home = await fetch(`${s.base}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    const csp = home.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    const html = await home.text();
    assert.match(html, /awaLink/);
    assert.match(html, /id="create-form"/);

    const etag = home.headers.get('etag');
    assert.ok(etag);
    const cached = await fetch(`${s.base}/`, { headers: { 'If-None-Match': etag } });
    assert.equal(cached.status, 304);

    for (const p of ['/style.css', '/app.js', '/admin', '/admin.js', '/favicon.svg', '/robots.txt', '/healthz', '/api/meta']) {
      const r = await fetch(`${s.base}${p}`);
      assert.equal(r.status, 200, p);
      await r.text();
    }

    // 路径穿越 / 奇怪路径都是 404 页面，不会读到文件
    for (const p of ['/..%2f..%2fetc/passwd', '/%2e%2e/package.json', '/a/b/c']) {
      const r = await fetch(`${s.base}${p}`);
      assert.equal(r.status, 404, p);
      await r.text();
    }
  } finally {
    await s.close();
  }
});

test('/api/meta 返回的参数与配置一致', async () => {
  const s = await startServer({ MAX_CLICKS: '7', MIN_TTL_SECONDS: '30' });
  try {
    const meta = await (await fetch(`${s.base}/api/meta`)).json();
    assert.equal(meta.maxClicks, 7);
    assert.equal(meta.minTtlSeconds, 30);
    assert.equal(meta.adminEnabled, true); // 默认令牌 awalink 生效中
    assert.equal(meta.adminUsingDefaultToken, true);
    assert.equal(meta.adminTokenSource, 'default');
    assert.ok(meta.maxTtlSeconds >= meta.minTtlSeconds);
  } finally {
    await s.close();
  }
});

test('目标地址里的特殊字符不会变成 HTML 注入', async () => {
  const s = await startServer();
  try {
    const { res, data } = await createLink(s.base, { url: 'https://example.com/<script>alert(1)</script>' });
    assert.equal(res.status, 201);
    assert.ok(!data.target.includes('<script>'), '目标地址应被 URL 编码');
    const r = await openShort(data.shortUrl);
    assert.equal(r.status, 302);
    assert.ok(!(r.headers.get('location') || '').includes('<'));
    const body = await r.text();
    assert.ok(!body.includes('<script>'));
  } finally {
    await s.close();
  }
});

test('后台修改密码：改完旧密码作废、新密码生效，库里只存哈希', async () => {
  const s = await startServer(); // 默认令牌 awalink
  try {
    const hdr = (t) => ({ Authorization: `Bearer ${t}` });
    const json = { 'Content-Type': 'application/json' };

    // 用默认令牌改密码
    const r1 = await fetch(`${s.base}/api/admin/password`, {
      method: 'POST',
      headers: { ...hdr('awalink'), ...json },
      body: JSON.stringify({ newPassword: 'new-secret-1' }),
    });
    assert.equal(r1.status, 200);
    const changed = await r1.json();
    assert.equal(changed.tokenSource, 'db');
    assert.equal(typeof changed.updatedAt, 'number');

    // 旧令牌（默认 awalink）作废
    assert.equal((await fetch(`${s.base}/api/admin/links`, { headers: hdr('awalink') })).status, 401);

    // 新密码可用，来源显示 db，不再是默认令牌
    const ok = await fetch(`${s.base}/api/admin/links`, { headers: hdr('new-secret-1') });
    assert.equal(ok.status, 200);
    const listing = await ok.json();
    assert.equal(listing.tokenSource, 'db');
    assert.equal(listing.usingDefaultToken, false);
    assert.equal(typeof listing.adminPasswordUpdatedAt, 'number');

    // /api/meta 也变成 db 来源（登录页提示用）
    const metaAfter = await (await fetch(`${s.base}/api/meta`)).json();
    assert.equal(metaAfter.adminTokenSource, 'db');
    assert.equal(metaAfter.adminUsingDefaultToken, false);

    // 太短 → 400
    const short = await fetch(`${s.base}/api/admin/password`, {
      method: 'POST', headers: { ...hdr('new-secret-1'), ...json }, body: JSON.stringify({ newPassword: '123' }),
    });
    assert.equal(short.status, 400);

    // 带空格 / 保留字 → 400
    for (const bad of ['has space', 'off', 'disabled']) {
      const r = await fetch(`${s.base}/api/admin/password`, {
        method: 'POST', headers: { ...hdr('new-secret-1'), ...json }, body: JSON.stringify({ newPassword: bad }),
      });
      assert.equal(r.status, 400, bad);
    }

    // 没带令牌 → 401
    const noauth = await fetch(`${s.base}/api/admin/password`, {
      method: 'POST', headers: json, body: JSON.stringify({ newPassword: 'another-pass' }),
    });
    assert.equal(noauth.status, 401);

    // 库里存的是 scrypt 哈希，不是明文
    const stored = s.store.getSetting('admin_token');
    assert.match(stored, /^scrypt\$/);
    assert.ok(!stored.includes('new-secret-1'));
  } finally {
    await s.close();
  }
});
