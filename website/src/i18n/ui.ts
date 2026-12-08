export const repoUrl = 'https://github.com/cuakerlab/Motely';
export const releasesUrl = 'https://github.com/cuakerlab/Motely/releases';
export const licenseUrl = 'https://github.com/cuakerlab/Motely/blob/main/LICENSE';

export interface LinkItem {
  href: string;
  label: string;
  external?: boolean;
}

export interface Copy {
  lang: 'zh' | 'en';
  htmlLang: string;
  ogLocale: string;
  path: string;
  switchHref: string;
  switchLabel: string;
  switchAria: string;
  title: string;
  description: string;
  skip: string;
  menuOpen: string;
  menuClose: string;
  nav: LinkItem[];
  demo: string;
  demoTodo: string;
  demoHint: string;
  source: string;
  themeToDark: string;
  themeToLight: string;
  heroKicker: string;
  heroTitle: string;
  heroLead: string;
  heroPrimary: string;
  heroSecondary: string;
  shotAlt: string;
  shotCaption: string;
  values: { n: string; title: string; body: string }[];
  verbsLabel: string;
  verbs: { word: string; sub: string }[];
  featuresKicker: string;
  featuresTitle: string;
  featuresLead: string;
  features: { n: string; title: string; body: string; tokens?: string[] }[];
  darkTitle: string;
  darkAlt: string;
  darkCaption: string;
  phoneKicker: string;
  phoneTitle: string;
  phoneBody: string;
  phoneAlt: string;
  phoneCaption: string;
  securityKicker: string;
  securityTitle: string;
  securityLead: string;
  layers: { n: string; title: string; body: string }[];
  archTitle: string;
  arch: { zone: string; title: string; body: string }[];
  honestTitle: string;
  honest: string[];
  hostKicker: string;
  hostTitle: string;
  hostBody: string;
  dockerLabel: string;
  docker: string;
  copyLabel: string;
  copiedLabel: string;
  hostLinks: LinkItem[];
  downloadKicker: string;
  downloadTitle: string;
  downloadLead: string;
  releaseCta: string;
  platforms: { name: string; detail: string; store: string }[];
  downloadNote: string;
  ossKicker: string;
  ossTitle: string;
  ossBody: string;
  ossStar: string;
  ossMeta: string[];
  sponsorKicker: string;
  sponsorTitle: string;
  sponsorLead: string;
  sponsors: { name: string; body: string; href: string; hrefLabel: string }[];
  footerBlurb: string;
  footerColumns: { title: string; links: LinkItem[] }[];
  copyright: string;
  thanks: string;
  thanksHref: string;
}

const navZh: LinkItem[] = [
  { href: '#features', label: '功能' },
  { href: '#security', label: '安全' },
  { href: '#host', label: '自托管' },
  { href: '#download', label: '下载' },
];

const navEn: LinkItem[] = [
  { href: '#features', label: 'Features' },
  { href: '#security', label: 'Security' },
  { href: '#host', label: 'Self-host' },
  { href: '#download', label: 'Download' },
];

const dockerZh = `cd deploy
# 默认只监听 127.0.0.1:8080，数据在命名卷 motely_data
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# 同时启动内置 Caddy，自动签发 HTTPS 证书
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build
`;

const dockerEn = `cd deploy
# Listens on 127.0.0.1:8080 by default. Data stays in the motely_data volume.
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# Also start the bundled Caddy service and issue an HTTPS certificate.
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build
`;

