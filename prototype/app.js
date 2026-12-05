/* Motely prototype — application logic (no build step, vanilla JS) */
'use strict';

/* ---------------- utils ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtDate = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmtTime = (t) => {
  const d = new Date(t), now = new Date();
  const diff = now - d;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hhmm(t)}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hhmm(t)}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const nowStr = () => { const d = new Date(); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm(d)}`; };
function prng(seed) {
  let h = 2166136261 >>> 0;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
}

/* ---------------- icons (lucide-style) ---------------- */
const ICONS = {
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  settings: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  fingerprint: '<path d="M2 12C2 6.5 6.5 2 12 2a10 10 0 0 1 8 4"/><path d="M5 19.5C5.5 18 6 15 6 12c0-.7.12-1.37.34-2"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M9 6.8a6 6 0 0 1 9 5.2c0 .47 0 1.17-.02 2"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  wifi: '<path d="M12 20h.01"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M5 12.86a10 10 0 0 1 14 0"/><path d="M8.5 16.43a5 5 0 0 1 7 0"/>',
  card: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
  laptop: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  sidebar: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  qr: '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  hash: '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
};
const ic = (n, s = 16, sw = 1.8) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ''}</svg>`;
const hydrateIcons = (root = document) => $$('i[data-ic]', root).forEach((el) => { el.innerHTML = ic(el.dataset.ic, +el.dataset.s || 16); });

/* ---------------- state ---------------- */
const S = {
  notes: NOTES, notebooks: NOTEBOOKS, vault: VAULT, att: ATTACHMENTS,
  view: 'landing', section: 'notes',
  filter: { type: 'all' }, activeId: 'n1', mode: 'preview', zen: false, pendingLine: null,
  unlocked: false, lockAt: 0, revealed: new Set(),
  vSel: 'v-ssh', vCat: 'all', vQuery: '',
  setupStep: 1, setupPk: false, setupSaved: false, setupAuthPass: 'sunny-otter-42-maple', demoAuthPass: 'sunny-otter-42-maple', loginMode: 'passkey',
  theme: localStorage.getItem('motely-theme') || 'light',
  autoLockMin: 5, clipSec: 30, backup: true, totpEnabled: true, recoveryLeft: 8,
  passkeys: [
    { id: 'pk1', name: 'MacBook Pro · Touch ID', icon: 'laptop', created: '2026-11-02', last: '刚刚', sync: '本机快捷登录 · Apple 钥匙串', prf: true },
    { id: 'pk2', name: 'iPhone 16 Pro · Face ID', icon: 'phone', created: '2026-11-02', last: '2 小时前', sync: '本机快捷登录 · Apple 钥匙串', prf: true },
    { id: 'pk3', name: 'Windows 11 · PIN 码（Windows Hello）', icon: 'laptop', created: '2026-11-03', last: '3 天前', sync: '无需外接硬件 · 本机 TPM', prf: false },
  ],
  devices: [
    { id: 'd1', name: 'MacBook Pro', meta: 'Chrome 142 · macOS 16 · 通行密钥', icon: 'laptop', ip: '192.168.1.12', last: '当前设备', current: true },
    { id: 'd2', name: 'iPhone 16 Pro', meta: 'Safari · iOS 20 · 通行密钥', icon: 'phone', ip: '100.88.12.4 · Tailscale', last: '2 小时前' },
    { id: 'd3', name: 'Motely Desktop', meta: 'Tauri · Windows 11 · 设备密钥 Ed25519', icon: 'laptop', ip: '192.168.1.30', last: '昨天 23:10' },
  ],
  audit: [
    { t: '11-30 21:58', ev: '通行密钥登录', who: 'MacBook Pro', ip: '192.168.1.12' },
    { t: '11-30 19:02', ev: '导出备份（age 加密）· 需再次验证', who: 'MacBook Pro', ip: '192.168.1.12' },
    { t: '11-29 08:12', ev: '批准新设备配对：iPhone 16 Pro', who: 'MacBook Pro', ip: '192.168.1.12' },
    { t: '11-28 23:40', ev: '登录被拒：未知凭证（已限速）', who: '—', ip: '45.83.12.9', bad: true },
    { t: '11-28 23:39', ev: '登录被拒：未知凭证', who: '—', ip: '45.83.12.9', bad: true },
  ],
};
document.documentElement.dataset.theme = S.theme;

const TYPE_LABEL = { login: '登录', card: '银行卡', wifi: 'Wi‑Fi', key: '服务器', apikey: 'API Key', note: '安全笔记' };
const TYPE_EN = { login: 'LOGIN', card: 'CARD', wifi: 'WIFI', key: 'SSH', apikey: 'API KEY', note: 'SECURE NOTE' };
const TYPE_ICON = { login: 'globe', card: 'card', wifi: 'wifi', key: 'terminal', apikey: 'key', note: 'file' };

/* ---------------- helpers on notes ---------------- */
const nbName = (id) => (S.notebooks.find((b) => b.id === id) || {}).name || '收件箱';
const active = () => S.notes.find((n) => n.id === S.activeId);
function tagsOf(body) {
  const out = new Set(); let inF = false;
  for (const l of body.split('\n')) {
    if (l.startsWith('```')) { inF = !inF; continue; }
    if (inF) continue;
    for (const m of l.matchAll(/(^|\s)#([\p{L}\p{N}_-]+)/gu)) out.add(m[2]);
  }
  return [...out];
}
function plain(body) {
  let inF = false;
  return body.split('\n').filter((l) => {
    if (l.startsWith('```')) { inF = !inF; return false; }
    return !inF && !/^\s*(#[\p{L}\p{N}_-]+\s*)+$/u.test(l) && !/^[\s|:-]+$/.test(l);
  }).map((l) => l.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '').replace(/^\s*[-*]\s(\[[ xX]\]\s)?/, '').replace(/^\d+\.\s/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/[*`|]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ');
}
const firstImage = (n) => { const m = n.body.match(/!\[[^\]]*\]\(attachment:\/\/([\w-]+)\)/); return m && S.att[m[1]]; };
const hasImage = (n) => /!\[[^\]]*\]\(attachment:\/\//.test(n.body);
const secretRefs = (n) => [...n.body.matchAll(/^```secret:([\w-]+)/gm)].map((m) => m[1]);
const wordCount = (n) => plain(n.body).replace(/\s/g, '').length;

/* ---------------- markdown renderer ---------------- */
function inline(s) {
  let t = esc(s);
  const codes = [];
  t = t.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, '$1<span class="tag" data-act="tag" data-tag="$2">#$2</span>');
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
function highlight(code, lang) {
  if (!/^(rust|rs|js|ts|sql|sh|bash)$/.test(lang)) return esc(code);
  const re = /(\/\/[^\n]*|#[^\n]*(?=\n|$))|("(?:[^"\\]|\\.)*")|\b(let|mut|fn|pub|use|struct|impl|async|await|match|if|else|return|for|in|loop|const|unwrap|SELECT|FROM|WHERE|ORDER|BY|LIMIT|MATCH)\b/g;
  let out = '', last = 0, m;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    if (m[1] && lang !== 'sh' && lang !== 'bash' && m[1].startsWith('#')) out += esc(m[1]);
    else if (m[1]) out += `<span class="c">${esc(m[1])}</span>`;
    else if (m[2]) out += `<span class="s">${esc(m[2])}</span>`;
    else out += `<span class="k">${esc(m[3])}</span>`;
    last = re.lastIndex;
  }
  return out + esc(code.slice(last));
}
function figure(alt, src, i) {
  const id = src.startsWith('attachment://') ? src.slice(13) : null;
  const a = id ? S.att[id] : { url: src, name: src, w: '?', h: '?', size: '' };
  if (!a) return `<p data-line="${i + 1}" class="muted-s">[附件丢失：${esc(src)}]</p>`;
  return `<figure data-line="${i + 1}"><img src="${a.url}" alt="${esc(alt)}"><figcaption><span>${esc(alt || a.name)}</span><span>${esc(a.name)} · ${a.w}×${a.h} · ${a.size}</span></figcaption></figure>`;
}
function table(rows, s) {
  const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const head = cells(rows[0]);
  const body = rows.slice(1).filter((r) => !/^[\s|:-]+$/.test(r));
  return `<table data-line="${s + 1}"><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function renderMd(src) {
  const L = src.split('\n'); let i = 0; const out = [];
  const at = (n) => ` data-line="${n + 1}"`;
  const isBlockStart = (l) => /^(```|#{1,3}\s|>|\||\s*[-*]\s|\d+\.\s|!\[)/.test(l);
  while (i < L.length) {
    const line = L[i]; let m;
    if (!line.trim()) { i++; continue; }
    if ((m = line.match(/^```\s*(\S*)/))) {
      const lang = m[1], start = i, buf = []; i++;
      while (i < L.length && !L[i].startsWith('```')) { buf.push(L[i]); i++; }
      i++;
      if (lang.startsWith('secret:')) out.push(secretCard(lang.slice(7), start + 1));
      else out.push(`<pre${at(start)}>${lang ? `<span class="lang">${esc(lang)}</span>` : ''}<code>${highlight(buf.join('\n'), lang)}</code></pre>`);
      continue;
    }
    if ((m = line.match(/^(#{1,3})\s+(.*)/))) { const h = m[1].length; out.push(`<h${h}${at(i)}>${inline(m[2])}</h${h}>`); i++; continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { out.push(`<hr${at(i)}>`); i++; continue; }
    if ((m = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/))) { out.push(figure(m[1], m[2], i)); i++; continue; }
    if (line.startsWith('>')) { const s = i, b = []; while (i < L.length && L[i].startsWith('>')) { b.push(L[i].replace(/^>\s?/, '')); i++; } out.push(`<blockquote${at(s)}>${inline(b.join(' '))}</blockquote>`); continue; }
    if (line.startsWith('|')) { const s = i, rows = []; while (i < L.length && L[i].startsWith('|')) { rows.push(L[i]); i++; } out.push(table(rows, s)); continue; }
    if (/^\s*[-*]\s/.test(line)) {
      const s = i, items = [];
      while (i < L.length && /^\s*[-*]\s/.test(L[i])) { items.push([i, L[i].replace(/^\s*[-*]\s/, '')]); i++; }
      if (items.every(([, t]) => /^\[[ xX]\]\s/.test(t))) {
        out.push(`<ul class="tasks"${at(s)}>${items.map(([n, t]) => { const done = /^\[[xX]\]/.test(t); return `<li class="task${done ? ' done' : ''}" data-line="${n + 1}" data-act="task" data-task="${n}"><span class="box">${done ? ic('check', 11, 3) : ''}</span><span class="t">${inline(t.slice(4))}</span></li>`; }).join('')}</ul>`);
      } else out.push(`<ul${at(s)}>${items.map(([n, t]) => `<li data-line="${n + 1}">${inline(t)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\d+\.\s/.test(line)) {
      const s = i, items = [];
      while (i < L.length && /^\d+\.\s/.test(L[i])) { items.push([i, L[i].replace(/^\d+\.\s/, '')]); i++; }
      out.push(`<ol${at(s)}>${items.map(([n, t]) => `<li data-line="${n + 1}">${inline(t)}</li>`).join('')}</ol>`);
      continue;
    }
    const s = i, b = [];
    while (i < L.length && L[i].trim() && !isBlockStart(L[i])) { b.push(L[i]); i++; }
    if (!b.length) { b.push(line); i++; }
    out.push(`<p${at(s)}>${b.map(inline).join('<br>')}</p>`);
  }
  return out.join('');
}

/* ---------------- vault helpers ---------------- */
function totp(seed) {
  const t = Math.floor(Date.now() / 30000);
  let h = 7;
  for (const c of seed + ':' + t) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
  return String(h % 1000000).padStart(6, '0');
}
const fmtTotp = (c) => c.slice(0, 3) + ' ' + c.slice(3);
const ttl = () => 30 - (Math.floor(Date.now() / 1000) % 30);
const ringSvg = () => { const off = (50.27 * (1 - ttl() / 30)).toFixed(2); return `<svg class="ring js-ring" viewBox="0 0 20 20"><circle class="bg" cx="10" cy="10" r="8" fill="none" stroke-width="2"/><circle class="fg" cx="10" cy="10" r="8" fill="none" stroke-width="2" stroke-dasharray="50.27" stroke-dashoffset="${off}" transform="rotate(-90 10 10)"/></svg>`; };
function fakeCipher(id, len = 88) {
  const r = prng(id); const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let s = ''; for (let i = 0; i < len; i++) s += A[Math.floor(r() * 64)];
  return s + '==';
}
const fmtLeft = () => { const l = Math.max(0, S.lockAt - Date.now()); return `${pad(Math.floor(l / 60000))}:${pad(Math.floor(l / 1000) % 60)}`; };
function strength(pw) {
  let s = 0;
  if (pw.length >= 10) s++; if (pw.length >= 16) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^\w]/.test(pw)) s++;
  if (/^[a-z]+(-[a-z0-9]+){3,}$/.test(pw)) s = Math.max(s, 3);
  return Math.min(4, s);
}
const STR_LABEL = ['很弱', '弱', '一般', '强', '很强'];
function fieldRow(it, f, cls) {
  const key = it.id + '|' + f.k; const rev = S.revealed.has(key); const masked = f.secret && !rev;
  return `<div class="${cls}"><span class="k">${esc(f.k)}</span><span class="v${masked ? ' masked' : ''}">${masked ? '••••••••••••' : esc(f.v)}</span><span class="mini-btns">${f.secret ? `<button class="mini" data-act="reveal" data-key="${esc(key)}" title="${rev ? '隐藏' : '显示（15 秒后自动隐藏）'}">${ic(rev ? 'eyeOff' : 'eye', 14)}</button>` : ''}<button class="mini" data-act="copy" data-key="${esc(key)}" title="复制">${ic('copy', 14)}</button></span></div>`;
}
const totpRow = (it, cls) => `<div class="${cls}"><span class="k">一次性密码</span><span class="v totp"><span class="code js-totp" data-seed="${it.id}">${fmtTotp(totp(it.id))}</span>${ringSvg()}<span class="ttl-s js-ttl">${ttl()}s</span></span><span class="mini-btns"><button class="mini" data-act="copy-totp" data-item="${it.id}" title="复制">${ic('copy', 14)}</button></span></div>`;
function secretCard(id, line) {
  const it = S.vault.find((v) => v.id === id);
  if (!S.unlocked || !it) {
    return `<div class="secret locked" data-line="${line}"><div class="secret-head">${ic('lock', 13)}SECRET // ENCRYPTED<span class="r" style="padding-right:6px">AES-256-GCM</span></div><div class="secret-locked-body"><div class="txt">${it ? '保险库已锁定，此内容只在本设备解锁后解密显示。' : '条目不存在或已被删除。'}<div class="cipher">${fakeCipher(id, 72)}</div></div>${it ? `<button class="btn-ghost" data-act="unlock">${ic('fingerprint', 14)}解锁</button>` : ''}</div></div>`;
  }
  return `<div class="secret" data-line="${line}"><div class="secret-head">${ic(TYPE_ICON[it.type], 13)}${TYPE_EN[it.type]}<span class="ttl">${esc(it.title)}</span><button class="r mini" data-act="open-vault" data-item="${it.id}" title="在保险库中打开">${ic('arrowUpRight', 14)}</button></div>${it.fields.slice(0, 3).map((f) => fieldRow(it, f, 'secret-row')).join('')}${it.totp ? totpRow(it, 'secret-row') : ''}</div>`;
}
const vaultRefs = (id) => S.notes.map((n) => { const idx = n.body.split('\n').findIndex((l) => l.startsWith('```secret:' + id)); return idx >= 0 ? { n, line: idx + 1 } : null; }).filter(Boolean);

/* ---------------- toast / modal / biometric ---------------- */
function toast(msg, sub = '', icon = 'check', ms = 2800) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `${ic(icon, 15)}<div>${esc(msg)}${sub ? `<br><small>${esc(sub)}</small>` : ''}</div><i class="bar" style="animation-duration:${ms}ms"></i>`;
  $('#toast-root').appendChild(t);
  setTimeout(() => t.remove(), ms);
}
function modal(html, { dark = false, cls = '', onClose } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${dark ? 'dark' : ''} ${cls}">${html}</div>`;
  const close = () => { if (!bg.isConnected) return; bg.remove(); onClose && onClose(); };
  bg.close = close;
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  $('#modal-root').appendChild(bg);
  return bg;
}
function biometric(title = '验证你的身份', sub = '请使用 Touch ID 或安全密钥') {
  return new Promise((res) => {
    let done = false;
    const m = modal(`<div class="bio"><div class="bio-fp"><div class="scan"></div>${ic('fingerprint', 40, 1.4)}</div><h3>${esc(title)}</h3><p class="sub">${esc(sub)}</p><div class="bio-k">WEBAUTHN · USER VERIFICATION</div><div class="modal-actions" style="justify-content:center"><button class="btn-ghost dark" data-x>取消</button></div></div>`,
      { dark: true, onClose: () => { if (!done) { done = true; clearTimeout(t); res(false); } } });
    const t = setTimeout(() => {
      $('.bio', m).classList.add('ok');
      $('.bio-fp', m).innerHTML = ic('check', 40, 1.8);
      $('h3', m).textContent = '验证成功';
      setTimeout(() => { done = true; m.remove(); res(true); }, 520);
    }, 1250);
    $('[data-x]', m).onclick = () => m.close();
  });
}
function fakeQR(seed, n = 29) {
  const r = prng(seed); let cells = '';
  const finder = (x, y) => `<rect x="${x}" y="${y}" width="7" height="7" fill="#0f0e15"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" fill="#f3ede2"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" fill="#0f0e15"/>`;
  const inF = (x, y) => (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!inF(x, y) && r() > 0.52) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  return `<svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><g fill="#0f0e15">${cells}</g>${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}<rect x="${n / 2 - 3}" y="${n / 2 - 3}" width="6" height="6" fill="#f43d3f"/></svg>`;
}

/* ---------------- router ---------------- */
function go(h) { if (location.hash === h || (h === '#/' && !location.hash)) route(); else location.hash = h; }
function route() {
  const h = location.hash || '#/';
  const parts = h.replace(/^#\/?/, '').split('/');
  const page = parts[0] || 'landing';
  $$('.view').forEach((v) => v.classList.remove('active'));
  closeCmdk();
  if (page === 'app') {
    S.view = 'app'; S.section = parts[1] || 'notes';
    $('#view-app').classList.add('active');
    renderApp();
    if (S.pendingLine != null) { const l = S.pendingLine; S.pendingLine = null; requestAnimationFrame(() => scrollToLine(l)); }
  } else if (page === 'setup') { S.view = 'setup'; $('#view-setup').classList.add('active'); renderSetup(); window.scrollTo(0, 0); }
  else if (page === 'login') { S.view = 'login'; $('#view-login').classList.add('active'); renderLogin(); window.scrollTo(0, 0); }
  else { S.view = 'landing'; $('#view-landing').classList.add('active'); }
  $$('#proto-bar a').forEach((a) => a.classList.toggle('on', a.dataset.to === (h === '#' ? '#/' : h)));
}

/* ---------------- app shell ---------------- */
function renderApp() {
  $('#view-app').classList.toggle('zen', S.zen && S.section === 'notes');
  renderSidebar();
  const m = $('#main');
  if (S.section === 'vault') renderVault();
  else if (S.section === 'settings') renderSettings();
  else {
    m.innerHTML = `<div class="notes-layout${S.zen ? ' zen' : ''}"><div class="notelist" id="notelist"></div><div class="editor" id="editor"></div></div>`;
    renderList(); renderEditor();
  }
}
function rerender() {
  if (S.view !== 'app') return;
  renderSidebar();
  if (S.section === 'vault') renderVault();
  else if (S.section === 'settings') renderSettings();
  else if (S.mode === 'preview') renderEditor(true);
}
function filtered() {
  const f = S.filter;
  return S.notes.filter((n) => f.type === 'all' || (f.type === 'pinned' && n.pinned) || (f.type === 'nb' && n.nb === f.value) || (f.type === 'tag' && tagsOf(n.body).includes(f.value)))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
}
function filterLabel() {
  const f = S.filter;
  return f.type === 'all' ? '全部笔记' : f.type === 'pinned' ? '置顶' : f.type === 'nb' ? nbName(f.value) : '#' + f.value;
}
function renderSidebar() {
  const f = S.filter, sec = S.section;
  const on = (c) => (c ? ' on' : '');
  const tagCount = {};
  S.notes.forEach((n) => tagsOf(n.body).forEach((t) => { tagCount[t] = (tagCount[t] || 0) + 1; }));
  const tags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]);
  $('#sidebar').innerHTML = `
    <a class="sb-brand brand" data-to="#/"><span class="brand-mark">M</span><span class="brand-word">MOTELY</span><span class="brand-cn">私笺</span></a>
    <button class="sb-search" data-act="cmdk">${ic('search', 15)}<span>搜索笔记、命令…</span><span class="kbd">⌘K</span></button>
    <button class="nav-item${on(sec === 'notes' && f.type === 'all')}" data-act="filter" data-type="all">${ic('grid', 15)}全部笔记<span class="count">${S.notes.length}</span></button>
    <button class="nav-item${on(sec === 'notes' && f.type === 'pinned')}" data-act="filter" data-type="pinned">${ic('pin', 15)}置顶<span class="count">${S.notes.filter((n) => n.pinned).length}</span></button>
    <div class="sb-label">// 笔记本</div>
    ${S.notebooks.map((nb) => `<button class="nav-item${on(sec === 'notes' && f.type === 'nb' && f.value === nb.id)}" data-act="filter" data-type="nb" data-value="${nb.id}">${ic(nb.id === 'inbox' ? 'inbox' : 'book', 15)}${esc(nb.name)}<span class="count">${S.notes.filter((n) => n.nb === nb.id).length}</span></button>`).join('')}
    <div class="sb-label">// 标签</div>
    <div class="sb-tags">${tags.map(([t]) => `<span class="sb-tag${on(sec === 'notes' && f.type === 'tag' && f.value === t)}" data-act="filter" data-type="tag" data-value="${esc(t)}">#${esc(t)}</span>`).join('')}</div>
    <div class="sb-bottom">
      <button class="nav-item${on(sec === 'vault')}" data-act="go" data-to="#/app/vault">${ic(S.unlocked ? 'unlock' : 'lock', 15)}保险库<span class="count${S.unlocked ? ' u' : ''}"><i class="lock-dot"></i><span class="js-autolock">${S.unlocked ? fmtLeft() : 'LOCKED'}</span></span></button>
      <button class="nav-item${on(sec === 'settings')}" data-act="go" data-to="#/app/settings">${ic('shield', 15)}设置与安全</button>
      <button class="nav-item" data-act="theme">${ic(S.theme === 'dark' ? 'sun' : 'moon', 15)}${S.theme === 'dark' ? '浅色模式' : '深色模式'}</button>
      <div class="sb-device"><span class="dev-av">${ic('fingerprint', 15)}</span><div><b>MacBook Pro</b><br><span class="mono">PASSKEY · MOTELY.AIEPOCH.SPACE</span></div></div>
    </div>`;
}
function renderList() {
  const el = $('#notelist'); if (!el) return;
  const list = filtered();
  el.innerHTML = `
    <div class="nl-head"><div style="flex:1;min-width:0"><div class="nl-title">${esc(filterLabel())}</div><div class="nl-sub">${list.length} NOTES · 按更新时间</div></div>
      <button class="icon-btn" data-act="cmdk" title="搜索 ⌘K">${ic('search', 16)}</button>
      <button class="icon-btn red" data-act="new-note" title="新建笔记">${ic('plus', 16)}</button></div>
    <div class="nl-items">${list.length ? list.map((n) => {
      const img = firstImage(n); const tags = tagsOf(n.body); const refs = secretRefs(n).length;
      return `<div class="nl-item${n.id === S.activeId ? ' on' : ''}" data-act="open-note" data-id="${n.id}">
        <div class="nl-main"><h4>${n.pinned ? `<span class="pin">${ic('pin', 12)}</span>` : ''}<span class="t">${esc(n.title || '无标题')}</span></h4>
        <p>${esc(plain(n.body).slice(0, 120)) || '<span style="opacity:.6">空白笔记</span>'}</p>
        <div class="nl-meta"><span>${fmtTime(n.updated)}</span><span>${esc(nbName(n.nb))}</span>${tags[0] ? `<span>#${esc(tags[0])}</span>` : ''}${refs ? `<span class="lk">${ic('lock', 10)}</span>` : ''}</div></div>
        ${img ? `<div class="nl-thumb" style="background-image:url('${img.url}')"></div>` : ''}</div>`;
    }).join('') : `<div class="nl-empty">这里还没有笔记<br>⌘N 新建 · ⌘K 搜索</div>`}</div>`;
}
function renderEditor(keepScroll = false) {
  const el = $('#editor'); if (!el) return;
  const n = active();
  const prevTop = keepScroll && $('#ed-scroll') ? $('#ed-scroll').scrollTop : 0;
  if (!n) { el.innerHTML = `<div class="nl-empty" style="margin:auto">选择或新建一篇笔记</div>`; return; }
  const imgs = (n.body.match(/!\[[^\]]*\]\(attachment:/g) || []).length; const refs = secretRefs(n).length;
  el.innerHTML = `
    <div class="ed-bar">
      <button class="icon-btn${S.zen ? ' active' : ''}" data-act="zen" title="专注模式 ⌘\\">${ic('sidebar', 16)}</button>
      <div class="crumb">// ${esc(nbName(n.nb))} / <b id="crumb-title">${esc(n.title || '无标题')}</b></div>
      <div class="ed-tools">
        <div class="seg"><button class="${S.mode === 'preview' ? 'on' : ''}" data-act="mode" data-mode="preview">预览</button><button class="${S.mode === 'edit' ? 'on' : ''}" data-act="mode" data-mode="edit">编辑</button></div>
        <button class="icon-btn" data-act="insert-image" title="插入图片（也可粘贴 / 拖拽）">${ic('image', 16)}</button>
        <button class="icon-btn" data-act="insert-secret" title="插入保险库条目">${ic('key', 16)}</button>
        <button class="icon-btn${n.pinned ? ' active' : ''}" data-act="pin" title="${n.pinned ? '取消置顶' : '置顶'}">${ic('pin', 16)}</button>
        <button class="icon-btn" data-act="history" title="版本历史">${ic('clock', 16)}</button>
      </div>
    </div>
    <div class="ed-scroll" id="ed-scroll"><div class="ed-inner">
      <input class="ed-title" id="ed-title" value="${esc(n.title)}" placeholder="无标题" spellcheck="false">
      <div class="ed-meta"><span>创建 ${fmtDate(n.created)}</span><span>更新 ${fmtTime(n.updated)}</span><span>${wordCount(n).toLocaleString()} 字</span>${imgs ? `<span>${imgs} 张图片</span>` : ''}${refs ? `<span class="lk">${refs} 个加密引用</span>` : ''}</div>
      ${S.mode === 'preview' ? `<div class="md" id="md">${n.body.trim() ? renderMd(n.body) : '<p class="muted-s">空白笔记 —— 双击或按 ⌘/ 开始书写。</p>'}</div>` : `<textarea class="ed-text" id="ed-text" spellcheck="false" placeholder="用 Markdown 写下想法…  粘贴图片即可上传">${esc(n.body)}</textarea>`}
    </div></div>
    <div class="ed-status"><span class="st" id="save-state">SAVED · ${hhmm(n.updated)}</span><span>MARKDOWN</span><span>UTF-8</span><span class="r">${S.mode === 'edit' ? '粘贴或拖入图片即可上传 · ⌘/ 预览' : '双击进入编辑 · ⌘/ 切换'}</span></div>`;
  bindEditor();
  if (prevTop) $('#ed-scroll').scrollTop = prevTop;
}
let saveT;
function markDirty() {
  const n = active(); if (!n) return;
  n.updated = Date.now();
  const st = $('#save-state'); if (st) { st.className = 'st saving'; st.textContent = 'SAVING…'; }
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const st2 = $('#save-state'); if (st2) { st2.className = 'st'; st2.textContent = 'SAVED · ' + hhmm(Date.now()); }
    renderList(); renderSidebar();
  }, 700);
}
function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }
function bindEditor() {
  const n = active();
  const t = $('#ed-title');
  t.addEventListener('input', () => { n.title = t.value; $('#crumb-title').textContent = t.value || '无标题'; markDirty(); });
  t.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); setMode('edit'); } });
  const ta = $('#ed-text');
  if (ta) {
    autoGrow(ta);
    ta.addEventListener('input', () => { n.body = ta.value; autoGrow(ta); markDirty(); });
    ta.addEventListener('paste', async (e) => {
      const files = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile());
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) insertText(await addImage(f));
    });
  }
  const md = $('#md');
  if (md) md.addEventListener('dblclick', (e) => { if (!e.target.closest('.secret, .task, .tag, a')) setMode('edit'); });
  const sc = $('#ed-scroll');
  sc.addEventListener('dragover', (e) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) { e.preventDefault(); sc.classList.add('drag'); } });
  sc.addEventListener('dragleave', (e) => { if (e.target === sc) sc.classList.remove('drag'); });
  sc.addEventListener('drop', async (e) => {
    e.preventDefault(); sc.classList.remove('drag');
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    for (const f of files) insertText(await addImage(f));
  });
}
function setMode(m) {
  S.mode = m; renderEditor();
  if (m === 'edit') { const ta = $('#ed-text'); ta && ta.focus(); }
}
function insertText(text) {
  const n = active(); if (!n) return;
  const ta = $('#ed-text');
  if (S.mode === 'edit' && ta) {
    const s = ta.selectionStart, e = ta.selectionEnd;
    const before = ta.value.slice(0, s), after = ta.value.slice(e);
    const pre = before && !before.endsWith('\n') ? '\n\n' : '';
    ta.value = before + pre + text + '\n' + after;
    ta.selectionStart = ta.selectionEnd = (before + pre + text + '\n').length;
    n.body = ta.value; autoGrow(ta); ta.focus();
  } else {
    n.body = n.body.replace(/\s*$/, '') + '\n\n' + text + '\n';
    renderEditor(true);
    requestAnimationFrame(() => { const sc = $('#ed-scroll'); sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' }); });
  }
  markDirty();
}
function addImage(file) {
  return new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const id = 'img' + Date.now().toString(36) + Math.floor(Math.random() * 1e4);
        const size = file.size > 1048576 ? (file.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(file.size / 1024)) + ' KB';
        S.att[id] = { url: fr.result, name: file.name || 'pasted.png', w: img.naturalWidth, h: img.naturalHeight, size };
        toast('图片已上传', `SHA-256 去重 · 已剥离 EXIF · ${size}`, 'image');
        res(`![${(file.name || '粘贴的图片').replace(/\.\w+$/, '')}](attachment://${id})`);
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
function scrollToLine(line) {
  const sc = $('#ed-scroll'); if (!sc) return;
  if (!line) { sc.scrollTop = 0; return; }
  let target = null;
  for (const b of $$('#md [data-line]')) { if (+b.dataset.line <= line) target = b; else break; }
  if (!target) return;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
}
function openNote(id, line = 0) {
  const n = S.notes.find((x) => x.id === id); if (!n) return;
  if (!filtered().includes(n)) S.filter = { type: 'all' };
  S.activeId = id; S.mode = 'preview';
  if (S.view !== 'app' || S.section !== 'notes') { S.pendingLine = line; go('#/app'); return; }
  renderSidebar(); renderList(); renderEditor();
  requestAnimationFrame(() => scrollToLine(line));
}
function newNote() {
  const now = Date.now();
  const n = { id: 'n' + now.toString(36), nb: S.filter.type === 'nb' ? S.filter.value : 'inbox', pinned: false, title: '', body: '', created: now, updated: now };
  S.notes.unshift(n); S.activeId = n.id; S.mode = 'edit';
  if (S.filter.type !== 'nb') S.filter = { type: 'all' };
  if (S.view !== 'app' || S.section !== 'notes') { go('#/app'); }
  else { renderSidebar(); renderList(); renderEditor(); }
  requestAnimationFrame(() => $('#ed-title')?.focus());
}
function toggleTask(idx) {
  const n = active(); const L = n.body.split('\n');
  L[idx] = /\[[xX]\]/.test(L[idx]) ? L[idx].replace(/\[[xX]\]/, '[ ]') : L[idx].replace('[ ]', '[x]');
  n.body = L.join('\n'); renderEditor(true); markDirty();
}
function toggleZen() {
  if (S.section !== 'notes') return;
  S.zen = !S.zen;
  $('#view-app').classList.toggle('zen', S.zen);
  $('.notes-layout')?.classList.toggle('zen', S.zen);
  $('[data-act="zen"]')?.classList.toggle('active', S.zen);
}
function toggleTheme(to) {
  S.theme = typeof to === 'string' ? to : (S.theme === 'dark' ? 'light' : 'dark');
  document.documentElement.dataset.theme = S.theme;
  localStorage.setItem('motely-theme', S.theme);
  if (S.view === 'app') { renderSidebar(); if (S.section === 'settings') renderSettings(); }
}

/* ---------------- vault ---------------- */
async function unlockVault() {
  if (S.unlocked) return true;
  const ok = await biometric('解锁保险库', '通过 WebAuthn PRF 扩展派生保险库密钥，密钥不会离开本设备。');
  if (ok) doUnlock('通行密钥 PRF');
  return ok;
}
function doUnlock(via) {
  S.unlocked = true; S.lockAt = Date.now() + S.autoLockMin * 60e3;
  S.audit.unshift({ t: nowStr(), ev: `保险库解锁（${via}）`, who: 'MacBook Pro', ip: '192.168.1.12' });
  rerender();
  toast('保险库已解锁', `${S.autoLockMin} 分钟无操作后自动锁定`, 'unlock');
}
function lockVault(reason = '已手动锁定') {
  if (!S.unlocked) return;
  S.unlocked = false; S.revealed.clear();
  rerender();
  toast('保险库已锁定', reason + ' · 内存中的密钥已清除', 'lock');
}
function passModal() {
  const m = modal(`<button class="mini modal-x" data-act="close-modal">${ic('x', 16)}</button><div class="k-label">// FALLBACK</div><h3 style="margin-top:6px">使用备用主密语</h3><p class="sub">用于不支持 PRF 扩展的浏览器。主密语只在本地经 Argon2id 派生密钥，不会发送到服务器。</p><input class="pass-input" type="password" id="pp-in" placeholder="输入主密语" autocomplete="off"><div class="strength-label" id="pp-st" style="min-height:16px"></div><div class="modal-actions"><button class="btn-ghost dark" data-act="close-modal">取消</button><button class="btn btn-red btn-sm" id="pp-go">解锁</button></div>`, { dark: true });
  const inp = $('#pp-in', m); setTimeout(() => inp.focus(), 50);
  const go2 = async () => {
    if (!inp.value) { inp.focus(); return; }
    $('#pp-st', m).textContent = 'ARGON2ID · m=64MB t=3 p=1 · 派生中…';
    await sleep(800); m.close(); doUnlock('主密语');
  };
  $('#pp-go', m).onclick = go2;
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go2(); });
}
const VCATS = [['all', '全部'], ['login', '登录'], ['card', '银行卡'], ['wifi', 'Wi‑Fi'], ['key', '服务器'], ['apikey', 'API Key'], ['note', '安全笔记']];
function renderVault() {
  const m = $('#main');
  if (!S.unlocked) {
    m.innerHTML = `<div class="vault-locked"><div class="grid-bg"></div>
      <div class="vl-frame"><span class="cross tl"></span><span class="cross tr"></span><span class="cross bl"></span><span class="cross br"></span>
        <div class="vl-icon"><div class="scan"></div>${ic('lock', 38, 1.4)}</div>
        <div class="vl-title">VAULT</div>
        <div class="vl-sub">// LOCKED · <b>${S.vault.length} ITEMS</b> · AES-256-GCM</div>
        <button class="btn btn-red fp-btn" data-act="unlock">${ic('fingerprint', 18)}使用本机指纹解锁</button>
        <a class="vl-alt" data-act="unlock-pass">输入保险库主密语</a>
      </div>
      <div class="vl-foot"><span>ZERO-KNOWLEDGE</span><span>PASSPHRASE ROOT + OPTIONAL PRF</span><span>AUTO-LOCK ${S.autoLockMin} MIN</span></div></div>`;
    return;
  }
  if (!$('#main .vault')) {
    m.innerHTML = `<div class="vault"><div class="vault-list">
      <div class="vh"><div class="vh-top"><span class="vh-title">VAULT</span><span class="autolock" title="无操作自动锁定"><i class="lock-dot"></i><span class="js-autolock">${fmtLeft()}</span></span>
        <button class="icon-btn" data-act="gen" title="密码生成器">${ic('refresh', 16)}</button>
        <button class="icon-btn" data-act="lock" title="立即锁定 ⌘⇧L">${ic('lock', 16)}</button>
        <button class="icon-btn red" data-act="toast" data-msg="原型：新建条目" data-sub="条目在本地加密后才会上传" title="新建条目">${ic('plus', 16)}</button></div>
        <div class="vsearch">${ic('search', 14)}<input id="v-q" placeholder="检索条目（仅在本地内存中）" value="${esc(S.vQuery)}"></div>
        <div class="cats" id="v-cats"></div></div>
      <div class="v-items" id="v-items"></div></div><div class="v-detail" id="v-detail"></div></div>`;
    $('#v-q').addEventListener('input', (e) => { S.vQuery = e.target.value; renderVaultItems(); });
  }
  renderVaultItems(); renderVaultDetail();
}
function renderVaultItems() {
  $('#v-cats').innerHTML = VCATS.map(([k, l]) => `<button class="cat${S.vCat === k ? ' on' : ''}" data-act="v-cat" data-cat="${k}">${l}</button>`).join('');
  const q = S.vQuery.trim().toLowerCase();
  const items = S.vault.filter((v) => (S.vCat === 'all' || v.type === S.vCat) && (!q || (v.title + v.sub).toLowerCase().includes(q)));
  $('#v-items').innerHTML = items.map((v) => `<div class="v-item${v.id === S.vSel ? ' on' : ''}" data-act="v-sel" data-id="${v.id}"><span class="avatar" style="background:${v.color}">${esc(v.title[0])}</span><div class="m"><h4>${esc(v.title)}</h4><p>${esc(v.sub)}</p></div><span class="tp">${ic(TYPE_ICON[v.type], 14)}</span></div>`).join('') || `<div class="nl-empty">没有匹配的条目</div>`;
}
function renderVaultDetail() {
  const it = S.vault.find((v) => v.id === S.vSel) || S.vault[0];
  const pw = it.fields.find((f) => f.secret && /密码|Key/.test(f.k));
  const sc = pw ? strength(pw.v) : 0;
  const refs = vaultRefs(it.id);
  $('#v-detail').innerHTML = `<div class="vd-inner">
    <div class="vd-head"><span class="avatar" style="background:${it.color}">${esc(it.title[0])}</span><div><div class="vd-type">${TYPE_LABEL[it.type]} · ${TYPE_EN[it.type]}</div><h2>${esc(it.title)}</h2>${it.url ? `<a class="vd-url" href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.url)}</a>` : ''}</div>
      <div class="vd-actions"><button class="btn-ghost" data-act="toast" data-msg="原型：编辑条目" data-sub="保存时在本地重新加密">${ic('settings', 13)}编辑</button></div></div>
    <div class="vd-fields">${it.fields.map((f) => fieldRow(it, f, 'vd-field')).join('')}${it.totp ? totpRow(it, 'vd-field') : ''}</div>
    ${pw ? `<div class="vd-sec"><h5>// 密码健康</h5><div class="str-row"><div class="sbar">${[0, 1, 2, 3].map((i) => `<i class="${i < sc ? 'on' : ''}"></i>`).join('')}</div><span>${STR_LABEL[sc]} · ${pw.v.length} 位</span><span class="ok">${ic('check', 12, 2.4)}未在其他条目重复使用</span></div></div>` : ''}
    <div class="vd-sec"><h5>// 被以下笔记引用 · ${refs.length}</h5>${refs.length ? refs.map(({ n, line }) => `<div class="ref" data-act="open-note" data-id="${n.id}" data-line="${line}">${ic('file', 14)}${esc(n.title)}<span class="mono" style="color:var(--faint);font-size:11px">${esc(nbName(n.nb))}</span><span class="l">L${line} →</span></div>`).join('') : `<p class="muted-s">暂无笔记引用。在笔记工具栏点击 ${ic('key', 12)} 即可插入此条目的加密引用。</p>`}</div>
    <div class="vd-foot"><span>更新于 ${it.updated}</span><span>版本 ${it.ver}</span><span>密文 ${it.size}</span><span>本地解密 · AES-256-GCM</span></div>
  </div>`;
}
function findField(key) {
  const [id, k] = key.split('|'); const it = S.vault.find((v) => v.id === id);
  return { it, f: it && it.fields.find((x) => x.k === k) };
}
async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); } catch (e) { /* prototype: clipboard may be blocked on file:// */ }
  toast(`已复制「${label}」`, `${S.clipSec} 秒后自动清空剪贴板`, 'copy');
}
function genPassword(len, digits, symbols, words) {
  const rnd = (n) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  if (words) {
    const W = ['otter', 'maple', 'sunny', 'river', 'cedar', 'lunar', 'amber', 'quiet', 'ember', 'harbor', 'kyoto', 'pixel', 'falcon', 'meadow', 'tiger', 'glass', 'noble', 'crisp', 'velvet', 'orbit'];
    const n = Math.max(3, Math.round(len / 6));
    return Array.from({ length: n }, () => W[rnd(W.length)]).join('-') + (digits ? '-' + rnd(100) : '');
  }
  let cs = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  if (digits) cs += '23456789'; if (symbols) cs += '!@#$%^&*-_=+?';
  return Array.from({ length: len }, () => cs[rnd(cs.length)]).join('');
}
function genModal() {
  const st = { len: 20, digits: true, symbols: true, words: false, pw: '' };
  const m = modal(`<button class="mini modal-x" data-act="close-modal">${ic('x', 16)}</button><div class="k-label">// GENERATOR</div><h3 style="margin-top:6px">生成强密码</h3><p class="sub">使用 crypto.getRandomValues 在本地生成。</p>
    <div class="gen-out" id="g-out"></div>
    <div class="gen-row"><label>长度 <b id="g-len">20</b></label><input type="range" min="8" max="48" value="20" id="g-range"></div>
    <div class="gen-row"><label>包含数字</label><button class="switch on" id="g-d"></button></div>
    <div class="gen-row"><label>包含符号</label><button class="switch on" id="g-s"></button></div>
    <div class="gen-row"><label>易记单词模式</label><button class="switch" id="g-w"></button></div>
    <div class="modal-actions"><button class="btn-ghost" id="g-re">${ic('refresh', 13)}重新生成</button><button class="btn btn-red btn-sm" id="g-copy">${ic('copy', 14)}复制</button></div>`, { cls: 'wide' });
  const draw = () => {
    st.pw = genPassword(st.len, st.digits, st.symbols, st.words);
    $('#g-out', m).innerHTML = [...st.pw].map((c) => /\d/.test(c) ? `<span class="d">${c}</span>` : /[^\w]/.test(c) && c !== '-' ? `<span class="y">${esc(c)}</span>` : esc(c)).join('');
    $('#g-len', m).textContent = st.len;
  };
  $('#g-range', m).oninput = (e) => { st.len = +e.target.value; draw(); };
  [['#g-d', 'digits'], ['#g-s', 'symbols'], ['#g-w', 'words']].forEach(([sel, k]) => { $(sel, m).onclick = (e) => { st[k] = !st[k]; e.currentTarget.classList.toggle('on', st[k]); draw(); }; });
  $('#g-re', m).onclick = draw;
  $('#g-copy', m).onclick = () => copyText(st.pw, '生成的密码');
  draw();
}
async function insertSecret() {
  if (!(await unlockVault())) return;
  const m = modal(`<button class="mini modal-x" data-act="close-modal">${ic('x', 16)}</button><h3>插入保险库条目</h3><p class="sub">笔记中只保存条目 ID，正文永远不含明文。</p><div style="margin-top:14px">${S.vault.map((v) => `<div class="pick" data-pick="${v.id}"><span class="avatar" style="background:${v.color}">${esc(v.title[0])}</span><div><b>${esc(v.title)}</b><small>${esc(v.sub)}</small></div><span class="mono" style="margin-left:auto;font-size:10px;color:var(--faint);letter-spacing:.1em">${TYPE_EN[v.type]}</span></div>`).join('')}</div>`, { cls: 'wide' });
  $$('[data-pick]', m).forEach((p) => p.onclick = () => {
    m.close(); insertText('```secret:' + p.dataset.pick + '\n```');
    toast('已插入加密引用', '正文只保存条目 ID：' + p.dataset.pick, 'key');
  });
}
function historyModal() {
  const n = active();
  const revs = [['刚刚', '当前版本', '+0 −0'], [fmtTime(n.updated - 12 * 60e3), '自动保存', '+12 −3'], [fmtTime(n.updated - 2 * 3600e3), '自动保存', '+48 −0'], ['昨天 22:14', '自动保存', '+5 −17'], [fmtDate(n.created), '创建', '+' + n.body.length + ' −0']];
  modal(`<button class="mini modal-x" data-act="close-modal">${ic('x', 16)}</button><div class="k-label">// HISTORY</div><h3 style="margin-top:6px">版本历史</h3><p class="sub">每次保存生成快照，相同内容去重，保留 30 天。</p><div style="margin-top:14px">${revs.map(([t, k, d], i) => { const [a, dd] = d.split(' '); return `<div class="rev"><time>${t}</time><span style="width:70px">${k}</span><span class="diff"><span class="a">${a}</span> <span class="d">${dd}</span></span>${i ? `<button class="btn-ghost" data-act="toast" data-msg="已恢复到 ${t} 的版本" data-sub="当前内容已另存为新版本">恢复</button>` : '<span class="badge green">CURRENT</span>'}</div>`; }).join('')}</div>`, { cls: 'wide' });
}

