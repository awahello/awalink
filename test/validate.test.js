// 输入校验测试：目标链接规范化、选项（有效期 / 次数）边界
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../src/config.js';
import { MAX_TARGET_LENGTH, ValidationError, normalizeTarget, parseCreateOptions } from '../src/validate.js';

const config = loadConfig({});

test('normalizeTarget：没写协议时自动补 https://', () => {
  assert.equal(normalizeTarget('example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(normalizeTarget('  example.com  '), 'https://example.com/');
});

test('normalizeTarget：http / https 都允许，中文路径会被转义', () => {
  assert.equal(normalizeTarget('http://example.com/x'), 'http://example.com/x');
  assert.equal(normalizeTarget('https://example.com/中文'), 'https://example.com/%E4%B8%AD%E6%96%87');
  assert.equal(normalizeTarget('https://example.com/a#part'), 'https://example.com/a#part');
});

test('normalizeTarget：危险协议 / 空值 / 非文本一律拒绝', () => {
  const bad = [
    '',
    '   ',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'ftp://example.com/a',
    'file:///etc/passwd',
    'https://user:pass@example.com/',
    'https://exa mple.com/',
    'https://example.com/\r\nX-Injected: 1',
    123,
    null,
    undefined,
    {},
  ];
  for (const input of bad) {
    assert.throws(() => normalizeTarget(input), ValidationError, `应拒绝：${String(input)}`);
  }
});

test('normalizeTarget：超长链接被拒绝', () => {
  const long = `https://example.com/${'a'.repeat(MAX_TARGET_LENGTH)}`;
  assert.throws(() => normalizeTarget(long), ValidationError);
});

test('parseCreateOptions：什么都不传用默认值（1 天 + 1 次）', () => {
  const now = 1_700_000_000_000;
  const opts = parseCreateOptions({}, config, now);
  assert.equal(opts.ttlSeconds, config.defaultTtlSeconds);
  assert.equal(opts.expiresAt, now + config.defaultTtlSeconds * 1000);
  assert.equal(opts.maxClicks, config.defaultMaxClicks);
  assert.equal(opts.maxClicks, 1);
});

test('parseCreateOptions：null 表示永不过期 / 不限次数', () => {
  const now = 1_700_000_000_000;
  const opts = parseCreateOptions({ ttlSeconds: null, maxClicks: null }, config, now);
  assert.equal(opts.ttlSeconds, null);
  assert.equal(opts.expiresAt, null);
  assert.equal(opts.maxClicks, null);
});

test('parseCreateOptions：越界 / 非整数都拒绝', () => {
  const now = 1_700_000_000_000;
  for (const body of [
    { ttlSeconds: 0 },
    { ttlSeconds: -5 },
    { ttlSeconds: config.minTtlSeconds - 1 },
    { ttlSeconds: config.maxTtlSeconds + 1 },
    { ttlSeconds: '60' },
    { ttlSeconds: 1.5 },
    { maxClicks: 0 },
    { maxClicks: -1 },
    { maxClicks: config.maxClicks + 1 },
    { maxClicks: '3' },
    { maxClicks: 2.5 },
  ]) {
    assert.throws(() => parseCreateOptions(body, config, now), ValidationError, JSON.stringify(body));
  }
});

test('parseCreateOptions：自定义值在边界内通过', () => {
  const now = 1_700_000_000_000;
  const opts = parseCreateOptions({ ttlSeconds: 60, maxClicks: 3 }, config, now);
  assert.equal(opts.ttlSeconds, 60);
  assert.equal(opts.expiresAt, now + 60_000);
  assert.equal(opts.maxClicks, 3);
});

test('loadConfig：环境变量会被钳制到合理区间', () => {
  const c = loadConfig({
    PORT: 'abc',
    MAX_TTL_SECONDS: '5', // 比最小值还小 → 被钳到 minTtl
    MIN_TTL_SECONDS: '10',
    RATE_CREATE_MAX: '0',
    TRUST_PROXY: '0',
  });
  assert.equal(c.port, 18321); // 非法回落
  assert.equal(c.minTtlSeconds, 10);
  assert.equal(c.maxTtlSeconds, 10);
  assert.equal(c.defaultTtlSeconds, 10);
  assert.equal(c.rateCreateMax, 1); // 钳到最小值 1
  assert.equal(c.trustProxy, false);
});

test('loadConfig：BASE_URL 去掉末尾斜杠', () => {
  assert.equal(loadConfig({ BASE_URL: 'https://l.example.com///' }).baseUrl, 'https://l.example.com');
});

test('loadConfig：失效链接默认 5 分钟删除、清理每 60 秒一次', () => {
  const c = loadConfig({});
  assert.equal(c.deadRetentionMs, 5 * 60 * 1000);
  assert.equal(c.purgeIntervalMs, 60 * 1000);
  assert.equal(loadConfig({ DEAD_RETENTION_MINUTES: '30' }).deadRetentionMs, 30 * 60 * 1000);
  assert.equal(loadConfig({ PURGE_INTERVAL_SECONDS: '10' }).purgeIntervalMs, 10 * 1000);
});
