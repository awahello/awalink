// admin-cli 测试：用子进程跑 CLI（status / set-password / reset），确认读写的是同一个 SQLite
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LinkStore } from '../src/store.js';
import { SETTING_ADMIN_TOKEN, verifyPassword } from '../src/admin.js';

const CLI = fileURLToPath(new URL('../src/admin-cli.js', import.meta.url));

function runCli(args, dataDir) {
  return execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
    env: { ...process.env, DATA_DIR: dataDir, ADMIN_TOKEN: '', RESET_ADMIN_PASSWORD: '' },
    encoding: 'utf8',
  });
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'awalink-cli-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('admin-cli status：新库里是默认密码 awalink', () => {
  withTempDir((dir) => {
    const out = runCli(['status'], dir);
    assert.match(out, /awaLink v\d+\.\d+\.\d+/);
    assert.match(out, /当前管理密码来源\s+default/);
    assert.match(out, /默认密码/);
    assert.match(out, /数据库里的后台密码\s+没有/);
  });
});

test('admin-cli set-password：直接把新密码写进同一个 SQLite，status 变 db', () => {
  withTempDir((dir) => {
    const out = runCli(['set-password', 'cli-pass-123'], dir);
    assert.match(out, /已设置后台密码/);

    // 用同样的数据目录打开库，确认哈希真的写进去了、能校验通过
    const store = new LinkStore(join(dir, 'awalink.sqlite'));
    const stored = store.getSetting(SETTING_ADMIN_TOKEN);
    assert.ok(stored);
    assert.match(stored, /^scrypt\$/);
    assert.equal(verifyPassword('cli-pass-123', stored), true);
    assert.equal(verifyPassword('wrong-pass', stored), false);
    store.close();

    const st = runCli(['status'], dir);
    assert.match(st, /当前管理密码来源\s+db/);
    assert.match(st, /数据库里的后台密码\s+有/);
  });
});

test('admin-cli reset：清掉后台密码，回到默认', () => {
  withTempDir((dir) => {
    runCli(['set-password', 'cli-pass-123'], dir);
    const out = runCli(['reset'], dir);
    assert.match(out, /已清掉后台密码/);

    const store = new LinkStore(join(dir, 'awalink.sqlite'));
    assert.equal(store.getSetting(SETTING_ADMIN_TOKEN), undefined);
    store.close();

    const st = runCli(['status'], dir);
    assert.match(st, /当前管理密码来源\s+default/);
  });
});

test('admin-cli set-password：密码太短 / 带空格 → 报错退出', () => {
  withTempDir((dir) => {
    assert.throws(() => runCli(['set-password', '123'], dir));
    assert.throws(() => runCli(['set-password', 'has space'], dir));
    assert.throws(() => runCli(['set-password', 'off'], dir));
  });
});