/* ---------------- settings ---------------- */
function renderSettings() {
  const sw = (on, k) => `<button class="switch${on ? ' on' : ''}" data-act="sw" data-k="${k}"></button>`;
  $('#main').innerHTML = `<div class="settings"><div class="st-inner">
    <div class="st-title">SETTINGS</div>
    <p class="st-lead">Motely 没有账号，也无需额外硬件。通用访问口令保证任何设备都能打开；配好 HTTPS 后可按需开启本机指纹/面容/PIN 快捷登录；服务器 CLI 是最终信任根。</p>

    <div class="st-sec"><div class="sec-head"><span class="sec-index">// 01</span><span class="sec-name">登录与身份 · Auth</span><button class="btn-ghost act" data-act="add-passkey">${ic('plus', 13)}添加本机快捷登录</button></div>
      <div class="st-card">
        <div class="st-row"><span class="ico-box">${ic('key', 17)}</span><div class="main"><h4>实例访问口令<span class="badge green">通用基线</span></h4><p>所有设备（含内网 <code>http://192.168.x.x</code>、国产安卓、Linux）都可直接登录。Argon2id 存储 + 指数退避防爆破限速。</p></div><div class="r"><button class="btn-ghost" data-act="toast" data-msg="原型：修改访问口令" data-sub="支持一键生成高熵随机短语">修改</button></div></div>
        <div class="st-row"><span class="ico-box">${ic('shield', 17)}</span><div class="main"><h4>TOTP 两步验证<span class="badge${S.totpEnabled ? ' green' : ''}">${S.totpEnabled ? '已启用' : '可选'}</span></h4><p>使用访问口令登录时叠加手机验证器 6 位动态码（本机 Passkey 已含用户验证，无需重复输入）。</p></div><div class="r">${sw(S.totpEnabled, 'totpEnabled')}</div></div>
        ${S.passkeys.map((p) => `<div class="st-row"><span class="ico-box">${ic(p.icon, 17)}</span><div class="main"><h4>${esc(p.name)}<span class="badge">Passkey</span>${p.prf ? '<span class="badge green">PRF</span>' : ''}</h4><p>${esc(p.sync)} · 创建于 ${p.created} · 最近使用 ${esc(p.last)}</p></div><div class="r"><button class="btn-ghost danger" data-act="rm-passkey" data-id="${p.id}">移除</button></div></div>`).join('')}
      </div>
      <div class="st-note">${ic('shield', 15)}<span>无需购买专用硬件密钥：在 HTTPS 或 Tailscale 下直接复用设备自带的 Touch ID、Face ID 或 Windows PIN 码；不支持的设备随时退回访问口令登录。</span></div>
    </div>

    <div class="st-sec"><div class="sec-head"><span class="sec-index">// 02</span><span class="sec-name">已信任设备 · Sessions</span><button class="btn-ghost act" data-act="pair">${ic('qr', 13)}配对新设备</button></div>
      <div class="st-card">${S.devices.map((d) => `<div class="st-row"><span class="ico-box">${ic(d.icon, 17)}</span><div class="main"><h4>${esc(d.name)}${d.current ? '<span class="badge green">当前</span>' : ''}</h4><p>${esc(d.meta)} · ${esc(d.ip)} · ${esc(d.last)}</p></div><div class="r">${d.current ? `<button class="btn-ghost" data-act="toast" data-msg="已退出当前设备" data-sub="原型：不会真的退出">${ic('logout', 13)}退出</button>` : `<button class="btn-ghost danger" data-act="revoke" data-id="${d.id}">吊销</button>`}</div></div>`).join('')}</div>
    </div>

    <div class="st-sec"><div class="sec-head"><span class="sec-index">// 03</span><span class="sec-name">恢复 · Recovery</span></div>
      <div class="st-card">
        <div class="st-row"><span class="ico-box">${ic('key', 17)}</span><div class="main"><h4>恢复码<span class="badge${S.recoveryLeft <= 3 ? ' red' : ''}">剩余 ${S.recoveryLeft} / 10</span></h4><p>每个只能使用一次，只能恢复登录，<b>无法解开保险库</b>。服务端仅保存 Argon2id 哈希。</p></div><div class="r"><button class="btn-ghost" data-act="regen-codes">${ic('refresh', 13)}重新生成</button></div></div>
        <div class="st-row"><span class="ico-box">${ic('terminal', 17)}</span><div class="main"><h4>服务器重置与离线导出</h4><p>所有设备丢失时执行 <code>motely auth reset</code> 重置登录凭证；<code>motely export --offline</code> 可直接从数据库导出全部笔记。</p></div></div>
        <div class="st-row"><span class="ico-box">${ic('archive', 17)}</span><div class="main"><h4>保险库恢复密钥</h4><p>打印在初始化恢复包中的 256 位密钥，可在遗忘主密语时解开保险库。</p></div><div class="r"><span class="badge green">已保存</span></div></div>
      </div>
    </div>

    <div class="st-sec"><div class="sec-head"><span class="sec-index">// 04</span><span class="sec-name">保险库 · Vault</span></div>
      <div class="st-card">
        <div class="st-row"><span class="ico-box">${ic('lock', 17)}</span><div class="main"><h4>保险库主密语<span class="badge green">根密钥 · 已设置</span></h4><p>与域名和设备解耦，任意浏览器输入即可解锁。Argon2id（m=64MB, t=3）本地派生，AES-256-GCM + AAD 加密。</p></div><div class="r"><button class="btn-ghost" data-act="toast" data-msg="原型：修改主密语" data-sub="只需重新包裹 Vault Key，无需重加密条目">修改</button></div></div>
        <div class="st-row"><span class="ico-box">${ic('fingerprint', 17)}</span><div class="main"><h4>本机指纹 / 钥匙串快捷解锁<span class="badge green">可选层 · 已开启</span></h4><p>支持 WebAuthn PRF 或 Tauri 系统钥匙串的设备，在验证过一次主密语后可直接刷指纹解锁。</p></div></div>
        <div class="st-row"><span class="ico-box">${ic('clock', 17)}</span><div class="main"><h4>自动锁定</h4><p>无操作超过设定时间后，丢弃内存中的密钥。</p></div><div class="r"><select class="select" data-setting="autoLockMin">${[1, 5, 15, 30].map((v) => `<option value="${v}"${S.autoLockMin === v ? ' selected' : ''}>${v} 分钟</option>`).join('')}</select></div></div>
        <div class="st-row"><span class="ico-box">${ic('copy', 17)}</span><div class="main"><h4>清空剪贴板</h4><p>复制密码后自动清空剪贴板。</p></div><div class="r"><select class="select" data-setting="clipSec">${[15, 30, 60, 90].map((v) => `<option value="${v}"${S.clipSec === v ? ' selected' : ''}>${v} 秒</option>`).join('')}</select></div></div>
      </div>
    </div>

    <div class="st-sec"><div class="sec-head"><span class="sec-index">// 05</span><span class="sec-name">数据 · Data</span></div>
      <div class="st-card">
        <div class="st-row"><span class="ico-box">${ic('download', 17)}</span><div class="main"><h4>导出全部笔记</h4><p>Markdown 文件夹 + attachments/，兼容 Obsidian。保险库条目以引用形式保留，不含明文。</p></div><div class="r"><button class="btn-ghost" data-act="export">${ic('download', 13)}导出 .zip</button></div></div>
        <div class="st-row"><span class="ico-box">${ic('archive', 17)}</span><div class="main"><h4>加密备份</h4><p>每天 03:00 生成 SQLite 快照 + 附件增量，使用 age 公钥加密，保留 14 份。私钥请离线保存。</p></div><div class="r">${sw(S.backup, 'backup')}</div></div>
        <div class="st-row" style="display:block"><h4 style="font-size:14px;font-weight:650">存储用量 <span class="mono" style="font-size:11px;color:var(--faint);font-weight:400;margin-left:8px">189.7 MB / 磁盘剩余 1.2 TB</span></h4>
          <div class="usage"><i style="width:2%;background:var(--text)"></i><i style="width:88%;background:var(--red)"></i><i style="width:4%;background:var(--blue)"></i><i style="width:1%;background:var(--green)"></i><i style="flex:1;background:var(--line)"></i></div>
          <div class="usage-legend"><span style="--c:var(--text)">笔记 2.1 MB</span><span style="--c:var(--red)">附件 176 MB</span><span style="--c:var(--blue)">索引 8.4 MB</span><span style="--c:var(--green)">保险库 0.2 MB</span></div></div>
      </div>
    </div>

    <div class="st-sec"><div class="sec-head"><span class="sec-index">// 06</span><span class="sec-name">外观 · Appearance</span></div>
      <div class="theme-opts">
        <button class="theme-opt${S.theme === 'light' ? ' on' : ''}" data-act="theme-set" data-v="light"><div class="sw" style="background:#faf6ee"><span style="background:#ebe4d6"></span><span></span></div>Paper 浅色</button>
        <button class="theme-opt${S.theme === 'dark' ? ' on' : ''}" data-act="theme-set" data-v="dark"><div class="sw" style="background:#16151e"><span style="background:#121119"></span><span></span></div>Ink 深色</button>
      </div>
    </div>

    <div class="st-sec audit"><div class="sec-head"><span class="sec-index">// 07</span><span class="sec-name">审计日志 · Audit</span></div>
      <div class="st-card">${S.audit.slice(0, 8).map((a) => `<div class="st-row${a.bad ? ' bad' : ''}"><time>${a.t}</time><span class="ev">${a.bad ? ic('alert', 13) + ' ' : ''}${esc(a.ev)}</span><span class="who">${esc(a.who)}</span><span class="ip">${esc(a.ip)}</span></div>`).join('')}</div>
    </div>
  </div></div>`;
}
const stepUp = () => biometric('需要再次验证', '敏感操作需要在 5 分钟内重新验证通行密钥。');
function addAudit(ev) { S.audit.unshift({ t: nowStr(), ev, who: 'MacBook Pro', ip: '192.168.1.12' }); }
function pairModal() {
  const m = modal(`<button class="mini modal-x" data-act="close-modal" style="color:#918f9e">${ic('x', 16)}</button>
    <div class="k-label">// PAIR A NEW DEVICE</div><h3 style="margin-top:6px">配对新设备</h3>
    <p class="sub">在新设备上打开 <b>https://motely.aiepoch.space/login</b> → “用另一台设备配对”，输入它显示的 6 位配对码（或用相机扫码）。</p>
    <div class="code-in" id="pc">${[0, 1, 2, 3, 4, 5].map(() => '<input maxlength="1" inputmode="numeric">').join('')}</div>
    <div class="waiting" style="margin-top:18px">配对码 5 分钟内有效 · 一次性</div>
    <div class="modal-actions" style="justify-content:space-between"><button class="btn-ghost dark" id="pc-demo">原型：自动填入</button><button class="btn btn-red btn-sm" id="pc-go">下一步</button></div>`, { dark: true, cls: 'wide' });
  const ins = $$('#pc input', m);
  ins.forEach((inp, i) => inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, ''); if (inp.value && ins[i + 1]) ins[i + 1].focus(); }));
  setTimeout(() => ins[0].focus(), 50);
  $('#pc-demo', m).onclick = () => { '482913'.split('').forEach((c, i) => { ins[i].value = c; }); };
  $('#pc-go', m).onclick = () => {
    if (ins.some((x) => !x.value)) { toast('请输入完整的 6 位配对码', '', 'alert'); return; }
    $('.modal', m).innerHTML = `<button class="mini modal-x" data-act="close-modal" style="color:#918f9e">${ic('x', 16)}</button>
      <div class="k-label">// CONFIRM</div><h3 style="margin-top:6px">核对新设备</h3>
      <p class="sub">请确认新设备屏幕上显示的是<b>相同的 4 个图案</b>。不一致请拒绝：可能有人在尝试冒充。</p>
      <div class="req"><span class="ico-box" style="background:none;border-color:#f3ede233;color:#f3ede2">${ic('laptop', 17)}</span><div style="flex:1"><b>iPad Air</b><small>Safari · iPadOS 20 · 192.168.1.41 · 刚刚</small></div></div>
      <div class="emoji-row"><span>🦊</span><span>🌲</span><span>🚲</span><span>⚓</span></div>
      <div class="modal-actions"><button class="btn-ghost dark" data-act="close-modal">拒绝</button><button class="btn btn-red btn-sm" id="pc-ok">${ic('fingerprint', 15)}批准</button></div>`;
    $('#pc-ok', m).onclick = async () => {
      m.close();
      if (!(await stepUp())) return;
      S.devices.push({ id: 'd' + Date.now(), name: 'iPad Air', meta: 'Safari · iPadOS 20 · 通行密钥', icon: 'laptop', ip: '192.168.1.41', last: '刚刚' });
      addAudit('批准新设备配对：iPad Air');
      if (S.section === 'settings') renderSettings();
      toast('iPad Air 已加入', '新设备将为自己创建通行密钥', 'check');
    };
  };
}

