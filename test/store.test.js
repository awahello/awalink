// 数据层测试：一次性 / 次数 / 过期 / 清理 / 并发
import test from 'node:test';
import assert from 'node:assert/strict';

import { LinkStore } from '../src/store.js';

const NOW = 1_700_000_000_000;

function makeStore() {
  return new LinkStore(':memory:');
}

test('一次性链接：第一次 ok，第二次 used', () => {
  const store = makeStore();
  assert.equal(store.create({ code: 'aaa', target: 'https://example.com', now: NOW, expiresAt: null, maxClicks: 1 }), true);

  const first = store.consume('aaa', NOW + 1000);
  assert.equal(first.outcome, 'ok');
  assert.equal(first.target, 'https://example.com');
  assert.equal(first.clicks, 1);

  const second = store.consume('aaa', NOW + 2000);
  assert.equal(second.outcome, 'used');
  store.close();
});

test('短码撞了不能覆盖原链接（返回 false）', () => {
  const store = makeStore();
  assert.equal(store.create({ code: 'same', target: 'https://a.example/', now: NOW, expiresAt: null, maxClicks: 1 }), true);
  assert.equal(store.create({ code: 'same', target: 'https://b.example/', now: NOW, expiresAt: null, maxClicks: 1 }), false);
  assert.equal(store.find('same').target, 'https://a.example/');
  store.close();
});

test('maxClicks = 3：恰好能打开 3 次', () => {
  const store = makeStore();
  store.create({ code: 'three', target: 'https://example.com', now: NOW, expiresAt: null, maxClicks: 3 });
  assert.equal(store.consume('three', NOW + 1).outcome, 'ok');
  assert.equal(store.consume('three', NOW + 2).outcome, 'ok');
  assert.equal(store.consume('three', NOW + 3).outcome, 'ok');
  assert.equal(store.consume('three', NOW + 4).outcome, 'used');
  store.close();
});

test('maxClicks = null：不限次数', () => {
  const store = makeStore();
  store.create({ code: 'many', target: 'https://example.com', now: NOW, expiresAt: null, maxClicks: null });
  for (let i = 0; i < 10; i += 1) assert.equal(store.consume('many', NOW + i).outcome, 'ok');
  assert.equal(store.find('many').clicks, 10);
  store.close();
});

test('过期：expires_at <= now 就算过期（边界取等号）', () => {
  const store = makeStore();
  store.create({ code: 'ttl', target: 'https://example.com', now: NOW, expiresAt: NOW + 1000, maxClicks: 1 });
  assert.equal(store.consume('ttl', NOW + 999).outcome, 'ok');

  store.create({ code: 'ttl2', target: 'https://example.com', now: NOW, expiresAt: NOW + 1000, maxClicks: 1 });
  assert.equal(store.consume('ttl2', NOW + 1000).outcome, 'expired');
  assert.equal(store.consume('ttl2', NOW + 5000).outcome, 'expired');
  assert.equal(store.find('ttl2').clicks, 0); // 过期链接不会扣次数
  store.close();
});

test('peek 只看状态、不扣次数', () => {
  const store = makeStore();
  store.create({ code: 'peek', target: 'https://example.com', now: NOW, expiresAt: NOW + 60_000, maxClicks: 2 });

  const p1 = store.peek('peek', NOW + 1);
  assert.equal(p1.status, 'active');
  assert.equal(p1.clicks, 0);
  assert.equal(p1.remainingClicks, 2);
  assert.equal(p1.expiresInMs, 59_999);

  store.consume('peek', NOW + 2);
  const p2 = store.peek('peek', NOW + 3);
  assert.equal(p2.clicks, 1);
  assert.equal(p2.remainingClicks, 1);

  store.consume('peek', NOW + 4);
  assert.equal(store.peek('peek', NOW + 5).status, 'used');
  assert.equal(store.peek('peek', NOW + 61_000).status, 'expired'); // 过期优先
  assert.equal(store.peek('nope', NOW), undefined);
  store.close();
});

test('并发消耗一次性链接：只有 1 个成功', async () => {
  const store = makeStore();
  store.create({ code: 'race', target: 'https://example.com', now: NOW, expiresAt: null, maxClicks: 1 });
  const results = await Promise.all(
    Array.from({ length: 20 }, () => Promise.resolve().then(() => store.consume('race', NOW + 1).outcome)),
  );
  assert.equal(results.filter((r) => r === 'ok').length, 1);
  assert.equal(results.filter((r) => r === 'used').length, 19);
  assert.equal(store.find('race').clicks, 1);
  store.close();
});

test('remove / list / stats', () => {
  const store = makeStore();
  store.create({ code: 'live', target: 'https://a.example/', now: NOW, expiresAt: null, maxClicks: 1 });
  store.create({ code: 'gone', target: 'https://b.example/', now: NOW, expiresAt: NOW + 10, maxClicks: 1 });
  store.create({ code: 'spent', target: 'https://c.example/', now: NOW, expiresAt: null, maxClicks: 1 });
  store.consume('spent', NOW + 1);

  const t = NOW + 100;
  const stats = store.stats(t);
  assert.deepEqual(stats, { total: 3, active: 1, expired: 1, used: 1 });

  const list = store.list(10);
  assert.equal(list.length, 3);
  assert.ok(list.every((l) => typeof l.target === 'string'));

  assert.equal(store.remove('live'), true);
  assert.equal(store.remove('live'), false);
  assert.equal(store.find('live'), undefined);
  store.close();
});

