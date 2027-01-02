/* Motely prototype — mock data */
'use strict';

const svgUri = (svg) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

const ARCH_SVG = (() => {
  let grid = '';
  for (let x = 0; x <= 800; x += 40) grid += `<line x1="${x}" y1="0" x2="${x}" y2="400"/>`;
  for (let y = 0; y <= 400; y += 40) grid += `<line x1="0" y1="${y}" x2="800" y2="${y}"/>`;
  const box = (x, y, w, h, t, sub) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#faf6ee" stroke="#14131b" stroke-width="1.2"/><text x="${x + w / 2}" y="${y + (sub ? 25 : 32)}" text-anchor="middle" font-weight="600">${t}</text>${sub ? `<text x="${x + w / 2}" y="${y + 43}" text-anchor="middle" fill="#8b8893" font-size="11">${sub}</text>` : ''}`;
  const line = (x1, y1, x2, y2) => `<path d="M${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}" fill="none" stroke="#f43d3f" stroke-width="1.6"/><circle cx="${x2}" cy="${y2}" r="3.5" fill="#f43d3f"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400" viewBox="0 0 800 400" font-family="ui-monospace,Menlo,monospace" font-size="13" fill="#14131b">
  <rect width="800" height="400" fill="#f3ede2"/>
  <g stroke="#14131b10">${grid}</g>
  <text x="40" y="36" fill="#f43d3f" font-size="12" letter-spacing="2">// MOTELY ARCHITECTURE</text>
  ${box(40, 70, 180, 58, 'Web · PWA', 'React + CodeMirror 6')}
  ${box(40, 171, 180, 58, 'Desktop', 'Tauri 2 · motely-core')}
  ${box(40, 272, 180, 58, 'Mobile', 'Tauri 2 Mobile')}
  <rect x="300" y="120" width="220" height="160" fill="#0f0e15"/>
  <text x="410" y="166" text-anchor="middle" fill="#f3ede2" font-size="16" font-weight="700">motely-server</text>
  <text x="410" y="196" text-anchor="middle" fill="#918f9e" font-size="11.5">axum · rustls-acme</text>
  <text x="410" y="216" text-anchor="middle" fill="#918f9e" font-size="11.5">webauthn-rs · argon2</text>
  <text x="410" y="236" text-anchor="middle" fill="#918f9e" font-size="11.5">rust-embed (web)</text>
  <rect x="300" y="120" width="220" height="4" fill="#f43d3f"/>
  ${box(600, 70, 160, 58, 'SQLite', 'notes · FTS5 · vault')}
  ${box(600, 171, 160, 58, 'attachments/', 'sha256 · webp')}
  ${box(600, 272, 160, 58, 'backup', 'age · daily 03:00')}
  ${line(220, 99, 300, 160)}${line(220, 200, 300, 200)}${line(220, 301, 300, 240)}
  ${line(520, 160, 600, 99)}${line(520, 200, 600, 200)}${line(520, 240, 600, 301)}
</svg>`;
})();

const KYOTO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="460" viewBox="0 0 800 460">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3d2b52"/><stop offset=".45" stop-color="#c76a6a"/><stop offset=".75" stop-color="#f2b38a"/><stop offset="1" stop-color="#f6d3a8"/></linearGradient></defs>
<rect width="800" height="460" fill="url(#sky)"/>
<circle cx="560" cy="268" r="74" fill="#f43d3f" opacity=".92"/>
<polygon points="0,320 110,250 220,295 350,215 480,285 610,232 800,298 800,460 0,460" fill="#4a3456"/>
<polygon points="0,372 140,318 290,356 450,306 600,356 800,322 800,460 0,460" fill="#2a1f35"/>
<g fill="#150f1d">
<rect x="226" y="222" width="6" height="34"/>
<polygon points="188,272 270,272 254,258 204,258"/><rect x="208" y="272" width="42" height="18"/>
<polygon points="180,300 278,300 260,286 198,286"/><rect x="204" y="300" width="50" height="18"/>
<polygon points="172,328 286,328 266,314 192,314"/><rect x="200" y="328" width="58" height="34"/>
</g>
<polygon points="0,410 200,384 420,404 640,380 800,398 800,460 0,460" fill="#150f1d"/>
<g stroke="#150f1d" stroke-width="2" fill="none" opacity=".7"><path d="M470 150 q8 -8 16 0 q8 -8 16 0"/><path d="M520 120 q6 -6 12 0 q6 -6 12 0"/></g>
</svg>`;

const ATTACHMENTS = {
  arch: { url: svgUri(ARCH_SVG), name: 'architecture.svg', w: 800, h: 400, size: '18 KB' },
  kyoto: { url: svgUri(KYOTO_SVG), name: 'IMG_2048.jpg', w: 4032, h: 2268, size: '2.4 MB' },
};

const NOTEBOOKS = [
  { id: 'inbox', name: '收件箱' },
  { id: 'work', name: '工作' },
  { id: 'life', name: '生活' },
  { id: 'read', name: '阅读' },
];

const _NOW = Date.now();
const _M = 60e3, _H = 60 * _M, _D = 24 * _H;

const NOTES = [
  {
    id: 'n1', nb: 'work', pinned: true, title: 'Motely 架构草图', created: _NOW - 9 * _D, updated: _NOW - 6 * _M,
    body: `#rust #架构