/* ---------------- setup & login ---------------- */
const RECOVERY = (() => { const r = prng('motely-recovery'); const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from({ length: 10 }, () => { let s = ''; for (let i = 0; i < 8; i++) s += A[Math.floor(r() * A.length)] + (i === 3 ? '-' : ''); return s; }); })();
const authTop = () => `<div class="auth-top"><a class="brand" data-to="#/" style="color:#f3ede2"><span class="brand-mark">M</span><span class="brand-word">MOTELY</span><span class="brand-cn">私笺</span></a><span class="server-pill"><i class="d"></i>motely.aiepoch.space · TLS 1.3</span></div>`;
function renderSetup() {
  const st = S.setupStep; const steps = ['令牌', '访问方式', '恢复码', '保险库'];
  const head = `<div class="stepper">${steps.map((s, i) => `<div class="step ${i + 1 < st ? 'done' : i + 1 === st ? 'on' : ''}">0${i + 1} · ${s}</div>`).join('')}</div>`;
  let body = '';
  if (st === 1) body = `<div class="k-label">// PRIVATE BESPOKE EDITION · FIRST RUN</div><h1>启封你的专属私笺</h1>
    <p class="sub">Motely 首次启动时，会在服务器终端打印一次性<b>初始化令牌</b>（15 分钟有效）。只有能访问服务器的人，才能完成初始化。</p>
<pre class="term term-mini"><span class="p">$</span> motely serve
<span class="c">[motely] listening on http://192.168.1.20:8080</span>
[motely] <span class="hl">SETUP TOKEN  MTLY-7F3K-92QD-X8VA</span></pre>
    <label class="field"><span class="field-label"><span>初始化令牌</span><span>15:00</span></span><input class="input" id="setup-token" value="MTLY-7F3K-92QD-X8VA" spellcheck="false"></label>
    <button class="btn btn-red fp-btn" data-act="setup-next">验证令牌 ${ic('arrowRight', 16)}</button>`;
  if (st === 2) body = `<div class="k-label">// ACCESS</div><h1>设置访问口令</h1>
    <p class="sub">Motely 是单用户系统，不需要用户名。系统已为你生成高熵<b>访问口令</b>，内网 IP 与任意手机电脑都可直接登录（Argon2id 存储）。</p>
    <label class="field"><span class="field-label"><span>实例访问口令</span><a data-act="setup-regen-access" style="color:var(--red)">换一个</a></span><input class="input" id="setup-access" value="${esc(S.setupAuthPass)}" spellcheck="false" autocomplete="off"></label>
    <div class="strength" id="ap-bar"><i></i><i></i><i></i><i></i></div><div class="strength-label" id="ap-lbl"></div>
    <div class="auth-opt">
      <div class="auth-opt-head"><span><b>本机快捷登录（可选 · 无需外接硬件）</b></span>${S.setupPk ? `<span class="badge green">已绑定</span>` : `<button class="btn-ghost dark" data-act="setup-passkey">${ic('fingerprint', 14)}启用</button>`}</div>
      <p>${S.setupPk ? '已绑定 MacBook Pro · Touch ID，之后在 HTTPS 下可点一下直接登录。' : '当前处于 HTTPS / localhost 环境，可顺便绑定本机指纹、面容或 PIN 码；不绑定也可直接继续。'}</p>
    </div>
    <button class="btn btn-red fp-btn" data-act="setup-next">继续 ${ic('arrowRight', 16)}</button>`;
  if (st === 3) body = `<div class="k-label">// RECOVERY</div><h1>保存恢复码</h1>
    <p class="sub">当你忘记口令且丢失设备时，恢复码是除服务器 CLI 外唯一的登录方式。每个只能使用一次，<b>只会显示这一次</b>。</p>
    <div class="codes">${RECOVERY.map((c, i) => `<span><i>${pad(i + 1)}</i>${c}</span>`).join('')}</div>
    <div class="code-actions"><button class="btn-ghost dark" data-act="setup-copy">${ic('copy', 13)}复制</button><button class="btn-ghost dark" data-act="setup-dl">${ic('download', 13)}下载恢复包 .pdf</button></div>
    <label class="check"><input type="checkbox" id="saved-chk" ${S.setupSaved ? 'checked' : ''}>我已将恢复码保存在安全的地方（例如打印后放进抽屉）</label>
    <button class="btn btn-red fp-btn" data-act="setup-next" id="codes-next" ${S.setupSaved ? '' : 'disabled'}>继续 ${ic('arrowRight', 16)}</button>`;
  if (st === 4) body = `<div class="k-label">// VAULT</div><h1>设置保险库主密语</h1>
    <p class="sub">主密语是保险库的<b>根密钥</b>，不依赖域名或特定设备，只在本机经过 Argon2id 派生加密密码条目，<b>不会上传到服务器</b>。</p>
    <label class="field"><span class="field-label"><span>保险库主密语（必填）</span><a data-act="setup-genpass" style="color:var(--red)">生成易记密语</a></span><input class="input" id="pp" placeholder="例如：sunny-otter-maple-42" spellcheck="false" autocomplete="off"></label>
    <div class="strength" id="pp-bar"><i></i><i></i><i></i><i></i></div><div class="strength-label" id="pp-lbl">ARGON2ID · m=64MB · t=3 · 可在进应用后叠加指纹解锁</div>
    <button class="btn btn-red fp-btn" data-act="setup-finish">${ic('lock', 17)}启用保险库并进入私笺</button>`;
  $('#view-setup').innerHTML = `<div class="auth"><div class="grid-bg"></div>${authTop()}<div class="auth-card wide"><span class="cross tl"></span><span class="cross br"></span>${head}${body}</div><div class="auth-foot">STEP 0${st} / 04 · ZERO-HARDWARE AUTH · ARGON2ID</div></div>`;
  const ap = $('#setup-access'); if (ap) { updateStrength(ap.value, '#ap-bar', '#ap-lbl'); ap.oninput = () => { S.setupAuthPass = ap.value; updateStrength(ap.value, '#ap-bar', '#ap-lbl'); }; }
  const chk = $('#saved-chk'); if (chk) chk.onchange = () => { S.setupSaved = chk.checked; $('#codes-next').disabled = !chk.checked; };
  const pp = $('#pp'); if (pp) pp.oninput = () => updatePP(pp.value);
}
function updateStrength(v, barSel, lblSel, hint = '') {
  const s = v ? Math.max(1, strength(v)) : 0;
  $$(barSel + ' i').forEach((el, i) => el.classList.toggle('on', i < s));
  $(lblSel).textContent = v ? `${STR_LABEL[s]} · ${v.length} 位 · ARGON2ID m=64MB t=3` : (hint || 'ARGON2ID · m=64MB · t=3');
}
function updatePP(v) { updateStrength(v, '#pp-bar', '#pp-lbl', 'ARGON2ID · m=64MB · t=3 · 可在进应用后叠加指纹解锁'); }
function renderLogin() {
  const mode = S.loginMode; let body = '';
  if (mode === 'passkey') body = `<div class="fp-hero"><div class="scan"></div>${ic('fingerprint', 42, 1.3)}</div>
    <div class="center"><div class="k-label">// WELCOME BACK</div><h1>欢迎回来</h1><p class="sub">使用本机指纹、面容或 PIN 码登录（无需外接硬件）。</p><span class="server-pill" style="margin-top:16px"><i class="d"></i>motely.aiepoch.space</span></div>
    <button class="btn btn-red fp-btn" data-act="login-passkey">${ic('fingerprint', 18)}使用本机快捷登录</button>
    <div class="auth-links"><a data-act="login-mode" data-mode="passphrase">${ic('key', 13)} 用访问口令登录</a><a data-act="login-mode" data-mode="pair">${ic('qr', 13)} 设备配对</a><a data-act="login-mode" data-mode="recovery">恢复码</a></div>`;
  if (mode === 'passphrase') body = `<div class="k-label">// ACCESS PASSPHRASE</div><h1>输入访问口令</h1>
    <p class="sub">任何内网 IP、浏览器或新手机都可直接使用实例访问口令登录。</p>
    <label class="field"><span class="field-label"><span>访问口令</span><a data-act="login-fill-demo" style="color:var(--red)">原型：填入演示口令</a></span><input class="input" type="password" id="lp-pass" placeholder="sunny-otter-42-maple" spellcheck="false" autocomplete="off"></label>
    ${S.totpEnabled ? `<label class="field"><span class="field-label"><span>动态验证码（可选 TOTP）</span><span>6 DIGITS</span></span><input class="input" id="lp-totp" placeholder="482 913（可留空演示）" maxlength="7" inputmode="numeric"></label>` : ''}
    <button class="btn btn-red fp-btn" data-act="login-passphrase">验证并进入 ${ic('arrowRight', 16)}</button>
    <div class="auth-links"><a data-act="login-mode" data-mode="passkey">← 本机快捷登录</a><a data-act="login-mode" data-mode="pair">设备配对</a><a data-act="login-mode" data-mode="recovery">恢复码</a></div>`;
  if (mode === 'pair') body = `<div class="k-label">// PAIR THIS DEVICE</div><h1>配对此设备</h1>
    <p class="sub">在已登录的设备上打开 <b>设置 → 配对新设备</b>，输入下方配对码或扫描二维码，并核对校验图案。</p>
    <div class="qr-box">${fakeQR('pair-482913')}<span class="cross tl"></span><span class="cross br"></span></div>
    <div class="pair-code">482 913</div>
    <div class="emoji-row"><span>🦊</span><span>🌲</span><span>🚲</span><span>⚓</span></div>
    <div class="waiting"><span class="spin"></span>等待已信任设备批准… <span class="js-pair-left">04:59</span></div>
    <button class="btn btn-line fp-btn" data-act="login-approve" style="height:44px;margin-top:20px">原型：模拟对方已批准</button>
    <div class="auth-links"><a data-act="login-mode" data-mode="passkey">← 返回</a><a data-act="login-mode" data-mode="passphrase">访问口令</a><a data-act="login-mode" data-mode="recovery">恢复码</a></div>`;
  if (mode === 'recovery') body = `<div class="k-label">// RECOVERY</div><h1>使用恢复码</h1>
    <p class="sub">恢复码只能使用一次。登录后请重设访问口令，并检查设备列表。</p>
    <label class="field"><span class="field-label"><span>恢复码</span><span>XXXX-XXXX</span></span><input class="input" id="rc-in" placeholder="K7QM-3XP9" spellcheck="false" autocomplete="off"></label>
    <button class="btn btn-red fp-btn" data-act="login-recovery">验证恢复码 ${ic('arrowRight', 16)}</button>
    <div class="auth-links"><a data-act="login-mode" data-mode="passkey">← 返回</a><a data-to="#/setup">首次部署？初始化 →</a></div>`;
  $('#view-login').innerHTML = `<div class="auth"><div class="grid-bg"></div>${authTop()}<div class="auth-card"><span class="cross tl"></span><span class="cross br"></span>${body}</div><div class="auth-foot">ZERO-HARDWARE AUTH · PASSPHRASE + OPTIONAL PASSKEY</div></div>`;
  const lp = $('#lp-pass'); if (lp) { setTimeout(() => lp.focus(), 30); lp.onkeydown = (e) => { if (e.key === 'Enter') ACTIONS['login-passphrase'](); }; }
}

