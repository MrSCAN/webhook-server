// Self-contained webhook.site-style sink. No authentication — intended for
// local/dev use or behind a trusted network.
//
//   GET  /             dashboard HTML
//   GET  /api/stream   SSE stream of captured requests
//   GET  /api/healthz  liveness probe
//   *    /api/webhook  capture any HTTP request

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES) || 1_048_576; // 1 MB
const MAX_CLIENT_EVENTS = 25;

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'x-webhook-signature',
]);

const sseClients = new Set();

function log(level, fields, msg) {
  process.stdout.write(
    JSON.stringify({ level, time: new Date().toISOString(), msg, ...fields }) +
      '\n',
  );
}

function applySecurityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
}

function sendJson(res, status, body) {
  applySecurityHeaders(res);
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

function redactHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = k.toLowerCase();
    out[key] = SENSITIVE_HEADERS.has(key)
      ? '[REDACTED]'
      : Array.isArray(v)
        ? v.join(', ')
        : String(v);
  }
  return out;
}

async function readRawBody(req, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) {
      const err = new Error('payload_too_large');
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function tryParseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function broadcast(event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function makeNonce() {
  return crypto.randomBytes(16).toString('hex');
}

function renderDashboardHtml(nonce) {
  const maxEvents = MAX_CLIENT_EVENTS;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Webhook viewer</title>
<style nonce="${nonce}">
  :root {
    color-scheme: light dark;
    --fg: #0f172a;
    --fg-muted: #64748b;
    --bg: #f8fafc;
    --bg-elevated: #ffffff;
    --bg-subtle: #f1f5f9;
    --border: #e2e8f0;
    --border-strong: #cbd5e1;
    --accent: #6366f1;
    --accent-soft: rgba(99, 102, 241, 0.12);
    --ok: #10b981;
    --warn: #f59e0b;
    --bad: #ef4444;
    --json-key: #6366f1;
    --json-string: #10b981;
    --json-number: #f59e0b;
    --json-bool: #ec4899;
    --json-null: #94a3b8;
    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04);
    --shadow-md: 0 4px 12px rgba(15, 23, 42, 0.06);
    --radius-sm: 6px;
    --radius-md: 10px;
    --radius-lg: 14px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --fg: #f1f5f9;
      --fg-muted: #94a3b8;
      --bg: #0a0a0f;
      --bg-elevated: #14141a;
      --bg-subtle: #1c1c24;
      --border: #25252e;
      --border-strong: #34343f;
      --accent: #818cf8;
      --accent-soft: rgba(129, 140, 248, 0.15);
      --ok: #34d399;
      --warn: #fbbf24;
      --bad: #f87171;
      --json-key: #a5b4fc;
      --json-string: #6ee7b7;
      --json-number: #fcd34d;
      --json-bool: #f9a8d4;
      --json-null: #64748b;
      --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3);
      --shadow-md: 0 4px 12px rgba(0, 0, 0, 0.4);
    }
  }

  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Oxygen, Ubuntu, sans-serif;
    font-size: 14px;
    line-height: 1.5;
    color: var(--fg);
    background: var(--bg);
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  /* Topbar */
  .topbar {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 14px 24px;
    background: var(--bg-elevated);
    border-bottom: 1px solid var(--border);
    position: sticky;
    top: 0;
    z-index: 10;
  }
  .topbar .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 600;
    font-size: 15px;
  }
  .topbar .logo {
    width: 28px; height: 28px;
    border-radius: 8px;
    background: linear-gradient(135deg, var(--accent), #ec4899);
    display: grid; place-items: center;
    color: white;
    font-weight: 700;
    font-size: 14px;
    box-shadow: var(--shadow-sm);
  }
  .topbar .conn {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 12px; color: var(--fg-muted);
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg-subtle);
  }
  .topbar .dot {
    width: 7px; height: 7px; border-radius: 50%;
    background: var(--fg-muted);
    transition: background .15s, box-shadow .15s;
  }
  .topbar .dot.live { background: var(--ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--ok) 25%, transparent); animation: pulse 2s ease-in-out infinite; }
  .topbar .dot.bad { background: var(--bad); }
  @keyframes pulse {
    0%, 100% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--ok) 25%, transparent); }
    50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--ok) 10%, transparent); }
  }
  .topbar .count {
    font-size: 12px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
  .topbar .spacer { flex: 1; }
  .topbar .btn {
    font: inherit;
    font-size: 13px;
    padding: 6px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-elevated);
    color: var(--fg);
    cursor: pointer;
    transition: background .12s, border-color .12s, transform .04s;
  }
  .topbar .btn:hover { background: var(--bg-subtle); border-color: var(--border-strong); }
  .topbar .btn:active { transform: translateY(1px); }

  /* Main layout */
  main {
    display: grid;
    grid-template-columns: 380px 1fr;
    height: calc(100vh - 57px);
  }

  /* Sidebar */
  .sidebar {
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--border);
    background: var(--bg-elevated);
    min-height: 0;
  }
  .search-row {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
  }
  .search-row input {
    width: 100%;
    font: inherit;
    font-size: 13px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-subtle);
    color: var(--fg);
    transition: border-color .12s, background .12s;
  }
  .search-row input:focus {
    outline: none;
    border-color: var(--accent);
    background: var(--bg-elevated);
  }
  .search-row input::placeholder { color: var(--fg-muted); }

  #list { overflow-y: auto; flex: 1; min-height: 0; }
  .item {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    transition: background .08s;
    position: relative;
  }
  .item::before {
    content: '';
    position: absolute;
    left: 0; top: 0; bottom: 0;
    width: 3px;
    background: transparent;
    transition: background .12s;
  }
  .item:hover { background: var(--bg-subtle); }
  .item.selected { background: var(--accent-soft); }
  .item.selected::before { background: var(--accent); }
  .item.fresh { animation: slideIn .25s ease-out; }
  @keyframes slideIn {
    from { opacity: 0; transform: translateX(-8px); }
    to { opacity: 1; transform: translateX(0); }
  }
  .item-row { display: flex; gap: 8px; align-items: center; }
  .method {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 600;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 4px;
    letter-spacing: .02em;
    flex-shrink: 0;
  }
  .method.GET     { color: var(--ok);     background: color-mix(in srgb, var(--ok) 15%, transparent); }
  .method.POST    { color: var(--accent); background: var(--accent-soft); }
  .method.PUT,
  .method.PATCH   { color: var(--warn);   background: color-mix(in srgb, var(--warn) 15%, transparent); }
  .method.DELETE  { color: var(--bad);    background: color-mix(in srgb, var(--bad) 15%, transparent); }
  .method.OPTIONS,
  .method.HEAD    { color: var(--fg-muted); background: var(--bg-subtle); }

  .path {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12.5px;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .time {
    color: var(--fg-muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .item-meta {
    color: var(--fg-muted);
    font-size: 11px;
    margin-top: 4px;
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .item-meta .ct {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    background: var(--bg-subtle);
    padding: 1px 6px;
    border-radius: 3px;
    border: 1px solid var(--border);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 220px;
  }

  /* Detail panel */
  #detail {
    overflow-y: auto;
    padding: 24px 28px;
    background: var(--bg);
  }
  .detail-header {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 24px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
  }
  .detail-header .method { font-size: 13px; padding: 4px 10px; }
  .detail-header .path {
    font-size: 16px;
    font-weight: 500;
  }
  .detail-header .id {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: var(--fg-muted);
    background: var(--bg-subtle);
    padding: 3px 8px;
    border-radius: 4px;
    border: 1px solid var(--border);
  }

  section.card {
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    margin-bottom: 16px;
    overflow: hidden;
    box-shadow: var(--shadow-sm);
  }
  section.card > header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-subtle);
  }
  section.card > header h2 {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: .08em;
    color: var(--fg-muted);
    margin: 0;
    font-weight: 600;
  }
  section.card > header .copy-btn {
    font: inherit;
    font-size: 11px;
    padding: 3px 9px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-elevated);
    color: var(--fg-muted);
    cursor: pointer;
    transition: color .12s, border-color .12s;
  }
  section.card > header .copy-btn:hover { color: var(--fg); border-color: var(--border-strong); }
  section.card > header .copy-btn.copied { color: var(--ok); border-color: var(--ok); }

  pre, .code {
    margin: 0;
    padding: 14px 16px;
    background: transparent;
    font: 12.5px/1.6 ui-monospace, SFMono-Regular, Menlo, "Cascadia Code", monospace;
    color: var(--fg);
    white-space: pre-wrap;
    word-break: break-word;
    overflow: auto;
  }

  /* JSON syntax highlighting */
  .json-key    { color: var(--json-key); }
  .json-string { color: var(--json-string); }
  .json-number { color: var(--json-number); }
  .json-bool   { color: var(--json-bool); }
  .json-null   { color: var(--json-null); font-style: italic; }

  /* Key-value table for headers */
  .kv {
    display: grid;
    grid-template-columns: minmax(140px, max-content) 1fr;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12.5px;
  }
  .kv > div {
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    word-break: break-all;
  }
  .kv > div:nth-last-child(-n+2) { border-bottom: none; }
  .kv > .k { color: var(--fg-muted); background: var(--bg-subtle); border-right: 1px solid var(--border); }

  /* Empty states */
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 60px 40px;
    color: var(--fg-muted);
    text-align: center;
    gap: 16px;
  }
  .empty .icon {
    width: 56px; height: 56px;
    border-radius: 14px;
    background: linear-gradient(135deg, var(--accent-soft), transparent);
    border: 1px solid var(--border);
    display: grid; place-items: center;
    color: var(--accent);
    font-size: 28px;
  }
  .empty h3 { margin: 0; color: var(--fg); font-size: 16px; font-weight: 600; }
  .empty p { margin: 0; font-size: 13px; max-width: 320px; line-height: 1.55; }
  .empty .url-box {
    margin-top: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 8px 14px;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12.5px;
    color: var(--fg);
    box-shadow: var(--shadow-sm);
    max-width: 100%;
  }
  .empty .url-box code {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 320px;
  }
  .empty .url-box button {
    font: inherit; font-size: 12px;
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-subtle);
    color: var(--fg-muted);
    cursor: pointer;
  }
  .empty .url-box button:hover { color: var(--fg); }
  .empty .url-box button.copied { color: var(--ok); border-color: var(--ok); }

  .sidebar-empty {
    padding: 32px 20px;
    text-align: center;
    color: var(--fg-muted);
    font-size: 13px;
  }

  /* Scrollbars (webkit) */
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 5px; border: 2px solid var(--bg-elevated); }
  ::-webkit-scrollbar-thumb:hover { background: var(--border-strong); }

  /* Responsive */
  @media (max-width: 720px) {
    main { grid-template-columns: 1fr; }
    .sidebar { border-right: none; border-bottom: 1px solid var(--border); max-height: 45vh; }
    #detail { padding: 16px; }
  }