一个二进制、一个 SQLite 文件、一个附件目录。**备份就是复制文件夹。**

## 模块划分

- \`motely-core\`：领域模型、存储、检索，服务端与桌面端共用
- \`motely-server\`：axum HTTP 服务，内嵌前端静态资源
- \`motely-cli\`：初始化、重置凭证、备份
- \`apps/desktop\`：Tauri 2 外壳，复用 core 实现离线

![架构草图](attachment://arch)

## 检索

使用 SQLite FTS5 的 \`trigram\` 分词器，中文子串匹配开箱即用。索引按段落切块并记录行号，便于结果跳转定位。

\`\`\`rust
let hits = conn.prepare(
    "SELECT note_id, line_no, snippet(blocks_fts, 3, '[', ']', '…', 12)
     FROM blocks_fts WHERE blocks_fts MATCH ?1 ORDER BY rank LIMIT 50",
)?;
\`\`\`

## 部署机器

测试服务器的 SSH 凭证放在保险库里，笔记中只保留引用：

\`\`\`secret:v-ssh
\`\`\`

> 原则：笔记正文永远不出现明文密码。

## 待办

- [x] FTS5 trigram 中文检索验证
- [x] 附件按 SHA-256 去重
- [ ] WebAuthn PRF 派生保险库密钥
- [ ] Tauri 设备配对流程`,
  },
  {
    id: 'n7', nb: 'inbox', pinned: false, title: '零碎想法', created: _NOW - 2 * _D, updated: _NOW - 25 * _M,
    body: `- 全局速记：⌥Space 弹出小窗，写一行就进收件箱
- 搜索结果里显示命中行号，回车直接跳过去
- 锁定保险库时加一点扫描线动画，有仪式感
- 导出要兼容 Obsidian 文件夹结构
- 明文显示 15 秒后自动隐藏`,
  },
  {
    id: 'n2', nb: 'life', pinned: true, title: '家庭网络与设备清单', created: _NOW - 30 * _D, updated: _NOW - 2 * _H,
    body: `#家庭 #网络

## Wi-Fi

家里主网络和访客网络分开，访客网络每季度换一次密码。

\`\`\`secret:v-wifi
\`\`\`

## 设备

| 设备 | 位置 | IP |
| --- | --- | --- |
| 主路由 AX6000 | 客厅 | 192.168.1.1 |
| NAS（运行 Motely） | 书房 | 192.168.1.20 |
| 打印机 | 书房 | 192.168.1.35 |

路由器管理后台：

\`\`\`secret:v-router
\`\`\`

## 备注

- NAS 每天凌晨 3 点做一次 SQLite 快照，并用 age 加密
- 访客网络已开启 AP 隔离`,
  },
  {
    id: 'n4', nb: 'life', pinned: false, title: '京都冬季旅行', created: _NOW - 12 * _D, updated: _NOW - 3 * _H,
    body: `#旅行

12 月 20 日 – 12 月 26 日，住在东山附近，步行就能到清水寺。

![东山的傍晚](attachment://kyoto)

## 行程

- [x] 订机票：上海 → 关西
- [x] 订酒店：东山町屋
- [ ] 办理 ICOCA 卡
- [ ] 预约苔寺参拜（需提前两个月）

## 预订账号

\`\`\`secret:v-booking
\`\`\``,
  },
  {
    id: 'n3', nb: 'read', pinned: false, title: '读书笔记：《简约至上》', created: _NOW - 20 * _D, updated: _NOW - 1 * _D,
    body: `#设计 #阅读

> 简单不是少，而是恰到好处。

## 四个策略

1. **删除**：去掉一切不必要的东西
2. **组织**：按照有意义的方式划分
3. **隐藏**：把不重要的功能藏起来
4. **转移**：把复杂性转移到合适的地方

## 对 Motely 的启发

- 只保留一级笔记本，导航交给 ⌘K
- 保险库不另开应用，作为笔记的一部分存在
- 设置页只放真正需要用户决定的事`,
  },
  {
    id: 'n5', nb: 'work', pinned: false, title: '周会记录 11-28', created: _NOW - 2 * _D, updated: _NOW - 2 * _D,
    body: `#会议

参会：Lin、Chen、我

## 结论

- M1 Web MVP 在 12 月 20 日前冻结功能
- 保险库的加密方案需要单独做一次评审
- 原型先做高保真 HTML，评审通过后再写 Rust

## 行动项

- [ ] Lin：整理设计 token
- [ ] Chen：调研 webauthn-rs 的 PRF 支持情况
- [x] 我：输出系统设计文档`,
  },
  {
    id: 'n6', nb: 'work', pinned: false, title: 'Rust 异步踩坑', created: _NOW - 15 * _D, updated: _NOW - 4 * _D,
    body: `#rust

## 不要在持有 MutexGuard 时 await

\`std::sync::Mutex\` 的 guard 跨 \`.await\` 会导致 future 不是 \`Send\`，编译报错还很隐晦。

\`\`\`rust
// ✗ 错误
let guard = state.lock().unwrap();
do_io().await;

// ✓ 正确：缩小作用域
{
    let mut g = state.lock().unwrap();
    g.counter += 1;
}
do_io().await;
\`\`\`

## SQLite 与 tokio

rusqlite 是同步 API，放进 \`spawn_blocking\`，或者用单独的写线程 + channel，避免阻塞运行时。`,
  },
  {
    id: 'n8', nb: 'work', pinned: false, title: 'API Key 管理约定', created: _NOW - 40 * _D, updated: _NOW - 6 * _D,
    body: `#安全

所有第三方 API Key 统一放保险库，按 \`项目名 / 服务名\` 命名。

\`\`\`secret:v-openai
\`\`\`

轮换周期：每 90 天。到期前一周在收件箱建提醒。`,
  },
];

