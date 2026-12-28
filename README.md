# Motely · 私笺

> **专为你一人而设的私有加密笺簿与零知识金库——一库仅侍一主，数据留于自家内网，思想与密钥唯你可阅。**
>
> **CuakerLab（歘客实验室）出品** · 开源仓库：<https://github.com/cuakerlab/Motely>

<p align="center">
  <a href="https://github.com/cuakerlab" target="_blank" rel="noopener noreferrer">
    <img src="./website/public/cuakerlab-badge.svg" alt="CuakerLab 歘客实验室" height="20" />
  </a>
  &nbsp;
  <a href="https://linux.do" alt="LINUX DO">
    <img src="https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRhLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+" />
  </a>
</p>

<p align="center">本项目认可并感谢 <a href="https://linux.do/">LINUX DO</a> 社区，欢迎佬友们来提 Issue 和 PR。</p>

Motely（私笺）不是面向公众的协同云笔记，而是一套克制的**私人定制型单用户加密笔记本**，只专注做精四件事：**写**（Markdown）、**收**（图片 / 文件）、**藏**（零知识密码保险库 / 私密笔记）、**找**（CJK 全文检索）。

针对传统云笔记的隐私泄露、平台审查与停服风险，以及普通自托管方案“裸库存储、公网端口直接暴露”的安全隐患，Motely 从存储底层到网络接入做了系统级加固，并**主推「数据留在家里内网 + 公网 VPS 仅作无状态内网穿透」的部署架构**——所有笔记、附件与加密密钥始终留在你自己掌控的家庭或内网设备中，公网中转节点只负责加密转发与 HTTPS 接入。

---

## 设计目标与安全理念

1. **数据主权完全归己，物理留在内网**：通过家庭内网设备（软路由、MiniPC、NAS、旧电脑）持久化全部数据与密钥，不依赖第三方云笔记厂商，也不必将明文或加密库直接暴露在公网服务器上。
2. **公网入口无状态化**：即使承担公网域名入口的低配 VPS 被停服、重置甚至攻破，上面也**没有数据库、没有附件、没有存储密钥与密码库密钥**。
3. **四层纵深防护**：落盘静态加密防拖库 + 客户端零知识加密防服务端窃听 + TLS 隧道隔离公网旁路 + 零硬件自适应认证与防爆破。
4. **轻量单二进制与零外部数据库依赖**：后端为单个 Rust 二进制（Axum + SQLCipher），全部状态收敛于单个 `data/` 目录，极易热备、迁移与离线导出。

---

## 系统功能全景

### 1. 四层安全防护体系

- **落盘静态加密防拖库**
  - 数据库采用 **SQLCipher（AES-256）** 全库加密（`motely.db`）。
  - 附件采用两级 SHA-256 分桶目录（`data/attachments/xx/yy/<sha256>`）与流式分块 **AES-256-GCM** 加密存储。
  - 存储密钥默认存放于 `data/storage.key`（或通过 `MOTELY_STORAGE_KEY` 注入），密钥不入库。
- **零知识密码保险库与私密笔记**
  - 客户端采用 **PBKDF2 + AES-256-GCM + AAD** 对保险库条目及私密笔记正文/附件进行端到端加密，服务端仅存密文与必要索引元数据。
  - 支持保险库条目 **5 次密文历史版本**、回收站、`secret:` 笔记内安全引用，以及单篇私密笔记与附件客户端独立上锁。
  - 上锁后服务端标题统一为占位符，多篇私密笔记在列表里无法区分；可**显式保留一条短标题线索**（上锁时自动截取，或事后右键「设置标题线索」随时改/清），列表显示为「私密 · 线索」。线索是用户主动授权公开的片段，真实标题与正文仍只在客户端密文中，服务端零知识边界不变。
- **零硬件自适应身份认证**
  - **15 分钟一次性初始化令牌**：首次启动时在终端打印 `SETUP TOKEN`，浏览器凭令牌完成首次初始化。
  - **高熵口令 + 防爆破**：无用户名设计，使用 Argon2id 存储访问口令，配合登录失败指数退避限速与审计日志。
  - **RFC 6238 TOTP 两步验证**：支持动态验证码校验，密钥以独立加密形式落盘。
  - **多设备配对与兜底恢复**：6 位配对码 + 4 Emoji 校验批准新设备、10 个一次性恢复码，以及 `motely auth reset` 服务器终端重置兜底。
  - **Step-up 二次验证 & Append-only 速记**：修改口令、启停 TOTP、吊销设备、备份恢复等敏感操作前需再次验证口令；速记 Token 仅允许向收件箱写入速记（`POST /api/capture`），无权读取任何数据。
- **附件安全隔离**
  - 仅白名单位图（PNG / JPEG / WebP / GIF / AVIF）支持正文内联预览及 `w=256` / `w=1200` 缩略图。
  - 其余文件（PDF、ZIP、SVG 等）一律渲染为下载卡片，下载响应强制附带 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff` 与 `CSP: sandbox`，阻断 SVG/HTML 跨站脚本风险。

### 2. 高效写作、检索与管理

- **Markdown 读写体验**：基于 CodeMirror 6，支持编辑/预览切换、`attachment://<sha256>` 内联引用与快捷键操作。
- **CJK 全文检索**：基于 SQLite FTS5 + 中文分字索引，支持 1~N 字中文精准匹配与行号定位，支持 `#标签`、`in:<笔记本>`、`has:image`、`has:file`、`is:pinned` 等组合过滤（`⌘K` / `Ctrl+K`）。
- **防误覆盖与可追溯**：更新接口使用 `base_version` 乐观锁防静默覆盖；内置 30 天版本历史、回收站恢复，以及兼容 Obsidian 目录结构的 Markdown / ZIP 离线与在线导出。
- **笔记二级分组**：每个笔记本下可再建分组，一篇笔记归属一个分组
  - 侧边栏在当前笔记本下展开分组列表，支持折叠/展开、拖拽排序、新建、重命名、删除
  - 「未分组」是虚拟节点：历史笔记（`group_id` 为空）自动归入其中，数据库不写入额外分组记录，**不污染存量数据**
  - 删除分组时组内笔记回落「未分组」而非被删除，避免误删；笔记换本时自动清空分组
  - 笔记右键菜单新增「移到分组」；分组变更纳入增量同步（`group_since` 游标 + 墓碑）
