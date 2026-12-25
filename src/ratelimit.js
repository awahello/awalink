// ============================================================
// 内存限流器：按 key（一般就是客户端 IP）做固定窗口计数
//  · take() 记一次并返回是否放行、多久后可重试
//  · 表大小有上限，超出淘汰最早插入的 key，防内存被刷爆
//  · 窗口过期的记录在扫描时顺手清掉
// ============================================================

export class RateLimiter {
  constructor({ max, windowMs, now = Date.now, maxKeys = 50000 }) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.maxKeys = maxKeys;
    this.hits = new Map(); // key → { count, resetAt }
    this.lastSweep = 0;
  }

  /** 记一次访问。返回 { allowed, retryAfterSeconds } */
  take(key) {
    const t = this.now();
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    this.sweep(t);

    if (entry.count > this.max) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** 定期清过期 + 超量淘汰（每过半个窗口扫一次，摊平开销） */
  sweep(t = this.now()) {
    if (t - this.lastSweep < this.windowMs / 2 && this.hits.size <= this.maxKeys) return;
    this.lastSweep = t;
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= t) this.hits.delete(key);
    }
    // 还是太多：按插入顺序淘汰最老的（Map 保持插入顺序）
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      this.hits.delete(oldest);
    }
  }
}