</style>
</head>
<body>
<div class="topbar">
  <div class="brand">
    <div class="logo">W</div>
    <span>Webhook viewer</span>
  </div>
  <span class="conn"><span id="dot" class="dot"></span><span id="connState">connecting…</span></span>
  <span class="count" id="count">0 requests</span>
  <span class="spacer"></span>
  <button id="clear" class="btn" type="button">Clear</button>
</div>
<main>
  <aside class="sidebar">
    <div class="search-row">
      <input id="search" type="search" placeholder="Filter by method, path, or body…" autocomplete="off" spellcheck="false">
    </div>
    <div id="list" aria-label="Received requests"></div>
  </aside>
  <div id="detail"></div>
</main>
<script nonce="${nonce}">
(() => {
  const MAX = ${maxEvents};

  const listEl = document.getElementById('list');
  const detailEl = document.getElementById('detail');
  const countEl = document.getElementById('count');
  const dotEl = document.getElementById('dot');
  const connEl = document.getElementById('connState');
  const clearBtn = document.getElementById('clear');
  const searchEl = document.getElementById('search');

  const events = [];
  let selected = null;
  let filter = '';

  function setStatus(state, text) {
    dotEl.className = 'dot ' + (state || '');
    connEl.textContent = text;
  }

  function formatTime(ms) {
    const d = new Date(ms);
    const now = Date.now();
    const diff = now - ms;
    if (diff < 1000) return 'just now';
    if (diff < 60_000) return Math.floor(diff / 1000) + 's ago';
    if (diff < 3_600_000) return Math.floor(diff / 60_000) + 'm ago';
    return d.toLocaleTimeString([], { hour12: false });
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function matchesFilter(ev, q) {
    if (!q) return true;
    const hay = [
      ev.method, ev.path,
      JSON.stringify(ev.query || {}),
      JSON.stringify(ev.headers || {}),
      ev.bodyText || '',
    ].join(' ').toLowerCase();
    return hay.includes(q);
  }

  function buildItem(ev, isFresh) {
    const item = document.createElement('div');
    item.className = 'item' + (selected && selected.requestId === ev.requestId ? ' selected' : '') + (isFresh ? ' fresh' : '');
    item.tabIndex = 0;

    const row = document.createElement('div'); row.className = 'item-row';
    const method = document.createElement('span');
    const m = (ev.method || 'POST').toUpperCase();
    method.className = 'method ' + m; method.textContent = m;
    const path = document.createElement('span'); path.className = 'path';
    path.textContent = (ev.path || '/') + (ev.query && Object.keys(ev.query).length ? '?' + new URLSearchParams(ev.query).toString() : '');
    const time = document.createElement('span'); time.className = 'time'; time.textContent = formatTime(ev.receivedAt);
    row.append(method, path, time);

    const meta = document.createElement('div'); meta.className = 'item-meta';
    const size = document.createElement('span'); size.textContent = formatBytes(ev.bytes || 0);
    meta.append(size);
    const ct = ev.headers && (ev.headers['content-type'] || ev.headers['Content-Type']);
    if (ct) {
      const ctEl = document.createElement('span'); ctEl.className = 'ct'; ctEl.textContent = ct;
      meta.append(ctEl);
    }

    item.append(row, meta);
    item.addEventListener('click', () => { selected = ev; renderAll(); });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = ev; renderAll(); }
    });
    return item;
  }

  function renderList(freshIds) {
    const q = filter.toLowerCase();
    const visible = events.filter((ev) => matchesFilter(ev, q));
    countEl.textContent = visible.length + ' request' + (visible.length === 1 ? '' : 's') + (visible.length !== events.length ? ' / ' + events.length : '');

    listEl.replaceChildren();
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sidebar-empty';
      empty.textContent = events.length === 0 ? 'No requests yet' : 'No matches';
      listEl.append(empty);
      return;
    }
    for (const ev of visible) {
      listEl.append(buildItem(ev, freshIds && freshIds.has(ev.requestId)));
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  }

  // Pretty-print JSON with simple syntax highlighting.
  function highlightJson(value) {
    const str = JSON.stringify(value, null, 2);
    if (str === undefined) return '';
    return str.replace(/("(?:[^"\\\\]|\\\\.)*")(\\s*:)?|\\b(true|false|null)\\b|-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b/g, (m, str, colon, kw) => {
      if (str) {
        if (colon) return '<span class="json-key">' + escapeHtml(str) + '</span>' + colon;
        return '<span class="json-string">' + escapeHtml(str) + '</span>';
      }
      if (kw === 'null') return '<span class="json-null">null</span>';
      if (kw === 'true' || kw === 'false') return '<span class="json-bool">' + kw + '</span>';
      return '<span class="json-number">' + m + '</span>';
    });
  }

  function makeCard(title, builder, copyText) {
    const card = document.createElement('section'); card.className = 'card';
    const header = document.createElement('header');
    const h = document.createElement('h2'); h.textContent = title;
    header.append(h);
    if (copyText !== undefined) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'copy-btn'; btn.textContent = 'Copy';
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(typeof copyText === 'function' ? copyText() : copyText);
          btn.textContent = 'Copied'; btn.classList.add('copied');
          setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1500);
        } catch {}
      });
      header.append(btn);
    }
    card.append(header);
    const content = builder();
    card.append(content);
    return card;
  }

  function renderDetail() {
    detailEl.replaceChildren();

    if (!selected) {
      const empty = document.createElement('div'); empty.className = 'empty';
      const icon = document.createElement('div'); icon.className = 'icon'; icon.textContent = '⚡';
      const h3 = document.createElement('h3'); h3.textContent = events.length === 0 ? 'Waiting for your first request' : 'Select a request';
      const p = document.createElement('p');
      p.textContent = events.length === 0
        ? 'Send any HTTP request to the URL below to see it captured live.'
        : 'Choose a request from the list to inspect headers, body, and metadata.';
      empty.append(icon, h3, p);

      if (events.length === 0) {
        const url = location.origin + '/api/webhook';
        const box = document.createElement('div'); box.className = 'url-box';
        const code = document.createElement('code'); code.textContent = url;
        const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Copy';
        btn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(url);
            btn.textContent = 'Copied'; btn.classList.add('copied');
            setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1500);
          } catch {}
        });
        box.append(code, btn);
        empty.append(box);
      }
      detailEl.append(empty);
      return;
    }

    // Header summary
    const dh = document.createElement('div'); dh.className = 'detail-header';
    const m = (selected.method || 'POST').toUpperCase();
    const mEl = document.createElement('span'); mEl.className = 'method ' + m; mEl.textContent = m;
    const pEl = document.createElement('span'); pEl.className = 'path';
    pEl.textContent = (selected.path || '/') + (selected.query && Object.keys(selected.query).length ? '?' + new URLSearchParams(selected.query).toString() : '');
    const idEl = document.createElement('span'); idEl.className = 'id'; idEl.textContent = selected.requestId.slice(0, 8);
    dh.append(mEl, pEl, idEl);
    detailEl.append(dh);

    // Request metadata
    const summary = {
      method: selected.method,
      path: selected.path,
      query: selected.query || {},
      receivedAt: new Date(selected.receivedAt).toISOString(),
      remoteAddress: selected.remoteAddress || null,
      bytes: selected.bytes,
      requestId: selected.requestId,
    };
    detailEl.append(makeCard('Request', () => {
      const pre = document.createElement('pre');
      pre.innerHTML = highlightJson(summary);
      return pre;
    }, () => JSON.stringify(summary, null, 2)));

    // Headers
    const headersObj = selected.headers || {};
    detailEl.append(makeCard('Headers', () => {
      const wrap = document.createElement('div'); wrap.className = 'kv';
      const keys = Object.keys(headersObj).sort();
      if (keys.length === 0) {
        const empty = document.createElement('div'); empty.textContent = '(none)'; empty.style.gridColumn = '1 / -1'; empty.style.color = 'var(--fg-muted)';
        wrap.append(empty);
      } else {
        for (const k of keys) {
          const kEl = document.createElement('div'); kEl.className = 'k'; kEl.textContent = k;
          const vEl = document.createElement('div'); vEl.textContent = headersObj[k];
          wrap.append(kEl, vEl);
        }
      }
      return wrap;
    }, () => JSON.stringify(headersObj, null, 2)));

    // Body
    const isJson = selected.bodyJson !== null;
    const bodyTitle = isJson ? 'Body (JSON)' : (selected.bodyText ? 'Body (text)' : 'Body');
    detailEl.append(makeCard(bodyTitle, () => {
      const pre = document.createElement('pre');
      if (isJson) {
        pre.innerHTML = highlightJson(selected.bodyJson);
      } else if (selected.bodyText) {
        pre.textContent = selected.bodyText;
      } else {
        const span = document.createElement('span'); span.style.color = 'var(--fg-muted)'; span.textContent = '(empty)';
        pre.append(span);
      }
      return pre;
    }, () => isJson ? JSON.stringify(selected.bodyJson, null, 2) : (selected.bodyText || '')));
  }

  function renderAll(freshIds) {
    renderList(freshIds);
    renderDetail();
  }

  function addEvent(ev) {
    events.unshift(ev);
    if (events.length > MAX) events.length = MAX;
    renderAll(new Set([ev.requestId]));
  }

  clearBtn.addEventListener('click', () => {
    events.length = 0;
    selected = null;
    renderAll();
  });

  searchEl.addEventListener('input', (e) => {
    filter = e.target.value || '';
    renderList();
  });

  // Periodic re-render so relative timestamps update.
  setInterval(() => { if (events.length) renderList(); }, 5000);

  function connect() {
    setStatus('', 'connecting…');
    const es = new EventSource('/api/stream');
    es.addEventListener('open', () => setStatus('live', 'live'));
    es.addEventListener('error', () => setStatus('bad', 'reconnecting…'));
    es.addEventListener('message', (e) => {
      let parsed; try { parsed = JSON.parse(e.data); } catch { return; }
      if (!parsed || parsed.kind === 'hello') return;
      addEvent(parsed);
    });
  }

  renderAll();
  connect();
})();
</script>
</body>
</html>`;
}

async function handleWebhook(req, res, parsedUrl) {
  const requestId =
    req.headers['x-request-id']?.toString() || crypto.randomUUID();
  const receivedAt = Date.now();
  let rawBody = Buffer.alloc(0);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      rawBody = await readRawBody(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err.code === 'PAYLOAD_TOO_LARGE') {
        log('warn', { requestId, reason: 'payload_too_large' }, 'webhook_rejected');
        return sendJson(res, 413, { error: 'Payload too large' });
      }
      log('warn', { requestId, reason: 'body_read_failed' }, 'webhook_rejected');
      return sendJson(res, 400, { error: 'Bad request' });
    }
  }

  const bodyText = rawBody.toString('utf8');
  const parsed = bodyText.length > 0 ? tryParseJson(bodyText) : { ok: false };

  const query = {};
  for (const [k, v] of parsedUrl.searchParams.entries()) query[k] = v;

  const event = {
    requestId,
    receivedAt,
    method: req.method,
    path: parsedUrl.pathname,
    query,
    headers: redactHeaders(req.headers),
    bodyText,
    bodyJson: parsed.ok ? parsed.value : null,
    bytes: rawBody.length,
    remoteAddress:
      req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      null,
  };

  log(
    'info',
    {
      requestId,
      method: req.method,
      path: parsedUrl.pathname,
      bytes: rawBody.length,
      contentType: req.headers['content-type'] || null,
    },
    'webhook_received',
  );

  broadcast(event);
  return sendJson(res, 200, { status: 'ok', requestId });
}

function handleStream(req, res) {
  applySecurityHeaders(res);
  res.statusCode = 200;
  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'no-store, no-transform');
  res.setHeader('connection', 'keep-alive');
  res.setHeader('x-accel-buffering', 'no');
  res.flushHeaders?.();

  res.write(
    `: connected\nretry: 5000\ndata: ${JSON.stringify({ kind: 'hello', time: Date.now() })}\n\n`,
  );

  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat\n\n`);
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);

  const cleanup = () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  };
  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('close', cleanup);
}