- **私密笔记标题线索**：私密笔记上锁后标题统一为占位符，列表里无法彼此区分。现在可由用户显式授权保留一段短标题线索（截断后的标题），**正文仍然只有密文**，兼顾可辨识性与私密性。

### 3. 多端协同、移动浏览与离线增量同步

- **Web 端（桌面 + 手机浏览器自适应 + PWA）**：桌面端为三栏工作区；移动端（`<= 900px`）自动切换为侧边滑出抽屉、笔记/保险库主从全屏切换、双行编辑器工具栏、横向可滚表格与刘海屏安全区适配，并自带 PWA 离线外壳。
- **跨端轻客户端（`apps/client` / `apps/harmony`）**：
  - Tauri 2 桌面与移动端（`apps/client`）：支持系统钥匙串保存/快速解锁主密语、`⌥Space` 全局速记、断网只读缓存与离线待发队列。
  - HarmonyOS NEXT 原生壳（`apps/harmony`）：基于 ArkTS + ArkWeb，对接 `AssetStoreKit` 安全凭据存储、加密附件拦截代理、原生文件选择器与定时清空剪贴板，见 [apps/harmony/README.md](apps/harmony/README.md)。
- **增量双向同步**：基于单调递增 `sync_seq` 游标的 `GET /api/sync/pull` 与 `POST /api/sync/push` 接口，支持断网重连批量提交与按条目的乐观锁冲突提示。

### 4. 可视化与自动化加密备份

- **Web 页面可视化运维**：在 **设置 → `// 05 数据自检、备份与恢复`** 中（经 Step-up 口令验证后），可一键自检存储、创建含数据库与全部加密附件的 `.motelybak`（`MBK2`）全量备份、下载归档，或上传本地备份原子热恢复。
- **服务端自动热备**：依托 SQLite `VACUUM INTO` 一致性快照，配合 systemd 定时器每日生成 `age` 公钥加密或 Argon2id + AES-256-GCM 独立口令加密备份。

### 5. 免鉴权公开分享（v0.2.1+）

- **一键生成分享链接**：在笔记右键菜单或分享面板中生成公开链接，访问者**无需登录**即可在浏览器中阅读该篇笔记的渲染内容。
- **附件隔离**：公开页仅放行该笔记自身引用的附件，且按 `sha256` 精确寻址（`GET /api/share/:token/a/:sha256`），不会泄露笔记库中其它任何附件。
- **可撤销与有效期**：分享记录可在设置页集中列出与一键撤销；支持设置过期时间，过期后链接自动失效。
- **安全边界**：分享内容仍为**已解密后的明文渲染**，这是「公开分享」的固有语义——因此仅建议用于确需对外公开的内容，不要用于私密笔记或密码保险库条目。

### 6. 文件中转站「Drop」（v0.2.2+）

- **跨设备文件中转**：手机、平板、桌面之间互传文件走自建中转站，数据不必经由第三方网盘。
- **全链路 SHA-256 校验**：分片上传时逐片校验（`X-Chunk-SHA256`），服务端合并后再校验整体摘要，**任何一字节丢失或篡改都会被检出**，杜绝「传完了却损坏」的静默失败。
- **断点续传**：分片协议记录已上传分片集合（`uploaded_chunks`），中断后只补传缺失分片；支持置顶、备注与 TTL 自动过期（默认 7 天）。
- **全端上传进度弹层**：Web、桌面端与鸿蒙端统一提供上传进度反馈，大文件传输过程可见、可预期。
- **上传可随时取消**：上传弹层提供「取消上传」按钮（`Esc` 亦可）。桌面端经 `native_cancel_upload` 广播通道中断在途分片并清理服务端分片会话；Web 端用 `AbortController` 中断 `XHR`/`fetch` 并同样清理会话。
- **上传重试可见**：分片失败时进度条显示「第 N 片上传失败（原因），正在重试（n/4）」，不再长时间静默无反馈；上传中关闭窗口会提示可后台继续或到弹层取消。
- **附件下载跨端可靠**：笔记内非图片附件在鸿蒙端显式声明文件后缀（重名自动回退为「文件名 (1).后缀」），Web / 手机浏览器改为 `fetch` 取字节后本地另存（避免移动浏览器忽略 `<a download>` 而把附件当页面打开），桌面 / 安卓在下载失败时给出明确提示。
- **笔记与中转站双向流转**：附件可一键送入中转站（`POST /api/drop/from-attachment`），中转站文件也可一键转回笔记附件（`POST /api/drop/:id/to-attachment`），两条通路均为端到端加密流转。
- **暗房显影灯箱**：笔记内图片支持灯箱式大图查看，缩放与浏览体验更接近原生相册。
- **图片自动缩略**：图片类文件自动生成受尺寸上限保护的缩略图（`MAX_IMAGE_DIM` / `MAX_IMAGE_PIXELS`），避免超大图撑爆移动端。
- **公开分享入口**：中转文件可单独生成 `/api/drop-share/:token` 分享链接与下载端点，并支持选择分享目标。

