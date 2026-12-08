/**
 * Render the real Motely web client against an in-memory sample API and
 * save workspace screenshots. Not part of `npm run build`.
 *
 *   node website/scripts/capture-product-ui.mjs
 *
 * Requires Google Chrome and `puppeteer-core` resolvable from NODE_PATH.
 * Sample notes exist only so the real React UI has something to show.
 */
import { execFileSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

async function loadPuppeteer() {
  const candidates = [
    process.env.PUPPETEER_CORE,
    '/tmp/shot/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js',
  ].filter(Boolean);
  try {
    return (await import('puppeteer-core')).default;
  } catch {
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      const mod = await import(pathToFileURL(file).href);
      return mod.default ?? mod;
    }
    throw new Error('puppeteer-core is not installed. See website/README.md.');
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, 'website/public/screenshots');
const webDir = path.join(root, 'web');
const API_PORT = 8080;
const WEB_PORT = 5175;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const now = Date.now();
const user = {
  id: 'user-owner',
  username: 'owner',
  display_name: 'Owner',
  avatar_color: '#f43d3f',
  role: 'owner',
  totp_enabled: false,
  status: 'active',
  created_at: now - 86_400_000 * 12,
};

const notebooks = [
  { id: 'inbox', name: '收件箱', sort: 0, note_count: 1, scope: 'personal' },
  { id: 'work', name: '工作', sort: 1, note_count: 3, scope: 'personal' },
  { id: 'life', name: '生活', sort: 2, note_count: 1, scope: 'personal' },
  { id: 'read', name: '阅读', sort: 3, note_count: 1, scope: 'personal' },
];

function note(partial) {
  return {
    is_locked: false,
    pinned: false,
    version: 3,
    tags: [],
    has_image: false,
    has_file: false,
    owner_id: user.id,
    owner_name: user.display_name,
    visibility: 'private',
    last_editor_id: user.id,
    last_editor_name: user.display_name,
    can_edit: true,
    can_delete: true,
    attachments: [],
    enc_nonce: null,
    ...partial,
  };
}

const archBody = [
  '一个二进制，一份 SQLCipher 数据库，一个附件目录。备份时复制整个 `data/`，并离线保管 `storage.key`。',
  '',
  '## 家里与公网',
  '',
  '- 笔记、附件和密钥留在家里的机器上',
  '- 公网 VPS 只跑反代和 frp，不存放数据库',
  '- 服务只监听 `127.0.0.1:8080`',
  '',
  '## 模块',
  '',
  '- `motely-core`：SQLCipher、附件加密、中文检索、同步',
  '- `motely-server`：Axum HTTP 与静态前端',
  '- `web`：React、CodeMirror 6、浏览器端加密',
  '',
  '## 待办',
  '',
  '- [x] 数据库使用 SQLCipher',
  '- [ ] 把 age 备份私钥放进离线盘',
  '',
  '> 命令面板用 `⌘K` 打开。可以搜 `#架构`、`in:工作`、`has:image` 或 `is:pinned`。',
].join('\n');

const notes = [
  note({
    id: 'n-arch',
    notebook_id: 'work',
    title: '家里这台笔记服务器',
    excerpt: '一个二进制，一份 SQLCipher 数据库，一个附件目录。',
    body_md: archBody,
    tags: ['架构', 'rust'],
    updated_at: now - 4 * 60_000,
    created_at: now - 6 * 86_400_000,
    version: 7,
  }),
  note({
    id: 'n-inbox',
    notebook_id: 'inbox',
    title: '刚才的一句',
    excerpt: '把 storage.key 抄到离线的地方，不要只留在这台机器上。',
    body_md: '把 storage.key 抄到离线的地方，不要只留在这台机器上。',
    updated_at: now - 26 * 60_000,
    created_at: now - 26 * 60_000,
    version: 1,
  }),
  note({
    id: 'n-home',
    notebook_id: 'work',
    title: '家庭网络与设备清单',
    excerpt: '路由、NAS 与 Motely 只监听本机回环，公网入口不落数据。',
    body_md: '路由、NAS 与 Motely 只监听本机回环，公网入口不落数据。',
    pinned: true,
    tags: ['家庭'],
    updated_at: now - 3 * 3_600_000,
    created_at: now - 20 * 86_400_000,
  }),
  note({
    id: 'n-trip',
    notebook_id: 'life',
    title: '京都冬季旅行',
    excerpt: '12 月 20 日到 12 月 26 日，住在东山。',
    body_md: '12 月 20 日到 12 月 26 日，住在东山。',
    tags: ['旅行'],
    updated_at: now - 2 * 86_400_000,
    created_at: now - 9 * 86_400_000,
  }),
  note({
    id: 'n-lock',
    notebook_id: 'work',
    title: '已上锁的私密笔记',
    excerpt: '标题与正文只在本地解密。',
    body_md: '',
    is_locked: true,
    tags: ['安全'],
    updated_at: now - 4 * 86_400_000,
    created_at: now - 15 * 86_400_000,
    version: 2,
  }),
  note({
    id: 'n-book',
    notebook_id: 'read',
    title: '读书笔记',
    excerpt: '少记结论，多记原句和页码。',
    body_md: '少记结论，多记原句和页码。',
    tags: ['阅读'],
    updated_at: now - 8 * 86_400_000,
    created_at: now - 30 * 86_400_000,
  }),
];

const byId = Object.fromEntries(notes.map((n) => [n.id, n]));

function summary(n) {
  const { body_md, attachments, enc_nonce, created_at, ...rest } = n;
  return rest;
}

function send(res, body, status = 200) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(json),
  });
  res.end(json);
}