/* ---------------- ⌘K ---------------- */
const CK = { open: false, q: '', sel: 0, items: [] };
const COMMANDS = [
  { label: '新建笔记', icon: 'plus', kbd: '⌘N', run: () => newNote() },
  { label: '打开保险库', icon: 'lock', run: () => go('#/app/vault') },
  { label: () => (S.unlocked ? '锁定保险库' : '解锁保险库'), icon: 'fingerprint', kbd: '⌘⇧L', run: () => (S.unlocked ? lockVault() : unlockVault()) },
  { label: '生成强密码', icon: 'refresh', run: () => genModal() },
  { label: '切换深色 / 浅色模式', icon: 'moon', run: () => toggleTheme() },
  { label: '专注模式', icon: 'sidebar', kbd: '⌘\\', run: () => { if (S.section !== 'notes') go('#/app'); setTimeout(toggleZen, 30); } },
  { label: '配对新设备', icon: 'qr', run: () => pairModal() },
  { label: '设置与安全', icon: 'shield', run: () => go('#/app/settings') },
  { label: '返回官网', icon: 'arrowUpRight', run: () => go('#/') },
];
const cmdLabel = (c) => (typeof c.label === 'function' ? c.label() : c.label);
function parseQuery(q) {
  const f = { tags: [], nb: null, hasImage: false, pinned: false };
  let text = q
    .replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (m, a, t) => { f.tags.push(t); return ' '; })
    .replace(/(^|\s)in:(\S+)/g, (m, a, v) => { f.nb = v; return ' '; })
    .replace(/(^|\s)has:image/g, () => { f.hasImage = true; return ' '; })
    .replace(/(^|\s)is:pinned/g, () => { f.pinned = true; return ' '; });
  text = text.replace(/"/g, '').trim().toLowerCase();
  return { f, text };
}
function hl(str, text) {
  if (!text) return esc(str);
  const i = str.toLowerCase().indexOf(text);
  if (i < 0) return esc(str);
  return esc(str.slice(0, i)) + '<mark>' + esc(str.slice(i, i + text.length)) + '</mark>' + esc(str.slice(i + text.length));
}
function snippet(line, text) {
  const clean = line.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '').replace(/^\s*[-*]\s(\[[ xX]\]\s)?/, '').replace(/^\d+\.\s/, '').replace(/[`*]/g, '');
  const i = clean.toLowerCase().indexOf(text);
  if (i < 0) return esc(clean.slice(0, 90));
  const s = Math.max(0, i - 22);
  return (s > 0 ? '…' : '') + esc(clean.slice(s, i)) + '<mark>' + esc(clean.slice(i, i + text.length)) + '</mark>' + esc(clean.slice(i + text.length, i + text.length + 80));
}
function searchNotes(q) {
  const { f, text } = parseQuery(q); const res = [];
  for (const n of S.notes) {
    if (f.tags.length && !f.tags.every((t) => tagsOf(n.body).some((x) => x.toLowerCase() === t.toLowerCase()))) continue;
    if (f.nb) { const nb = S.notebooks.find((b) => b.name === f.nb || b.id === f.nb); if (!nb || n.nb !== nb.id) continue; }
    if (f.hasImage && !hasImage(n)) continue;
    if (f.pinned && !n.pinned) continue;
    if (!text) { res.push({ n, line: 0, snip: esc(plain(n.body).slice(0, 90)), hits: 0, score: 0 }); continue; }
    const lines = n.body.split('\n'); const hits = [];
    lines.forEach((l, i) => { if (!l.startsWith('```secret:') && l.toLowerCase().includes(text)) hits.push(i); });
    const th = n.title.toLowerCase().includes(text);
    if (!th && !hits.length) continue;
    const first = hits[0];
    res.push({ n, line: first != null ? first + 1 : 0, snip: first != null ? snippet(lines[first], text) : esc(plain(n.body).slice(0, 90)), hits: hits.length, score: (th ? 10 : 0) + hits.length });
  }
  return res.sort((a, b) => b.score - a.score || b.n.updated - a.n.updated);
}
const noteItemHtml = (r, i, text, sel) => `<div class="ck-item${i === sel ? ' on' : ''}" data-i="${i}"><span class="ic-wrap">${ic('file', 15)}</span><div class="ck-main"><div class="ck-title">${hl(r.n.title || '无标题', text)}<span class="ck-crumb">${esc(nbName(r.n.nb))}</span></div><div class="ck-snip">${r.snip}</div></div><div class="ck-line">${r.line ? `<b>L${r.line}</b>` : ''}${r.hits > 1 ? r.hits + ' 处' : ''}</div></div>`;
function openCmdk(q = '') {
  if (S.view !== 'app') return;
  CK.open = true; CK.q = q; CK.sel = 0;
  $('#cmdk').hidden = false;
  const inp = $('#ck-input'); inp.value = q;
  renderCk();
  setTimeout(() => inp.focus(), 0);
}
function closeCmdk() { CK.open = false; $('#cmdk').hidden = true; }
function renderCk() {
  const q = CK.q.trim(); const t0 = performance.now();
  const items = []; let html = ''; let noteCount = 0;
  const group = (label) => { html += `<div class="ck-group">${label}</div>`; };
  const addCmd = (c) => { const i = items.length; items.push({ kind: 'cmd', c }); html += `<div class="ck-item${i === CK.sel ? ' on' : ''}" data-i="${i}"><span class="ic-wrap">${ic(c.icon, 15)}</span><div class="ck-main"><div class="ck-title" style="font-weight:500">${esc(cmdLabel(c))}</div></div>${c.kbd ? `<span class="kbd">${c.kbd}</span>` : ''}</div>`; };
  if (!q) {
    group('// 最近');
    [...S.notes].sort((a, b) => b.updated - a.updated).slice(0, 4).forEach((n) => { const i = items.length; items.push({ kind: 'note', id: n.id, line: 0 }); html += noteItemHtml({ n, line: 0, snip: esc(plain(n.body).slice(0, 90)), hits: 0 }, i, '', CK.sel); });
    group('// 命令'); COMMANDS.forEach(addCmd);
  } else if (q.startsWith('>')) {
    const t = q.slice(1).trim().toLowerCase();
    group('// 命令'); COMMANDS.filter((c) => !t || cmdLabel(c).toLowerCase().includes(t)).forEach(addCmd);
  } else {
    const res = searchNotes(q); noteCount = res.length;
    const { text } = parseQuery(q);
    if (res.length) { group(`// 笔记 · ${res.length}`); res.forEach((r) => { const i = items.length; items.push({ kind: 'note', id: r.n.id, line: r.line }); html += noteItemHtml(r, i, text, CK.sel); }); }
    if (text) {
      if (S.unlocked) {
        const vs = S.vault.filter((v) => (v.title + ' ' + v.sub).toLowerCase().includes(text));
        if (vs.length) { group(`// 保险库 · ${vs.length} · 本地内存检索`); vs.forEach((v) => { const i = items.length; items.push({ kind: 'vault', id: v.id }); html += `<div class="ck-item${i === CK.sel ? ' on' : ''}" data-i="${i}"><span class="ic-wrap">${ic(TYPE_ICON[v.type], 15)}</span><div class="ck-main"><div class="ck-title">${hl(v.title, text)}<span class="ck-crumb">${TYPE_LABEL[v.type]}</span></div><div class="ck-snip">${hl(v.sub, text)}</div></div><div class="ck-line"><b>VAULT</b></div></div>`; }); }
      } else {
        group('// 保险库');
        const i = items.length; items.push({ kind: 'unlock' });
        html += `<div class="ck-item${i === CK.sel ? ' on' : ''}" data-i="${i}"><span class="ic-wrap">${ic('lock', 15)}</span><div class="ck-main"><div class="ck-title" style="font-weight:500">保险库已锁定</div><div class="ck-snip">条目标题也是加密的，解锁后才能在本地检索</div></div><span class="kbd">解锁</span></div>`;
      }
      const cs = COMMANDS.filter((c) => cmdLabel(c).toLowerCase().includes(text));
      if (cs.length) { group('// 命令'); cs.forEach(addCmd); }
    }
  }
  CK.items = items;
  if (CK.sel >= items.length) CK.sel = Math.max(0, items.length - 1);
  $('#ck-list').innerHTML = html || `<div class="ck-empty">没有找到「${esc(q)}」<br>试试 #标签 · in:笔记本 · has:image</div>`;
  const ms = (performance.now() - t0).toFixed(1);
  $('#ck-stat').textContent = q && !q.startsWith('>') ? `${noteCount} RESULTS · ${ms}MS · FTS5` : 'MOTELY ⌘K';
}
function ckMove(d) {
  if (!CK.items.length) return;
  CK.sel = (CK.sel + d + CK.items.length) % CK.items.length;
  $$('#ck-list .ck-item').forEach((el) => el.classList.toggle('on', +el.dataset.i === CK.sel));
  $(`#ck-list .ck-item[data-i="${CK.sel}"]`)?.scrollIntoView({ block: 'nearest' });
}
async function ckExec(it) {
  if (!it) return;
  const q = CK.q;
  closeCmdk();
  if (it.kind === 'note') openNote(it.id, it.line);
  else if (it.kind === 'vault') { S.vSel = it.id; go('#/app/vault'); }
  else if (it.kind === 'cmd') it.c.run();
  else if (it.kind === 'unlock') { if (await unlockVault()) openCmdk(q); }
}

