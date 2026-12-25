// ============================================================
// 首页脚本（无依赖，直接跑）
//  填表 → POST /api/links → 显示短链 + 记到本机（localStorage）
//  所有用户数据都用 textContent / value 写，不拼 innerHTML，避免 XSS
// ============================================================
(() => {
  'use strict';

  const HISTORY_KEY = 'awalink.history';
  const MAX_HISTORY = 50;

  // 拿不到 /api/meta 时的兜底参数（与 src/config.js 默认值一致）
  const FALLBACK_META = {
    minTtlSeconds: 10,
    maxTtlSeconds: 365 * 86400,
    maxClicks: 100000,
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    form: $('create-form'),
    url: $('url'),
    ttl: $('ttl'),
    ttlCustom: $('ttl-custom'),
    ttlMinutes: $('ttl-minutes'),
    clicks: $('clicks'),
    clicksCustom: $('clicks-custom'),
    clicksCount: $('clicks-count'),
    error: $('form-error'),
    note: $('form-note'),
    submit: $('submit-btn'),
    result: $('result'),
    shortUrl: $('short-url'),
    resultBadge: $('result-badge'),
    resultMeta: $('result-meta'),
    copyBtn: $('copy-btn'),
    againBtn: $('again-btn'),
    historyCard: $('history-card'),
    historyList: $('history-list'),
    historyClear: $('history-clear'),
  };

  let meta = { ...FALLBACK_META };
  let busy = false; // 防止连点重复提交

  // ---------- 小工具 ----------
  function fmtTime(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtRemain(ms) {
    if (ms <= 0) return '已过期';
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return '不到 1 分钟';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟`;
    const hour = Math.floor(min / 60);
    if (hour < 24) return `${hour} 小时 ${min % 60} 分钟`;
    const day = Math.floor(hour / 24);
    return `${day} 天 ${hour % 24} 小时`;
  }

  function truncate(text, max) {
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }

  function showError(message) {
    els.error.textContent = message;
    els.error.hidden = false;
  }

  function clearError() {
    els.error.hidden = true;
    els.error.textContent = '';
  }

  /** 复制文本：优先 Clipboard API，失败回退 execCommand */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* 继续走回退方案 */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }

  /** 按钮短暂显示反馈文字 */
  function flashText(button, text, ms = 1400) {
    const original = button.dataset.label || button.textContent;
    button.dataset.label = original;
    button.textContent = text;
    clearTimeout(button._flashTimer);
    button._flashTimer = setTimeout(() => { button.textContent = original; }, ms);
  }

  // ---------- 选项解析 ----------
  function readTtl() {
    const v = els.ttl.value;
    if (v === 'never') return null; // 永不过期
    if (v === 'custom') {
      const minutes = Number(els.ttlMinutes.value);
      if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('请填写有效的自定义有效期（分钟）');
      const seconds = Math.round(minutes * 60);
      if (seconds < meta.minTtlSeconds) throw new Error(`有效期最短 ${meta.minTtlSeconds} 秒`);
      if (seconds > meta.maxTtlSeconds) throw new Error(`有效期最长 ${Math.floor(meta.maxTtlSeconds / 86400)} 天`);
      return seconds;
    }
    return Number(v);
  }

  function readClicks() {
    const v = els.clicks.value;
    if (v === 'never') return null; // 不限次数
    if (v === 'custom') {
      const count = Number(els.clicksCount.value);
      if (!Number.isInteger(count) || count <= 0) throw new Error('请填写有效的自定义次数（正整数）');
      if (count > meta.maxClicks) throw new Error(`可打开次数最多 ${meta.maxClicks} 次`);
      return count;
    }
    return Number(v);
  }

  function syncCustomFields() {
    els.ttlCustom.hidden = els.ttl.value !== 'custom';
    els.clicksCustom.hidden = els.clicks.value !== 'custom';
  }

  // ---------- 提交创建 ----------
  async function handleSubmit(ev) {
    ev.preventDefault();
    if (busy) return;
    clearError();

    const url = els.url.value.trim();
    if (!url) {
      showError('请先填写目标链接');
      els.url.focus();
      return;
    }
    let ttlSeconds;
    let maxClicks;
    try {
      ttlSeconds = readTtl();
      maxClicks = readClicks();
    } catch (err) {
      showError(err.message);
      return;
    }

    busy = true;
    els.submit.disabled = true;
    els.submit.textContent = '生成中…';
    try {
      const res = await fetch('/api/links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, ttlSeconds, maxClicks }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showError(data.message || `生成失败（${res.status}），请稍后再试`);
        return;
      }
      showResult(data);
      remember(data);
      els.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      await refreshHistory();
    } catch {
      showError('网络出错了，请检查网络后再试');
    } finally {
      busy = false;
      els.submit.disabled = false;
      els.submit.textContent = '生成短链接';
    }
  }

  function showResult(data) {
    els.result.hidden = false;
    els.shortUrl.value = data.shortUrl;
    els.shortUrl.select();

    const clicksText = data.maxClicks === null ? '不限次数' : `${data.maxClicks} 次`;
    els.resultBadge.textContent = data.maxClicks === 1 ? '一次性 · 点开即失效' : clicksText;

    const expireText = data.expiresAt === null ? '永不过期' : `至 ${fmtTime(data.expiresAt)}（${fmtRemain(data.expiresAt - data.createdAt)}后）`;
    els.resultMeta.textContent = `有效期：${expireText} · 可打开：${clicksText} · 目标：${truncate(data.target, 80)}`;

    els.copyBtn.textContent = '复制';
  }

  // ---------- 本机生成记录（localStorage） ----------
  function loadHistory() {
    try {
      const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      if (!Array.isArray(list)) return [];
      return list.filter((item) => item && typeof item.code === 'string' && typeof item.shortUrl === 'string').slice(0, MAX_HISTORY);
    } catch {
      return [];
    }
  }

  function saveHistory(list) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
    } catch { /* 隐私模式或空间满：只是不记住，不影响主流程 */ }
  }

  function remember(data) {
    const list = loadHistory().filter((item) => item.code !== data.code);
    list.unshift({
      code: data.code,
      shortUrl: data.shortUrl,
      target: data.target,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
      maxClicks: data.maxClicks,
    });
    saveHistory(list);
  }

  /** 渲染本机记录；statusMap 是 code → /api/links 返回的状态（可能还没拉到） */
  function renderHistory(statusMap) {
    const list = loadHistory();
    els.historyCard.hidden = list.length === 0;
    els.historyList.textContent = '';

    for (const item of list) {
      const status = statusMap[item.code] || null;

      const li = document.createElement('li');
      li.className = 'history-item';

      // 左侧：短链（点击复制，不是点击打开——打开会消耗次数）、目标、时间
      const main = document.createElement('div');
      main.className = 'history-main';

      const codeLine = document.createElement('div');
      codeLine.className = 'history-code';

      const shortBtn = document.createElement('button');
      shortBtn.type = 'button';
      shortBtn.className = 'link-button';
      shortBtn.textContent = item.shortUrl.replace(/^https?:\/\//, '');
      shortBtn.title = '点击复制短链';
      shortBtn.addEventListener('click', async () => {
        const ok = await copyText(item.shortUrl);
        flashText(shortBtn, ok ? '已复制 ✓' : '复制失败，请手动复制');
      });
      codeLine.appendChild(shortBtn);

      const targetLine = document.createElement('div');
      targetLine.className = 'history-target';
      targetLine.textContent = item.target;
      targetLine.title = item.target;

      const metaLine = document.createElement('div');
      metaLine.className = 'history-meta';
      const parts = [`创建 ${fmtTime(item.createdAt)}`];
      if (item.expiresAt !== null && item.expiresAt !== undefined) {
        parts.push(`到期 ${fmtTime(item.expiresAt)}`);
      } else {
        parts.push('永不过期');
      }
      // 只有拿到服务端状态（有 clicks 数字）才显示「已打开 N/M 次」；
      // 链接已不存在时状态是 { status: 'missing' }，没有 clicks 字段 → 用本机记录里的次数
      if (status && typeof status.clicks === 'number') {
        parts.push(`已打开 ${status.clicks}/${status.maxClicks === null ? '不限' : status.maxClicks} 次`);
      } else if (item.maxClicks === null) {
        parts.push('不限次数');
      } else {
        parts.push(`可打开 ${item.maxClicks} 次`);
      }
      metaLine.textContent = parts.join(' · ');

      main.append(codeLine, targetLine, metaLine);

      // 右侧：状态徽章 + 复制按钮
      const side = document.createElement('div');
      side.className = 'history-side';

      const badge = document.createElement('span');
      badge.className = 'status unknown';
      if (status) {
        if (status.status === 'active') {
          badge.className = 'status active';
          const remain = [];
          if (status.maxClicks !== null) remain.push(`还剩 ${status.remainingClicks} 次`);
          if (status.expiresAt !== null) remain.push(fmtRemain(status.expiresInMs));
          badge.textContent = remain.length ? `有效 · ${remain.join(' / ')}` : '有效';
        } else if (status.status === 'used') {
          badge.className = 'status used';
          badge.textContent = '已失效（次数用完）';
        } else if (status.status === 'expired') {
          badge.className = 'status expired';
          badge.textContent = '已过期';
        } else {
          badge.className = 'status missing';
          badge.textContent = '已失效';
        }
      } else {
        badge.textContent = '刷新中…';
      }
      side.appendChild(badge);

      li.append(main, side);
      els.historyList.appendChild(li);
    }
  }

  /** 逐条拉最新状态（只查状态，不消耗次数） */
  async function refreshHistory() {
    const list = loadHistory();
    renderHistory({});
    if (list.length === 0) return;

    const statusMap = {};
    await Promise.all(list.map(async (item) => {
      try {
        const res = await fetch(`/api/links/${encodeURIComponent(item.code)}`, { cache: 'no-store' });
        if (res.ok) {
          statusMap[item.code] = await res.json();
        } else {
          const data = await res.json().catch(() => ({}));
          if (data.error === 'not_found') statusMap[item.code] = { status: 'missing' };
        }
      } catch { /* 网络错误：保持「刷新中…」以外的原样 */ }
    }));

    // 记录可能在等待期间又加了新的，重新读一次列表再渲染
    renderHistory(statusMap);
  }

  // ---------- 事件绑定 ----------
  els.ttl.addEventListener('change', syncCustomFields);
  els.clicks.addEventListener('change', syncCustomFields);

  els.form.addEventListener('submit', handleSubmit);

  els.copyBtn.addEventListener('click', async () => {
    const ok = await copyText(els.shortUrl.value);
    if (ok) {
      els.copyBtn.textContent = '已复制 ✓';
      setTimeout(() => { els.copyBtn.textContent = '复制'; }, 1500);
    } else {
      els.shortUrl.select();
      showError('浏览器不允许自动复制，已选中短链，请按 Ctrl+C 复制');
    }
  });

  els.againBtn.addEventListener('click', () => {
    els.result.hidden = true;
    els.url.value = '';
    els.url.focus();
    clearError();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  els.historyClear.addEventListener('click', () => {
    if (!window.confirm('清空本机的生成记录？已经发出去的链接不受影响。')) return;
    saveHistory([]);
    renderHistory({});
  });

  // 从别的页面返回 / 从 bfcache 恢复时刷新一下状态
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshHistory();
  });

  // ---------- 启动：先拿服务端参数，再渲染本机记录 ----------
  async function boot() {
    try {
      const res = await fetch('/api/meta', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        meta = {
          minTtlSeconds: Number(data.minTtlSeconds) || FALLBACK_META.minTtlSeconds,
          maxTtlSeconds: Number(data.maxTtlSeconds) || FALLBACK_META.maxTtlSeconds,
          maxClicks: Number(data.maxClicks) || FALLBACK_META.maxClicks,
        };
      }
    } catch { /* 用兜底参数，提交时服务端会再校验 */ }

    els.note.textContent = `有效期最短 ${meta.minTtlSeconds} 秒、最长 ${Math.floor(meta.maxTtlSeconds / 86400)} 天；可打开 1 ~ ${meta.maxClicks} 次。`;
    els.ttlMinutes.max = String(Math.floor(meta.maxTtlSeconds / 60));
    els.clicksCount.max = String(meta.maxClicks);

    syncCustomFields();
    await refreshHistory();
  }

  boot();
})();
