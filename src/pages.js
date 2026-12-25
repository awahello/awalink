// ============================================================
// 服务端渲染的小页面：
//  · renderNotice() —— 失效 / 不存在 / 限流 提示页（自包含样式，不依赖外部资源）
//  · renderRedirectBody() —— 302 响应里自带的兜底小页面（客户端不自动跳转时显示）
// 所有动态文本一律先 escapeHtml，避免任何注入
// ============================================================

/** HTML 转义（& < > " '） */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

// 每种提示页的文案。status 是 HTTP 状态码
const NOTICES = {
  // 200：HEAD / 预取请求专用 —— 只说「还有效」，绝不带目标地址（不扣次数、不泄露真实链接）
  alive: {
    status: 200,
    code: '200',
    icon: '🔗',
    title: '这条链接还有效',
    text: '在浏览器里直接打开这条短链，才会跳转到目标地址。',
  },
  missing: {
    status: 404,
    code: '404',
    icon: '🔍',
    title: '链接不存在',
    text: '地址可能有拼写错误，或者这条链接已经被删除了。',
  },
  expired: {
    status: 410,
    code: '410',
    icon: '⌛',
    title: '这条链接已过期',
    text: '超过了设定的有效期，链接已自动失效。需要的话，请让分享者重新生成一条。',
  },
  used: {
    status: 410,
    code: '410',
    icon: '🔒',
    title: '这条链接已经用过了',
    text: '它是一次性链接，第一次打开后就自动失效了。需要的话，请让分享者重新生成一条。',
  },
  throttled: {
    status: 429,
    code: '429',
    icon: '🛑',
    title: '打开得太频繁了',
    text: '请稍等一会儿再刷新试试。',
  },
  error: {
    status: 500,
    code: '500',
    icon: '⚠️',
    title: '服务开小差了',
    text: '请稍后再试一次。',
  },
  method: {
    status: 405,
    code: '405',
    icon: '🚫',
    title: '不支持的请求方式',
    text: '这个地址只能直接打开。',
  },
};

// 提示页的样式（内联，页面不引用任何外部资源）
const NOTICE_CSS = `
:root{color-scheme:light dark;--bg1:#eef2ff;--bg2:#e0f2fe;--card:#ffffff;--text:#0f172a;--sub:#64748b;--btn:#4f46e5;--btn-text:#fff;--ring:rgba(79,70,229,.18)}
@media (prefers-color-scheme:dark){:root{--bg1:#0b1020;--bg2:#0f1a2e;--card:#111827;--text:#e5e7eb;--sub:#94a3b8;--btn:#818cf8;--btn-text:#0b1020;--ring:rgba(129,140,248,.25)}}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;color:var(--text);
  background:linear-gradient(140deg,var(--bg1),var(--bg2));display:flex;align-items:center;justify-content:center;padding:24px;-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:420px;background:var(--card);border-radius:20px;padding:40px 32px 34px;text-align:center;
  box-shadow:0 24px 60px -24px rgba(15,23,42,.35),0 0 0 1px rgba(15,23,42,.05)}
.icon{font-size:46px;line-height:1;margin-bottom:14px}
.code{display:inline-block;font-size:12px;font-weight:700;letter-spacing:.14em;color:var(--sub);margin-bottom:10px}
h1{font-size:22px;margin:0 0 12px;letter-spacing:.01em}
p{margin:0 0 26px;color:var(--sub);font-size:15px;line-height:1.75}
.btn{display:inline-block;padding:12px 22px;border-radius:12px;background:var(--btn);color:var(--btn-text);text-decoration:none;font-size:15px;font-weight:600;
  box-shadow:0 8px 20px -8px var(--ring);transition:transform .15s ease,opacity .15s ease}
.btn:hover{transform:translateY(-1px);opacity:.94}
.brand{margin-top:26px;font-size:12px;color:var(--sub);letter-spacing:.06em}
`.trim();

/**
 * 提示页（404 / 410 / 429 / 500）
 * @param {keyof typeof NOTICES} kind
 * @returns {{status:number, html:string}}
 */
export function renderNotice(kind) {
  const info = NOTICES[kind] || NOTICES.error;
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${escapeHtml(info.title)} · awaLink</title>
<style>${NOTICE_CSS}</style>
</head>
<body>
<main class="card">
  <div class="icon" aria-hidden="true">${info.icon}</div>
  <div class="code">${info.code}</div>
  <h1>${escapeHtml(info.title)}</h1>
  <p>${escapeHtml(info.text)}</p>
  <a class="btn" href="/">回首页 · 生成我的短链</a>
  <div class="brand">awaLink · 一次性 / 限时短链</div>
</main>
</body>
</html>`;
  return { status: info.status, html };
}

/** 302 响应体：浏览器会自动跳转，这里只是给不跟随跳转的客户端一个可点链接 */
export function renderRedirectBody(target) {
  const safe = escapeHtml(target);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>跳转中…</title></head>
<body><p>正在跳转到 <a href="${safe}" rel="noreferrer nofollow">${safe}</a></p></body></html>`;
}