/* ---------------- actions ---------------- */
const ACTIONS = {
  cmdk: () => openCmdk(),
  go: (a) => go(a.dataset.to),
  filter: (a) => {
    S.filter = { type: a.dataset.type, value: a.dataset.value };
    const list = filtered();
    if (list.length && !list.some((n) => n.id === S.activeId)) { S.activeId = list[0].id; S.mode = 'preview'; }
    if (S.section !== 'notes') go('#/app'); else { renderSidebar(); renderList(); renderEditor(); }
  },
  tag: (a) => ACTIONS.filter({ dataset: { type: 'tag', value: a.dataset.tag } }),
  theme: () => toggleTheme(),
  'theme-set': (a) => toggleTheme(a.dataset.v),
  'open-note': (a) => openNote(a.dataset.id, +a.dataset.line || 0),
  'new-note': () => newNote(),
  mode: (a) => setMode(a.dataset.mode),
  zen: () => toggleZen(),
  pin: () => { const n = active(); n.pinned = !n.pinned; renderList(); renderEditor(true); renderSidebar(); toast(n.pinned ? '已置顶' : '已取消置顶', '', 'pin'); },
  history: () => historyModal(),
  'insert-image': () => $('#file-input').click(),
  'insert-secret': () => insertSecret(),
  task: (a) => toggleTask(+a.dataset.task),
  unlock: () => unlockVault(),
  'unlock-pass': () => passModal(),
  lock: () => lockVault(),
  reveal: (a) => {
    const k = a.dataset.key;
    if (S.revealed.has(k)) S.revealed.delete(k);
    else { S.revealed.add(k); setTimeout(() => { if (S.revealed.delete(k)) rerender(); }, 15000); }
    rerender();
  },
  copy: (a) => { const { f } = findField(a.dataset.key); if (f) copyText(f.v, f.k); },
  'copy-totp': (a) => copyText(totp(a.dataset.item), '一次性密码'),
  'open-vault': (a) => { S.vSel = a.dataset.item; go('#/app/vault'); },
  'v-sel': (a) => { S.vSel = a.dataset.id; renderVaultItems(); renderVaultDetail(); },
  'v-cat': (a) => { S.vCat = a.dataset.cat; renderVaultItems(); },
  gen: () => genModal(),
  pair: () => pairModal(),
  toast: (a) => toast(a.dataset.msg, a.dataset.sub || '', 'check'),
  'close-modal': (a) => a.closest('.modal-bg')?.close(),
  sw: (a) => {
    const k = a.dataset.k;
    S[k] = !S[k]; a.classList.toggle('on', S[k]);
    if (k === 'totpEnabled') {
      addAudit(S[k] ? '开启 TOTP 两步验证' : '关闭 TOTP 两步验证');
      renderSettings();
      toast(S[k] ? '已开启 TOTP 两步验证' : '已关闭 TOTP 两步验证', S[k] ? '使用访问口令登录时将要求动态码' : '建议开启以提高安全性', 'shield');
    } else {
      toast(S[k] ? '已开启加密备份' : '已关闭加密备份', S[k] ? '下次备份：今天 03:00' : '不建议关闭', 'archive');
    }
  },
  'add-passkey': async () => {
    if (!(await biometric('添加本机快捷登录', '使用当前设备的指纹、面容或 PIN 码完成绑定（无需外接硬件）。'))) return;
    S.passkeys.push({ id: 'pk' + Date.now(), name: '本机设备 · 快捷登录', icon: 'laptop', created: fmtDate(Date.now()), last: '刚刚', sync: '无需外接硬件 · 平台认证器', prf: true });
    addAudit('绑定本机快捷登录'); renderSettings(); toast('快捷登录已启用', '下次可一键登录并叠加保险库解锁', 'key');
  },
  'rm-passkey': async (a) => {
    if (!(await stepUp())) return;
    const p = S.passkeys.find((x) => x.id === a.dataset.id);
    S.passkeys = S.passkeys.filter((x) => x.id !== a.dataset.id);
    addAudit('移除快捷登录凭证：' + p.name); renderSettings(); toast('已移除快捷登录', p.name + ' · 仍可使用访问口令登录', 'trash');
  },
  revoke: async (a) => {
    if (!(await stepUp())) return;
    const d = S.devices.find((x) => x.id === a.dataset.id);
    S.devices = S.devices.filter((x) => x.id !== a.dataset.id);
    addAudit('吊销设备：' + d.name); renderSettings(); toast('已吊销 ' + d.name, '该设备的会话与凭证立即失效', 'trash');
  },
  'regen-codes': async () => {
    if (!(await stepUp())) return;
    S.recoveryLeft = 10; addAudit('重新生成恢复码'); renderSettings();
    modal(`<button class="mini modal-x" data-act="close-modal" style="color:#918f9e">${ic('x', 16)}</button><div class="k-label">// NEW RECOVERY CODES</div><h3 style="margin-top:6px">新的恢复码</h3><p class="sub">旧恢复码已全部失效。新的恢复码只显示这一次。</p><div class="codes">${RECOVERY.map((c, i) => `<span><i>${pad(i + 1)}</i>${c.split('').reverse().join('')}</span>`).join('')}</div><div class="modal-actions"><button class="btn btn-red btn-sm" data-act="close-modal">我已保存</button></div>`, { dark: true, cls: 'wide' });
  },
  export: async () => {
    if (!(await stepUp())) return;
    addAudit('导出全部笔记（Markdown .zip）'); renderSettings();
    toast('已生成 motely-export-' + fmtDate(Date.now()) + '.zip', '8 篇笔记 · 2 个附件 · 保险库仅保留引用', 'download');
  },
  // setup
  'setup-next': () => {
    if (S.setupStep === 1) {
      const v = $('#setup-token').value.trim().toUpperCase();
      if (v !== 'MTLY-7F3K-92QD-X8VA') { toast('令牌无效或已过期', '请检查服务器终端输出', 'alert'); return; }
    }
    if (S.setupStep === 2) {
      const v = ($('#setup-access')?.value || '').trim();
      if (v.length < 8) { toast('访问口令至少需要 8 位', '可点击“换一个”自动生成', 'alert'); return; }
      S.setupAuthPass = v; S.demoAuthPass = v;
    }
    S.setupStep = Math.min(4, S.setupStep + 1); renderSetup();
  },
  'setup-regen-access': () => {
    const v = genPassword(24, true, false, true);
    S.setupAuthPass = v; $('#setup-access').value = v; updateStrength(v, '#ap-bar', '#ap-lbl');
  },
  'setup-passkey': async () => { if (await biometric('启用本机快捷登录', '复用当前设备的指纹、面容或 PIN 码（无需外接硬件）。')) { S.setupPk = true; renderSetup(); } },
  'setup-copy': () => copyText(RECOVERY.join('\n'), '恢复码'),
  'setup-dl': () => toast('已下载 motely-recovery-kit.pdf', '包含 10 个恢复码与保险库恢复密钥', 'download'),
  'setup-genpass': () => { const v = genPassword(24, true, false, true); $('#pp').value = v; updatePP(v); },
  'setup-finish': async () => {
    const v = ($('#pp')?.value || '').trim();
    if (v.length < 8) { toast('请先设置保险库主密语（可点右上角生成）', '主密语是保险库根密钥，不上传服务器', 'alert'); $('#pp')?.focus(); return; }
    if (S.setupPk) {
      if (!(await biometric('绑定本机指纹解锁保险库', '主密语为根，同时为本机开启快捷解锁。'))) return;
    } else {
      toast('正在本机派生保险库密钥…', 'ARGON2ID · m=64MB t=3', 'lock', 1200);
      await sleep(700);
    }
    S.setupStep = 1; S.setupPk = false; S.setupSaved = false;
    go('#/app'); toast('启封完成', '欢迎进入专属私笺 · 初始化令牌已作废', 'check');
  },
  // login
  'login-mode': (a) => { S.loginMode = a.dataset.mode; renderLogin(); },
  'login-fill-demo': () => {
    const p = $('#lp-pass'); if (p) p.value = S.demoAuthPass;
    const t = $('#lp-totp'); if (t) t.value = '482913';
  },
  'login-passphrase': async () => {
    const v = ($('#lp-pass')?.value || '').trim();
    if (v.length < 4) { toast('请输入访问口令', '可点击“原型：填入演示口令”', 'alert'); $('#lp-pass')?.focus(); return; }
    addAudit('访问口令登录' + (S.totpEnabled ? '（含 TOTP）' : ''));
    S.loginMode = 'passkey'; go('#/app');
    toast('已通过访问口令登录', '会话已绑定当前设备', 'check');
  },
  'login-passkey': async () => { if (await biometric('登录 Motely', '使用本机指纹 / 面容 / PIN 码验证身份。')) { addAudit('本机快捷登录'); S.loginMode = 'passkey'; go('#/app'); toast('已登录', 'MacBook Pro · 会话绑定此设备', 'check'); } },
  'login-approve': async () => {
    toast('已获批准', '会话已建立 · 如需下次免输口令可启用本机快捷登录', 'check');
    await sleep(500);
    S.loginMode = 'passkey'; go('#/app');
  },
  'login-recovery': () => {
    const v = $('#rc-in').value.trim();
    if (!/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(v)) { toast('恢复码格式不正确', '格式：XXXX-XXXX', 'alert'); return; }
    S.recoveryLeft = Math.max(0, S.recoveryLeft - 1); S.loginMode = 'passkey';
    addAudit('使用恢复码登录'); go('#/app/settings');
    toast('已使用 1 个恢复码登录', '请尽快重设访问口令', 'alert', 4000);
  },
};

