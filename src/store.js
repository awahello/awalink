// ============================================================
// 数据层：SQLite（Node 22 内置 node:sqlite，无需 npm 依赖 / 无需编译）
//
// 核心是 consume()：用一条 UPDATE ... RETURNING 原子完成
//   「检查是否过期 / 次数是否用完 + 次数 +1 + 取回目标链接」
// SQLite 的写操作是串行的，同一条链接被并发点开也只会成功一次，
// 不会出现「一次性链接被两个人同时打开」的超发。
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
    this.stmtPurge = this.db.prepare(
      `DELETE FROM links
        WHERE (expires_at IS NOT NULL AND expires_at < ?)
           OR (max_clicks IS NOT NULL AND clicks >= max_clicks AND COALESCE(last_click_at, created_at) < ?)`,
    );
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
      return {
        outcome: 'ok',
        target: hit.target,
        clicks: Number(hit.clicks),
        maxClicks: hit.max_clicks === null ? null : Number(hit.max_clicks),
        expiresAt: hit.expires_at === null ? null : Number(hit.expires_at),
      };
    }
    // 没抢到：再查一次，告诉用户是哪种失效
    const row = this.find(code);
    if (!row) return { outcome: 'missing' };
    const status = LinkStore.statusOf(row, now);
    if (status === 'expired') return { outcome: 'expired' };
    if (status === 'used') return { outcome: 'used' };
    // 理论到不了这里（刚检查还是 active，却没更新成功：并发里被别的请求用掉了）
    return { outcome: 'used' };
  }

  /** 仅查看状态、不扣次数（给链接预览 / HEAD 用，也给 /api/links/:code 用） */
  peek(code, now) {
    const row = this.find(code);
    if (!row) return undefined;
    const status = LinkStore.statusOf(row, now);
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

  /** 最近创建的链接（管理接口用，含目标链接） */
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

  /** 清理早已失效的记录（过期或次数用完超过 retention 毫秒），返回删除条数 */
  purge(now, retentionMs) {
    const cutoff = now - retentionMs;
    return Number(this.stmtPurge.run(cutoff, cutoff).changes);
  }

  close() {
    this.db.close();
  }
}