function handleDashboard(_req, res) {
  const nonce = makeNonce();
  applySecurityHeaders(res);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader(
    'content-security-policy',
    [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ].join('; '),
  );
  res.statusCode = 200;
  res.end(renderDashboardHtml(nonce));
}

function handleHealthz(_req, res) {
  applySecurityHeaders(res);
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.statusCode = 200;
  res.end(JSON.stringify({ status: 'ok' }));
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/healthz' && req.method === 'GET') return handleHealthz(req, res);
    if (pathname === '/api/stream' && req.method === 'GET') return handleStream(req, res);
    if (pathname === '/api/webhook' || pathname.startsWith('/api/webhook/')) {
      return await handleWebhook(req, res, parsedUrl);
    }
    if (pathname === '/' && req.method === 'GET') return handleDashboard(req, res);

    applySecurityHeaders(res);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    log('error', { err: err?.message || 'unknown' }, 'handler_error');
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Internal server error' }));
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  log(
    'info',
    { port: PORT, host: HOST, sseSubscribers: 0 },
    'webhook_server_listening',
  );
  console.log(`\n  Dashboard: http://localhost:${PORT}/`);
  console.log(`  Webhook:   http://localhost:${PORT}/api/webhook`);
  console.log(`  Stream:    http://localhost:${PORT}/api/stream`);
  console.log(`  Health:    http://localhost:${PORT}/api/healthz\n`);
});

function shutdown(signal) {
  log('info', { signal }, 'shutting_down');
  for (const c of sseClients) {
    try { c.end(); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
