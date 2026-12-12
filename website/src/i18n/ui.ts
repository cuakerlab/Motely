import { aiInstallPromptEn, aiInstallPromptZh } from './ai-install-prompt';

export const repoUrl = 'https://github.com/cuakerlab/Motely';
export const releasesUrl = 'https://github.com/cuakerlab/Motely/releases';
export const releaseTagUrl = 'https://github.com/cuakerlab/Motely/releases/tag/v1.1.1';
export const licenseUrl = 'https://github.com/cuakerlab/Motely/blob/main/LICENSE';
export const harmonyUrl = 'https://github.com/cuakerlab/Motely/blob/main/apps/harmony/README.md';
export const clientRepoUrl = 'https://github.com/cuakerlab/Motely/tree/main/apps/client';
export const cuakerLabUrl = 'https://github.com/cuakerlab';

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

export type FeatureId =
  | 'markdown'
  | 'search'
  | 'vault'
  | 'drop'
  | 'share'
  | 'sync'
  | 'family'
  | 'backup';

export interface FeatureItem {
  id: FeatureId;
  n: string;
  eyebrow: string;
  title: string;
  body: string;
  points: string[];
  diagramCaption: string;
  tokens?: string[];
}

export interface DeployMethod {
  id: 'frp' | 'linux' | 'macos' | 'docker';
  label: string;
  badge?: string;
  summary: string;
  fileLabel: string;
  code: string;
  tip: string;
}

export interface RequirementTier {
  id: 'min' | 'rec';
  kicker: string;
  title: string;
  rows: { label: string; value: string }[];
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
  features: FeatureItem[];
  previewKicker: string;
  previewTitle: string;
  previewLead: string;
  darkAlt: string;
  darkCaption: string;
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
  requirementsTitle: string;
  requirementsLead: string;
  requirementsTiers: RequirementTier[];
  requirementsNotes: string[];
  deployFlowTitle: string;
  deployFlowLead: string;
  deployMethodsLabel: string;
  deployMethods: DeployMethod[];
  copyLabel: string;
  copiedLabel: string;
  aiInstallKicker: string;
  aiInstallTitle: string;
  aiInstallLead: string;
  aiInstallNote: string;
  aiInstallFileLabel: string;
  aiInstallCopy: string;
  aiInstallPrompt: string;
  hostLinks: LinkItem[];
  downloadKicker: string;
  downloadTitle: string;
  downloadLead: string;
  releaseTagLabel: string;
  releaseAllLabel: string;
  clients: ClientPlatform[];
  deferred: DeferredClient[];
  downloadNote: string;
  ossKicker: string;
  ossTitle: string;
  ossBody: string;
  ossStar: string;
  ossMeta: string[];
  footerBlurb: string;
  footerColumns: { title: string; links: LinkItem[] }[];
  copyright: string;
}

const navZh: LinkItem[] = [
  { href: '#features', label: '核心功能' },
  { href: '#security', label: '安全架构' },
  { href: '#deploy', label: '部署流程' },
  { href: '#download', label: '多端下载' },
];

const navEn: LinkItem[] = [
  { href: '#features', label: 'Features' },
  { href: '#security', label: 'Security' },
  { href: '#deploy', label: 'Deploy' },
  { href: '#download', label: 'Download' },
];

const frpCodeZh = `# 第 1 步：在公网 VPS 执行，向导选 1) 公网 VPS 服务端（自动配 Caddy HTTPS + frps）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh

# 第 2 步：在家里内网 Linux 设备执行，向导选 2) 家里内网电脑（顺带安装 Motely 与每日热备）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh

# 后续一键升级（自动备份 -> 替换 -> 健康检查 -> 失败自动回滚）
sudo motely-update`;

const frpCodeEn = `# Step 1: On the public VPS, choose 1) Public VPS server (sets up Caddy HTTPS + frps)
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh

# Step 2: On your home Linux box, choose 2) Home LAN machine (also installs Motely & daily backup)
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh

# Later one-command upgrade (auto-backup -> swap -> health check -> rollback on failure)
sudo motely-update`;

const linuxCodeZh = `# 交互式安装向导（支持 Debian/Ubuntu/RHEL/Rocky/Fedora/openSUSE，amd64 & arm64）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh

# 国内服务器加速访问 GitHub 可附加代理前缀
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --github-proxy https://ghfast.top/

# 后续一键升级与运维
sudo motely-update --check
sudo motely-update`;

const linuxCodeEn = `# Interactive installer (Debian/Ubuntu/RHEL/Rocky/Fedora/openSUSE, amd64 & arm64)
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh

# Optional mirror prefix if GitHub access is slow
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --github-proxy https://ghfast.top/

# Check for updates & upgrade with automatic rollback
sudo motely-update --check
sudo motely-update`;

const macCodeZh = `# Mac mini / launchd
# 拉取最新代码 → 构建 → 签名 → 部署 → 重启 → 健康检查 → 失败自动回滚
./deploy/deploy.sh

# 安装为全局命令（~/.local/bin，无需 sudo）
./deploy/deploy.sh --install
motely-deploy

./deploy/deploy.sh --status
./deploy/deploy.sh --backup-only`;

const macCodeEn = `# Mac mini / launchd
# pull → build → sign → deploy → restart → health check → roll back on failure
./deploy/deploy.sh

# Install a global command into ~/.local/bin (no sudo)
./deploy/deploy.sh --install
motely-deploy

./deploy/deploy.sh --status
./deploy/deploy.sh --backup-only`;

const dockerCodeZh = `cd deploy
# 默认仅监听 127.0.0.1:8080，数据持久化在命名卷 motely_data
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# 同时启动内置 Caddy 自动签发 HTTPS 证书
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build`;

const dockerCodeEn = `cd deploy
# Listens on 127.0.0.1:8080 by default; data lives in the motely_data named volume
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# Also start bundled Caddy to issue HTTPS certificates automatically
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build`;