/* ---------------- global events ---------------- */
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act],[data-scroll],[data-to]');
  if (!a) return;
  if (a.dataset.scroll) { e.preventDefault(); document.getElementById(a.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' }); return; }
  if (a.dataset.to && !a.dataset.act) { e.preventDefault(); go(a.dataset.to); return; }
  const fn = ACTIONS[a.dataset.act];
  if (fn) { e.preventDefault(); fn(a, e); }
});
document.addEventListener('change', (e) => {
  const s = e.target.closest('[data-setting]'); if (!s) return;
  S[s.dataset.setting] = +s.value;
  if (s.dataset.setting === 'autoLockMin' && S.unlocked) S.lockAt = Date.now() + S.autoLockMin * 60e3;
  toast('设置已保存', s.dataset.setting === 'autoLockMin' ? `保险库将在 ${s.value} 分钟无操作后锁定` : `剪贴板将在 ${s.value} 秒后清空`, 'check');
});
$('#file-input').addEventListener('change', async (e) => {
  for (const f of [...e.target.files]) insertText(await addImage(f));
  e.target.value = '';
});
$('#ck-input').addEventListener('input', (e) => { CK.q = e.target.value; CK.sel = 0; renderCk(); });
$('#ck-input').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); ckMove(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); ckMove(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); ckExec(CK.items[CK.sel]); }
  else if (e.key === 'Escape') { e.preventDefault(); closeCmdk(); }
});
$('#ck-list').addEventListener('mousemove', (e) => { const it = e.target.closest('.ck-item'); if (it && +it.dataset.i !== CK.sel) { CK.sel = +it.dataset.i; $$('#ck-list .ck-item').forEach((el) => el.classList.toggle('on', +el.dataset.i === CK.sel)); } });
$('#ck-list').addEventListener('click', (e) => { const it = e.target.closest('.ck-item'); if (it) ckExec(CK.items[+it.dataset.i]); });
$('#cmdk').addEventListener('mousedown', (e) => { if (e.target.id === 'cmdk') closeCmdk(); });
$$('.ck-filters .chip').forEach((c) => c.addEventListener('click', () => { const inp = $('#ck-input'); inp.value = (inp.value.trim() ? inp.value.trim() + ' ' : '') + c.dataset.chip; CK.q = inp.value; renderCk(); inp.focus(); }));
$('#proto-min').addEventListener('click', () => { $('#proto-bar').classList.toggle('min'); $('#proto-min').textContent = $('#proto-bar').classList.contains('min') ? '+' : '–'; });

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey; const k = e.key.toLowerCase();
  if (mod && k === 'k') { if (S.view === 'app') { e.preventDefault(); CK.open ? closeCmdk() : openCmdk(); } return; }
  if (e.key === 'Escape') { const ms = $$('.modal-bg'); if (ms.length) { ms[ms.length - 1].close(); return; } }
  if (CK.open || S.view !== 'app') return;
  if (mod && e.shiftKey && k === 'l') { e.preventDefault(); S.unlocked ? lockVault() : unlockVault(); return; }
  if (mod && (k === 'n' || (e.altKey && k === 'n'))) { e.preventDefault(); newNote(); return; }
  if (mod && e.key === '/') { e.preventDefault(); if (S.section === 'notes') setMode(S.mode === 'edit' ? 'preview' : 'edit'); return; }
  if (mod && e.key === '\\') { e.preventDefault(); toggleZen(); }
});
let lastAct = 0;
['mousemove', 'keydown', 'mousedown'].forEach((ev) => document.addEventListener(ev, () => {
  const t = Date.now(); if (t - lastAct < 1000) return; lastAct = t;
  if (S.unlocked) S.lockAt = t + S.autoLockMin * 60e3;
}, { passive: true }));

