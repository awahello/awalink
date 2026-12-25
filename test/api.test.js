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

test('HEAD 与预取（Sec-Purpose: prefetch）不消耗次数', async () => {
  const s = await startServer();
  try {
    const { data } = await createLink(s.base, { url: 'https://example.com', maxClicks: 1 });

    const h = await openShort(data.shortUrl, { method: 'HEAD' });
    assert.equal(h.status, 302);
    assert.equal(h.headers.get('location'), 'https://example.com/');

    const p = await openShort(data.shortUrl, { headers: { 'Sec-Purpose': 'prefetch' } });
    assert.equal(p.status, 302);

    assert.equal(s.store.find(data.code).clicks, 0); // 两次都没扣

    const real = await openShort(data.shortUrl);
    assert.equal(real.status, 302);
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

test('管理接口：没配 ADMIN_TOKEN → 403；令牌错 → 401；对了能看列表 & 删除', async () => {
  // 没配令牌
  const s1 = await startServer();
  try {
    const r = await fetch(`${s1.base}/api/admin/links`);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'admin_disabled');
  } finally {
    await s1.close();
  }

  // 配了令牌
  const s2 = await startServer({ ADMIN_TOKEN: 'test-token-123' });
  try {
    const noAuth = await fetch(`${s2.base}/api/admin/links`);
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.headers.get('www-authenticate'), 'Bearer');

    const wrong = await fetch(`${s2.base}/api/admin/links`, { headers: { Authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);

    const { data } = await createLink(s2.base, { url: 'https://example.com/admin-test' });
    const ok = await fetch(`${s2.base}/api/admin/links?limit=10`, { headers: { Authorization: 'Bearer test-token-123' } });
    assert.equal(ok.status, 200);
    const listing = await ok.json();
    assert.equal(listing.stats.total, 1);
    assert.equal(listing.stats.active, 1);
    assert.equal(listing.links[0].code, data.code);
    assert.equal(listing.links[0].target, 'https://example.com/admin-test');
    assert.equal(listing.links[0].status, 'active');

    const delNoAuth = await fetch(`${s2.base}/api/admin/links/${data.code}`, { method: 'DELETE' });
    assert.equal(delNoAuth.status, 401);

    const del = await fetch(`${s2.base}/api/admin/links/${data.code}`, { method: 'DELETE', headers: { Authorization: 'Bearer test-token-123' } });
    assert.equal(del.status, 200);
    assert.equal((await openShort(data.shortUrl)).status, 404); // 删了就打不开了

    const delAgain = await fetch(`${s2.base}/api/admin/links/${data.code}`, { method: 'DELETE', headers: { Authorization: 'Bearer test-token-123' } });
    assert.equal(delAgain.status, 404);
  } finally {
    await s2.close();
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
    assert.equal(meta.adminEnabled, false);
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
