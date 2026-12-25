// ============================================================
// 数据层：SQLite（Node 22 内置 node:sqlite，无需 npm 依赖 / 无需编译）
//
// 核心是 consume()：用一条 UPDATE ... RETURNING 原子完成
//   「检查是否过期 / 次数是否用完 + 次数 +1 + 取回目标链接」
// SQLite 的写操作是串行的，同一条链接被并发点开也只会成功一次，
// 不会出现「一次性链接被两个人同时打开」的超发。
//
// 隐私：链接一旦失效（次数用完 / 过期）就立刻把 target 清空（wipeTarget），
//       之后数据库里只剩短码和计数，谁也查不到真实链接。
// ============================================================

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class LinkStore {
  /** @param {string} file SQLite 文件路径，或 ':memory:'（测试用） */
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);

    // WAL：读写不互斥、断电更稳；busy_timeout：多进程写冲突时自动等待
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS links (
        code          TEXT PRIMARY KEY,
        target        TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        expires_at    INTEGER,
        max_clicks    INTEGER,
        clicks        INTEGER NOT NULL DEFAULT 0,
        last_click_at INTEGER
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_links_expires ON links(expires_at);

      -- 杂项设置（目前只有后台改过的管理密码哈希）
      CREATE TABLE IF NOT EXISTS settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `);

    // 预编译语句：一次准备，反复用
    this.stmtInsert = this.db.prepare(
      `INSERT OR IGNORE INTO links (code, target, created_at, expires_at, max_clicks)
       VALUES (?, ?, ?, ?, ?)`,
    );
    this.stmtFind = this.db.prepare('SELECT * FROM links WHERE code = ?');
    this.stmtConsume = this.db.prepare(
      `UPDATE links
          SET clicks = clicks + 1, last_click_at = ?
        WHERE code = ?
          AND (expires_at IS NULL OR expires_at > ?)
          AND (max_clicks IS NULL OR clicks < max_clicks)
       RETURNING target, clicks, max_clicks, expires_at`,
    );
    this.stmtDelete = this.db.prepare('DELETE FROM links WHERE code = ?');
    this.stmtList = this.db.prepare('SELECT * FROM links ORDER BY created_at DESC, code LIMIT ?');
    // 隐私：链接一旦失效（用完 / 过期）就把目标地址抹掉，之后谁也查不到真实链接
    this.stmtWipeTarget = this.db.prepare("UPDATE links SET target = '' WHERE code = ? AND target <> ''");
    this.stmtWipeDead = this.db.prepare(
      `UPDATE links SET target = ''
        WHERE target <> ''
          AND ((expires_at IS NOT NULL AND expires_at <= ?)
            OR (max_clicks IS NOT NULL AND clicks >= max_clicks))`,
    );
    this.stmtPurge = this.db.prepare(
      `DELETE FROM links
        WHERE (expires_at IS NOT NULL AND expires_at < ?)
           OR (max_clicks IS NOT NULL AND clicks >= max_clicks AND COALESCE(last_click_at, created_at) < ?)`,
    );
    // settings 表（后台密码等）
    this.stmtGetSetting = this.db.prepare('SELECT value, updated_at FROM settings WHERE key = ?');
    this.stmtSetSetting = this.db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    this.stmtDelSetting = this.db.prepare('DELETE FROM settings WHERE key = ?');
    this.stmtStats = this.db.prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN 1 ELSE 0 END), 0) AS expired,
         COALESCE(SUM(CASE WHEN (expires_at IS NULL OR expires_at > ?)
                            AND max_clicks IS NOT NULL AND clicks >= max_clicks THEN 1 ELSE 0 END), 0) AS used
       FROM links`,
    );
  }

  /**
   * 新建一条短链。短码已存在（碰撞）时不覆盖、返回 false，由调用方换一个短码重试
   * @returns {boolean} 是否插入成功
   */
  create({ code, target, now, expiresAt, maxClicks }) {
    const info = this.stmtInsert.run(code, target, now, expiresAt ?? null, maxClicks ?? null);
    return Number(info.changes) === 1;
  }

  /** 按短码查一行（原始列），不存在返回 undefined */
  find(code) {
    const row = this.stmtFind.get(code);
    return row ? { ...row } : undefined;
  }

  /** 把一行算成对外状态：active / used / expired */
  static statusOf(row, now) {
    if (row.expires_at !== null && row.expires_at <= now) return 'expired';
    if (row.max_clicks !== null && row.clicks >= row.max_clicks) return 'used';
    return 'active';
  }

  /**
   * 尝试用掉一次打开机会（原子）
   * @returns {{outcome:'ok', target:string, clicks:number, maxClicks:number|null}
   *          |{outcome:'using'|'expired'|'used'|'missing'}}
   *   ok = 跳转成功（次数已扣）；using = 之前就被用过；expired = 已过期；used = 次数已用完；missing = 不存在
   */
  consume(code, now) {
    const hit = this.stmtConsume.get(now, code, now);
    if (hit) {
      const clicks = Number(hit.clicks);
      const maxClicks = hit.max_clicks === null ? null : Number(hit.max_clicks);
      // 这是最后一次机会：目标地址已经从 RETURNING 里取到了，立刻从库里抹掉
      if (maxClicks !== null && clicks >= maxClicks) this.wipeTarget(code);
      return {
        outcome: 'ok',
        target: hit.target,
        clicks,
        maxClicks,
        expiresAt: hit.expires_at === null ? null : Number(hit.expires_at),
      };
    }
    // 没抢到：再查一次，告诉用户是哪种失效
    const row = this.find(code);
    if (!row) return { outcome: 'missing' };
    const status = LinkStore.statusOf(row, now);
    if (status === 'expired') {
      this.wipeTarget(code);
      return { outcome: 'expired' };
    }
    if (status === 'used') {
      this.wipeTarget(code);
      return { outcome: 'used' };
    }
    // 理论到不了这里（刚检查还是 active，却没更新成功：并发里被别的请求用掉了）
    return { outcome: 'used' };
  }

  /** 把一条链接的目标地址清空（失效后调用，只清一次） */
  wipeTarget(code) {
    this.stmtWipeTarget.run(code);
  }

  /** 仅查看状态、不扣次数（给链接预览 / HEAD 用，也给 /api/links/:code 用） */
  peek(code, now) {
    const row = this.find(code);
    if (!row) return undefined;
    const status = LinkStore.statusOf(row, now);
    // 失效的链接顺手把目标地址抹掉（过期了 / 用完了，真实链接就不该再留在库里）
    if (status !== 'active') this.wipeTarget(code);
    return {
      code: row.code,
      status,
      clicks: Number(row.clicks),
      maxClicks: row.max_clicks === null ? null : Number(row.max_clicks),
      remainingClicks: row.max_clicks === null ? null : Math.max(0, Number(row.max_clicks) - Number(row.clicks)),
      createdAt: Number(row.created_at),
      expiresAt: row.expires_at === null ? null : Number(row.expires_at),
      // 距过期还剩多少毫秒（永不过期为 null；过期为 0）
      expiresInMs: row.expires_at === null ? null : Math.max(0, Number(row.expires_at) - now),
    };
  }

  /** 删除一条（管理接口用）@returns {boolean} 是否删到了 */
  remove(code) {
    return Number(this.stmtDelete.run(code).changes) > 0;
  }

  // ---------- settings 表（后台密码哈希） ----------
  getSetting(key) {
    const row = this.stmtGetSetting.get(key);
    return row ? row.value : undefined;
  }

  /** 带修改时间的设置项（admin-cli status 用）：{ value, updatedAt } 或 undefined */
  getSettingRow(key) {
    const row = this.stmtGetSetting.get(key);
    return row ? { value: row.value, updatedAt: Number(row.updated_at) } : undefined;
  }

  setSetting(key, value, now) {
    this.stmtSetSetting.run(key, value, now);
  }

  deleteSetting(key) {
    return Number(this.stmtDelSetting.run(key).changes) > 0;
  }

  /** 最近创建的链接（管理接口用；失效链接的 target 为空字符串） */
  list(limit) {
    return this.stmtList.all(limit).map((row) => ({
      code: row.code,
      target: row.target,
      createdAt: Number(row.created_at),
      expiresAt: row.expires_at === null ? null : Number(row.expires_at),
      maxClicks: row.max_clicks === null ? null : Number(row.max_clicks),
      clicks: Number(row.clicks),
      lastClickAt: row.last_click_at === null ? null : Number(row.last_click_at),
    }));
  }

  /** 统计：总数 / 已过期 / 已用完（剩下的是有效） */
  stats(now) {
    const row = this.stmtStats.get(now, now);
    const total = Number(row.total);
    const expired = Number(row.expired);
    const used = Number(row.used);
    return { total, active: total - expired - used, expired, used };
  }

  /** 清理已失效的链接：用完 / 过期超过 retentionMs 毫秒就整条删掉，返回删除条数 */
  purge(now, retentionMs) {
    this.stmtWipeDead.run(now); // 先把失效链接的目标地址抹掉，再删老记录
    const cutoff = now - retentionMs;
    return Number(this.stmtPurge.run(cutoff, cutoff).changes);
  }

  close() {
    this.db.close();
  }
}
