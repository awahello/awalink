// 限流器测试
import test from 'node:test';
import assert from 'node:assert/strict';

import { RateLimiter } from '../src/ratelimit.js';

test('固定窗口：超过上限就拒绝，窗口过后恢复', () => {
  let t = 1000;
  const rl = new RateLimiter({ max: 3, windowMs: 60_000, now: () => t });

  assert.equal(rl.take('ip1').allowed, true);
  assert.equal(rl.take('ip1').allowed, true);
  assert.equal(rl.take('ip1').allowed, true);

  const blocked = rl.take('ip1');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 60);

  // 别的 IP 不受影响
  assert.equal(rl.take('ip2').allowed, true);

  t += 60_000;
  assert.equal(rl.take('ip1').allowed, true); // 新窗口重新计数
});

test('key 超过上限时淘汰最早的，防内存无限涨', () => {
  let t = 0;
  const rl = new RateLimiter({ max: 5, windowMs: 60_000, now: () => t, maxKeys: 10 });
  for (let i = 0; i < 10; i += 1) rl.take(`ip-${i}`);
  rl.take('ip-extra-1');
  rl.take('ip-extra-2');
  rl.take('ip-extra-3'); // 超出 10 个 → 开始淘汰最早的
  assert.ok(rl.hits.size <= 10);
  assert.equal(rl.hits.has('ip-0'), false);
  assert.equal(rl.hits.has('ip-extra-3'), true);
});

test('过期记录会被清掉', () => {
  let t = 0;
  const rl = new RateLimiter({ max: 2, windowMs: 10_000, now: () => t, maxKeys: 100 });
  rl.take('a');
  rl.take('b');
  t += 20_000;
  rl.take('c');
  rl.sweep(t);
  assert.equal(rl.hits.has('a'), false);
  assert.equal(rl.hits.has('b'), false);
  assert.equal(rl.hits.has('c'), true);
});