test('purge：只清掉失效超过保留期的记录', () => {
  const store = makeStore();
  const DAY = 86400 * 1000;
  store.create({ code: 'keep-active', target: 'https://a.example/', now: NOW, expiresAt: null, maxClicks: null });
  store.create({ code: 'old-expired', target: 'https://b.example/', now: NOW, expiresAt: NOW + 1000, maxClicks: 1 });
  store.create({ code: 'new-expired', target: 'https://c.example/', now: NOW, expiresAt: NOW + 20 * DAY, maxClicks: 1 });
  store.create({ code: 'old-used', target: 'https://d.example/', now: NOW, expiresAt: null, maxClicks: 1 });
  store.consume('old-used', NOW + 10);

  const removed = store.purge(NOW + 10 * DAY, 7 * DAY); // 保留 7 天
  assert.equal(removed, 2); // old-expired + old-used
  assert.ok(store.find('keep-active'));
  assert.ok(store.find('new-expired'));
  assert.equal(store.find('old-expired'), undefined);
  assert.equal(store.find('old-used'), undefined);
  store.close();
});

test('落盘后重开还在（SQLite 持久化）', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'awalink-store-'));
  const file = join(dir, 'test.sqlite');
  const s1 = new LinkStore(file);
  s1.create({ code: 'persist', target: 'https://example.com', now: NOW, expiresAt: null, maxClicks: 1 });
  s1.consume('persist', NOW + 1);
  s1.close();

  const s2 = new LinkStore(file);
  const row = s2.find('persist');
  assert.equal(row.clicks, 1);
  assert.equal(s2.consume('persist', NOW + 2).outcome, 'used');
  s2.close();
  rmSync(dir, { recursive: true, force: true });
});

test('隐私：一次性链接用完立刻抹掉目标地址', () => {
  const store = makeStore();
  store.create({ code: 'wipe1', target: 'https://secret.example/a?token=1', now: NOW, expiresAt: null, maxClicks: 1 });
  assert.equal(store.find('wipe1').target, 'https://secret.example/a?token=1');

  const r = store.consume('wipe1', NOW + 1); // 这一次拿到的 target 还是完整的
  assert.equal(r.outcome, 'ok');
  assert.equal(r.target, 'https://secret.example/a?token=1');

  assert.equal(store.find('wipe1').target, ''); // 库里已经抹掉
  assert.equal(store.consume('wipe1', NOW + 2).outcome, 'used');
  assert.equal(store.peek('wipe1', NOW + 3).status, 'used');
  store.close();
});

test('隐私：还有次数的链接打开后目标地址保留', () => {
  const store = makeStore();
  store.create({ code: 'keep2', target: 'https://example.com/keep', now: NOW, expiresAt: null, maxClicks: 2 });
  store.consume('keep2', NOW + 1);
  assert.equal(store.find('keep2').target, 'https://example.com/keep'); // 还有 1 次，不能抹
  store.consume('keep2', NOW + 2);
  assert.equal(store.find('keep2').target, ''); // 用完了才抹
  store.close();
});

test('隐私：过期后 peek / consume 都会抹掉目标地址', () => {
  const store = makeStore();
  store.create({ code: 'exp1', target: 'https://example.com/exp', now: NOW, expiresAt: NOW + 10, maxClicks: 1 });
  assert.equal(store.consume('exp1', NOW + 11).outcome, 'expired');
  assert.equal(store.find('exp1').target, '');

  store.create({ code: 'exp2', target: 'https://example.com/exp2', now: NOW, expiresAt: NOW + 10, maxClicks: 1 });
  assert.equal(store.peek('exp2', NOW + 11).status, 'expired');
  assert.equal(store.find('exp2').target, '');
  store.close();
});

test('隐私：purge 也会先抹掉失效链接的目标地址', () => {
  const store = makeStore();
  store.create({ code: 'p1', target: 'https://example.com/p1', now: NOW, expiresAt: NOW + 1, maxClicks: 1 });
  store.purge(NOW + 100, 7 * 86400 * 1000);
  assert.equal(store.find('p1').target, '');
  store.close();
});

test('用完的链接 5 分钟后被整条删除（默认策略：删了就是「链接不存在」）', () => {
  const store = makeStore();
  const MIN = 60 * 1000;
  store.create({ code: 'del1', target: 'https://example.com/d1', now: NOW, expiresAt: null, maxClicks: 1 });
  store.consume('del1', NOW + 1000); // 用完

  // 4 分钟：还在（这期间再打开是 used / 410「已经用过了」）
  assert.equal(store.purge(NOW + 1000 + 4 * MIN, 5 * MIN), 0);
  assert.ok(store.find('del1'));
  assert.equal(store.consume('del1', NOW + 1000 + 4 * MIN).outcome, 'used');

  // 5 分钟：整条删掉 → 再打开就是 missing（404「链接不存在」）
  assert.equal(store.purge(NOW + 1000 + 5 * MIN + 1, 5 * MIN), 1);
  assert.equal(store.find('del1'), undefined);
  assert.equal(store.consume('del1', NOW + 1000 + 5 * MIN + 2).outcome, 'missing');
  store.close();
});

test('过期链接也是 5 分钟后删除；还有效的链接不受影响', () => {
  const store = makeStore();
  const MIN = 60 * 1000;
  store.create({ code: 'del2', target: 'https://example.com/d2', now: NOW, expiresAt: NOW + 1000, maxClicks: 1 });
  store.create({ code: 'alive', target: 'https://example.com/a', now: NOW, expiresAt: NOW + 60 * MIN, maxClicks: 1 });

  assert.equal(store.purge(NOW + 1000 + 4 * MIN, 5 * MIN), 0);
  assert.ok(store.find('del2'));

  assert.equal(store.purge(NOW + 1000 + 5 * MIN + 1, 5 * MIN), 1);
  assert.equal(store.find('del2'), undefined);
  assert.ok(store.find('alive')); // 还有效的不动
  store.close();
});