export const copy: Record<'zh' | 'en', Copy> = {
  zh: {
    lang: 'zh',
    htmlLang: 'zh-CN',
    ogLocale: 'zh_CN',
    path: '',
    switchHref: 'en/',
    switchLabel: 'EN',
    switchAria: '切换到英文',
    title: 'Motely — 私人的、加密的、自己托管的笔记',
    description:
      'Motely 是开源的自托管笔记。用 Markdown 书写，图片和文件加密保存，密码放进零知识保险库，并用中文全文检索找回来。数据留在你自己的机器上。',
    skip: '跳到正文',
    menuOpen: '打开菜单',
    menuClose: '关闭菜单',
    nav: navZh,
    demo: '试用演示',
    demoTodo: '试用演示 · TODO',
    demoHint: '演示地址还没定。在 website/site.config.ts 设置 demoUrl。',
    source: '源码',
    themeToDark: '深色',
    themeToLight: '浅色',
    heroKicker: '开源笔记 · MIT · 自托管',
    heroTitle: '私人的、加密的、\n自己托管的笔记。',
    heroLead:
      'Motely 不是公共云笔记。它只做四件事：用 Markdown 写，把图片和文件收进来，用零知识保险库把密码藏好，再用中文全文检索找回来。一个 Rust 二进制，一份 SQLCipher 数据库，数据留在你自己的机器上。',
    heroPrimary: '试用演示',
    heroSecondary: '看怎么部署',
    shotAlt: 'Motely Web 客户端的笔记工作区：左侧笔记本，中间笔记列表，右侧打开的 Markdown 笔记',
    shotCaption: 'Web 客户端真实界面 · 示例笔记 · 界面目前为简体中文',
    values: [
      { n: '01', title: '私人', body: '默认为一个人使用。家庭空间要自己打开，上锁的笔记不参与共享。' },
      { n: '02', title: '自托管', body: '后端是单个 Rust 程序。笔记、附件和密钥都在一个 data/ 目录里。' },
      { n: '03', title: '加密', body: '数据库用 SQLCipher。保险库和上锁笔记再在浏览器里加密，服务端只存密文。' },
      { n: '04', title: '你来定', body: '自己的域名、访问口令、备份方式，以及要不要邀请家人。' },
    ],
    verbsLabel: '只做这四件事',
    verbs: [
      { word: '写', sub: 'Markdown' },
      { word: '收', sub: '图片与文件' },
      { word: '藏', sub: '零知识保险库' },
      { word: '找', sub: '中文全文检索' },
    ],
    featuresKicker: '功能',
    featuresTitle: '从仓库里长出来的能力，不是口号。',
    featuresLead: '下面每一项都能在这个仓库的服务端、Web 客户端或文档里找到。',
    features: [
      {
        n: '01',
        title: 'Markdown 写作',
        body: 'CodeMirror 6，编辑和预览切换。正文用 attachment://<sha256> 引用附件。保存带 base_version 乐观锁，有版本历史和回收站，也能导出兼容 Obsidian 的 Markdown 与 ZIP。',
      },
      {
        n: '02',
        title: '中文全文检索',
        body: 'SQLite FTS5 中文分字索引。⌘K / Ctrl+K 打开命令面板，可以组合过滤，并定位到行。',
        tokens: ['#标签', 'in:笔记本', 'has:image', 'has:file', 'is:pinned'],
      },
      {
        n: '03',
        title: '零知识保险库',
        body: '保险库条目在浏览器里用 PBKDF2 和 AES-256-GCM（带 AAD）加密，每条保留 5 次密文历史。笔记里可以用 secret: 引用。单篇笔记可以再上锁。',
      },
      {
        n: '04',
        title: '落盘加密',
        body: 'motely.db 使用 SQLCipher（AES-256）。附件按 SHA-256 分桶，流式分块 AES-256-GCM。storage.key 不写入数据库。只有 PNG、JPEG、WebP、GIF、AVIF 能在正文里预览，其他文件强制下载。',
      },
      {
        n: '05',
        title: '文件中转站',
        body: '手机、平板和电脑之间传文件，不经过第三方网盘。分片上传逐片校验 SHA-256，合并后再校验整文件，中断后只补缺失的分片。可以置顶、写备注，默认 7 天后过期。附件和中转站可以互相转存。',
      },
      {
        n: '06',
        title: '公开分享',
        body: '单篇笔记可以生成免登录的只读链接。附件按 sha256 单独放行，不会带出库里的其他文件。可以设置过期时间，也可以随时撤销。',
      },
      {
        n: '07',
        title: '多端与离线',
        body: '浏览器在桌面是三栏，窄屏改成列表和编辑器全屏切换，并带 PWA。Tauri 2 客户端可以把主密语放进系统钥匙串，用 ⌥Space 全局速记，断网只读、联网再补发。鸿蒙壳用 ArkTS 和 ArkWeb，凭据进 AssetStoreKit。多端按 sync_seq 增量同步。',
      },
      {
        n: '08',
        title: '备份与家庭空间',
        body: '设置里可以做包含数据库和加密附件的 .motelybak（MBK2）备份，也可以用 age 或独立口令做每日热备。家庭空间默认关闭。打开后按 owner_id 隔离，可见性分仅自己、家人可读、家人可改。邀请码只用一次。已上锁的笔记不共享。',
      },
    ],
    darkTitle: '同一套笔记，深色也安静。',
    darkAlt: 'Motely Web 客户端的深色笔记工作区',
    darkCaption: '深色模式 · 真实 Web 界面',
    phoneKicker: '窄屏',
    phoneTitle: '手机浏览器打开的是同一套笔记。',
    phoneBody: '宽度不超过 900px 时，Web 端换成笔记列表和编辑器的全屏切换，并保留刘海屏安全区。这是本仓库 Web 客户端在 390px 宽度下的真实界面。',
    phoneAlt: 'Motely Web 客户端在手机宽度下的笔记列表',
    phoneCaption: '390px · 真实 Web 界面',
    securityKicker: '安全与自托管',
    securityTitle: '数据留在家里。公网那台机器不存笔记。',
    securityLead:
      '主推的部署是：家里的设备保存全部数据和密钥，公网 VPS 只做 HTTPS 反代和 frp 穿透。VPS 上没有数据库、没有附件、没有 storage.key，也没有保险库主密语。',
    layers: [
      { n: '01', title: '落盘', body: 'SQLCipher 加密整个数据库。附件分块 AES-256-GCM。密钥在 storage.key，或由环境变量 MOTELY_STORAGE_KEY 注入。' },
      { n: '02', title: '零知识', body: '保险库和上锁笔记在客户端加密后再上传。服务器拿不到主密语，也看不到这些条目的明文。' },
      { n: '03', title: '通路', body: '家里的 frpc 主动连出。隧道走 TLS。Motely 只监听 127.0.0.1，不直接暴露在公网网卡上。' },
      { n: '04', title: '入口', body: '访问口令用 Argon2id 保存，登录失败会退避。可以加 TOTP、6 位配对码和 4 个 emoji 核对、10 个一次性恢复码。首次启动时终端打印 15 分钟有效的 SETUP TOKEN。改口令、开关 TOTP、吊销设备和恢复备份之前，要再验一次口令。速记 Token 只能往收件箱写，不能读。' },
    ],
    archTitle: '请求经过哪里',
    arch: [
      { zone: '你的设备', title: '浏览器、Tauri 客户端、鸿蒙壳', body: '会话留在本地。保险库明文只在解锁后出现在这台设备上。' },
      { zone: '公网 · 无状态', title: 'Caddy 或 Nginx，加上 frps', body: '负责 HTTPS 和加密转发。这里没有 motely.db，没有附件，也没有密钥。' },
      { zone: '家里 · 全部数据', title: 'Motely 与一个加密目录', body: 'motely.db（SQLCipher）、attachments/（AES-256-GCM）、storage.key，以及 backups/ 里的 age 或 MBK2 快照。' },
    ],
    honestTitle: '边界，说清楚',
    honest: [
      '普通笔记是服务端持有密钥的落盘加密，不是端到端加密。零知识覆盖的是保险库和上锁笔记。',
      '公开分享页渲染的是已经解密的正文。不要用它分享私密笔记或保险库条目。',
      '丢掉 storage.key，数据库和附件都解不开。请离线保管这把密钥、恢复码，以及 age 备份私钥。',
      '远程 MCP 按单项能力授权，可以逐条吊销，不能用它换走整站权限。桌面更新包用 minisign 签名，签名不对就拒绝安装。',
    ],
    hostKicker: '部署',
    hostTitle: '一条 Docker Compose 就能跑起来。',
    hostBody: '下面就是仓库 deploy/docker-compose.yml 的启动方式。数据在命名卷里，默认不把 8080 暴露到公网。Linux 上也可以用 install.sh 直接安装，或者按内网穿透指南把数据留在家里。',
    dockerLabel: 'deploy/docker-compose.yml',
    docker: dockerZh,
    copyLabel: '复制',
    copiedLabel: '已复制',
    hostLinks: [
      { href: 'https://github.com/cuakerlab/Motely/blob/main/README.md', label: '安装与备份文档', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/FRP_DEPLOY.md', label: '内网穿透指南', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/docker-compose.yml', label: 'docker-compose.yml', external: true },
    ],
    downloadKicker: '下载',
    downloadTitle: '先从 GitHub Releases 安装。',
    downloadLead: '桌面和移动工程都在仓库里。应用商店还没有上架，下面的商店标记是占位。',
    releaseCta: 'GitHub Releases',
    platforms: [
      { name: 'macOS', detail: 'Tauri 2。支持系统钥匙串解锁，以及 ⌥Space 全局速记。', store: 'Mac App Store · 即将上线' },
      { name: 'Windows', detail: 'Tauri 2 桌面客户端。', store: 'Microsoft Store · 即将上线' },
      { name: 'iOS', detail: 'Tauri 2 工程在 apps/client。', store: 'App Store · 即将上线' },
      { name: 'Android', detail: 'Tauri 2 工程在 apps/client。', store: 'Google Play · 即将上线' },
      { name: 'HarmonyOS', detail: 'ArkTS + ArkWeb 原生壳，凭据进入 AssetStoreKit。工程在 apps/harmony。', store: 'AppGallery · 即将上线' },
    ],
    downloadNote: '服务端另外支持 Linux（x86_64 与 arm64）。客户端安装包以 GitHub Releases 里实际附件为准；某个平台如果还没附带安装包，以该发布页为准。桌面更新会校验 minisign 签名。',
    ossKicker: '开源',
    ossTitle: 'MIT。代码就在 GitHub。',
    ossBody: 'Motely 由 CuakerLab（歘客实验室）出品，协议是 MIT。服务端是 Rust 与 Axum，Web 端是 React 与 Vite，桌面和移动是 Tauri 2，鸿蒙壳是 ArkTS。欢迎提 Issue 和 Pull Request。',
    ossStar: '在 GitHub 上 Star',
    ossMeta: ['MIT License', 'Rust + Axum', 'React + Vite', 'Tauri 2', 'ArkTS'],
    sponsorKicker: '赞助',
    sponsorTitle: '如果它帮你把笔记留在了自己手里。',
    sponsorLead: '下面两个入口还是占位。仓库主人替换链接之前，它们不会指向真实的赞助页。',
    sponsors: [
      {
        name: 'GitHub Sponsors',
        body: 'TODO：替换为维护者的 GitHub Sponsors 页面。',
        href: 'https://github.com/sponsors/REPLACE_ME',
        hrefLabel: 'github.com/sponsors/REPLACE_ME',
      },
      {
        name: '爱发电',
        body: 'TODO：替换为维护者的爱发电主页。',
        href: 'https://afdian.com/a/REPLACE_ME',
        hrefLabel: 'afdian.com/a/REPLACE_ME',
      },
    ],
    footerBlurb: '开源、自托管的私人笔记。数据留在你运行它的那台机器上。',
    footerColumns: [
      {
        title: '产品',
        links: [
          { href: '#features', label: '功能' },
          { href: '#security', label: '安全' },
          { href: '#download', label: '下载' },
        ],
      },
      {
        title: '项目',
        links: [
          { href: repoUrl, label: 'GitHub', external: true },
          { href: releasesUrl, label: 'Releases', external: true },
          { href: licenseUrl, label: 'MIT 协议', external: true },
          { href: 'https://github.com/cuakerlab/Motely/blob/main/CHANGELOG.md', label: '更新日志', external: true },
        ],
      },
    ],
    copyright: '© 2026 CuakerLab',
    thanks: '认可并感谢 LINUX DO 社区',
    thanksHref: 'https://linux.do/',
  },
  en: {
    lang: 'en',
    htmlLang: 'en',
    ogLocale: 'en_US',
    path: 'en/',
    switchHref: '',
    switchLabel: '中文',
    switchAria: 'Switch to Simplified Chinese',
    title: 'Motely — private, encrypted notes you host yourself',
    description:
      'Motely is an open-source, self-hosted notes app. Write in Markdown, keep files encrypted at rest, lock passwords in a zero-knowledge vault, and find pages with CJK full-text search. Your data stays on your machine.',
    skip: 'Skip to content',
    menuOpen: 'Open menu',
    menuClose: 'Close menu',
    nav: navEn,
    demo: 'Try the demo',
    demoTodo: 'Try the demo · TODO',
    demoHint: 'No demo host yet. Set demoUrl in website/site.config.ts.',
    source: 'Source',
    themeToDark: 'Dark',
    themeToLight: 'Light',
    heroKicker: 'Open source · MIT · Self-hosted',
    heroTitle: 'Private, encrypted notes\nyou host yourself.',
    heroLead:
      'Motely is not a public cloud notebook. It does four things: write in Markdown, keep images and files, lock secrets in a zero-knowledge vault, and find any page with CJK full-text search. One Rust binary, one SQLCipher database, and the data stays on your machine.',
    heroPrimary: 'Try the demo',
    heroSecondary: 'Self-host it',
    shotAlt: 'Motely web client workspace: notebooks on the left, a note list in the middle, and an open Markdown note on the right',
    shotCaption: 'Real web client · sample notes · the app UI is Simplified Chinese today',
    values: [
      { n: '01', title: 'Private', body: 'One person by default. Family sharing stays off until you turn it on, and locked notes are never shared.' },
      { n: '02', title: 'Self-hosted', body: 'The server is a single Rust binary. Notes, files, and keys live in one data/ directory.' },
      { n: '03', title: 'Encrypted', body: 'The database is SQLCipher. The vault and locked notes are encrypted again in the browser; the server stores ciphertext.' },
      { n: '04', title: 'Yours to shape', body: 'Your domain, your passphrase, your backups, and whether anyone else is invited.' },
    ],
    verbsLabel: 'Four jobs',
    verbs: [
      { word: 'Write', sub: 'Markdown' },
      { word: 'Keep', sub: 'Images and files' },
      { word: 'Lock', sub: 'Zero-knowledge vault' },
      { word: 'Find', sub: 'CJK full-text search' },
    ],
    featuresKicker: 'Features',
    featuresTitle: 'What the repository actually does.',
    featuresLead: 'Each item below is implemented in this repo’s server, web client, or docs.',
    features: [
      {
        n: '01',
        title: 'Markdown',
        body: 'CodeMirror 6, with edit and preview. Inline files use attachment://<sha256>. Saves send base_version for optimistic locking. History, trash, and an Obsidian-compatible Markdown or ZIP export are included.',
      },
      {
        n: '02',
        title: 'CJK search',
        body: 'SQLite FTS5 with a per-character Chinese index. ⌘K / Ctrl+K opens the command palette. Filters combine, and results can jump to a line.',
        tokens: ['#tag', 'in:notebook', 'has:image', 'has:file', 'is:pinned'],
      },
      {
        n: '03',
        title: 'Zero-knowledge vault',
        body: 'Vault items are encrypted in the browser with PBKDF2 and AES-256-GCM plus AAD. Each item keeps five ciphertext revisions. Notes can reference an item with secret:, and a single note can be locked on its own.',
      },
      {
        n: '04',
        title: 'Encryption at rest',
        body: 'motely.db is SQLCipher (AES-256). Attachments are content-addressed by SHA-256 and stored as chunked AES-256-GCM. storage.key is not inside the database. Only PNG, JPEG, WebP, GIF, and AVIF can render inline; everything else downloads.',
      },
      {
        n: '05',
        title: 'Drop transfer',
        body: 'Move files between phone, tablet, and desktop without a third-party drive. Chunked uploads check SHA-256 per chunk and again for the whole file. Interrupted transfers resume. Files can be pinned, noted, and expire after seven days by default. Attachments and Drop can move into each other.',
      },
      {
        n: '06',
        title: 'Public sharing',
        body: 'A note can have a read-only link that does not require login. Attachments are served only by the sha256 that note references. Links can expire and can be revoked. The shared page is decrypted text, so don’t use it for locked notes or vault items.',
      },
      {
        n: '07',
        title: 'Clients and offline',
        body: 'The browser uses three columns on a desktop and a full-screen list or editor below 900px, plus a PWA shell. The Tauri 2 client can keep the vault passphrase in the system keychain, capture a note with ⌥Space, and queue writes while offline. The HarmonyOS shell is ArkTS and ArkWeb, with credentials in AssetStoreKit. Devices sync incrementally with sync_seq.',
      },
      {
        n: '08',
        title: 'Backups and family',
        body: 'Settings can build a .motelybak (MBK2) archive of the database and encrypted attachments, or run a daily age or passphrase backup. Family mode is off by default. When enabled, rows are checked by owner_id, with private, family-read, and family-edit visibility. Invite codes work once. Locked notes are never shared.',
      },
    ],
    darkTitle: 'The same workspace, in the dark.',
    darkAlt: 'Motely web client workspace in dark mode',
    darkCaption: 'Dark mode · real web UI',
    phoneKicker: 'Narrow screens',
    phoneTitle: 'The same notes, in a phone browser.',
    phoneBody: 'At 900px and below, the web client switches to a full-screen list and editor and respects the safe area. This is the real web client from this repo at a 390px width.',
    phoneAlt: 'Motely web client note list at phone width',
    phoneCaption: '390px · real web UI',
    securityKicker: 'Security and self-hosting',
    securityTitle: 'The notes stay at home. The public server does not store them.',
    securityLead:
      'The recommended setup keeps every note, file, and key on a machine in your own network. A small public VPS only terminates HTTPS and forwards an frp tunnel. That VPS has no database, no attachments, no storage.key, and no vault passphrase.',
    layers: [
      { n: '01', title: 'At rest', body: 'SQLCipher encrypts the whole database. Attachments are chunked AES-256-GCM. The key sits in storage.key, or is injected with MOTELY_STORAGE_KEY.' },
      { n: '02', title: 'Zero knowledge', body: 'Vault items and locked notes are encrypted on the client before upload. The server never sees the passphrase or that plaintext.' },
      { n: '03', title: 'Path', body: 'frpc dials out from home. The tunnel is TLS. Motely listens on 127.0.0.1 and is not bound to a public interface.' },
      { n: '04', title: 'Door', body: 'The passphrase is stored with Argon2id, and failures back off. Optional TOTP, a 6-digit pairing code checked against 4 emoji, and 10 one-time recovery codes. First boot prints a SETUP TOKEN that lasts 15 minutes. Changing the passphrase, TOTP, devices, or restoring a backup requires the passphrase again. A capture token can only append to the inbox.' },
    ],
    archTitle: 'Where a request goes',
    arch: [
      { zone: 'Your device', title: 'Browser, Tauri client, HarmonyOS shell', body: 'The session stays local. Vault plaintext exists only on this device, after you unlock it.' },
      { zone: 'Public · stateless', title: 'Caddy or Nginx, plus frps', body: 'HTTPS and an encrypted forward. No motely.db, no attachments, no keys.' },
      { zone: 'Home · all of the data', title: 'Motely and one encrypted directory', body: 'motely.db (SQLCipher), attachments/ (AES-256-GCM), storage.key, and age or MBK2 snapshots in backups/.' },
    ],
    honestTitle: 'The boundary, stated plainly',
    honest: [
      'Ordinary notes are encrypted at rest with a key the server holds. They are not end-to-end encrypted. Zero knowledge covers the vault and locked notes.',
      'A public share renders decrypted text. Don’t use it for a locked note or a vault item.',
      'If storage.key is lost, the database and attachments cannot be decrypted. Keep that key, the recovery codes, and the age backup key offline.',
      'Remote MCP access is granted per capability and can be revoked one grant at a time. Desktop updates are minisign-signed and rejected when the signature does not match.',
    ],
    hostKicker: 'Deploy',
    hostTitle: 'Docker Compose is enough to start.',
    hostBody: 'These are the commands for deploy/docker-compose.yml. Data lives in a named volume, and port 8080 stays on localhost unless you change the bind. On Linux you can also use install.sh, or follow the frp guide so the data never leaves home.',
    dockerLabel: 'deploy/docker-compose.yml',
    docker: dockerEn,
    copyLabel: 'Copy',
    copiedLabel: 'Copied',
    hostLinks: [
      { href: 'https://github.com/cuakerlab/Motely/blob/main/README.md', label: 'Install and backup docs', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/FRP_DEPLOY.md', label: 'frp tunnel guide', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/docker-compose.yml', label: 'docker-compose.yml', external: true },
    ],
    downloadKicker: 'Download',
    downloadTitle: 'Install from GitHub Releases for now.',
    downloadLead: 'Desktop and mobile clients live in the repository. Store listings are not up yet — the badges below are placeholders.',
    releaseCta: 'GitHub Releases',
    platforms: [
      { name: 'macOS', detail: 'Tauri 2. System keychain unlock and a global ⌥Space capture.', store: 'Mac App Store · Coming soon' },
      { name: 'Windows', detail: 'Tauri 2 desktop client.', store: 'Microsoft Store · Coming soon' },
      { name: 'iOS', detail: 'Tauri 2 project in apps/client.', store: 'App Store · Coming soon' },
      { name: 'Android', detail: 'Tauri 2 project in apps/client.', store: 'Google Play · Coming soon' },
      { name: 'HarmonyOS', detail: 'ArkTS + ArkWeb shell. Credentials go to AssetStoreKit. Project in apps/harmony.', store: 'AppGallery · Coming soon' },
    ],
    downloadNote: 'The server also runs on Linux (x86_64 and arm64). Client installers are whatever GitHub Releases actually attaches. If a platform has no file yet, the release page is the source of truth. Desktop updates must match a minisign signature.',
    ossKicker: 'Open source',
    ossTitle: 'MIT. The code is on GitHub.',
    ossBody: 'Motely is made by CuakerLab and licensed under MIT. The server is Rust and Axum, the web client is React and Vite, desktop and mobile are Tauri 2, and the HarmonyOS shell is ArkTS. Issues and pull requests are welcome.',
    ossStar: 'Star on GitHub',
    ossMeta: ['MIT License', 'Rust + Axum', 'React + Vite', 'Tauri 2', 'ArkTS'],
    sponsorKicker: 'Sponsor',
    sponsorTitle: 'If it kept your notes on hardware you control.',
    sponsorLead: 'Both links are placeholders. They do not point at a real sponsorship page until the maintainer replaces them.',
    sponsors: [
      {
        name: 'GitHub Sponsors',
        body: 'TODO: replace with the maintainer’s GitHub Sponsors page.',
        href: 'https://github.com/sponsors/REPLACE_ME',
        hrefLabel: 'github.com/sponsors/REPLACE_ME',
      },
      {
        name: 'Afdian',
        body: 'TODO: replace with the maintainer’s Afdian page (爱发电).',
        href: 'https://afdian.com/a/REPLACE_ME',
        hrefLabel: 'afdian.com/a/REPLACE_ME',
      },
    ],
    footerBlurb: 'Open-source, self-hosted private notes. The data stays on the machine that runs Motely.',
    footerColumns: [
      {
        title: 'Product',
        links: [
          { href: '#features', label: 'Features' },
          { href: '#security', label: 'Security' },
          { href: '#download', label: 'Download' },
        ],
      },
      {
        title: 'Project',
        links: [
          { href: repoUrl, label: 'GitHub', external: true },
          { href: releasesUrl, label: 'Releases', external: true },
          { href: licenseUrl, label: 'MIT license', external: true },
          { href: 'https://github.com/cuakerlab/Motely/blob/main/CHANGELOG.md', label: 'Changelog', external: true },
        ],
      },
    ],
    copyright: '© 2026 CuakerLab',
    thanks: 'With thanks to the LINUX DO community',
    thanksHref: 'https://linux.do/',
  },
};