### 7. 客户端自动更新（v0.2.1+）

- **桌面端自动检查更新**：Tauri 客户端在设置页可一键检查新版本并直接升级。
- **签名校验**：更新包经 **minisign 签名**，客户端内置公钥（`tauri.conf.json` → `plugins.updater.pubkey`）验证，**签名不匹配的包一律拒绝安装**，杜绝投毒风险。
- **服务端分发**：服务端提供 `/api/updates/*` 只读分发端点（带目录穿越、隐藏文件、非法后缀与软链逃逸防护），可自托管更新源。
- **发布流水线**：`deploy/build-client-release.sh` 负责构建 macOS 客户端包、生成 `.sha256` 与 `.sig`，随 GitHub Release 一并分发。

### macOS：系统提示「Motely.app 已损坏」

从 GitHub Releases 下载的 `.dmg`（尤其是 Apple 芯片的 `motely-client-1.1.1-macos-arm64.dmg`）目前**没有** Developer ID 签名，也**没有**公证。浏览器（例如 Chrome）下载时还会给文件加上隔离属性。macOS 因此弹出「Motely.app 已损坏，无法打开」，英文界面则是 “You should move it to the Trash”。安装包本身没有损坏。

把 `Motely.app` 拖进「应用程序」后执行：

```bash
sudo xattr -cr /Applications/Motely.app
```

如果应用还在挂载的磁盘映像里：

```bash
sudo xattr -cr "/Volumes/Motely/Motely.app"
```

然后正常打开。正式修复是发布前做 Apple Developer ID 签名和公证；当前发布包还没有这两步。

### 8. 最小权限远程 MCP 协作（v0.2.0+）

- **能力级授权**：MCP 授权以「细粒度能力（capability）」为粒度单独授予，可随时逐条吊销，也可一次性吊销全部授权。
- **鉴权隔离**：v0.2.0 起强化了 MCP 会话与主账号口令的隔离边界，避免跨会话越权。
- **安全研究友好**：为自动化研究场景提供受控的远程调用入口，而不必开放整个管理面。

### 9. 协作空间与共享空间（v1.0.0+）

个人版之外新增**协作空间**，让同一台服务器安全地服务多位成员（家人、伴侣、朋友或小团队），同时保持各自数据的私密边界：

- **多成员数据隔离**：所有笔记、保险库条目、附件与中转文件都带 `owner_id`，服务端逐行校验访问权，成员之间**默认互不可见**。
- **三档可见性**：`private`（仅自己）、`family_read`（成员只读）、`family_edit`（成员可读可改）。私密笔记（`is_locked`）**始终不参与共享**，即使标记为共享也不会泄露。
- **一次性邀请码**：管理员生成邀请（`POST /api/family/invites`），凭邀请码加入（`POST /api/family/join`）。邀请码以哈希入库（`code_hash` + 唯一索引），用过即失效。
- **成员管理**：可修改成员角色、重置成员口令、撤销邀请与移除成员（`/api/family/members/:id`、`/api/family/invites/:id`）。
- **共享中转站**：中转文件同样支持 `private` / 共享空间的可见性档位，成员之间可互传文件而不经过第三方。
- **按需开启**：个人版默认关闭（`family_enabled: false`），可在设置页开启后邀请成员；不启用时行为与个人版完全一致。

> **升级提示**：v1.0.0 的数据库迁移为**纯增量**（新增 `users` / `family_config` / `family_invites` 表与 `owner_id` 列，无 `DROP` / `DELETE` / `RENAME`），现有笔记、附件、保险库与版本历史全部保留，`storage.key` 不会被重新生成。升级前仍建议先做一次备份。

### 10. 中英双语与多平台客户端（v1.1.0+）

- **界面双语**：Web 与桌面端可「跟随系统 / 简体中文 / English」三档切换，文案集中维护在 `web/src/i18n/{zh-CN,en-US}.ts`，选择结果记在本地 `motely_locale`。
- **多平台安装包**：Release 同时提供 Linux（AppImage / deb）、Windows（MSI / setup.exe）、macOS（dmg）与 Android（APK）客户端，并附带统一更新清单 `latest.json` 供自动更新使用。
- **公开演示模式**（可选）：设置 `MOTELY_DEMO=1` 可启用只读体验实例——固定口令、灌入示例笔记、每晚 UTC 重置并限制上传体积，适合放在小规格公网机器上做公开演示。**该模式下口令是公开的，不可用于存放真实数据**；个人部署默认关闭（`/api/health` 会返回 `demo: false`）。

---

## 系统与安全架构

### 1. 主推网络与部署架构（数据留在内网）

为了在不暴露家庭宽带、且不需要家庭公网 IP 或开放 `80/443` 端口的前提下随时随地安全访问，Motely 主推 **“家里内网存数据 + 公网低配 VPS 内网穿透”** 架构：

```text
  用户设备（手机浏览器 / 电脑 Web / 桌面客户端）
                   │
                   │  HTTPS (443) + 客户端零知识加解密
                   ▼
┌─────────── 公网入口区（无状态，1C512M 低配 VPS 即可）───────────┐
│                                                               │
│   Caddy / Nginx（自动签发 HTTPS 证书、终结 TLS）               │
│         │                                                     │
│         │ 仅转发本机回环 127.0.0.1:18080（禁止外部直接访问）   │
│         ▼                                                     │
│   frps（0.0.0.0:7000，强制 TLS + 48 位随机 auth.token 鉴权）  │
└───────────────────────────────▲───────────────────────────────┘
                                │
             frp TLS 加密隧道（由内网主动向外发起连接）
                                │
┌─────────── 家庭 / 个人内网区（全部数据与密钥驻留）─────────────┐
│                                                               │
│   frpc ──▶ Motely 服务端（127.0.0.1:8080，不监听公网网卡）     │
│                 │                                             │
│                 ▼                                             │
│           单一加密数据目录（/var/lib/motely）                  │
│           ├── motely.db      （SQLCipher 全库加密）           │
│           ├── attachments/   （分块 AES-256-GCM 密文）        │
│           ├── storage.key    （静态存储主密钥）               │
│           └── backups/       （每日 age / MBK2 加密快照）     │
└───────────────────────────────────────────────────────────────┘
```

