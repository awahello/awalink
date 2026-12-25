// 管理口令测试：密码哈希、令牌来源优先级、重置
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../src/config.js';
import { LinkStore } from '../src/store.js';
import {
  SETTING_ADMIN_TOKEN,
  adminState,
  applyAdminReset,
  checkAdminToken,
  hashPassword,
  verifyPassword,
} from '../src/admin.js';

test('hashPassword / verifyPassword：对得上的只有原密码', () => {
  const h = hashPassword('secret123');
  assert.match(h, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(verifyPassword('secret123', h), true);
  assert.equal(verifyPassword('secret124', h), false);
  assert.equal(verifyPassword('', h), false);
  assert.equal(verifyPassword('secret123', 'garbage'), false);
  assert.equal(verifyPassword('secret123', ''), false);

  const h2 = hashPassword('secret123');
  assert.notEqual(h, h2); // 每次盐不同，哈希也不同
  assert.equal(verifyPassword('secret123', h2), true);
});

test('adminState 优先级：off > 后台密码(db) > 环境变量(env) > 默认(default)', () => {
  const store = new LinkStore(':memory:');

  // 没设 ADMIN_TOKEN → 默认令牌 awalink
  const cfgDefault = loadConfig({});
  assert.deepEqual(adminState(cfgDefault, store), { source: 'default', token: 'awalink' });

  // 设了 ADMIN_TOKEN → env
  const cfgEnv = loadConfig({ ADMIN_TOKEN: 'my-own-token' });
  assert.deepEqual(adminState(cfgEnv, store), { source: 'env', token: 'my-own-token' });

  // 后台改过密码 → db（优先于环境变量）
  store.setSetting(SETTING_ADMIN_TOKEN, hashPassword('db-pass-1'), Date.now());
  const dbState = adminState(cfgEnv, store);
  assert.equal(dbState.source, 'db');
  assert.equal(checkAdminToken(dbState, 'db-pass-1'), true);
  assert.equal(checkAdminToken(dbState, 'my-own-token'), false); // 环境变量里的旧令牌不再生效
  assert.equal(checkAdminToken(dbState, ''), false);

  // ADMIN_TOKEN=off → 管理接口直接关闭，后台密码也不放行
  const cfgOff = loadConfig({ ADMIN_TOKEN: 'off' });
  const offState = adminState(cfgOff, store);
  assert.deepEqual(offState, { source: 'off' });
  assert.equal(checkAdminToken(offState, 'db-pass-1'), false);

  store.close();
});

test('applyAdminReset：RESET_ADMIN_PASSWORD=1 清掉后台改过的密码', () => {
  const store = new LinkStore(':memory:');
  store.setSetting(SETTING_ADMIN_TOKEN, hashPassword('abc12345'), 1);

  assert.equal(applyAdminReset(loadConfig({}), store), false); // 没设环境变量 → 不动
  assert.ok(store.getSetting(SETTING_ADMIN_TOKEN));

  assert.equal(applyAdminReset(loadConfig({ RESET_ADMIN_PASSWORD: '1' }), store), true);
  assert.equal(store.getSetting(SETTING_ADMIN_TOKEN), undefined);

  assert.equal(applyAdminReset(loadConfig({ RESET_ADMIN_PASSWORD: '1' }), store), false); // 已经没了
  store.close();
});

test('settings 表：读 / 写 / 覆盖 / 删除', () => {
  const store = new LinkStore(':memory:');
  assert.equal(store.getSetting('k'), undefined);
  store.setSetting('k', 'v1', 1);
  assert.equal(store.getSetting('k'), 'v1');
  store.setSetting('k', 'v2', 2); // 覆盖
  assert.equal(store.getSetting('k'), 'v2');
  assert.equal(store.deleteSetting('k'), true);
  assert.equal(store.deleteSetting('k'), false);
  assert.equal(store.getSetting('k'), undefined);
  store.close();
});
