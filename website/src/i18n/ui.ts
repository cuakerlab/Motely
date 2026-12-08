export const repoUrl = 'https://github.com/cuakerlab/Motely';
export const releasesUrl = 'https://github.com/cuakerlab/Motely/releases';
export const releaseTagUrl = 'https://github.com/cuakerlab/Motely/releases/tag/v1.1.1';
export const licenseUrl = 'https://github.com/cuakerlab/Motely/blob/main/LICENSE';
export const afdianUrl = 'https://ifdian.net/a/cuakerlab';
export const readmeUrl = 'https://github.com/cuakerlab/Motely/blob/main/README.md';
export const harmonyUrl = 'https://github.com/cuakerlab/Motely/blob/main/apps/harmony/README.md';
export const clientRepoUrl = 'https://github.com/cuakerlab/Motely/tree/main/apps/client';

export const linuxDoUrl = 'https://linux.do/';
export const linuxDoBadge =
  'https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRhLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+';

const releaseAssetBase = 'https://github.com/cuakerlab/Motely/releases/download/v1.1.1/';

export function releaseAsset(file: string): string {
  return `${releaseAssetBase}${file}`;
}

export interface LinkItem {
  href: string;
  label: string;
  external?: boolean;
}

export interface FlowStep {
  title: string;
  sub: string;
}

export interface Highlight {
  id: string;
  kicker: string;
  title: string;
  body: string;
  flow: FlowStep[];
  points?: string[];
  aside?: string;
}

export interface Snippet {
  id: string;
  label: string;
  code: string;
}

export interface ServerPlatform {
  id: string;
  role: string;
  name: string;
  summary: string;
  note: string;
  snippets: Snippet[];
  links: LinkItem[];
}

export interface ClientFile {
  label: string;
  file: string;
}

export interface ClientPlatform {
  name: string;
  summary: string;
  files: ClientFile[];
  note?: string;
  commands?: string[];
}

export interface DeferredClient {
  name: string;
  body: string;
  href: string;
  hrefLabel: string;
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
  source: string;
  themeToDark: string;
  themeToLight: string;
  heroKicker: string;
  heroTitle: string;
  heroLead: string;
  heroPrimary: string;
  heroDownload: string;
  heroDeploy: string;
  heroPoints: { title: string; body: string }[];
  shotAlt: string;
  shotCaption: string;
  shotBadge: string;
  highlightsKicker: string;
  highlightsTitle: string;
  highlightsLead: string;
  highlights: Highlight[];
  moreKicker: string;
  moreTitle: string;
  more: { title: string; body: string }[];
  securityKicker: string;
  securityTitle: string;
  securityLead: string;
  layers: { n: string; title: string; body: string }[];
  archTitle: string;
  arch: { zone: string; title: string; body: string }[];
  honestTitle: string;
  honest: string[];
  serverKicker: string;
  serverTitle: string;
  serverLead: string;
  servers: ServerPlatform[];
  copyLabel: string;
  copiedLabel: string;
  downloadKicker: string;
  downloadTitle: string;
  downloadLead: string;
  releaseTagLabel: string;
  releaseAllLabel: string;
  clients: ClientPlatform[];
  webKicker: string;
  webTitle: string;
  webBody: string;
  webDemo: string;
  phoneAlt: string;
  phoneCaption: string;
  deferred: DeferredClient[];
  downloadNote: string;
  ossKicker: string;
  ossTitle: string;
  ossBody: string;
  ossStar: string;
  ossMeta: string[];
  sponsorKicker: string;
  sponsorTitle: string;
  sponsorLead: string;
  sponsorCta: string;
  sponsorHost: string;
  footerBlurb: string;
  footerColumns: { title: string; links: LinkItem[] }[];
  copyright: string;
}

const navZh: LinkItem[] = [
  { href: '#highlights', label: '能力' },
  { href: '#security', label: '安全' },
  { href: '#server', label: '服务端' },
  { href: '#download', label: '客户端' },
  { href: afdianUrl, label: '爱发电', external: true },
];

const navEn: LinkItem[] = [
  { href: '#highlights', label: 'Product' },
  { href: '#security', label: 'Security' },
  { href: '#server', label: 'Server' },
  { href: '#download', label: 'Clients' },
  { href: afdianUrl, label: 'Afdian', external: true },
];

const macSnippetZh = `# Mac mini / launchd
# 拉取最新代码 → 构建 → 签名 → 部署 → 重启 → 健康检查 → 失败自动回滚
./deploy/deploy.sh

# 安装为全局命令（~/.local/bin，无需 sudo）
./deploy/deploy.sh --install
motely-deploy

./deploy/deploy.sh --status
./deploy/deploy.sh --backup-only`;

const macSnippetEn = `# Mac mini / launchd
# pull → build → sign → deploy → restart → health check → roll back on failure
./deploy/deploy.sh

# Install a global command into ~/.local/bin (no sudo)
./deploy/deploy.sh --install
motely-deploy

./deploy/deploy.sh --status
./deploy/deploy.sh --backup-only`;

