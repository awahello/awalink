#!/usr/bin/env node
// ============================================================
// 管理密码命令行小工具（排查「改密码不生效」/ 忘了密码时用）
// 读写的 SQLite 跟服务器进程是同一份（同样的 DATA_DIR / DB_FILE 环境变量）
//
//   docker compose exec awalink node src/admin-cli.js status
//   docker compose exec awalink node src/admin-cli.js set-password <新密码>
//   docker compose exec awalink node src/admin-cli.js reset
// ============================================================

import { APP_VERSION, loadConfig } from './config.js';
import { LinkStore } from './store.js';
import { SETTING_ADMIN_TOKEN, adminState, hashPassword, verifyPassword } from './admin.js';

const OFF_VALUES = ['off', 'none', 'disabled', 'false', '0'];

function fmtTime(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function printStatus(config, store) {
  const state = adminState(config, store);
  const row = store.getSettingRow(SETTING_ADMIN_TOKEN);
  const envRaw = (process.env.ADMIN_TOKEN || '').trim();
  const envOff = OFF_VALUES.includes(envRaw.toLowerCase());
  const stats = store.stats(Date.now());

  const sourceText = {
    off: '管理接口已关闭（ADMIN_TOKEN=off）',
    db: '后台设置的密码（存在数据库里，优先级最高）',
    env: '环境变量 ADMIN_TOKEN 指定的密码',
    default: '默认密码 awalink（还没改过）',
  }[state.source];

  console.log(`awaLink v${APP_VERSION}`);
  console.log(`数据库                ${config.dbFile}`);
  console.log(`当前管理密码来源      ${state.source} —— ${sourceText}`);
  console.log(`数据库里的后台密码    ${row ? `有（最后修改 ${fmtTime(row.updatedAt)}）` : '没有'}`);
  console.log(`环境变量 ADMIN_TOKEN  ${envRaw ? (envOff ? 'off（关闭管理接口）' : `已设置（长度 ${envRaw.length}）`) : '未设置'}`);
  console.log(`RESET_ADMIN_PASSWORD  ${config.resetAdminPassword ? '已设置（每次启动都会把后台密码清掉！）' : '未设置'}`);
  console.log(`链接数                共 ${stats.total} 条（有效 ${stats.active} / 已用完 ${stats.used} / 已过期 ${stats.expired}）`);

  if (state.source === 'db' && envRaw && !envOff) {
    console.log('');
    console.log('⚠ 环境变量 ADMIN_TOKEN 有值，但后台改过密码 → 以后台密码为准，ADMIN_TOKEN 现在不生效。');
  }
  if (config.resetAdminPassword) {
    console.log('');
    console.log('⚠ RESET_ADMIN_PASSWORD 开着 → 每次容器启动都会清掉后台密码（「改密码不生效」的常见原因）。');
  }
}

function main() {
  const [cmd = 'status', arg] = process.argv.slice(2);
  const config = loadConfig();
  const store = new LinkStore(config.dbFile);

  try {
    if (cmd === 'status') {
      printStatus(config, store);
      return;
    }

    if (cmd === 'set-password') {
      const pw = (arg || '').trim();
      if (pw.length < 6 || pw.length > 128) {
        console.error('新密码长度需为 6 ~ 128 个字符');
        process.exitCode = 1;
        return;
      }
      if (/\s/.test(pw)) {
        console.error('新密码里不能有空格');
        process.exitCode = 1;
        return;
      }
      if (OFF_VALUES.includes(pw.toLowerCase())) {
        console.error('这个密码会被当成「关闭管理接口」，请换一个');
        process.exitCode = 1;
        return;
      }
      store.setSetting(SETTING_ADMIN_TOKEN, hashPassword(pw), Date.now());
      // 写完立刻读回来验一遍：确保真的存进去了、也能校验通过
      const saved = store.getSetting(SETTING_ADMIN_TOKEN) || '';
      if (!verifyPassword(pw, saved)) {
        console.error('❌ 写入后校验失败：数据库可能不可写（检查 /data 卷）');
        process.exitCode = 1;
        return;
      }
      console.log(`✅ 已设置后台密码（长度 ${pw.length}）。现在去 /admin 用这个新密码登录即可。`);
      console.log('   这个密码存在数据库里，优先于环境变量 ADMIN_TOKEN 和默认 awalink。');
      return;
    }

    if (cmd === 'reset') {
      const removed = store.deleteSetting(SETTING_ADMIN_TOKEN);
      console.log(removed
        ? '✅ 已清掉后台密码：现在生效的是环境变量 ADMIN_TOKEN（设了的话）或默认 awalink'
        : '数据库里本来就没有后台密码（当前生效的是环境变量 ADMIN_TOKEN 或默认 awalink）');
      return;
    }

    console.log('用法：');
    console.log('  node src/admin-cli.js status                  看当前管理密码来源 / 数据库状态');
    console.log('  node src/admin-cli.js set-password <新密码>    直接设置后台密码（6~128 个字符，不能有空格）');
    console.log('  node src/admin-cli.js reset                   清掉后台密码（回到环境变量 / 默认 awalink）');
    process.exitCode = cmd === 'help' || cmd === '--help' ? 0 : 1;
  } finally {
    store.close();
  }
}

main();