### 2. 软件模块分层

```text
┌─────────────────────────── 客户端层 ───────────────────────────┐
│  web/ (React 19 + Vite + CodeMirror 6 + Web Crypto E2EE)       │
│  apps/client/ (Tauri 2 轻客户端：钥匙串 / 全局速记 / 离线队列) │
└───────────────────────────────┬───────────────────────────────┘
                                │ REST / Sync API (JSON + Bearer/Cookie)
┌─────────────────────── Rust 单二进制后端 ───────────────────────┐
│  motely-cli    命令行入口（serve / doctor / export / backup /  │
│                restore / auth reset）                          │
│  motely-server Axum HTTP 路由、中间件、静态前端托管             │
│  motely-auth   Setup Token、Argon2id、TOTP、配对、限速、审计    │
│  motely-core   SQLCipher、AES-GCM 附件、CJK FTS5、增量同步      │
└───────────────────────────────┬───────────────────────────────┘
                                │
                          data/ 加密存储
```

### 3. 安全边界说明

| 角色位置 | 持有内容 | 看不到 / 拿不到的内容 | 风险影响 |
|---|---|---|---|
| **公网 VPS**（`frps` + 反代） | 域名 HTTPS 证书、`frp` 隧道 `auth.token` | **无** `motely.db`、**无**附件、**无** `storage.key`、**无**访问口令与保险库主密语 | 即使 VPS 停止续费、被重装或失陷，笔记与附件本体仍在内网且不丢失 |
| **家里内网设备**（`Motely` + `frpc`） | `motely.db`（密文）、加密 `attachments/`、`storage.key`、Argon2id 哈希 | 无保险库明文、无客户端主密语、无上锁私密笔记明文 | 仅需做好内网物理访问隔离与加密异地灾备 |
| **用户终端**（浏览器 / 客户端） | 会话凭证、用户口令与保险库主密语（仅在内存/可选系统钥匙串中解密） | — | 私密条目与上锁笔记在本地完成加解密后才上传密文 |

---

## 部署方案

### 服务器配置要求

跑 Motely 服务端时用预构建包或镜像。最低与推荐如下，测量和出处见 **[docs/deploy.md](docs/deploy.md)**。

| | 最低 | 推荐 |
|---|---|---|
| 处理器 | 1 vCPU | 1–2 vCPU |
| 内存 | 512 MB 整机（`install.sh` 二进制安装） | 1–2 GB（Docker 用这一档） |
| 磁盘 | 约 1 GB 可用，另加笔记、附件和备份 | SSD，容量按附件来留 |
| 系统 | 64 位 Linux，`x86_64`/`amd64` 或 `aarch64`/`arm64`，`install.sh` 需要 systemd | 同上。拉取发布包或 `ghcr.io/cuakerlab/motely`，不要在服务器上编译 |

公开演示 <https://142-111-211-102.sslip.io>（Docker，v1.1.1，演示模式，几篇示例笔记，空闲）容器内存约 3.7 MiB，CPU 约 0%，该机 compose 上限 384 MiB。镜像约 47 MB，4 篇示例笔记的数据卷约 2.6 MB，v1.1.1 Linux 发布包约 6.8 MB（amd64 6,764,611 字节，arm64 6,759,026 字节）。官方 `deploy/docker-compose.yml` 把 motely 容器限制在 `512m`。演示宿主机是 2 vCPU / 2 GB，同时还跑着别的服务。文档里的 2 核 2 GB 档只负责拉取，不要在机器上 `cargo build` 或 `docker compose build`。

磁盘增长主要来自附件和每日加密备份，默认保留 14 天（`MOTELY_BACKUP_RETENTION_DAYS`）。没有 systemd 时用 Docker，不要在容器里跑 `install.sh`。支持的发行版是 Debian、Ubuntu、RHEL、AlmaLinux、Rocky、Fedora、openSUSE。只转发流量、不存数据库的公网入口仍然是 1 核 512 MB（`frps` + Caddy/Nginx），见上文架构图。

### 方案一（主推）：家庭内网存数据 + 公网 VPS 内网穿透

> 适合希望把全部笔记数据留在家里（软路由、MiniPC、NAS、旧笔记本等 Linux 设备），同时在手机和外网电脑上通过域名 HTTPS 随时访问的场景。完整细节与排查方法见 **[内网穿透部署完全指南](deploy/FRP_DEPLOY.md)**。

#### 核心流程（4 步完成）

1. **准备域名与 VPS 安全组**
   - 将域名（如 `notes.example.com`）的 **A 记录** 指向公网 VPS IP（申请证书前如使用 Cloudflare 请先切为“仅 DNS / 灰云”）。
   - 在公网 VPS 云厂商安全组仅放行 TCP `80`、`443`、`7000`；**切勿放行**内部回环转发端口 `18080` 与本机服务端口 `8080`。

2. **在公网 VPS 部署 `frps` + HTTPS 反代**
   ```bash
   curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
   # 国内服务器访问 GitHub 较慢时可加加速前缀：
   # curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- --github-proxy https://ghfast.top/
   ```
   按向导选择 `1) 公网 VPS 服务端`，填写域名、选择 `Caddy`（自动 HTTPS）、回车默认生成 48 位随机 `auth.token`。执行结束后终端会输出客户端配对命令。