const VAULT = [
  { id: 'v-ssh', type: 'key', title: '测试服务器 SSH', sub: 'deploy@10.0.8.12', color: '#14131b', updated: '11-28 14:20', ver: 4, size: '412 B',
    fields: [{ k: '主机', v: '10.0.8.12' }, { k: '用户名', v: 'deploy' }, { k: '密码', v: 'q7#Lm2v!Xe9Rk$w', secret: true }, { k: '端口', v: '22' }] },
  { id: 'v-github', type: 'login', title: 'GitHub', sub: 'lishiguang', color: '#24292f', url: 'https://github.com', totp: true, updated: '11-20 09:12', ver: 7, size: '388 B',
    fields: [{ k: '用户名', v: 'lishiguang' }, { k: '密码', v: 'gH8$kq2!vNw7@Lx4', secret: true }, { k: '网址', v: 'https://github.com' }] },
  { id: 'v-wifi', type: 'wifi', title: '家庭 Wi‑Fi', sub: 'Home-5G · WPA3', color: '#3d7a9a', updated: '10-02 20:40', ver: 2, size: '214 B',
    fields: [{ k: '网络名', v: 'Home-5G' }, { k: '密码', v: 'sunny-otter-42-maple', secret: true }, { k: '安全', v: 'WPA3-Personal' }] },
  { id: 'v-router', type: 'login', title: '路由器管理后台', sub: 'admin · 192.168.1.1', color: '#5d5b66', url: 'http://192.168.1.1', updated: '09-14 11:03', ver: 1, size: '302 B',
    fields: [{ k: '用户名', v: 'admin' }, { k: '密码', v: 'R0uter!2026#Lk', secret: true }, { k: '网址', v: 'http://192.168.1.1' }] },
  { id: 'v-booking', type: 'login', title: 'Booking.com', sub: 'me@motely.dev', color: '#2b5aa8', url: 'https://booking.com', totp: true, updated: '11-18 22:31', ver: 3, size: '356 B',
    fields: [{ k: '邮箱', v: 'me@motely.dev' }, { k: '密码', v: 'Kyoto-Winter-2026!', secret: true }, { k: '订单号', v: '4821 093 337' }] },
  { id: 'v-openai', type: 'apikey', title: 'OpenAI API', sub: 'motely / openai', color: '#10a37f', updated: '11-30 08:00', ver: 5, size: '290 B',
    fields: [{ k: 'Key', v: 'sk-proj-8f2aQ1x9LmZ7vT3kR6bN0wYc', secret: true }, { k: '项目', v: 'motely-dev' }, { k: '下次轮换', v: '2027-02-28' }] },
  { id: 'v-cmb', type: 'card', title: '招商银行 信用卡', sub: '•••• 6621', color: '#c8102e', updated: '06-11 10:20', ver: 1, size: '268 B',
    fields: [{ k: '持卡人', v: 'LI SHIGUANG' }, { k: '卡号', v: '6225 8812 3456 6621', secret: true }, { k: '有效期', v: '08/29' }, { k: 'CVV', v: '417', secret: true }] },
  { id: 'v-aws', type: 'login', title: 'AWS Root', sub: 'root@motely.dev', color: '#e88a00', url: 'https://aws.amazon.com', totp: true, updated: '08-03 16:45', ver: 2, size: '371 B',
    fields: [{ k: '账号', v: 'root@motely.dev' }, { k: '密码', v: 'Aws#Root!9xQ2-mT7z', secret: true }, { k: '账户 ID', v: '4821-0933-3712' }] },
  { id: 'v-passport', type: 'note', title: '护照信息', sub: '安全笔记', color: '#6b4f8a', updated: '05-21 19:02', ver: 1, size: '240 B',
    fields: [{ k: '姓名', v: 'LI SHIGUANG' }, { k: '护照号', v: 'E12345678', secret: true }, { k: '有效期至', v: '2033-05-14' }] },
];