function startApi() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/health') return send(res, { ok: true, version: '1.0.0' });
    if (p === '/api/auth/status') {
      return send(res, {
        initialized: true,
        authenticated: true,
        totp_enabled: false,
        device_id: 'device-web',
        public_domain: '127.0.0.1',
        family_enabled: false,
        family_name: '',
        has_multiple_users: false,
        user,
      });
    }
    if (p === '/api/bootstrap') {
      return send(res, {
        notes: notes.map(summary),
        notebooks,
        tags: [
          { tag: '架构', count: 1 },
          { tag: 'rust', count: 1 },
          { tag: '家庭', count: 1 },
          { tag: '旅行', count: 1 },
          { tag: '安全', count: 1 },
          { tag: '阅读', count: 1 },
        ],
      });
    }
    if (p === '/api/vault/keys') {
      return send(res, { initialized: true, keys: [], item_count: 4 });
    }
    if (p === '/api/drop') {
      return send(res, {
        items: [],
        stats: { total_count: 2, pinned_count: 0, total_bytes: 0 },
        max_bytes: 1024 * 1024 * 1024,
      });
    }
    if (p === '/api/sync/pull') {
      return send(res, {
        note_cursor: 8,
        vault_cursor: 0,
        latest_note_seq: 8,
        latest_vault_seq: 0,
        has_more: false,
        notes: [],
        vault_items: [],
        server_time: Date.now(),
      });
    }
    if (p === '/api/sync/push') {
      return send(res, {
        applied: [],
        conflicts: [],
        latest_note_seq: 8,
        latest_vault_seq: 0,
      });
    }
    const noteMatch = p.match(/^\/api\/notes\/([^/]+)$/);
    if (noteMatch && req.method === 'GET') {
      const found = byId[decodeURIComponent(noteMatch[1])];
      if (!found) return send(res, { error: 'not found' }, 404);
      return send(res, found);
    }
    if (p === '/api/trash') return send(res, []);
    if (p === '/api/notebooks') return send(res, notebooks);
    if (p === '/api/notes') return send(res, notes.map(summary));
    console.log('unhandled', req.method, p);
    send(res, {});
  });
  return new Promise((resolve) => {
    server.listen(API_PORT, '127.0.0.1', () => resolve(server));
  });
}

function startWeb() {
  const child = spawn(
    'npm',
    ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'],
    { cwd: webDir, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  const onData = (buf) => {
    log += buf.toString();
    if (log.length > 8000) log = log.slice(-4000);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  return { child, getLog: () => log };
}

async function waitForHttp(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 404) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function shoot(browser, { theme, width, height, file, mobile = false }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  page.on('pageerror', (err) => console.log('pageerror', err.message));
  await page.evaluateOnNewDocument((mode) => {
    localStorage.setItem('motely-theme', mode);
  }, theme);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle0', timeout: 45000 });
  await page.waitForFunction(
    () => {
      const title = document.querySelector('.ed-title');
      const items = document.querySelectorAll('.nl-item');
      return title && title.value.includes('笔记服务器') && items.length >= 6;
    },
    { timeout: 25000 },
  );
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
  await new Promise((r) => setTimeout(r, mobile ? 400 : 700));
  await page.screenshot({ path: file, type: 'png' });
  await page.close();
  console.log('wrote', file);
}

function compressShots() {
  const jobs = [
    ['workspace-light.png', 'workspace-light.webp', 'scale=2160:-1'],
    ['workspace-dark.png', 'workspace-dark.webp', 'scale=2160:-1'],
    ['workspace-mobile.png', 'workspace-mobile.webp', 'scale=780:-1'],
  ];
  for (const [src, dest, filter] of jobs) {
    const from = path.join(outDir, src);
    const to = path.join(outDir, dest);
    execFileSync('ffmpeg', [
      '-y', '-i', from,
      '-vf', filter,
      '-c:v', 'libwebp',
      '-quality', '80',
      '-compression_level', '6',
      to,
    ], { stdio: 'inherit' });
    console.log('wrote', to);
    unlinkSync(from);
  }
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const api = await startApi();
  const web = startWeb();
  try {
    await waitForHttp(`http://127.0.0.1:${WEB_PORT}/`);
    const puppeteer = await loadPuppeteer();
    const browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--font-render-hinting=none'],
    });
    try {
      await shoot(browser, {
        theme: 'light',
        width: 1440,
        height: 900,
        file: path.join(outDir, 'workspace-light.png'),
      });
      await shoot(browser, {
        theme: 'dark',
        width: 1440,
        height: 900,
        file: path.join(outDir, 'workspace-dark.png'),
      });
      await shoot(browser, {
        theme: 'light',
        width: 390,
        height: 844,
        mobile: true,
        file: path.join(outDir, 'workspace-mobile.png'),
      });
    } finally {
      await browser.close();
    }
  } catch (err) {
    console.error(web.getLog());
    throw err;
  compressShots();
  } finally {
    web.child.kill('SIGTERM');
    api.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