3. **在家里内网 Linux 设备部署 `frpc` + `Motely`**
   在家里设备运行向导（若尚未安装 Motely，向导会**自动询问并顺带安装仅监听 `127.0.0.1:8080` 的 Motely 服务**）：
   ```bash
   curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
   ```
   按向导选择 `2) 家里内网电脑`，填入公网 VPS IP、隐式粘贴第 2 步生成的 `auth.token` 并确认安装本机 Motely（可顺带启用每日 `age` 加密热备）。

4. **初始化工作区**
   看到 `TLS 穿透隧道已建立` 后，在手机或电脑浏览器访问 `https://你的域名`，输入家里设备终端（或 `sudo journalctl -u motely -n 50`）中打印的 `SETUP TOKEN`，设置访问口令并保存 10 个一次性恢复码即可使用。

> 除 `frp` 外，若不想自备公网 VPS 或仅限个人组网，也可参考 [内网穿透部署指南](deploy/FRP_DEPLOY.md#六其他内网穿透方案简述) 了解 Cloudflare Tunnel / Tailscale 的适用边界。

---

### 方案二（备选）：单台 Linux 服务器直接一键部署

适合直接把服务与数据放在单台云主机或仅限局域网直连（配合 `--no-domain --proxy none`）的场景，支持 Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE（`x86_64` 与 `arm64`），无需预先安装 Rust、Node.js 或 Docker：

```bash
# 交互式安装向导（引导配置域名、Caddy/Nginx 自动 HTTPS、防火墙与每日加密热备）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh

# 国内加速 / 无人值守部署示例
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --github-proxy https://ghfast.top/
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --domain notes.example.com --proxy caddy -y

# 使用本地离线发布包安装 / 升级
sudo sh ./deploy/install.sh --package ./motely-0.1.0-linux-amd64.tar.gz

# 常用运维管理
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- status
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- upgrade
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- reconfigure
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- uninstall
```

### 方案三（备选）：本地打包并一键远程部署

适合目标机器无法访问 GitHub，或需将本地未发版代码直接推送到服务器部署：

```bash
# 交互模式：在本地通过 Docker 编译静态包并上传到目标主机引导安装
./deploy/deploy-remote.sh

# 传参模式（支持 --skip-build 复用 dist/ 已有包）
./deploy/deploy-remote.sh --host user@your-server --domain notes.example.com --proxy caddy -y

# 仅在本地生成发布包与 SHA256 校验（产物在 dist/）
./deploy/build-release.sh --arch amd64
```

### 一键更新（已部署服务的自动升级）

服务装好之后，后续拿到新代码只需执行一条命令即可完成「打包 → 上传 → 备份 → 替换 → 重启 → 健康检查 → 失败自动回滚」全流程。

**服务器端自更新**（服务已装在服务器上，直接拉取线上最新版本）：

```bash
# 更新到最新版（自动备份旧数据，失败自动回滚）
sudo motely-update

# 只检查是否有新版本，不执行更新
sudo motely-update --check

# 查看当前版本与运行状态
sudo motely-update --status

# 更新到指定版本
sudo motely-update --version v1.0.0
```

> `sudo motely-update` 是安装时部署到 `/usr/local/bin/motely-update` 的软链接（实际文件位于 `/opt/motely/bin/update.sh`），随每次升级自动更新到最新版本。

**本地一键更新到远程服务器**（本机是开发机、服务器是部署机时最常用）：

```bash
# 拉取最新代码后执行：自动打包、上传并在远端完成升级
git pull && ./deploy/update-local.sh --host root@your-server

# 复用已有发布包，跳过重新编译
./deploy/update-local.sh --host root@your-server --skip-build

# 只想在本地打包，不上传
./deploy/update-local.sh --local-only
```

**本机自更新（macOS / launchd 部署）**（本机同时是开发机和部署机时使用，如 Mac mini）：

```bash
# 一键部署（推荐）：拉取最新代码 → 构建 → 签名 → 部署 → 重启 → 健康检查 → 失败自动回滚
./deploy/deploy.sh

# 安装为全局命令，之后在任意目录直接执行
./deploy/deploy.sh --install
motely-deploy            # 等价于 ./deploy/deploy.sh

# 只做一次数据备份
./deploy/deploy.sh --backup-only

# 查看当前版本与运行状态
./deploy/deploy.sh --status

# 本地已是目标代码时跳过 git pull
./deploy/deploy.sh --local
```

> 默认数据目录 `/data/Motely`、监听地址 `127.0.0.1:8080`，可通过 `MOTELY_DATA_DIR`、`MOTELY_ADDR` 覆盖。
> `motely-deploy` 支持软链调用（脚本会自动解析符号链接定位仓库），安装到 `~/.local/bin` 无需 sudo。

**发布新版本的标准流程**：

```bash
# 1. 统一提升版本号（同步 Cargo / web / 桌面端 / 鸿蒙端）
./deploy/bump-version.sh patch        # 或 minor / major，或直接指定 0.2.3

# 2. 提交并打标签（服务器端一键更新依赖 GitHub Release）
git commit -am "release v1.0.0"
git tag -a v1.0.0 -m "release v1.0.0" && git push --tags

# 3. 构建发布包并上传到 GitHub Release（产物名为 motely-1.0.0-linux-amd64.tar.gz）
./deploy/build-release.sh --arch amd64
```

> 服务器端更新脚本默认从 GitHub Releases 拉取最新版本；国内网络可加 `--github-proxy https://ghfast.top/`，或改用 `--package ./motely-1.0.0-linux-amd64.tar.gz` 使用离线包更新。

### 方案四（备选）：Docker Compose 部署

```bash
cd deploy
# 启动 Motely（默认仅监听 127.0.0.1:8080，数据持久化在命名卷 motely_data）
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# 同时启动内置 Caddy 自动签发 HTTPS 证书
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build
```

发布标签会把多架构镜像推到 `ghcr.io/cuakerlab/motely`。小机器请直接拉取，不要在服务器上编译。Caddy / Nginx 与公开演示 `demo.motely.me` 的步骤见 **[docs/deploy.md](docs/deploy.md)**。各商店与签名密钥见 **[docs/RELEASING.md](docs/RELEASING.md)**。

---

## 数据备份、恢复与卸载

### 1. Web 页面可视化操作（推荐）

进入工作区右上角 **设置 → `// 05 数据自检、备份与恢复`**（均需口令 Step-up 二次验证并记入审计日志）：
- **创建全量加密备份**：设置独立备份口令（至少 12 位），生成含数据库与全部加密附件的 `.motelybak`（`MBK2`）归档并保存至服务器或下载到本地。
- **服务器备份管理**：查看 `data/backups/` 下全部备份，支持一键 **下载 / 从此备份热恢复 / 删除**。
- **上传本地备份恢复**：上传 `.motelybak` 或 `.db` 恢复（跨机迁移可展开填写原机 `storage.key`），恢复前系统会自动留底 `pre-restore-*.db`。

### 2. 每日自动加密热备与运维命令

`install.sh` 默认会启用 `motely-backup.timer`（每日 03:30 触发）。配置位于 `/etc/motely/backup.env`（权限 `600`，未配置加密方式时不生成明文备份）：

```env
# 推荐：age 公钥加密（私钥离线保管）
MOTELY_BACKUP_AGE_RECIPIENT=age1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
# 或：独立高强度口令加密（Argon2id + AES-256-GCM 封装为 .motelybak）
# MOTELY_BACKUP_PASSPHRASE=your-strong-backup-passphrase
```

```bash
# 立即执行一次加密备份
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- backup

# 从 .motelybak 加密备份恢复（自动停服 -> 校验留底 -> 恢复并修复权限 -> 重启自检）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- restore \
  --file /var/lib/motely/backups/motely-20261204-033000.db.motelybak

# 从 .age 加密备份恢复（需提供离线保存的 backup.key 私钥）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- restore \
  --file /var/lib/motely/backups/motely-20261204-033000.db.age --age-identity ./backup.key

# 离线 CLI 命令（自定义数据目录场景）
motely --data-dir ./data backup --passphrase "your-strong-backup-passphrase"
motely --data-dir ./data restore --file ./backups/motely-xxxx.db.motelybak --passphrase "your-strong-backup-passphrase" --yes

# 卸载 Motely（默认保留 /var/lib/motely 数据与 /etc/motely 配置；加 --purge 彻底清除不可恢复）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- uninstall
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- uninstall --purge

# 卸载 frp 内网穿透服务（不影响 Motely 数据）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- uninstall
```

> **重要安全提醒**：请务必离线备份 `/var/lib/motely/storage.key`（或妥善保管 `MOTELY_STORAGE_KEY`）、10 个一次性恢复码以及 `age` 备份私钥。丢失 `storage.key` 时，即便保留了 `motely.db` 与 `attachments/` 也无法解密历史数据。

---

## 目录结构

```text
Motely/
├── Cargo.toml                 # Rust Workspace 配置
├── crates/
│   ├── motely-core/           # SQLCipher 存储、AES-GCM 附件分块加密、CJK FTS5 检索、增量同步、保险库、文件中转站
│   ├── motely-auth/           # SETUP TOKEN、Argon2id 口令、TOTP、会话、限速、配对、恢复码、审计
│   ├── motely-server/         # Axum HTTP 服务、认证中间件、静态前端托管、公开分享 / MCP / 更新分发路由
│   └── motely-cli/            # `motely` 命令行入口（serve / doctor / export / backup / restore / auth reset）
├── apps/
│   ├── client/                # Tauri 2 跨端客户端（macOS/Windows/Android/iOS 工程；钥匙串与全局速记）
│   └── harmony/               # HarmonyOS NEXT 原生客户端（ArkTS + ArkWeb + AssetStoreKit）
├── web/                       # React 19 + Vite + CodeMirror 6 前端（含桌面/移动端自适应、PWA、分享与文件中转）
├── deploy/                    # 一键安装 / 一键更新、frp 内网穿透指南与脚本、Docker Compose、Caddy/Nginx/systemd 模板
├── prototype/                 # 高保真静态交互原型（纯 HTML/CSS/JS）
├── design/                    # 视觉参考与设计素材
├── CHANGELOG.md               # 版本更新日志
└── LICENSE                    # MIT 开源协议
```

---

## CLI 命令与环境变量

### 子命令

| 命令 | 说明 |
|---|---|
| `motely serve` | 启动 HTTP 服务与静态前端托管 |
| `motely doctor [--rebuild-thumbs] [--prune-revisions-days 30]` | 自检 SQLCipher 加密、数据库完整性、FTS 索引与附件目录状态；可选重建缩略图或清理历史版本 |
| `motely export --offline --out ./motely-export` | 离线导出全部未上锁笔记与附件（含 YAML frontmatter，兼容 Obsidian） |
| `motely backup [--out ./backups] [--age-recipient <pubkey> \| --passphrase <pass> [--db-only]]` | 使用 `VACUUM INTO` 生成一致性热备；`--passphrase` 默认打包全量 `.motelybak`（`MBK2`），支持系统 `age` 公钥加密 |
| `motely restore --file <path> [--passphrase <pass> \| --age-identity <key>] [--backup-storage-key <hex>] [--yes]` | 校验完整性后从 `.motelybak`（`MBK2`/`MBK1`）、`.age` 或 `.db` 原子恢复（自动留底 `pre-restore-*.db`） |
| `motely auth reset` | 重置认证凭证（保留全部笔记、附件及密文），下次启动生成新 `SETUP TOKEN` |

### `motely serve` 参数与环境变量

| CLI 参数 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--addr <ADDR>` | `MOTELY_ADDR` | `127.0.0.1:8080` | 服务监听地址 |
| `--data-dir <DIR>` | `MOTELY_DATA_DIR` | `./data` | 数据目录（存放 `motely.db`、`attachments/`、`cache/`、`storage.key`） |
| `--domain <DOMAIN>` | `MOTELY_DOMAIN` | 无（自动从 Host 推断） | 可选：显式固定对外访问域名，未设置时读取 `X-Forwarded-Host` / `Host` |
| `--storage-key <HEX>` | `MOTELY_STORAGE_KEY` | 无（读取/生成 `data/storage.key`） | 64 位 Hex 静态存储密钥 |
| `--web-dir <DIR>` | `MOTELY_WEB_DIR` | 自动探测 `./web/dist` | 前端构建产物目录 |

---

## 从源码构建与本地开发

### 环境要求
- Rust 工具链（`cargo` / `rustc`）
- Node.js 20+ 与 `npm`

```bash
# 1. 构建前端资源（产物输出至 web/dist/）
cd web && npm install && npm run build && cd ..

# 2. 编译并启动后端（首次启动将在终端打印 SETUP TOKEN）
cargo run --release --bin motely -- serve --addr 127.0.0.1:8080

# 3. 测试与校验
cargo test --workspace
cd apps/client/src-tauri && cargo test
```

- 预览桌面客户端开发态：`cd apps/client && npm run dev:mac`（本机打包 macOS：先 `npm run build:mac` 出 `.app`，再 `npm run build:dmg` 出 DMG）。
- 若自配反代，参考 [deploy/Caddyfile.example](deploy/Caddyfile.example) 与 [deploy/nginx.conf.example](deploy/nginx.conf.example)；当请求头包含 `X-Forwarded-Proto: https` 时，会话 Cookie 会自动附加 `Secure` 属性。

---

## 开发路线图

- **M0 原型 ✅**：高保真交互原型（首页、初始化、登录、笔记工作区、`⌘K`、保险库、设置与安全）
- **M1 核心 ✅**：SQLCipher 存储、分块 AES-GCM 附件仓库、仅位图预览/其余下载、CJK FTS5 检索、乐观锁与离线导出
- **M2 身份 ✅**：`SETUP TOKEN` 初始化、Argon2id 口令 + 限速、TOTP、设备配对、一次性恢复码、Append-only 速记、审计日志
- **M3 保险库与私密笔记 ✅**：零知识密码保险库（PBKDF2 + AES-256-GCM + AAD + 5 次密文历史 + 回收站）、`secret:` 引用、单篇私密笔记及附件客户端上锁（WebAuthn Passkey 实时签名待生产 HTTPS 环境进一步验证）
- **M4 打磨 ✅**：一致性热备（`VACUUM INTO` + `age` / Argon2id+AES-GCM 备份封装）、Obsidian 兼容导出、存储自检面板、PWA 离线外壳与手机浏览器响应式兼容（系统 `age` 加密分支依赖宿主机安装 `age`）
- **M5 桌面端 ✅**：Tauri 2 轻客户端（系统钥匙串快速解锁、`⌥Space` 全局速记、断网只读缓存与待发队列；未做 macOS `.dmg` 公证签名）
- **M6 同步与跨端 ✅**：基于 `sync_seq` 的多端增量双向同步（`GET /api/sync/pull`、`POST /api/sync/push`）、Tauri 2 移动端工程配置，以及 HarmonyOS NEXT（`apps/harmony`，ArkTS + ArkWeb + `AssetStoreKit`）原生壳工程编译就绪（尚未在真实 iOS / Android / HarmonyOS 物理设备运行联调）
- **M7 协作与分发 ✅**：最小权限远程 MCP 协作（能力级授权与逐条吊销）、免鉴权公开分享（附件按 `sha256` 隔离、可撤销可过期）、文件中转站 Drop（全链路 SHA-256 校验、断点续传、TTL 过期）、客户端自动更新（minisign 签名校验 + 服务端 `/api/updates/*` 分发）
- **M10 多平台与国际化 ✅**：中英双语界面（跟随系统 / 手动切换）、Linux（AppImage/deb）+ Windows（MSI/exe）+ macOS（dmg）+ Android（APK）多平台客户端发布与 `latest.json` 更新清单、GitHub Pages 官网与文档站、可选的公开演示模式
- **M9 协作空间 ✅**：协作空间多成员数据隔离（`owner_id` 逐行校验）、三档可见性（`private` / `family_read` / `family_edit`，私密笔记始终不共享）、一次性邀请码（哈希入库）、成员管理与共享中转站；个人版默认关闭该能力
- **M8 运维体验 ✅**：一键更新脚本体系（`deploy/update.sh` 服务端、`update-local.sh` 远端推送、`update-mac.sh` 本机自更新）、统一版本号管理（`deploy/bump-version.sh` 同步 Cargo / Web / 桌面端 / 鸿蒙端）、Linux 发布包与客户端安装包自动化流水线

---

## 版本更新日志

完整变更见 [CHANGELOG.md](CHANGELOG.md)。近期里程碑：

| 版本 | 主要内容 |
|---|---|
| **v1.2.0** | 笔记二级分组与自建笔记本（可改名/删除）；私密笔记可保留标题线索；上传可取消且重试可见；各端非图片附件下载修复；网页登录自托管滑块拼图验证码；可修改保险库主密码；macOS DMG 改由独立脚本生成 |
| **v1.1.2** | 加强公开部署的登录失败限速；新建或修改口令时拒绝过弱口令（已有口令仍可登录）；笔记工具栏共享范围标签不再被遮挡；邀请链接不再重复拼接地址，设置页正确显示邀请到期时间；草稿删除与重复保存得到修正；协作空间文案改为「共享空间」，邀请注册错误提示更清楚；官网补充部署硬件要求与可复制的安装提示词 |
| **v1.1.1** | 中英双语（zh-CN / en-US，可跟随系统或手动切换）；修复 Windows 桌面端编译（`GlobalHotKeyManager` 的 HWND 不是 `Send + Sync`，不再放进 `app.manage`，Alt+Space 全局速记保留） |
| **v1.1.0** | 多平台客户端发布（Linux AppImage/deb、Windows MSI/exe、macOS dmg、Android APK）与 `latest.json` 更新清单；公开演示模式 `MOTELY_DEMO=1`；官网与文档站（GitHub Pages） |
| **v1.0.0** | 个人版正式定版；新增**协作空间**：多成员数据隔离（`owner_id` 逐行校验）、三档可见性（`private` / `family_read` / `family_edit`）、一次性邀请码、成员管理与共享中转站；数据库纯增量迁移，现有数据零丢失 |
| **v0.2.4** | 修复 macOS 中转站复制文件失败与分享外链预览无响应；修复公开取件页深浅色按钮错位与深色模式卡片样式 |
| **v0.2.3** | 暗房显影灯箱；笔记与中转站双向流转；全端上传进度弹层与分享目标选择器；中转站预览修复；新增一键部署脚本 `deploy/deploy.sh`；README 补齐全部新功能说明并新增 CHANGELOG |
| **v0.2.2** | 文件中转站 Drop（全链路 SHA-256 校验、断点续传）；移动端保存状态图标裁切修复；鸿蒙版本号补齐与外链打开修复；分享预览按钮与 Tauri 外链点击修复；CI 打包修复（含 `update.sh` 补入） |
| **v0.2.1** | 客户端自动检查更新与 minisign 签名一键升级；服务端 `/api/updates/*` 更新分发；免鉴权公开分享链接与附件隔离；MCP 鉴权隔离强化；桌面端会话加密；MIT 协议 |
| **v0.2.0** | 一键更新脚本体系（服务端 / 远端 / 本机 macOS）与统一版本号管理；最小权限远程 MCP 协作能力；图片与笔记加载性能优化（含呼吸加载动画） |
| **v0.1.1** | 跨洋链路加载卡顿与图片上传优化；鸿蒙端系统分享原生直传与笔记左滑删除；大附件上传 502 修复 |

---

## 附录：新增 HTTP 接口

| 接口 | 鉴权 | 说明 |
|---|---|---|
| `GET /api/share/:token` | 免鉴权 | 读取公开分享笔记的渲染内容 |
| `GET /api/share/:token/a/:sha256` | 免鉴权 | 读取该分享笔记引用的指定附件 |
| `GET /api/shares` | 需登录 | 列出全部有效分享 |
| `DELETE /api/shares/:id` | 需登录 | 撤销指定分享 |
| `POST /api/drop` | 需登录 | 创建中转文件条目 |
| `GET /api/drop/:id` | 需登录 | 读取中转文件元数据 |
| `GET /api/drop/:id/download` | 需登录 | 下载中转文件 |
| `POST /api/drop/:id/share` | 需登录 | 为中转文件生成分享链接 |
| `POST /api/drop/from-attachment` | 需登录 | 将笔记附件送入中转站 |
| `POST /api/drop/:id/to-attachment` | 需登录 | 将中转站文件转回笔记附件 |
| `POST /api/drop/purge-expired` | 需登录 | 清理已过期中转文件 |
| `GET /api/drop-share/:token` | 免鉴权 | 读取中转文件的公开分享页 |
| `GET /api/updates/*file` | 公开只读 | 分发更新包 / 校验文件 / 签名 |
| `GET /api/family/overview` | 需登录 | 协作空间概览（成员、配置、统计） |
| `GET /api/family/config` / `PATCH /api/family/config` | 需登录 | 读取 / 修改协作空间配置 |
| `GET /api/family/invites` | 需登录 | 列出邀请记录 |
| `POST /api/family/invites` | 需登录 | 生成一次性邀请码 |
| `DELETE /api/family/invites/:id` | 需登录 | 撤销邀请 |
| `GET /api/family/invites/:id` | 免鉴权 | 加入页展示邀请信息 |
| `POST /api/family/join` | 免鉴权 | 凭邀请码加入协作空间 |
| `PATCH /api/family/members/:id` | 需登录 | 修改成员角色 / 状态 |
| `POST /api/family/members/:id/reset-passphrase` | 需登录 | 重置指定成员口令 |

---

## 开源与出品

- **出品团队**：**CuakerLab（歘客实验室）**
- **项目定位**：专为你一人定制的私有加密笔记与零知识密码金库（*Bespoke Single-Owner Private Notes & Vault*）
- **开源协议**：MIT（[LICENSE](LICENSE)）
- **开源仓库**：<https://github.com/cuakerlab/Motely>

## 认可与致谢

本项目认可并感谢 [LINUX DO](https://linux.do/) 社区，欢迎佬友们来提 Issue 和 PR。