const linuxInstallZh = `# Debian / Ubuntu / RHEL / Alma / Rocky / Fedora / openSUSE
# x86_64 与 arm64。不必预先安装 Rust、Node.js 或 Docker
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh`;

const linuxInstallEn = `# Debian / Ubuntu / RHEL / Alma / Rocky / Fedora / openSUSE
# x86_64 and arm64. Rust, Node.js, and Docker are not required
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh`;

const linuxDockerZh = `cd deploy
# 默认只监听 127.0.0.1:8080，数据在命名卷 motely_data
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# 同时启动内置 Caddy，自动签发 HTTPS 证书
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build`;

const linuxDockerEn = `cd deploy
# Listens on 127.0.0.1:8080 by default. Data stays in the motely_data volume.
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# Also start the bundled Caddy service and issue an HTTPS certificate.
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build`;

const linuxFrpZh = `# 公网 VPS 与家里的 Linux 各执行一次，在向导里选择对应角色
# VPS 安全组只放行 80 / 443 / 7000，不要放行 8080 或 18080
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh`;

const linuxFrpEn = `# Run once on the public VPS and once on the Linux machine at home.
# Open 80, 443, and 7000 on the VPS. Do not open 8080 or 18080.
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh`;

const serverLinksMac: LinkItem[] = [
  { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/deploy.sh', label: 'deploy.sh', external: true },
  { href: `${readmeUrl}#部署方案`, label: 'README', external: true },
];

const serverLinksLinux: LinkItem[] = [
  { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/install.sh', label: 'install.sh', external: true },
  { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/docker-compose.yml', label: 'docker-compose.yml', external: true },
  { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/FRP_DEPLOY.md', label: 'FRP_DEPLOY.md', external: true },
];

export const copy: Record<'zh' | 'en', Copy> = {
  zh: {
    lang: 'zh',
    htmlLang: 'zh-CN',
    ogLocale: 'zh_CN',
    path: '',
    switchHref: 'en/',
    switchLabel: 'EN',
    switchAria: '切换到英文',
    title: 'Motely — 自托管私人笔记，AI 只拿到最小权限',
    description:
      'Motely 是开源的自托管私人笔记。远程 MCP 让 AI 按最小权限速记，公开分享免登录，家庭空间可按需打开。SQLCipher 落盘，保险库在客户端零知识加密。数据留在你自己的服务器上。',
    skip: '跳到正文',
    menuOpen: '打开菜单',
    menuClose: '关闭菜单',
    nav: navZh,
    demo: '试用演示',
    source: '源码',
    themeToDark: '深色',
    themeToLight: '浅色',
    heroKicker: '开源私人笔记 · MIT · 自托管',
    heroTitle: '自己的笔记服务器。\nAI 只写你允许的笔记。',
    heroLead:
      'Motely 是自托管的私人笔记。服务端跑在你自己的 Mac 或 Linux 上，客户端用来读和写。远程 MCP 只给 AI 最小权限，可以速记进库，却拿不到主口令。需要给人看时发一条免登录链接。家庭空间默认关着，上锁的笔记不参与共享。',
    heroPrimary: '试用演示',
    heroDownload: '下载客户端',
    heroDeploy: '部署服务端',
    heroPoints: [
      { title: 'MCP 速记', body: 'AI 写笔记，不拿主口令' },
      { title: '公开分享', body: '读者免登录，附件按 sha256' },
      { title: '家庭空间', body: '按需打开，上锁笔记不共享' },
      { title: '数据在你手里', body: '家里存笔记，VPS 只做隧道' },
    ],
    shotAlt: 'Motely Web 客户端的笔记工作区：左侧笔记本，中间笔记列表，右侧打开的 Markdown 笔记',
    shotCaption: 'Web 客户端 · 示例笔记 · 界面为简体中文',
    shotBadge: 'MCP · 会话与主口令隔离',
    highlightsKicker: '先看这四件',
    highlightsTitle: '速记、分享、家人，以及数据到底在谁手里。',
    highlightsLead: '下面每件都能在仓库的服务端里找到。普通笔记的加密边界也写在卡片上。',
    highlights: [
      {
        id: 'mcp',
        kicker: '01 · AI · 远程 MCP',
        title: '跟 AI 说一句，笔记落进 Motely。',
        body: '服务端暴露一个最小权限的远程 MCP。助手可以新建笔记，继续改自己写下的那篇，或打开你单独发出的单篇协作链接。它读不了库里的其他笔记，删不了笔记，也进不了上锁笔记和保险库。授权按能力拆开，可以逐条吊销。MCP 令牌和主口令分开保存。AI 写下或改过的笔记会带上 #AI。',
        flow: [
          { title: '你', sub: '对 AI 说' },
          { title: '令牌', sub: '不是主口令' },
          { title: '笔记', sub: '只写入这一笔' },
        ],
        points: ['create_note', '单篇协作链接', '逐条吊销', '#AI'],
        aside: '把令牌交给助手，交不出整站权限。协作链接默认 24 小时过期，首次使用后绑定到当前令牌。',
      },
      {
        id: 'share',
        kicker: '02 · 笔记分享',
        title: '一条链接，读者不用登录。',
        body: '单篇笔记可以生成公开只读链接。附件只按这篇笔记引用的 sha256 放行，带不出库里的其他文件。可以设置过期时间，也可以随时撤销。',
        flow: [
          { title: '链接', sub: '读者免登录' },
          { title: 'sha256', sub: '附件单独放行' },
          { title: '收回', sub: '过期或撤销' },
        ],
        aside: '分享页渲染的是已经解密的正文。不要用它分享私密笔记或保险库条目。',
      },
      {
        id: 'family',
        kicker: '03 · 家庭空间',
        title: '需要时，再开一间家庭空间。',
        body: '默认仍是一个人用。打开之后，笔记、保险库、附件和中转文件都带 owner_id，服务端逐行核对。成员之间默认互不可见。可见性只有三档。',
        flow: [
          { title: 'private', sub: '仅自己' },
          { title: 'family_read', sub: '家人可读' },
          { title: 'family_edit', sub: '家人可改' },
        ],
        aside: '上锁笔记永远不参与共享，即使标成家人可见也不会泄露。邀请码以哈希入库，只用一次。',
      },
      {
        id: 'security',
        kicker: '04 · 私有部署',
        title: '数据留在你运行它的那台机器上。',
        body: '数据库是 SQLCipher。保险库和上锁笔记在客户端再加密，服务端只存密文。主推的接法是家里放全部数据和密钥，公网 VPS 只终结 HTTPS、转发 frp 隧道。那台 VPS 上没有数据库、没有附件、没有 storage.key。',
        flow: [
          { title: '家里', sub: '数据与密钥' },
          { title: 'VPS', sub: '无状态隧道' },
          { title: '客户端', sub: '保险库零知识' },
        ],
        points: ['SQLCipher', 'AES-256-GCM', 'storage.key'],
        aside: '这是主推架构。单台服务器直装时，加密库就在那台机器上。普通笔记是服务端持有密钥的落盘加密，不是端到端加密。',
      },
    ],
    moreKicker: '笔记本身',
    moreTitle: '写、收、藏、找，还在这台服务器上。',
    more: [
      {
        title: 'Markdown',
        body: 'CodeMirror 6，编辑和预览切换。保存带版本历史和回收站，也能导出兼容 Obsidian 的 Markdown。',
      },
      {
        title: '中文全文检索',
        body: 'SQLite FTS5 分字索引。⌘K / Ctrl+K 可以组合 #标签、in:笔记本、has:image、has:file、is:pinned。',
      },
      {
        title: '零知识保险库',
        body: '条目在浏览器里用 PBKDF2 和 AES-256-GCM（带 AAD）加密后再上传。笔记里可以用 secret: 引用。',
      },
      {
        title: '文件中转站',
        body: '手机、平板和电脑互传，不经过第三方网盘。分片校验 SHA-256，默认 7 天后过期。',
      },
      {
        title: '离线与同步',
        body: '浏览器带 PWA。桌面客户端断网只读、联网再补发。多端按 sync_seq 增量同步。',
      },
    ],
    securityKicker: '安全边界',
    securityTitle: '公网那台机器不存笔记。',
    securityLead:
      '家里的 Mac 或 Linux 保存 motely.db、附件和密钥。公网 VPS 只做 Caddy 或 Nginx，加上 frps。隧道由家里主动连出，Motely 只监听 127.0.0.1。如果你改成单台服务器直装，加密数据库就在那台机器上：它仍然是你的，只是不再是「公网无数据」。',
    layers: [
      {
        n: '01',
        title: '落盘',
        body: 'motely.db 使用 SQLCipher（AES-256）加密整库。附件按 SHA-256 分桶，流式分块 AES-256-GCM。密钥在 storage.key，或由 MOTELY_STORAGE_KEY 注入，不写入数据库。',
      },
      {
        n: '02',
        title: '零知识',
        body: '保险库条目和上锁笔记在客户端用 PBKDF2 与 AES-256-GCM（带 AAD）加密后再上传。服务端拿不到主密语，也看不到这些明文。每条保险库保留 5 次密文历史。',
      },
      {
        n: '03',
        title: '通路',
        body: '主推家里的 frpc 主动连出，隧道走 TLS。Motely 不监听公网网卡。公网侧是 Caddy 或 Nginx 加上 frps，只负责 HTTPS 和转发。',
      },
      {
        n: '04',
        title: '入口',
        body: '访问口令用 Argon2id 保存，登录失败会退避。可以加 TOTP、6 位配对码和 10 个一次性恢复码。首次启动时终端打印 15 分钟有效的 SETUP TOKEN。改口令、开关 TOTP、吊销设备和恢复备份之前，要再验一次口令。',
      },
    ],
    archTitle: '一次请求经过哪里',
    arch: [
      {
        zone: '你的设备',
        title: '浏览器、桌面客户端',
        body: '会话留在本地。保险库明文只在解锁之后出现在这台设备上。',
      },
      {
        zone: '公网 · 无状态',
        title: 'Caddy 或 Nginx，加上 frps',
        body: '负责 HTTPS 和加密转发。这里没有 motely.db，没有附件，也没有密钥。',
      },
      {
        zone: '家里 · 全部数据',
        title: 'Motely 与一个加密目录',
        body: 'motely.db（SQLCipher）、attachments/（AES-256-GCM）、storage.key，以及 backups/ 里的 age 或 MBK2 快照。',
      },
    ],
    honestTitle: '边界，写在这里',
    honest: [
      '主推架构里，公网 VPS 不存笔记。单台服务器直接安装时，SQLCipher 数据库在那台机器上，请把它当成你要自己守护的主机。',
      '普通笔记是服务端持有密钥的落盘加密，不是端到端加密。零知识覆盖的是保险库和上锁笔记。',
      '公开分享页渲染的是已经解密的正文。不要用它分享私密笔记或保险库条目。',
      '丢掉 storage.key，数据库和附件都解不开。请离线保管这把密钥、恢复码，以及 age 备份私钥。',
      '远程 MCP 按能力授权，令牌和主口令隔离，可以逐条吊销。它不能搜索其他笔记、不能删除，也不能打开上锁笔记和保险库。桌面更新包用 minisign 签名，签名不对就拒绝安装。',
    ],
    serverKicker: '私有部署 · 服务端',
    serverTitle: '要自己托管的是服务端。',
    serverLead:
      '笔记、附件和 storage.key 在服务端的数据目录里。客户端只是连上去的壳，安装包在下一节。服务端只写两条路：macOS 用 launchd，Linux 用 install.sh、Docker Compose，或可选的家里数据加 VPS 穿透。',
    servers: [
      {
        id: 'macos',
        role: 'macOS · launchd',
        name: 'macOS 服务器',
        summary:
          '适合 Mac mini 这类一直开着的 Mac。在仓库里执行 deploy.sh：拉取代码、构建、签名、用 launchd 部署并做健康检查，失败会自动回滚。装好以后可以直接用 motely-deploy。',
        note: '默认数据目录 /data/Motely，监听 127.0.0.1:8080。可用 MOTELY_DATA_DIR 和 MOTELY_ADDR 覆盖。',
        snippets: [{ id: 'mac-deploy', label: 'deploy/deploy.sh', code: macSnippetZh }],
        links: [
          { ...serverLinksMac[0], label: 'deploy.sh' },
          { ...serverLinksMac[1], label: '部署说明' },
        ],
      },
      {
        id: 'linux',
        role: 'Linux · systemd / Docker',
        name: 'Linux 服务器',
        summary:
          '适合云主机，或家里的 Linux。install.sh 是交互式一条命令，支持 Debian、Ubuntu、RHEL、Alma、Rocky、Fedora、openSUSE，x86_64 和 arm64。已经在用容器，就用 Docker Compose。想让公网机器不碰数据，就走可选的 frp：VPS 只做 HTTPS 和隧道，笔记留在家里。',
        note: 'install.sh 会把数据放在这台 Linux 上。frp 那条路才是「家里存数据，VPS 无状态」。',
        snippets: [
          { id: 'linux-install', label: 'deploy/install.sh', code: linuxInstallZh },
          { id: 'linux-docker', label: 'deploy/docker-compose.yml', code: linuxDockerZh },
          { id: 'linux-frp', label: 'deploy/install-frp.sh', code: linuxFrpZh },
        ],
        links: [
          { ...serverLinksLinux[0], label: 'install.sh' },
          { ...serverLinksLinux[1], label: 'docker-compose.yml' },
          { ...serverLinksLinux[2], label: '内网穿透指南' },
        ],
      },
    ],
    copyLabel: '复制',
    copiedLabel: '已复制',
    downloadKicker: '客户端',
    downloadTitle: '下载安装包，连上你的服务器。',
    downloadLead:
      '当前发布是 v1.1.1。下面每个链接都指向这一版的文件。服务端不在这里安装，部署方式在上一节。应用商店还没有这些包，所以这里只放 GitHub Releases。',
    releaseTagLabel: '发布页 v1.1.1',
    releaseAllLabel: '全部发布',
    clients: [
      {
        name: 'macOS',
        summary: 'Apple 芯片与 Intel',
        files: [
          { label: 'Apple 芯片', file: 'motely-client-1.1.1-macos-arm64.dmg' },
          { label: 'Intel', file: 'motely-client-1.1.1-macos-x64.dmg' },
        ],
        note: '若打开时提示「Motely.app 已损坏，无法打开」，安装包并没有坏。这一版 .dmg 还没有 Developer ID 签名和公证，浏览器下载还会带上隔离属性，Apple 芯片上更常见。拖进「应用程序」后执行第一条，再打开。应用还在磁盘映像里时用第二条。签名和公证是以后发布才会做的，这一版没有。',
        commands: [
          'sudo xattr -cr /Applications/Motely.app',
          'sudo xattr -cr "/Volumes/Motely/Motely.app"',
        ],
      },
      {
        name: 'Windows',
        summary: 'x64 桌面安装包',
        files: [
          { label: '安装程序', file: 'motely-client-1.1.1-windows-x64-setup.exe' },
          { label: 'MSI', file: 'motely-client-1.1.1-windows-x64.msi' },
        ],
      },
      {
        name: 'Linux',
        summary: '桌面 amd64',
        files: [
          { label: 'AppImage', file: 'motely-client-1.1.1-linux-amd64.AppImage' },
          { label: 'deb', file: 'motely-client-1.1.1-linux-amd64.deb' },
        ],
      },
      {
        name: 'Android',
        summary: 'APK，自行安装',
        files: [{ label: 'APK', file: 'motely-client-1.1.1-android.apk' }],
      },
    ],
    webKicker: '浏览器也是客户端',
    webTitle: '对着你自己的服务器打开网页。',
    webBody:
      '不必先装客户端。桌面是三栏工作区，宽度不超过 900px 时改成笔记列表和编辑器的全屏切换，并带 PWA。演示站可以先看界面。要让笔记留在自己手里，还是得把服务端部署到你的机器上。',
    webDemo: '打开演示',
    phoneAlt: 'Motely Web 客户端在手机宽度下的笔记列表',
    phoneCaption: '390px · 手机浏览器',
    deferred: [
      {
        name: 'iOS',
        body: '这一版没有 iOS 安装包，也不作为主下载。Tauri 工程在 apps/client，上架之前不放商店徽章。',
        href: clientRepoUrl,
        hrefLabel: '查看 apps/client',
      },
      {
        name: 'HarmonyOS',
        body: '鸿蒙壳是 ArkTS 和 ArkWeb 工程，凭据进 AssetStoreKit。v1.1.1 发布页没有已签名安装包，签好之后再侧载。这里不放商店徽章。',
        href: harmonyUrl,
        hrefLabel: '查看鸿蒙工程说明',
      },
    ],
    downloadNote: '桌面更新包用 minisign 签名，签名不对就拒绝安装。若以后某个文件名有变，以 GitHub Releases 上的附件为准。',
    ossKicker: '开源',
    ossTitle: 'MIT。CuakerLab 出品。',
    ossBody:
      'Motely 由 CuakerLab（歘客实验室）出品，协议是 MIT。服务端是 Rust 与 Axum，Web 端是 React 与 Vite，桌面和 Android 客户端是 Tauri 2，鸿蒙壳是 ArkTS 工程。欢迎提 Issue 和 Pull Request。',
    ossStar: '在 GitHub 上 Star',
    ossMeta: ['MIT License', 'Rust + Axum', 'SQLCipher', 'Tauri 2', '远程 MCP'],
    sponsorKicker: '爱发电',
    sponsorTitle: '如果它帮你把笔记留在了自己手里。',
    sponsorLead: '开发在爱发电上支持。点进去就是维护者的主页。',
    sponsorCta: '去爱发电支持',
    sponsorHost: 'ifdian.net/a/cuakerlab',
    footerBlurb: '开源、自托管的私人笔记。数据留在你运行服务端的那台机器上。',
    footerColumns: [
      {
        title: '产品',
        links: [
          { href: '#highlights', label: '能力' },
          { href: '#security', label: '安全' },
          { href: '#download', label: '客户端' },
          { href: afdianUrl, label: '爱发电', external: true },
        ],
      },
      {
        title: '部署',
        links: [
          { href: '#server', label: '服务端' },
          { href: '#server-macos', label: 'macOS 服务器' },
          { href: '#server-linux', label: 'Linux 服务器' },
          { href: `${readmeUrl}#部署方案`, label: '部署文档', external: true },
        ],
      },
      {
        title: '项目',
        links: [
          { href: repoUrl, label: 'GitHub', external: true },
          { href: releaseTagUrl, label: 'v1.1.1', external: true },
          { href: licenseUrl, label: 'MIT 协议', external: true },
          { href: 'https://github.com/cuakerlab/Motely/blob/main/CHANGELOG.md', label: '更新日志', external: true },
        ],
      },
    ],
    copyright: '© 2026 CuakerLab',
  },
  en: {
    lang: 'en',
    htmlLang: 'en',
    ogLocale: 'en_US',
    path: 'en/',
    switchHref: '',
    switchLabel: '中文',
    switchAria: 'Switch to Simplified Chinese',
    title: 'Motely — self-hosted private notes, with a minimal-permission MCP',
    description:
      'Motely is an open-source, self-hosted private notebook. A remote MCP lets an AI capture notes without your passphrase. Public links need no login. Family sharing is optional. SQLCipher at rest, and a zero-knowledge vault on the client. The data stays on your server.',
    skip: 'Skip to content',
    menuOpen: 'Open menu',
    menuClose: 'Close menu',
    nav: navEn,
    demo: 'Try the demo',
    source: 'Source',
    themeToDark: 'Dark',
    themeToLight: 'Light',
    heroKicker: 'Open source · MIT · Self-hosted',
    heroTitle: 'Your own notes server.\nThe AI only writes what you allow.',
    heroLead:
      'Motely is a self-hosted private notebook. Run the server on a Mac or a Linux machine you control, and use the clients to read and write. A minimal-permission MCP lets an assistant capture notes without your passphrase. Share a public link when a page should be readable without login. The family space stays off until you open it, and locked notes are never shared.',
    heroPrimary: 'Try the demo',
    heroDownload: 'Download',
    heroDeploy: 'Deploy the server',
    heroPoints: [
      { title: 'MCP capture', body: 'The AI writes. It does not get the passphrase.' },
      { title: 'Public sharing', body: 'No login for readers. Attachments by sha256.' },
      { title: 'Family space', body: 'Optional. Locked notes are never shared.' },
      { title: 'Private deploy', body: 'Notes at home. The VPS is a tunnel.' },
    ],
    shotAlt: 'Motely web client workspace: notebooks on the left, a note list in the middle, and an open Markdown note on the right',
    shotCaption: 'Web client · sample notes · the app UI is Simplified Chinese',
    shotBadge: 'MCP · not your passphrase',
    highlightsKicker: 'Four things first',
    highlightsTitle: 'Capture, share, household, and where the data actually sits.',
    highlightsLead: 'Each of these is implemented in the server in this repository. The encryption boundary is on the card, not in a footnote.',
    highlights: [
      {
        id: 'mcp',
        kicker: '01 · AI · Remote MCP',
        title: 'Tell your AI. The note lands in Motely.',
        body: 'The server exposes a remote MCP with a small surface. An agent can create a note, keep editing notes it created, or open a single note you explicitly grant. It cannot search the rest of the library, delete notes, or open locked notes and the vault. Grants are capability-scoped and revoked one by one. The MCP token is not your passphrase. Notes the agent creates or edits are tagged #AI.',
        flow: [
          { title: 'You', sub: 'Say it' },
          { title: 'Token', sub: 'Not the passphrase' },
          { title: 'Note', sub: 'Only this one' },
        ],
        points: ['create_note', 'Per-note grant', 'Revoke one by one', '#AI'],
        aside: 'Handing over the token does not hand over the account. A collaboration link expires in 24 hours by default and binds to the first token that uses it.',
      },
      {
        id: 'share',
        kicker: '02 · Sharing',
        title: 'A public link. Readers don’t log in.',
        body: 'A note can have a read-only link. Attachments on that page are served only by the sha256 that note references, so the rest of the library stays put. Set an expiry, or revoke the link when you want it gone.',
        flow: [
          { title: 'Link', sub: 'No login' },
          { title: 'sha256', sub: 'That file only' },
          { title: 'Revoke', sub: 'Expiry, or now' },
        ],
        aside: 'The shared page is decrypted text. Don’t use it for a locked note or a vault item.',
      },
      {
        id: 'family',
        kicker: '03 · Household',
        title: 'A family space, only if you turn it on.',
        body: 'Motely stays single-owner until you enable it. Notes, vault items, attachments, and drop files then carry an owner_id, and the server checks every row. Members do not see each other by default. Visibility has three settings.',
        flow: [
          { title: 'private', sub: 'Only you' },
          { title: 'family_read', sub: 'Family can read' },
          { title: 'family_edit', sub: 'Family can edit' },
        ],
        aside: 'Locked notes are never shared, even if marked visible to the family. Invite codes are stored as a hash and work once.',
      },
      {
        id: 'security',
        kicker: '04 · Private deploy',
        title: 'The data stays on hardware you run.',
        body: 'The database is SQLCipher. The vault and locked notes are encrypted again on the client, and the server stores ciphertext. The preferred setup keeps every note and key at home. A public VPS only terminates HTTPS and forwards an frp tunnel: no database, no attachments, no storage.key.',
        flow: [
          { title: 'Home', sub: 'Notes and keys' },
          { title: 'VPS', sub: 'Stateless tunnel' },
          { title: 'Client', sub: 'Zero-knowledge vault' },
        ],
        points: ['SQLCipher', 'AES-256-GCM', 'storage.key'],
        aside: 'That split is the preferred architecture. A single-server install keeps the encrypted database on that machine. Ordinary notes are encrypted at rest with a server-held key. They are not end-to-end encrypted.',
      },
    ],
    moreKicker: 'The notebook',
    moreTitle: 'Write, keep, lock, and find — still on this server.',
    more: [
      {
        title: 'Markdown',
        body: 'CodeMirror 6, with edit and preview. History, trash, and an Obsidian-compatible Markdown export are included.',
      },
      {
        title: 'CJK search',
        body: 'SQLite FTS5 with a per-character Chinese index. ⌘K / Ctrl+K combines #tag, in:notebook, has:image, has:file, and is:pinned.',
      },
      {
        title: 'Zero-knowledge vault',
        body: 'Items are encrypted in the browser with PBKDF2 and AES-256-GCM plus AAD before upload. Notes can reference one with secret:.',
      },
      {
        title: 'Drop transfer',
        body: 'Move files between phone, tablet, and desktop without a third-party drive. Chunks are checked with SHA-256. The default expiry is seven days.',
      },
      {
        title: 'Offline and sync',
        body: 'The browser ships a PWA. The desktop client stays read-only offline and flushes the queue later. Devices sync with sync_seq.',
      },
    ],
    securityKicker: 'Security boundary',
    securityTitle: 'The public machine stores no notes.',
    securityLead:
      'A Mac or Linux machine at home keeps motely.db, the attachments, and the keys. The public VPS runs Caddy or Nginx plus frps. The tunnel dials out from home, and Motely listens on 127.0.0.1. If you install onto a single server instead, the encrypted database lives on that machine: it is still yours, and it is no longer an empty public hop.',
    layers: [
      {
        n: '01',
        title: 'At rest',
        body: 'motely.db is SQLCipher (AES-256). Attachments are content-addressed by SHA-256 and stored as chunked AES-256-GCM. The key sits in storage.key, or is injected with MOTELY_STORAGE_KEY. It is not inside the database.',
      },
      {
        n: '02',
        title: 'Zero knowledge',
        body: 'Vault items and locked notes are encrypted on the client with PBKDF2 and AES-256-GCM plus AAD before upload. The server never sees the passphrase or that plaintext. Each vault item keeps five ciphertext revisions.',
      },
      {
        n: '03',
        title: 'Path',
        body: 'In the preferred setup, frpc dials out from home over TLS. Motely is not bound to a public interface. The public side is Caddy or Nginx plus frps: HTTPS and a forward.',
      },
      {
        n: '04',
        title: 'Door',
        body: 'The passphrase is stored with Argon2id, and failures back off. Optional TOTP, a 6-digit pairing code, and 10 one-time recovery codes. First boot prints a SETUP TOKEN that lasts 15 minutes. Changing the passphrase, TOTP, devices, or restoring a backup requires the passphrase again.',
      },
    ],
    archTitle: 'Where a request goes',
    arch: [
      {
        zone: 'Your device',
        title: 'Browser and desktop client',
        body: 'The session stays local. Vault plaintext exists only on this device, after you unlock it.',
      },
      {
        zone: 'Public · stateless',
        title: 'Caddy or Nginx, plus frps',
        body: 'HTTPS and an encrypted forward. No motely.db, no attachments, no keys.',
      },
      {
        zone: 'Home · all of the data',
        title: 'Motely and one encrypted directory',
        body: 'motely.db (SQLCipher), attachments/ (AES-256-GCM), storage.key, and age or MBK2 snapshots in backups/.',
      },
    ],
    honestTitle: 'The boundary, stated here',
    honest: [
      'In the preferred architecture the public VPS stores no notes. A single-server install keeps the SQLCipher database on that machine. Treat that host as equipment you have to defend.',
      'Ordinary notes are encrypted at rest with a key the server holds. They are not end-to-end encrypted. Zero knowledge covers the vault and locked notes.',
      'A public share renders decrypted text. Don’t use it for a locked note or a vault item.',
      'If storage.key is lost, the database and attachments cannot be decrypted. Keep that key, the recovery codes, and the age backup key offline.',
      'Remote MCP access is granted per capability. The token is isolated from the passphrase and can be revoked one grant at a time. It cannot search other notes, delete them, or open locked notes and the vault. Desktop updates are minisign-signed and rejected when the signature does not match.',
    ],
    serverKicker: 'Private deploy · Server',
    serverTitle: 'The thing you self-host is the server.',
    serverLead:
      'Notes, attachments, and storage.key live in the server’s data directory. Clients are the shell that connects to it — those downloads are in the next section. The server has two paths: macOS with launchd, and Linux with install.sh, Docker Compose, or an optional home-plus-VPS tunnel.',
    servers: [
      {
        id: 'macos',
        role: 'macOS · launchd',
        name: 'macOS server',
        summary:
          'A good fit for a Mac that stays on, such as a Mac mini. From the repo, deploy.sh pulls, builds, signs, installs a launchd service, and checks health. If the check fails, it rolls back. After --install you can run motely-deploy from anywhere.',
        note: 'The default data directory is /data/Motely. It listens on 127.0.0.1:8080. Override either with MOTELY_DATA_DIR or MOTELY_ADDR.',
        snippets: [{ id: 'mac-deploy', label: 'deploy/deploy.sh', code: macSnippetEn }],
        links: serverLinksMac,
      },
      {
        id: 'linux',
        role: 'Linux · systemd / Docker',
        name: 'Linux server',
        summary:
          'A cloud VM, or a Linux machine at home. install.sh is one interactive command for Debian, Ubuntu, RHEL, Alma, Rocky, Fedora, and openSUSE, on x86_64 and arm64. If you already use containers, use Docker Compose. To keep the public machine away from the data, use the optional frp path: the VPS only does HTTPS and the tunnel, and the notes stay at home.',
        note: 'install.sh stores the data on that Linux machine. The frp path is the one where home holds the data and the VPS stays stateless.',
        snippets: [
          { id: 'linux-install', label: 'deploy/install.sh', code: linuxInstallEn },
          { id: 'linux-docker', label: 'deploy/docker-compose.yml', code: linuxDockerEn },
          { id: 'linux-frp', label: 'deploy/install-frp.sh', code: linuxFrpEn },
        ],
        links: serverLinksLinux,
      },
    ],
    copyLabel: 'Copy',
    copiedLabel: 'Copied',
    downloadKicker: 'Clients',
    downloadTitle: 'Download a client. Point it at your server.',
    downloadLead:
      'The current release is v1.1.1. Every link below is a file from that release. The server is not installed from this list — that is the previous section. These packages are on GitHub Releases, not in an app store.',
    releaseTagLabel: 'Release v1.1.1',
    releaseAllLabel: 'All releases',
    clients: [
      {
        name: 'macOS',
        summary: 'Apple silicon and Intel',
        files: [
          { label: 'Apple silicon', file: 'motely-client-1.1.1-macos-arm64.dmg' },
          { label: 'Intel', file: 'motely-client-1.1.1-macos-x64.dmg' },
        ],
        note: 'If macOS says “Motely.app is damaged and can’t be opened. You should move it to the Trash,” the package is not corrupt. This .dmg is not Developer ID signed or notarized, and browsers add a quarantine attribute. It shows up most often on Apple silicon. After dragging Motely.app to Applications, run the first command, then open it. Use the second path if the app is still on the mounted volume. Signing and notarization come in a later release; this build does not have them.',
        commands: [
          'sudo xattr -cr /Applications/Motely.app',
          'sudo xattr -cr "/Volumes/Motely/Motely.app"',
        ],
      },
      {
        name: 'Windows',
        summary: 'x64 desktop installers',
        files: [
          { label: 'Setup', file: 'motely-client-1.1.1-windows-x64-setup.exe' },
          { label: 'MSI', file: 'motely-client-1.1.1-windows-x64.msi' },
        ],
      },
      {
        name: 'Linux',
        summary: 'Desktop amd64',
        files: [
          { label: 'AppImage', file: 'motely-client-1.1.1-linux-amd64.AppImage' },
          { label: 'deb', file: 'motely-client-1.1.1-linux-amd64.deb' },
        ],
      },
      {
        name: 'Android',
        summary: 'APK, sideload',
        files: [{ label: 'APK', file: 'motely-client-1.1.1-android.apk' }],
      },
    ],
    webKicker: 'The browser is a client too',
    webTitle: 'Open your own server in a browser.',
    webBody:
      'You don’t have to install a client first. Desktop width is a three-column workspace. At 900px and below it becomes a full-screen list and editor, with a PWA shell. The demo is a place to look at the UI. The notes are yours once the server runs on your machine.',
    webDemo: 'Open the demo',
    phoneAlt: 'Motely web client note list at phone width',
    phoneCaption: '390px · phone browser',
    deferred: [
      {
        name: 'iOS',
        body: 'This release has no iOS installer, and iOS is not a primary download. The Tauri project lives in apps/client. There is no store badge while it is unpublished.',
        href: clientRepoUrl,
        hrefLabel: 'View apps/client',
      },
      {
        name: 'HarmonyOS',
        body: 'The HarmonyOS shell is an ArkTS and ArkWeb project, with credentials in AssetStoreKit. The v1.1.1 release has no signed package. Sideload comes later, when a signed build exists. There is no store badge here.',
        href: harmonyUrl,
        hrefLabel: 'View the HarmonyOS notes',
      },
    ],
    downloadNote:
      'Desktop updates must match a minisign signature or they are refused. If a filename changes later, the files attached to GitHub Releases are the source of truth.',
    ossKicker: 'Open source',
    ossTitle: 'MIT. Made by CuakerLab.',
    ossBody:
      'Motely is made by CuakerLab and licensed under MIT. The server is Rust and Axum, the web client is React and Vite, desktop and Android clients are Tauri 2, and the HarmonyOS shell is an ArkTS project. Issues and pull requests are welcome.',
    ossStar: 'Star on GitHub',
    ossMeta: ['MIT License', 'Rust + Axum', 'SQLCipher', 'Tauri 2', 'Remote MCP'],
    sponsorKicker: 'Afdian',
    sponsorTitle: 'If it kept your notes on hardware you control.',
    sponsorLead: 'Development is supported on Afdian. The link goes to the maintainer’s page.',
    sponsorCta: 'Support on Afdian',
    sponsorHost: 'ifdian.net/a/cuakerlab',
    footerBlurb: 'Open-source, self-hosted private notes. The data stays on the machine that runs the server.',
    footerColumns: [
      {
        title: 'Product',
        links: [
          { href: '#highlights', label: 'Product' },
          { href: '#security', label: 'Security' },
          { href: '#download', label: 'Clients' },
          { href: afdianUrl, label: 'Afdian', external: true },
        ],
      },
      {
        title: 'Deploy',
        links: [
          { href: '#server', label: 'Server' },
          { href: '#server-macos', label: 'macOS server' },
          { href: '#server-linux', label: 'Linux server' },
          { href: `${readmeUrl}#部署方案`, label: 'Deploy docs', external: true },
        ],
      },
      {
        title: 'Project',
        links: [
          { href: repoUrl, label: 'GitHub', external: true },
          { href: releaseTagUrl, label: 'v1.1.1', external: true },
          { href: licenseUrl, label: 'MIT license', external: true },
          { href: 'https://github.com/cuakerlab/Motely/blob/main/CHANGELOG.md', label: 'Changelog', external: true },
        ],
      },
    ],
    copyright: '© 2026 CuakerLab',
  },
};