export const copy: Record<'zh' | 'en', Copy> = {
  zh: {
    lang: 'zh',
    htmlLang: 'zh-CN',
    ogLocale: 'zh_CN',
    path: '',
    switchHref: 'en/',
    switchLabel: 'EN',
    switchAria: '切换到英文',
    title: 'Motely — 数据留在家里的私人加密笔记与密码金库',
    description:
      'Motely（私笺）是开源自托管加密笔记本。专注写（Markdown）、收（加密附件与文件中转）、藏（零知识密码保险库）、找（中文全文检索），主推家里内网存数据 + 公网无状态穿透。',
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
    heroKicker: '开源加密笔记本 · MIT · 单二进制自托管',
    heroTitle: '数据留在家里的\n私人加密笔记与金库。',
    heroLead:
      'Motely（私笺）不是公共云笔记，也没有复杂臃肿的团队流程。一个 Rust 单二进制搞定「写 · 收 · 藏 · 找」：Markdown 书写、加密附件与跨端文件中转、零知识密码保险库、中文全文检索。默认专为你一人使用，也支持按需开启协作空间。',
    heroPrimary: '试用演示',
    heroSecondary: '查看部署流程',
    shotAlt: 'Motely Web 客户端的笔记工作区：左侧笔记本，中间笔记列表，右侧打开的 Markdown 笔记',
    shotCaption: 'Web 客户端真实界面 · 支持中英双语与深浅色主题',
    values: [
      { n: '01', title: '一库侍一主', body: '默认只为一个人服务；协作空间按需开启，上锁私密笔记永远不参与共享。' },
      { n: '02', title: '单二进制落盘', body: '后端为单个 Rust 程序，笔记、附件与密钥全部收敛在一个 data/ 目录，无需外部数据库。' },
      { n: '03', title: '双层真加密', body: 'SQLCipher 全库 + 分块 AES-256-GCM 落盘；保险库与上锁笔记在浏览器本地端到端加密。' },
      { n: '04', title: '无状态公网入口', body: '推荐数据留在家里软路由或 NAS，公网 VPS 仅跑反代和加密隧道，不存任何笔记和密钥。' },
    ],
    verbsLabel: '只专注做好这四件事',
    verbs: [
      { word: '写', sub: 'Markdown · 版本防丢' },
      { word: '收', sub: '附件加密 · Drop 中转' },
      { word: '藏', sub: '零知识密码保险库' },
      { word: '找', sub: '中文单字全文检索' },
    ],
    featuresKicker: '核心功能全景',
    featuresTitle: '每一项能力，都围绕私密、好用与可控设计。',
    featuresLead: '不堆叠噱头功能。下面 8 个模块覆盖日常写作、检索、密码保管、跨端传输、分享与多成员协同的完整闭环。',
    features: [
      {
        id: 'markdown',
        n: '01',
        eyebrow: '写作与防丢失',
        title: 'Markdown 沉浸写作，版本可追溯、导出不绑定',
        body: '基于 CodeMirror 6 的编辑与即时预览体验，拖拽图片或文件自动加密并用 attachment://<sha256> 内联引用。多端同时编辑通过 base_version 乐观锁防止静默覆盖，哪怕误删也可从 30 天历史版本或回收站找回。',
        points: [
          '内置「暗房显影灯箱」，图片缩放浏览接近原生相册',
          '附件严格白名单隔离：仅位图内联预览，SVG/PDF/ZIP 等强制 sandbox 安全下载',
          '支持随时离线或在线导出兼容 Obsidian 目录结构的 Markdown 与 ZIP',
        ],
        diagramCaption: '图 01 · CodeMirror 6 双栏编辑预览、安全附件内联与版本追溯',
      },
      {
        id: 'search',
        n: '02',
        eyebrow: '中文全文检索',
        title: '1 个字也能搜到，⌘K 一步定位到行',
        body: '传统自建笔记搜中文经常“搜单字搜不到、搜短词漏结果”。Motely 基于 SQLite FTS5 构建中文分字索引，支持 1~N 字精确匹配并直接标出所在行号，按下 ⌘K 或 Ctrl+K 即可秒级筛选定位。',
        points: [
          '中文分字索引覆盖标题与正文，命中结果高亮并显示行号',
          '支持多条件语法组合过滤，快速收窄笔记本、附件类型与置顶状态',
          '上锁的私密笔记正文不进入服务端索引，守住零知识边界',
        ],
        diagramCaption: '图 02 · ⌘K 全局命令面板 · 中文分字高亮与语法过滤',
        tokens: ['#标签', 'in:笔记本', 'has:image', 'has:file', 'is:pinned'],
      },
      {
        id: 'vault',
        n: '03',
        eyebrow: '零知识加密',
        title: '密码保险库与私密笔记：服务器只见密文',
        body: '账号密码、API 密钥和敏感笔记在你的浏览器或客户端内用 PBKDF2 + AES-256-GCM（带 AAD）完成端到端加密后再上传。主密语不离开本机，服务端既拿不到钥匙，也看不到明文。',
        points: [
          '保险库每条记录自动保留 5 次密文历史版本与回收站，改错可回滚',
          '普通笔记正文中可通过 secret: 引用保险库条目，解锁后方能查看',
          '支持对单篇敏感笔记及附件单独上锁，与普通笔记物理隔离',
        ],
        diagramCaption: '图 03 · 浏览器本机加解密、服务端零知识存密文与 secret: 引用',
      },
      {
        id: 'drop',
        n: '04',
        eyebrow: '文件中转站 Drop',
        title: '手机电脑互传大文件，不经过第三方网盘',
        body: '随手把手机里的安装包、文档或截图甩给电脑，或从桌面端送文件到手机。自建中转站采用分片上传，逐片与合并全链路校验 SHA-256，网络抖动断掉后只需补传缺失分片。',
        points: [
          '支持断点续传、置顶、写备注以及默认 7 天 TTL 自动过期清理',
          '全端统一上传进度条反馈，传输过程明确可控，杜绝静默损坏',
          '中转文件与笔记加密附件支持一键双向互转，流转全程加密',
        ],
        diagramCaption: '图 04 · 分片 SHA-256 校验、断点续传与笔记附件双向流转',
      },
      {
        id: 'share',
        n: '05',
        eyebrow: '免登录公开分享',
        title: '对外发文章，只放行这一篇用到的附件',
        body: '想把某篇教程或中转文件发给朋友看，不必让他们注册账号。右键一键生成公开只读链接，外部访客仅能读取当前分享页面渲染后的内容与明确关联的附件，库里其他笔记丝毫不暴露。',
        points: [
          '附件按 sha256 精确白名单放行（/api/share/:token/a/:sha256），绝不越权泄露',
          '可设置链接有效期，并在设置面板集中查看和一键撤销全部历史分享',
          '中转站 Drop 同样支持独立的 /api/drop-share/:token 取件链接',
        ],
        diagramCaption: '图 05 · 公开分享闸门：单篇正文与关联附件精准放行',
      },
      {
        id: 'sync',
        n: '06',
        eyebrow: '全端协同与离线',
        title: '桌面与移动端 APP 同源协作，断网照样写',
        body: 'Web 端在桌面为三栏工作区，在手机浏览器自动切换为抽屉式全屏交互并自带 PWA 外壳；Tauri 2 桌面客户端与移动端 APP（当前为 HarmonyOS NEXT 原生壳）将凭据存入系统级安全硬件，支持增量同步与离线队列。',
        points: [
          'Tauri 2 桌面端：系统钥匙串快速解锁、⌥Space 全局呼出速记、断网只读与待发队列',
          '移动端 APP：HarmonyOS NEXT 原生壳以 ArkTS + ArkWeb 集成 AssetStoreKit 凭据保护与加密附件代理',
          '基于单调递增 sync_seq 游标双向增量同步，重连后自动合并并提示条目冲突',
        ],
        diagramCaption: '图 06 · Web / Tauri 桌面 / 移动端 APP 多端增量同步（sync_seq）',
      },
      {
        id: 'family',
        n: '07',
        eyebrow: '个人优先 · 协作空间',
        title: '默认只服务你一人；需要时也能安全开启协作空间',
        body: '个人版默认关闭多成员模式，保持极简纯粹。开启协作空间后，同一台主机上可服务伴侣、家人、朋友或小团队，数据按 owner_id 逐行严格隔离，既能在共享空间协作记录，又守住各自私密内容。',
        points: [
          '三档可见性：private（仅自己）/ family_read（成员只读）/ family_edit（成员可改）',
          '已上锁的私密笔记始终不参与共享；共享中转站支持成员间安全互传',
          '管理员生成一次性哈希邀请码（code_hash），用过即焚，支持重置口令与移除成员',
        ],
        diagramCaption: '图 07 · owner_id 行级隔离、三档可见性与一次性邀请码',
      },
      {
        id: 'backup',
        n: '08',
        eyebrow: '加密热备与远程 MCP',
        title: '单目录好备份，连 AI 协作也有最小权限锁',
        body: '全部状态都在一个 data/ 目录内。通过设置页二次验证即可生成包含数据库与全部密文附件的 .motelybak（MBK2）热备并支持原子恢复；远程 MCP 则按细粒度能力单独授权，用完即撤。',
        points: [
          '基于 SQLite VACUUM INTO 的每日定时热备，支持 age 公钥或独立口令加密',
          '跨机恢复自动留底 pre-restore-*.db 并校验存储密钥，避免误操作覆盖数据',
          '远程 MCP 会话与主口令严格隔离，可按单项能力授予并逐条随时吊销',
        ],
        diagramCaption: '图 08 · 单目录加密热备（MBK2 / age）与能力级 MCP 授权隔离',
      },
    ],
    previewKicker: '真实客户端画面',
    previewTitle: '深浅随心，桌面与手机打开的是同一套真界面。',
    previewLead: '不拿渲染图充数——下面是本仓库 Web 客户端实际运行的深色桌面端与 390px 移动端画面，原生支持简体中文与英文即时切换。',
    darkAlt: 'Motely Web 客户端的深色笔记工作区',
    darkCaption: '深色模式 · 桌面三栏工作区（真实 Web UI）',
    phoneAlt: 'Motely Web 客户端在手机宽度下的笔记列表',
    phoneCaption: '390px 窄屏 · 自动抽屉与全屏切换（真实 Web UI）',
    securityKicker: '四层安全纵深',
    securityTitle: '数据留在家里。公网那台机器只做“瞎子通道”。',
    securityLead:
      '普通自建笔记把数据库直接放在公网 VPS 上；Motely 主推「家里存数据 + 公网无状态穿透」——即使公网 VPS 停服、重置或被攻破，上面也没有你的数据库、附件和任何密钥。',
    layers: [
      { n: '01', title: '落盘静态防拖库', body: 'SQLCipher（AES-256）全库加密 motely.db；附件按 SHA-256 分桶并以流式分块 AES-256-GCM 加密，密钥存于独立 storage.key，不写入数据库。' },
      { n: '02', title: '客户端零知识加密', body: '密码保险库条目与单篇上锁笔记在浏览器或客户端本地完成 PBKDF2 + AES-256-GCM + AAD 加密，服务端只负责保管密文。' },
      { n: '03', title: 'TLS 隧道隔离公网', body: '家里的 frpc 主动向外发起 TLS 穿透连接到公网 frps。Motely 服务端仅监听 127.0.0.1:8080，不直接暴露公网端口，也无需家庭公网 IP。' },
      { n: '04', title: '自适应认证与审计', body: '首次启动生成 15 分钟有效 SETUP TOKEN；口令用 Argon2id 存储并带防爆破退避；支持 TOTP、6 位配对码 + 4 Emoji 校验、10 个恢复码与敏感操作二次验证（Step-up）。' },
    ],
    archTitle: '数据与风险边界',
    arch: [
      { zone: '你的终端', title: '浏览器、Tauri 桌面端、移动端 APP', body: '会话凭据与本地缓存留在本机；保险库与上锁笔记的明文仅在解锁后短暂存在于设备内存中。' },
      { zone: '公网 · 完全无状态', title: 'Caddy / Nginx 反代 + frps 服务端', body: '仅处理域名 HTTPS 证书与加密隧道转发。无数据库、无附件、无 storage.key、无用户口令。' },
      { zone: '家里内网 · 唯一数据源', title: 'frpc + Motely + 单一加密 data/ 目录', body: '容纳 motely.db、加密 attachments/、storage.key 与每日 age/MBK2 加密快照，方便冷热双备。' },
    ],
    honestTitle: '把安全边界直接说透',
    honest: [
      '普通未上锁笔记采用「服务端持有 storage.key 的静态加密」，以支持服务端中文全文检索与多端同步；真正零知识端到端加密的是「密码保险库」和「单篇上锁笔记」。',
      '免登录公开分享页渲染的是已解密正文，因此千万不要对隐私笔记或保险库内容开启公开分享。',
      '丢失 storage.key 将无法解密历史数据库与附件；忘记恢复码和备份私钥也将无法找回。请务必离线抄写或保存备份。',
      '桌面端自动更新采用 minisign 非对称签名验证，签名校验不通过的安装包会被直接拒绝，防止升级链路被投毒。',
    ],
    hostKicker: '部署指南',
    hostTitle: '一张图看懂怎么装，几分钟跑起来。',
    hostBody: '无论你想把数据锁在家里软路由/NAS（主推方案），还是直接在单台 Linux 云主机、Mac mini 或 Docker 上起服务，都已备好开箱即用的脚本与自动回滚升级工具。',
    requirementsTitle: '服务器配置要求',
    requirementsLead:
      '最低配置按「装上预构建包再运行」来写。公开演示空闲时 CPU 接近 0，容器内存只有几 MiB；在同一档小机器上编译 Rust 或前端，是另一回事。',
    requirementsTiers: [
      {
        id: 'min',
        kicker: '最低',
        title: '最低配置',
        rows: [
          { label: '处理器', value: '1 vCPU' },
          { label: '内存', value: '512 MB。指 `install.sh` 二进制安装的整机内存。' },
          { label: '磁盘', value: '约 1 GB 可用，另加笔记、附件和备份。' },
          {
            label: '系统',
            value: '64 位 Linux（`x86_64` / `arm64`）。`install.sh` 需要 systemd；没有 systemd 时用 Docker。',
          },
        ],
      },
      {
        id: 'rec',
        kicker: '推荐',
        title: '推荐配置',
        rows: [
          { label: '处理器', value: '1–2 vCPU' },
          { label: '内存', value: '1–2 GB。Docker 部署用这一档。' },
          { label: '磁盘', value: 'SSD，容量按附件来留。' },
          {
            label: '系统',
            value: '同上。小机器拉取发布包或 `ghcr.io/cuakerlab/motely`，不要在服务器上编译。',
          },
        ],
      },
    ],
    requirementsNotes: [
      'v1.1.1 公开演示（Docker，演示模式，几篇示例笔记，空闲）：容器内存约 3.7 MiB，CPU 约 0%。那台 compose 上限是 384 MiB；仓库 `deploy/docker-compose.yml` 写的是 `512m`。镜像约 47 MB，4 篇示例笔记的数据卷约 2.6 MB，Linux 发布包约 6.8 MB（amd64 6,764,611 字节，arm64 6,759,026 字节）。演示宿主机是 2 vCPU / 2 GB，同时还跑着别的服务。',
      '512 MB 是二进制安装的整机最低内存。Docker 的容器上限已经是 `512m`，系统和守护进程还要另占，请按推荐的 1–2 GB 来选。文档里的 2 核 2 GB 档只拉取镜像或发布包，不要在服务器上 `cargo build`、`npm run build` 或 `docker compose build`。macOS 的 `deploy.sh` 会在本机编译，不套用这档内存。',
      '磁盘增长主要来自附件和每日加密备份，默认保留 14 天（`MOTELY_BACKUP_RETENTION_DAYS`）。`install.sh` 支持 Debian、Ubuntu、RHEL、AlmaLinux、Rocky、Fedora、openSUSE，只接受 `x86_64`/`amd64` 与 `aarch64`/`arm64`，并且要求 systemd。只做穿透、不存数据库的公网入口仍然是 1 核 512 MB（`frps` 加 Caddy 或 Nginx）。',
    ],
    deployFlowTitle: '推荐上线流程（家里内网存数据 + 公网 VPS 穿透）',
    deployFlowLead: '全程无需家庭宽带公网 IP，也不用在路由器映射 80/443 端口；装好后用 sudo motely-update 即可一键热升级。',
    deployMethodsLabel: '选择你的部署方式',
    deployMethods: [
      {
        id: 'frp',
        label: '家里内网 + VPS 穿透',
        badge: '推荐',
        summary: '最安全也最省钱的方案：1 台最低配公网 VPS 只做 HTTPS 入口，所有笔记、附件与密钥留在家里 MiniPC / NAS / 软路由里。',
        fileLabel: 'deploy/install-frp.sh（交互式向导）',
        code: frpCodeZh,
        tip: '安全组只需放行公网 VPS 的 TCP 80、443、7000；切勿对外放行 8080 或 18080。',
      },
      {
        id: 'linux',
        label: '单台 Linux 一键安装',
        badge: '直连',
        summary: '适合把服务直接装在一台云主机或仅限局域网访问的设备上，无需提前安装 Rust、Node.js 或 Docker，自动配好 systemd 与每日加密热备。',
        fileLabel: 'deploy/install.sh（x86_64 / arm64）',
        code: linuxCodeZh,
        tip: '支持 status / upgrade / reconfigure / backup / restore / uninstall 等完整子命令管理。',
      },
      {
        id: 'macos',
        label: 'macOS 服务器',
        badge: 'launchd',
        summary: '适合 Mac mini 等常开的 Mac 主机。在仓库运行 deploy.sh 自动完成拉取、构建、签名、launchd 部署与健康检查，失败自动回滚。',
        fileLabel: 'deploy/deploy.sh（Mac mini / launchd）',
        code: macCodeZh,
        tip: '默认数据目录 /data/Motely，监听 127.0.0.1:8080，可通过 MOTELY_DATA_DIR 与 MOTELY_ADDR 覆盖。',
      },
      {
        id: 'docker',
        label: 'Docker Compose',
        summary: '适合已经习惯容器编排的环境。默认仅绑定 127.0.0.1:8080，数据持久化在命名卷 motely_data，可选一键拉起内置 Caddy。',
        fileLabel: 'deploy/docker-compose.yml',
        code: dockerCodeZh,
        tip: '发布标签会自动推送多架构镜像至 ghcr.io/cuakerlab/motely，小内存机器建议直接拉取镜像。',
      },
    ],
    copyLabel: '复制命令',
    copiedLabel: '已复制',
    aiInstallKicker: '交给 AI',
    aiInstallTitle: 'AI 一键安装提示词',
    aiInstallLead:
      '把下面整段复制到有 shell 的 AI 编程助手（Claude Code、Cursor、Codex 等）。它会按仓库里的安装脚本或预构建镜像，在你的 Linux 服务器上装好 Motely，并在改防火墙或删除数据之前先问你。',
    aiInstallNote:
      '提示词只使用当前仓库已经写明的命令、端口和环境变量。小内存机器拉取 ghcr.io/cuakerlab/motely，不在服务器上编译。',
    aiInstallFileLabel: '粘贴给 AI 的整段提示词',
    aiInstallCopy: '复制',
    aiInstallPrompt: aiInstallPromptZh,
    hostLinks: [
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/FRP_DEPLOY.md', label: '内网穿透完全指南 (FRP_DEPLOY.md)', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/docs/deploy.md', label: '服务器配置与镜像部署 (docs/deploy.md)', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/README.md', label: '完整安装与备份文档 (README)', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/docker-compose.yml', label: '查看 docker-compose.yml', external: true },
    ],
    downloadKicker: '客户端下载 · v1.1.1',
    downloadTitle: '下载安装包，连上你的服务器。',
    downloadLead: '当前发布版本为 v1.1.1。下方链接直接指向 GitHub Releases 对应安装包，服务端部署方式见上一节。',
    releaseTagLabel: '发布页 v1.1.1',
    releaseAllLabel: '全部发布',
    clients: [
      {
        name: 'macOS',
        summary: 'Apple 芯片与 Intel · Tauri 2（钥匙串解锁 / ⌥Space 速记）',
        files: [
          { label: 'Apple 芯片 (.dmg)', file: 'motely-client-1.1.1-macos-arm64.dmg' },
          { label: 'Intel (.dmg)', file: 'motely-client-1.1.1-macos-x64.dmg' },
        ],
        note: '若打开时提示「Motely.app 已损坏，无法打开」，安装包并没有坏。这一版 .dmg 还没有 Developer ID 签名和公证，浏览器下载还会带上隔离属性，Apple 芯片上更常见。拖进「应用程序」后执行第一条，再打开。应用还在磁盘映像里时用第二条。',
        commands: [
          'sudo xattr -cr /Applications/Motely.app',
          'sudo xattr -cr "/Volumes/Motely/Motely.app"',
        ],
      },
      {
        name: 'Windows',
        summary: 'x64 桌面安装包 · 离线缓存与签名更新校验',
        files: [
          { label: '安装程序 (.exe)', file: 'motely-client-1.1.1-windows-x64-setup.exe' },
          { label: 'MSI 安装包 (.msi)', file: 'motely-client-1.1.1-windows-x64.msi' },
        ],
      },
      {
        name: 'Linux',
        summary: '桌面 amd64 · 轻量跨端壳',
        files: [
          { label: 'AppImage', file: 'motely-client-1.1.1-linux-amd64.AppImage' },
          { label: 'deb', file: 'motely-client-1.1.1-linux-amd64.deb' },
        ],
      },
      {
        name: 'Android',
        summary: 'APK · 自行侧载安装',
        files: [{ label: 'APK (.apk)', file: 'motely-client-1.1.1-android.apk' }],
      },
    ],
    deferred: [
      {
        name: 'iOS',
        body: 'v1.1.1 暂未附带 iOS 安装包，Tauri 工程位于 apps/client，上架 App Store 之前暂不放商店徽章。',
        href: clientRepoUrl,
        hrefLabel: '查看 apps/client 工程',
      },
      {
        name: 'HarmonyOS NEXT',
        body: '移动端 APP 的 ArkTS + ArkWeb 原生壳（凭据接入 AssetStoreKit），v1.1.1 暂无已签名分发包，完成签名后开放侧载。',
        href: harmonyUrl,
        hrefLabel: '查看鸿蒙工程说明',
      },
    ],
    downloadNote: '桌面端自动更新包均经过 minisign 公钥签名验证，签名不匹配将拒绝安装。若后续版本号或文件名变更，请以 GitHub Releases 附件为准。',
    ossKicker: '开放源代码',
    ossTitle: 'MIT 协议，完全开源在 GitHub。',
    ossBody: 'Motely 由 CuakerLab（歘客实验室）出品。无闭源核心、无付费墙、无第三方遥测。后端基于 Rust + Axum + SQLCipher，前端基于 React 19 + CodeMirror 6，欢迎提交 Issue 或 Pull Request。',
    ossStar: '在 GitHub 上 Star',
    ossMeta: ['MIT License', 'Rust + Axum', 'SQLCipher', 'React 19', 'Tauri 2', 'HarmonyOS ArkTS'],
    footerBlurb: '开源、私有、可完全掌控的加密笔记与密码金库。数据永远留在你自己的机器上。',
    footerColumns: [
      {
        title: '产品',
        links: [
          { href: '#features', label: '核心功能' },
          { href: '#security', label: '安全架构' },
          { href: '#deploy', label: '部署流程' },
          { href: '#requirements', label: '配置要求' },
          { href: '#download', label: '多端下载' },
        ],
      },
      {
        title: '项目',
        links: [
          { href: repoUrl, label: 'GitHub 仓库', external: true },
          { href: releaseTagUrl, label: 'v1.1.1 发布页', external: true },
          { href: licenseUrl, label: 'MIT 开源协议', external: true },
          { href: 'https://github.com/cuakerlab/Motely/blob/main/CHANGELOG.md', label: '版本更新日志', external: true },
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
    title: 'Motely — Private, encrypted notes & vault hosted at home',
    description:
      'Motely is an open-source self-hosted encrypted notebook. Focus on four things: write in Markdown, keep encrypted files & Drop transfers, lock secrets in a zero-knowledge vault, and find anything with CJK full-text search.',
    skip: 'Skip to content',
    menuOpen: 'Open menu',
    menuClose: 'Close menu',
    nav: navEn,
    demo: 'Live demo',
    demoTodo: 'Demo · TODO',
    demoHint: 'No demo host yet. Set demoUrl in website/site.config.ts.',
    source: 'Source',
    themeToDark: 'Dark',
    themeToLight: 'Light',
    heroKicker: 'Open source · MIT · Single-binary self-hosted',
    heroTitle: 'Private, encrypted notes\nthat stay at home.',
    heroLead:
      'Motely is not a bloated team cloud wiki. One single Rust binary does four jobs well: Markdown writing, encrypted files & Drop transfer, a zero-knowledge password vault, and CJK full-text search. Single-owner by default, with optional collaboration spaces when needed.',
    heroPrimary: 'Try live demo',
    heroSecondary: 'See deploy flow',
    shotAlt: 'Motely web client workspace: notebooks on the left, a note list in the middle, and an open Markdown note on the right',
    shotCaption: 'Real web client · bilingual zh/en UI & light/dark themes',
    values: [
      { n: '01', title: 'Single-owner first', body: 'Built for one person by default. Collaboration space stays off until enabled, and locked notes never share.' },
      { n: '02', title: 'One binary & folder', body: 'Single Rust server binary with all notes, attachments, and keys inside one data/ directory—no external DB.' },
      { n: '03', title: 'Layered encryption', body: 'SQLCipher full DB + chunked AES-256-GCM at rest, plus browser-side E2EE for the vault and locked notes.' },
      { n: '04', title: 'Stateless public edge', body: 'Keep your data on a home NAS or mini-PC; a tiny public VPS only terminates HTTPS and forwards a TLS tunnel.' },
    ],
    verbsLabel: 'Focused on four jobs',
    verbs: [
      { word: 'Write', sub: 'Markdown & history' },
      { word: 'Keep', sub: 'Files & Drop transfer' },
      { word: 'Lock', sub: 'Zero-knowledge vault' },
      { word: 'Find', sub: 'CJK full-text search' },
    ],
    featuresKicker: 'Core capabilities',
    featuresTitle: 'Eight focused pillars, built for privacy and daily speed.',
    featuresLead: 'Every capability below maps directly to real code in this repository—no vaporware, no team bloat.',
    features: [
      {
        id: 'markdown',
        n: '01',
        eyebrow: 'Writing & durability',
        title: 'Focused Markdown editing with history and clean export',
        body: 'Powered by CodeMirror 6 with instant edit/preview switching. Dragged images and files encrypt on disk and embed via attachment://<sha256>. Optimistic locking (base_version) prevents silent overwrites across devices.',
        points: [
          'Built-in darkroom lightbox for smooth full-screen image inspection',
          'Strict attachment isolation: only safe bitmap images preview inline; SVG/PDF/ZIP force sandboxed download',
          '30-day revision history, trash recovery, and Obsidian-compatible Markdown/ZIP export',
        ],
        diagramCaption: 'Fig 01 · CodeMirror 6 split edit/preview, inline attachments, and revisions',
      },
      {
        id: 'search',
        n: '02',
        eyebrow: 'CJK full-text search',
        title: 'Match even a single character and jump right to the line (⌘K)',
        body: 'Standard search often misses short CJK queries. Motely builds a per-character SQLite FTS5 index so 1-to-N character Chinese queries and English keywords return exact matches with line numbers in milliseconds.',
        points: [
          'Press ⌘K / Ctrl+K anywhere to search titles, bodies, and jump to matched lines',
          'Combine structured filters to narrow down notebooks, tags, attachments, or pins',
          'Locked E2EE note bodies stay excluded from server-side search indexes',
        ],
        diagramCaption: 'Fig 02 · ⌘K command palette with CJK character matches and filter tokens',
        tokens: ['#tag', 'in:notebook', 'has:image', 'has:file', 'is:pinned'],
      },
      {
        id: 'vault',
        n: '03',
        eyebrow: 'Zero-knowledge E2EE',
        title: 'Password vault & locked notes: the server sees only ciphertext',
        body: 'Credentials, API keys, and sensitive notes are encrypted right inside your browser or client using PBKDF2 + AES-256-GCM with AAD before upload. Your master passphrase never leaves your device.',
        points: [
          'Every vault item keeps 5 encrypted historical revisions plus a vault trash',
          'Reference secrets safely inside ordinary notes using secret: placeholders',
          'Lock individual notes and their attachments independently with client-side keys',
        ],
        diagramCaption: 'Fig 03 · Client-side E2EE, ciphertext-only server storage, and secret: links',
      },
      {
        id: 'drop',
        n: '04',
        eyebrow: 'Drop file transfer',
        title: 'Send large files between phone and desktop without cloud drives',
        body: 'Need to move an installer, archive, or photo across devices? Drop uploads in chunks, verifies SHA-256 on every chunk and on final merge, and resumes cleanly from the exact missing chunks after a disconnect.',
        points: [
          'Chunked resumable transfer, pin support, notes, and automatic 7-day TTL cleanup',
          'Unified upload progress overlay across Web, desktop, and mobile app clients',
          'One-click encrypted conversion between Drop items and note attachments',
        ],
        diagramCaption: 'Fig 04 · Per-chunk SHA-256 check, resume support, and note attachment bridge',
      },
      {
        id: 'share',
        n: '05',
        eyebrow: 'Unauthenticated sharing',
        title: 'Share one note publicly without exposing the rest of your library',
        body: 'Generate a read-only public link for any non-locked note so readers do not need an account. Only the exact attachments referenced by that note are reachable via their sha256 hash—nothing else leaks.',
        points: [
          'Attachment gate (/api/share/:token/a/:sha256) strictly scopes access per note',
          'Set optional expiration times and inspect or revoke any share link from Settings',
          'Drop files also support standalone /api/drop-share/:token public pickup links',
        ],
        diagramCaption: 'Fig 05 · Public share gate allowing only one note and its referenced assets',
      },
      {
        id: 'sync',
        n: '06',
        eyebrow: 'Cross-device & offline',
        title: 'Web, desktop, and mobile apps synced incrementally',
        body: 'The web app adapts from a three-pane desktop workspace to a full-screen drawer layout under 900px with PWA support. The Tauri 2 desktop client and the mobile app (currently the HarmonyOS NEXT native shell) store credentials in OS hardware keychains.',
        points: [
          'Tauri 2 desktop: keychain unlock, global ⌥Space quick capture, offline read cache & write queue',
          'Mobile app: the HarmonyOS NEXT native shell wires ArkTS + ArkWeb to AssetStoreKit and an encrypted asset proxy',
          'Monotonic sync_seq pull/push cursor syncs changes incrementally with conflict alerts',
        ],
        diagramCaption: 'Fig 06 · Multi-client incremental sync around monotonic sync_seq cursor',
      },
      {
        id: 'family',
        n: '07',
        eyebrow: 'Personal first · Collaboration space',
        title: 'Private by default; flip on Collaboration Space to share one server',
        body: 'Collaboration mode is disabled by default so personal setups stay dead simple. Turn it on anytime to host partners, family, friends, or a small team on one box—every row is checked by owner_id, and locked notes never leave your hands.',
        points: [
          'Three visibility levels: private, family_read, and family_edit',
          'One-time hashed invite codes (code_hash), member management, and Shared Drop transfers',
          'Purely additive database migration—existing personal notes and keys stay untouched',
        ],
        diagramCaption: 'Fig 07 · Row-level owner_id isolation, visibility tiers, and one-time invites',
      },
      {
        id: 'backup',
        n: '08',
        eyebrow: 'Encrypted backups & MCP',
        title: 'Single-folder hot backups & capability-scoped remote MCP',
        body: 'Because everything lives in data/, backing up or migrating takes one step. Create full .motelybak (MBK2) archives in Settings after step-up auth, schedule daily age snapshots, and grant remote AI tools only least-privilege MCP capabilities.',
        points: [
          'Consistent SQLite VACUUM INTO daily snapshots encrypted via age or passphrase',
          'Atomic hot restore automatically keeps a pre-restore-*.db safety copy',
          'Remote MCP isolates sessions from your master passphrase with per-grant revocation',
        ],
        diagramCaption: 'Fig 08 · Single-folder encrypted backups (MBK2 / age) & scoped MCP grants',
      },
    ],
    previewKicker: 'Real client UI',
    previewTitle: 'One cohesive interface across dark desktops and narrow phones.',
    previewLead: 'Actual screenshots from the web client in this repo—not mockups. Bilingual Chinese/English UI and light/dark themes switch on the fly.',
    darkAlt: 'Motely web client workspace in dark mode',
    darkCaption: 'Dark mode · three-pane desktop workspace (real web UI)',
    phoneAlt: 'Motely web client note list at phone width',
    phoneCaption: '390px mobile · responsive drawer & full-screen editor (real web UI)',
    securityKicker: 'Four-layer defense',
    securityTitle: 'Keep the vault at home. Leave the public VPS stateless.',
    securityLead:
      'Most self-hosted apps put your database directly on a public VPS. Motely favors keeping all data and keys on home hardware while a tiny VPS acts purely as an encrypted TLS entry point.',
    layers: [
      { n: '01', title: 'Encryption at rest', body: 'SQLCipher (AES-256) encrypts motely.db. Attachments live in two-level SHA-256 buckets with chunked AES-256-GCM; storage.key stays outside the database.' },
      { n: '02', title: 'Zero-knowledge client', body: 'Vault entries and locked notes encrypt locally via PBKDF2 + AES-256-GCM + AAD before hitting the wire. Plaintext never reaches the server.' },
      { n: '03', title: 'TLS tunnel isolation', body: 'Home frpc dials outbound to frps over TLS. Motely binds strictly to 127.0.0.1:8080—no public port exposure or home public IP required.' },
      { n: '04', title: 'Adaptive auth & step-up', body: '15-minute first-boot SETUP TOKEN, Argon2id passphrase with backoff, optional TOTP, 6-digit + 4-emoji pairing, 10 recovery codes, and step-up checks before sensitive actions.' },
    ],
    archTitle: 'Trust zones & data ownership',
    arch: [
      { zone: 'Your device', title: 'Browser, Tauri desktop, mobile app', body: 'Holds local session and unlocks vault / locked-note plaintext strictly in memory.' },
      { zone: 'Public · stateless', title: 'Caddy or Nginx + frps', body: 'Terminates HTTPS and forwards the TLS tunnel. Holds zero databases, attachments, or keys.' },
      { zone: 'Home LAN · source of truth', title: 'frpc + Motely + encrypted data/ folder', body: 'Stores motely.db, encrypted attachments/, storage.key, and daily age / MBK2 backups.' },
    ],
    honestTitle: 'Clear security boundaries',
    honest: [
      'Regular unlocked notes use server-side encryption at rest (with storage.key) to enable CJK full-text search and fast sync. True client-side E2EE covers the password vault and locked notes.',
      'Public share links render decrypted text for visitors—never enable public sharing on sensitive content.',
      'If you lose storage.key, recovery codes, and your age backup key, historical data cannot be decrypted. Keep offline copies.',
      'Desktop auto-updates are verified with minisign public-key signatures; tampered packages are rejected automatically.',
    ],
    hostKicker: 'Deploy flow',
    hostTitle: 'See the full path, then deploy in minutes.',
    hostBody: 'Pick the setup that fits your hardware: keep everything at home behind a stateless VPS tunnel (recommended), install on a single Linux host, run on an always-on Mac mini, or spin up Docker Compose.',
    requirementsTitle: 'Server requirements',
    requirementsLead:
      'The minimum is for running a prebuilt package. The public demo sits near 0% CPU with only a few MiB in the container; compiling Rust or the web app on that same small machine is a different job.',
    requirementsTiers: [
      {
        id: 'min',
        kicker: 'Minimum',
        title: 'Minimum',
        rows: [
          { label: 'CPU', value: '1 vCPU' },
          { label: 'Memory', value: '512 MB for an `install.sh` binary install on the host.' },
          { label: 'Disk', value: 'About 1 GB free, plus notes, attachments, and backups.' },
          {
            label: 'System',
            value: '64-bit Linux (`x86_64` or `arm64`). `install.sh` needs systemd; without systemd, use Docker.',
          },
        ],
      },
      {
        id: 'rec',
        kicker: 'Recommended',
        title: 'Recommended',
        rows: [
          { label: 'CPU', value: '1–2 vCPU' },
          { label: 'Memory', value: '1–2 GB. Use this tier for Docker.' },
          { label: 'Disk', value: 'SSD, sized for attachments.' },
          {
            label: 'System',
            value: 'Same OS. Pull a release tarball or `ghcr.io/cuakerlab/motely`. Do not compile on the server.',
          },
        ],
      },
    ],
    requirementsNotes: [
      'Public demo, v1.1.1, Docker, demo mode, a few sample notes, idle: about 3.7 MiB in the container and about 0% CPU. That compose file caps the container at 384 MiB; `deploy/docker-compose.yml` in the repo sets `512m`. The image is about 47 MB. The data volume with 4 sample notes is about 2.6 MB. The Linux release tarball is about 6.8 MB (amd64 6,764,611 bytes, arm64 6,759,026 bytes). The demo host is 2 vCPU / 2 GB and also runs other services.',
      '512 MB is the whole-machine floor for a binary install. The Docker cap is already `512m` for the motely container, and the OS plus the daemon need memory on top, so pick the recommended 1–2 GB for Docker. The 2 vCPU / 2 GB tier in the docs is for pulling an image or a tarball. Do not run `cargo build`, `npm run build`, or `docker compose build` on the server. macOS `deploy.sh` compiles on the Mac, so this memory tier does not apply to that build.',
      'Disk grows mainly with attachments and the daily encrypted backup. Retention defaults to 14 days (`MOTELY_BACKUP_RETENTION_DAYS`). `install.sh` supports Debian, Ubuntu, RHEL, AlmaLinux, Rocky, Fedora, and openSUSE, only `x86_64`/`amd64` and `aarch64`/`arm64`, and it requires systemd. A public entry that only tunnels traffic and stores no database is still 1 vCPU / 512 MB (`frps` plus Caddy or Nginx).',
    ],
    deployFlowTitle: 'Recommended flow: Home data + stateless VPS tunnel',
    deployFlowLead: 'No home public IP or router port forwarding needed. Once installed, upgrade anytime with a single sudo motely-update.',
    deployMethodsLabel: 'Choose a deployment method',
    deployMethods: [
      {
        id: 'frp',
        label: 'Home LAN + VPS Tunnel',
        badge: 'Recommended',
        summary: 'Strongest isolation and lowest cost: a tiny public VPS serves HTTPS only, while every note, attachment, and key stays on your home mini-PC, NAS, or router.',
        fileLabel: 'deploy/install-frp.sh (interactive wizard)',
        code: frpCodeEn,
        tip: 'Only open TCP 80, 443, and 7000 on the public VPS firewall; never expose 8080 or 18080 publicly.',
      },
      {
        id: 'linux',
        label: 'Single Linux Host',
        badge: 'Direct',
        summary: 'Install directly on one Linux VPS or LAN box with zero Rust, Node.js, or Docker prerequisites. Configures systemd and daily encrypted hot backups.',
        fileLabel: 'deploy/install.sh (x86_64 / arm64)',
        code: linuxCodeEn,
        tip: 'Supports status, upgrade, reconfigure, backup, restore, and uninstall subcommands out of the box.',
      },
      {
        id: 'macos',
        label: 'macOS Server',
        badge: 'launchd',
        summary: 'For an always-on Mac such as a Mac mini. Run deploy.sh from the repository to pull, build, sign, deploy under launchd, health-check, and auto-rollback on failure.',
        fileLabel: 'deploy/deploy.sh (Mac mini / launchd)',
        code: macCodeEn,
        tip: 'Defaults to /data/Motely and 127.0.0.1:8080; override via MOTELY_DATA_DIR and MOTELY_ADDR.',
      },
      {
        id: 'docker',
        label: 'Docker Compose',
        summary: 'Containerized deployment from deploy/docker-compose.yml. Binds 127.0.0.1:8080 by default with persistent named volume motely_data and optional Caddy profile.',
        fileLabel: 'deploy/docker-compose.yml',
        code: dockerCodeEn,
        tip: 'Release tags push multi-arch images to ghcr.io/cuakerlab/motely so small hosts do not need to compile.',
      },
    ],
    copyLabel: 'Copy',
    copiedLabel: 'Copied',
    aiInstallKicker: 'For an agent',
    aiInstallTitle: 'Install-with-AI prompt',
    aiInstallLead:
      'Copy this whole block into an AI coding agent that has a shell (Claude Code, Cursor, Codex, and similar). It follows the installer or the prebuilt image in this repository, and it asks before changing the firewall or deleting data.',
    aiInstallNote:
      'The prompt uses only commands, ports, and environment variables that already exist in the repo. A small machine pulls ghcr.io/cuakerlab/motely instead of compiling.',
    aiInstallFileLabel: 'Full prompt to paste into an agent',
    aiInstallCopy: 'Copy',
    aiInstallPrompt: aiInstallPromptEn,
    hostLinks: [
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/FRP_DEPLOY.md', label: 'frp Tunnel Guide (FRP_DEPLOY.md)', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/docs/deploy.md', label: 'Deploy guide & requirements (docs/deploy.md)', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/README.md', label: 'Install & Backup Docs (README)', external: true },
      { href: 'https://github.com/cuakerlab/Motely/blob/main/deploy/docker-compose.yml', label: 'docker-compose.yml', external: true },
    ],
    downloadKicker: 'Clients · v1.1.1',
    downloadTitle: 'Download an installer and point it at your server.',
    downloadLead: 'Current release is v1.1.1. The buttons below link directly to GitHub Releases artifacts; see the section above for server deployment.',
    releaseTagLabel: 'Release v1.1.1',
    releaseAllLabel: 'All releases',
    clients: [
      {
        name: 'macOS',
        summary: 'Apple silicon & Intel · Tauri 2 (Keychain unlock / ⌥Space capture)',
        files: [
          { label: 'Apple silicon (.dmg)', file: 'motely-client-1.1.1-macos-arm64.dmg' },
          { label: 'Intel (.dmg)', file: 'motely-client-1.1.1-macos-x64.dmg' },
        ],
        note: 'If macOS says “Motely.app is damaged and can’t be opened. You should move it to the Trash,” the package is not corrupt. This .dmg is not Developer ID signed or notarized, and browsers add a quarantine attribute—most common on Apple silicon. After dragging Motely.app to Applications, run the first command; use the second if still mounted.',
        commands: [
          'sudo xattr -cr /Applications/Motely.app',
          'sudo xattr -cr "/Volumes/Motely/Motely.app"',
        ],
      },
      {
        name: 'Windows',
        summary: 'x64 desktop installers · offline cache & signed updates',
        files: [
          { label: 'Setup (.exe)', file: 'motely-client-1.1.1-windows-x64-setup.exe' },
          { label: 'MSI (.msi)', file: 'motely-client-1.1.1-windows-x64.msi' },
        ],
      },
      {
        name: 'Linux',
        summary: 'Desktop amd64 · Tauri 2 client',
        files: [
          { label: 'AppImage', file: 'motely-client-1.1.1-linux-amd64.AppImage' },
          { label: 'deb', file: 'motely-client-1.1.1-linux-amd64.deb' },
        ],
      },
      {
        name: 'Android',
        summary: 'APK · sideload installer',
        files: [{ label: 'APK (.apk)', file: 'motely-client-1.1.1-android.apk' }],
      },
    ],
    deferred: [
      {
        name: 'iOS',
        body: 'No iOS binary ships in v1.1.1. The Tauri project lives in apps/client; no store badge is shown until published.',
        href: clientRepoUrl,
        hrefLabel: 'View apps/client',
      },
      {
        name: 'HarmonyOS NEXT',
        body: 'Mobile app build: ArkTS + ArkWeb native shell backed by AssetStoreKit. No signed v1.1.1 package is attached yet; sideload builds follow once signed.',
        href: harmonyUrl,
        hrefLabel: 'View HarmonyOS notes',
      },
    ],
    downloadNote: 'Desktop updates are verified against a minisign public key; mismatched packages are rejected. GitHub Releases attachments remain the source of truth if filenames change later.',
    ossKicker: 'Open source',
    ossTitle: 'MIT licensed. Every line on GitHub.',
    ossBody: 'Created by CuakerLab with zero paywalls, zero closed-source core, and zero telemetry. Built with Rust + Axum + SQLCipher, React 19 + CodeMirror 6, Tauri 2, and ArkTS. Issues and PRs welcome.',
    ossStar: 'Star on GitHub',
    ossMeta: ['MIT License', 'Rust + Axum', 'SQLCipher', 'React 19', 'Tauri 2', 'HarmonyOS ArkTS'],
    footerBlurb: 'Open-source, self-hosted private notes and zero-knowledge vault. Your data never leaves hardware you control.',
    footerColumns: [
      {
        title: 'Product',
        links: [
          { href: '#features', label: 'Features' },
          { href: '#security', label: 'Security' },
          { href: '#deploy', label: 'Deploy' },
          { href: '#requirements', label: 'Requirements' },
          { href: '#download', label: 'Download' },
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