setInterval(() => {
  if (S.unlocked) {
    if (Date.now() >= S.lockAt) lockVault('超时自动锁定');
    else $$('.js-autolock').forEach((e) => { e.textContent = fmtLeft(); });
  }
  $$('.js-totp').forEach((e) => { e.textContent = fmtTotp(totp(e.dataset.seed)); });
  const r = ttl();
  $$('.js-ring .fg').forEach((c) => c.setAttribute('stroke-dashoffset', (50.27 * (1 - r / 30)).toFixed(2)));
  $$('.js-ttl').forEach((e) => { e.textContent = r + 's'; });
  const pl = $('.js-pair-left'); if (pl) { const [mm, ss] = pl.textContent.split(':').map(Number); const t = Math.max(0, mm * 60 + ss - 1); pl.textContent = `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; }
}, 1000);

/* ---------------- landing extras ---------------- */
(function initLanding() {
  const words = ['MOTELY', '写下', 'WRITE', '收好', 'KEEP', '锁住', 'LOCK', '找回', 'FIND', 'SELF-HOSTED', 'PASSKEY ONLY', 'RUST'];
  const one = words.map((w) => `<span class="ticker-item">${w}<em>◆</em></span>`).join('');
  $('#ticker').innerHTML = one + one;
})();
async function demoLoop() {
  const Q = ['ssh', '检索', '#旅行', 'has:image', 'trigram', '密码'];
  let k = 0;
  const set = (q) => {
    $('#demo-input').textContent = q;
    const t0 = performance.now();
    const res = q ? searchNotes(q).slice(0, 4) : [];
    const { text } = parseQuery(q);
    $('#demo-list').innerHTML = res.length ? `<div class="ck-group">// 笔记 · ${res.length}</div>` + res.map((r, i) => noteItemHtml(r, i, text, 0)).join('') : `<div class="ck-empty">${q ? '…' : '输入以搜索 · 中文子串 · 精确到行'}</div>`;
    $('#demo-stat').textContent = q ? `${res.length} RESULTS · ${(performance.now() - t0).toFixed(1)}MS` : 'MOTELY ⌘K';
  };
  set('');
  for (;;) {
    if (S.view !== 'landing') { await sleep(800); continue; }
    const q = Q[k++ % Q.length];
    for (let i = 1; i <= q.length; i++) { set(q.slice(0, i)); await sleep(120); }
    await sleep(2400);
    for (let i = q.length - 1; i >= 0; i--) { set(q.slice(0, i)); await sleep(45); }
    await sleep(350);
  }
}

/* ---------------- boot ---------------- */
hydrateIcons();
window.addEventListener('hashchange', route);
route();
demoLoop();
