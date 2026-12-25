// ============================================================
// 管理页脚本：输入 ADMIN_TOKEN → 查看统计 / 链接列表 → 删除链接
// 令牌放 sessionStorage（关掉标签页即清），所有请求带 Authorization: Bearer
// 所有用户数据用 textContent 写入，不拼 innerHTML
// ============================================================
(() => {
  'use strict';

  // sessionStorage 的 key（存的是用户自己的管理令牌）
  const TOKEN_KEY = 'awalink.admin.token';

  const $ = (id) => document.getElementById(id);
  const els = {
    gate: $('gate'),
    gateForm: $('gate-form'),
    token: $('token'),
    gateError: $('gate-error'),
    gateSubmit: $('gate-submit'),
    panel: $('panel'),
    stats: $('stats'),
    rows: $('rows'),
    adminError: $('admin-error'),
    refreshBtn: $('refresh-btn'),
    logoutBtn: $('logout-btn'),
  };

  let token = '';
  let loading = false;

  // ---------- 小工具 ----------
  function fmtTime(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function showGateError(message) {
    els.gateError.textContent = message;
    els.gateError.hidden = false;
  }

  function clearGateError() {
    els.gateError.hidden = true;
    els.gateError.textContent = '';
  }

  function showAdminError(message) {
    els.adminError.textContent = message;
    els.adminError.hidden = !message;
  }

  function statusLabel(status) {
    if (status === 'active') return '有效';
    if (status === 'used') return '已失效（次数用完）';
    if (status === 'expired') return '已过期';
    return '已失效';
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* 回退 */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }

  // ---------- 请求管理接口 ----------
  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      cache: 'no-store',
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || `请求失败（${res.status}）`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------- 渲染统计 ----------
  function renderStats(stats) {
    els.stats.textContent = '';
    const items = [
      ['总链接', stats.total],
      ['有效', stats.active],
      ['已用完', stats.used],
      ['已过期', stats.expired],
    ];
    for (const [label, num] of items) {
      const box = document.createElement('div');
      box.className = 'stat';
      const number = document.createElement('div');
      number.className = 'num';
      number.textContent = String(num);
      const text = document.createElement('div');
      text.className = 'label';
      text.textContent = label;
      box.append(number, text);
      els.stats.appendChild(box);
    }
  }

  // ---------- 渲染列表 ----------
  function renderRows(links) {
    els.rows.textContent = '';
    if (links.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'empty';
      td.textContent = '还没有任何链接';
      tr.appendChild(td);
      els.rows.appendChild(tr);
      return;
    }

    for (const link of links) {
      const shortUrl = `${window.location.origin}/${link.code}`;
      const tr = document.createElement('tr');

      // 短链：点击复制（点开会消耗次数）
      const tdCode = document.createElement('td');
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'link-button mono';
      copyBtn.textContent = link.code;
      copyBtn.title = `点击复制 ${shortUrl}`;
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(shortUrl);
        copyBtn.textContent = ok ? '已复制 ✓' : '复制失败';
        setTimeout(() => { copyBtn.textContent = link.code; }, 1200);
      });
      tdCode.appendChild(copyBtn);

      // 目标地址（纯文本，title 里看完整）
      const tdTarget = document.createElement('td');
      tdTarget.className = 'target-cell';
      tdTarget.textContent = link.target;
      tdTarget.title = link.target;

      // 状态
      const tdStatus = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `status ${link.status === 'active' ? 'active' : link.status === 'used' ? 'used' : 'expired'}`;
      badge.textContent = statusLabel(link.status);
      tdStatus.appendChild(badge);

      // 次数
      const tdClicks = document.createElement('td');
      tdClicks.textContent = `${link.clicks} / ${link.maxClicks === null ? '不限' : link.maxClicks}`;

      // 创建时间
      const tdCreated = document.createElement('td');
      tdCreated.textContent = fmtTime(link.createdAt);

      // 到期时间
      const tdExpires = document.createElement('td');
      tdExpires.textContent = link.expiresAt === null ? '永不过期' : fmtTime(link.expiresAt);

      // 删除
      const tdAction = document.createElement('td');
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn small';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        if (!window.confirm(`删除短链 ${link.code}？删除后立即失效，无法恢复。`)) return;
        delBtn.disabled = true;
        try {
          await api(`/api/admin/links/${encodeURIComponent(link.code)}`, { method: 'DELETE' });
          showAdminError('');
          await loadLinks();
        } catch (err) {
          delBtn.disabled = false;
          showAdminError(err.message || '删除失败');
        }
      });
      tdAction.appendChild(delBtn);

      tr.append(tdCode, tdTarget, tdStatus, tdClicks, tdCreated, tdExpires, tdAction);
      els.rows.appendChild(tr);
    }
  }

  // ---------- 拉取数据 ----------
  async function loadLinks() {
    if (loading) return;
    loading = true;
    try {
      const data = await api('/api/admin/links?limit=200');
      renderStats(data.stats);
      renderRows(data.links);
      els.panel.hidden = false;
      els.gate.hidden = true;
    } catch (err) {
      if (err.status === 401) {
        // 令牌不对：回到输入页
        token = '';
        try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
        els.panel.hidden = true;
        els.gate.hidden = false;
        showGateError('管理令牌不正确');
      } else if (err.status === 403) {
        showGateError('服务端未设置 ADMIN_TOKEN，管理接口已关闭');
        els.panel.hidden = true;
        els.gate.hidden = false;
      } else {
        showAdminError(err.message || '加载失败');
      }
    } finally {
      loading = false;
    }
  }

  // ---------- 事件 ----------
  els.gateForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearGateError();
    const value = els.token.value.trim();
    if (!value) {
      showGateError('请输入管理令牌');
      return;
    }
    token = value;
    els.gateSubmit.disabled = true;
    els.gateSubmit.textContent = '验证中…';
    await loadLinks();
    els.gateSubmit.disabled = false;
    els.gateSubmit.textContent = '进入';
    if (token) {
      try { sessionStorage.setItem(TOKEN_KEY, token); } catch { /* 忽略 */ }
      els.token.value = '';
    }
  });

  els.refreshBtn.addEventListener('click', () => { showAdminError(''); loadLinks(); });

  els.logoutBtn.addEventListener('click', () => {
    token = '';
    try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
    els.panel.hidden = true;
    els.gate.hidden = false;
    els.rows.textContent = '';
    els.stats.textContent = '';
  });

  // ---------- 启动：有存着的令牌就自动进入 ----------
  (async function boot() {
    try { token = sessionStorage.getItem(TOKEN_KEY) || ''; } catch { token = ''; }
    if (token) await loadLinks();
  })();
})();
