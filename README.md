# Motely（微记）

> 只做四件事：**写**（Markdown）、**收**（图片 / 文件）、**藏**（零知识密码保险库 / 私密笔记）、**找**（CJK 全文检索），每件都做精。

Motely 是一个克制的个人自托管（单用户）Markdown 笔记与私密信息管理应用，由单二进制后端（Rust / Axum / SQLCipher）与前端（React 19 / Vite / CodeMirror 6）组成，所有持久化状态集中在单个 `data/` 目录中。

---

## 核心特性（当前已实装 M1 + M2）

- **落盘静态加密防拖库**
  - 数据库使用 **SQLCipher（AES-256）** 全库加密（`motely.db`）。
  - 附件采用两级 SHA-256 分桶目录（`data/attachments/xx/yy/<sha256>`）与流式分块 **AES-256-GCM** 加密存储。
  - 存储密钥默认保存在 `data/storage.key`，或通过环境变量 `MOTELY_STORAGE_KEY` 传入，密钥不入库。
- **全类型附件上传与安全隔离**
  - 支持图片、PDF、ZIP 等任意文件上传，通过 `attachment://<sha256>` 协议引用。
  - 仅安全白名单位图（PNG / JPEG / WebP / GIF / AVIF）支持正文内联预览及 `w=256` / `w=1200` 缩略图。
  - 其余文件（PDF、ZIP、SVG 等）在正文中渲染为下载卡片，响应强制附带 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff` 与 `CSP: sandbox`。
- **CJK 全文检索与管理**
  - 基于 SQLite FTS5 + 中文分字索引，支持 1~N 字中文匹配与精确行号定位，支持 `#标签`、`in:<笔记本>`、`has:image`、`has:file`、`is:pinned` 等过滤语法。
  - 更新接口采用 `base_version` 乐观锁防静默覆盖，支持 30 天版本历史、回收站恢复与离线 Markdown 导出。
- **零硬件自适应身份认证**
  - **15 分钟一次性初始化令牌**：首次启动时在服务器终端打印 `SETUP TOKEN`，浏览器凭令牌完成初始化。
  - **高熵访问口令 + 限速**：无用户名设计，使用 Argon2id 存储访问口令，配合登录失败指数退避限速与审计日志。
  - **RFC 6238 TOTP 两步验证**：支持动态验证码校验，密钥以独立加密形式落盘。
  - **多设备配对与恢复机制**：支持 6 位配对码 + 4 Emoji 校验码批准新设备、10 个一次性恢复码，以及 `motely auth reset` 服务器终端重置兜底。
  - **Append-only 速记 Token**：只写不读的 Bearer Token，仅允许向收件箱写入速记（`POST /api/capture`），无权读取任何笔记或附件。
  - **Step-up 二次验证**：修改口令、启停 TOTP、吊销设备、重新生成恢复码等敏感操作前要求重新验证口令。

---

## 目录结构

```text
Motely/
├── Cargo.toml                 # Rust Workspace 配置
├── crates/
│   ├── motely-core/           # SQLCipher 存储、AES-GCM 附件分块加密、CJK FTS5 检索、笔记 CRUD
│   ├── motely-auth/           # 初始化令牌、Argon2id 口令、TOTP、会话、限速、配对、恢复码、审计
│   ├── motely-server/         # Axum HTTP 服务、认证中间件与静态前端托管
│   └── motely-cli/            # `motely` 命令行入口（serve / doctor / export / backup / auth reset）
├── apps/
│   └── desktop/src-tauri/     # Tauri 2 轻客户端（桌面钥匙串与全局快捷键；含 staticlib/cdylib 移动端入口配置）
├── web/                       # React 19 + Vite + CodeMirror 6 前端（含离线缓存、待发队列与增量同步）
├── prototype/                 # 高保真静态交互原型（纯 HTML/CSS/JS）
└── design/                    # 视觉参考与设计素材
```

---

## 快速开始

### 环境要求

- Rust 工具链（`cargo` / `rustc`）
- Node.js 20+ 与 `npm`

### 1. 构建前端资源

```bash
cd web
npm install
npm run build
```

构建产物会生成在 `web/dist/`，`motely serve` 默认会自动探测 `./web/dist`。

### 2. 启动服务端

```bash
# 默认零配置启动：自动根据请求 Host / X-Forwarded-Host 识别访问地址
cargo run --release --bin motely -- serve --addr 127.0.0.1:8080

# 如需显式固定对外域名（也可通过环境变量 MOTELY_DOMAIN 传入）：
MOTELY_DOMAIN=notes.example.com cargo run --release --bin motely -- serve --addr 127.0.0.1:8080
```

首次启动且 `data/` 目录未初始化时，终端会打印一次性初始化令牌：

```text
[motely] ┌──────────────────────────────────────────────┐
[motely] │ SETUP TOKEN  MTLY-XXXX-XXXX-XXXX   (15 min) │
[motely] └──────────────────────────────────────────────┘
```

在浏览器访问服务地址，按向导输入令牌、设置访问口令并保存 10 个一次性恢复码即可进入工作区。

### 3. 预览高保真原型（可选）

```bash
cd prototype
python3 -m http.server 5174
# 浏览器打开 http://localhost:5174/
```

---

## CLI 命令与环境变量

### 子命令

| 命令 | 说明 |
|---|---|
| `motely serve` | 启动 HTTP 服务与静态前端托管 |
| `motely doctor [--rebuild-thumbs] [--prune-revisions-days 30]` | 自检 SQLCipher 加密、数据库完整性、FTS 索引与附件目录状态；可选重建缩略图或清理旧历史版本 |
| `motely export --offline --out ./motely-export` | 不启动服务，直接离线导出未上锁笔记（含 YAML frontmatter 与 `attachments/`，兼容 Obsidian） |
| `motely backup [--out ./backups] [--age-recipient <pubkey> \| --passphrase <pass>]` | 使用 `VACUUM INTO` 生成一致性热备快照，支持系统 `age` 公钥加密或 Argon2id + AES-256-GCM 独立口令加密（`.motelybak`） |
| `motely auth reset` | 重置认证凭证（保留全部笔记、附件及密文），下次启动会生成新 `SETUP TOKEN` |

### `motely serve` 参数与环境变量

| CLI 参数 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--addr <ADDR>` | `MOTELY_ADDR` | `127.0.0.1:8080` | 服务监听地址 |
| `--data-dir <DIR>` | `MOTELY_DATA_DIR` | `./data` | 数据目录（存放 `motely.db`、`attachments/`、`cache/`、`storage.key`） |
| `--domain <DOMAIN>` | `MOTELY_DOMAIN` | 无（自动从请求 Host 推断） | 可选：显式固定对外访问域名（如 `notes.example.com`），未设置时自动读取 `X-Forwarded-Host` / `Host` |
| `--storage-key <HEX>` | `MOTELY_STORAGE_KEY` | 无（自动读取/生成 `data/storage.key`） | 64 位 Hex 静态存储密钥 |
| `--web-dir <DIR>` | `MOTELY_WEB_DIR` | 自动探测 `./web/dist` | 前端构建产物目录 |

---

## 生产部署与一键分发

仓库内置 [deploy/](file:///Users/lishiguang/aiworkspace/Motely/deploy) 部署脚本与容器化模板，所有脚本均通过命令行参数或环境变量配置域名与地址，无硬编码私人信息，适合自用及对外分发。

### 方式一：本地交叉打包并一键部署到远程 Linux 服务器（推荐低配 VPS）

目标服务器无需安装 Rust、Node.js 或 Docker，本机通过 Docker 编译纯静态 `musl` 二进制并安全配置 `systemd` 与反向代理：

```bash
# 1a. 若远端使用 Caddy：一键打包并安全追加 Caddyfile（自动备份+校验）
./deploy/deploy-remote.sh \
  --host user@your-server \
  --domain notes.example.com \
  --with-caddy

# 1b. 若远端使用 Nginx + certbot：一键生成独立站点配置并自动签发 HTTPS 证书
./deploy/deploy-remote.sh \
  --host user@your-server \
  --domain notes.example.com \
  --with-nginx --with-certbot

# 如果只想在本地生成发布包与 SHA256 校验（产物在 dist/）：
./deploy/build-release.sh --arch amd64
```

- `--with-caddy` 会备份原 `/etc/caddy/Caddyfile` 并运行 `caddy validate`；`--with-nginx` 仅新增独立站点文件并运行 `nginx -t`，均不会影响服务器上的已有站点或服务。
- 首次初始化时会在终端打印一次性 `SETUP TOKEN`。

### 方式二：目标服务器直接运行单机安装/升级脚本

```bash
# 1) 从 GitHub Releases 自动下载对应架构静态包并部署（需先发布 tag）
sudo ./deploy/install.sh --domain notes.example.com --with-caddy

# 2) 或使用离线发布包直接安装 / 升级（保留现有 /var/lib/motely 与 storage.key）
sudo ./deploy/install.sh --package ./motely-0.1.0-linux-amd64.tar.gz --domain notes.example.com --with-caddy
```

### 方式三：Docker Compose 部署

```bash
cd deploy
# 启动 Motely（默认仅监听 127.0.0.1:8080，数据持久化在 ./data）
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# 如需同时启动内置 Caddy 自动签发 HTTPS 证书（先将 Caddyfile.example 复制并修改为 ./Caddyfile）：
cp Caddyfile.example Caddyfile
docker compose --profile caddy up -d --build
```

### 每日自动加密热备（systemd timer）

`install.sh` 默认会启用 `motely-backup.timer`（每日 03:30 触发）。为避免明文落盘，仅当您在 `/etc/motely/backup.env` 配置了以下任一项时才会生成备份到 `/var/lib/motely/backups`（默认保留 14 天）：

```env
# 推荐：age 公钥（需宿主机安装 age，私钥离线保管）
MOTELY_BACKUP_AGE_RECIPIENT=age1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
# 或：独立高强度加密口令（使用 Argon2id + AES-256-GCM 封装为 .motelybak）
# MOTELY_BACKUP_PASSPHRASE=your-strong-backup-passphrase
```

---

## HTTPS 反向代理部署示例（Caddy）

生产环境建议监听 `127.0.0.1:8080`，并通过 Caddy / Cloudflare Tunnel 等反代开启 HTTPS。当检测到 `X-Forwarded-Proto: https` 时，服务端会话 Cookie 会自动附加 `Secure` 属性：

```caddyfile
notes.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

> **安全提示**：请妥善备份 `data/storage.key`（或妥善保管自行设置的 `MOTELY_STORAGE_KEY`）以及初始化时生成的 10 个一次性恢复码；若丢失存储密钥，即使保留 `motely.db` 与 `attachments/` 也无法解密数据。

---

## 开发与测试

```bash
# 运行 Rust 单元测试（motely-core 与 motely-auth）
cargo test --workspace

# 编译二进制
cargo build --bin motely

# 前端类型检查与打包
cd web && npm run build

# Tauri 2 桌面与移动端配置校验及单元测试（桌面环境）
cd apps/desktop/src-tauri && cargo test
```

### 增量双向同步接口

- `GET /api/sync/pull?note_since=<seq>&vault_since=<seq>&limit=200`：按单调递增 `sync_seq` 游标分页拉取笔记（含软删除墓碑与恢复状态，私密笔记仅返回密文元数据）及密码保险库密文条目增量变更。
- `POST /api/sync/push`：批量提交离线队列或跨设备变更（支持 `create` / `update` / `delete` / `restore`），按条目校验乐观锁 `base_version`，冲突项写入 `conflicts` 且不中断同批次其余合法操作。

---

## 开发路线图

- **M0 原型 ✅**：高保真交互原型（首页、初始化、登录、笔记工作区、`⌘K`、保险库视图、设置与安全）
- **M1 核心 ✅**：SQLCipher 存储、分块 AES-GCM 附件仓库、仅位图预览/其余下载、CJK FTS5 检索、乐观锁与离线导出
- **M2 身份 ✅**：`SETUP TOKEN` 初始化、Argon2id 访问口令 + 限速、TOTP、设备配对、一次性恢复码、Append-only 速记、审计日志
- **M3 保险库与私密笔记 ✅**：零知识密码保险库（PBKDF2 + AES-256-GCM + AAD + 5 次密文历史 + 回收站）、`secret:` 安全引用、单篇私密笔记及附件客户端上锁（WebAuthn Passkey 实时签名待 HTTPS 部署环境验证）
- **M4 打磨 ✅**：一致性热备（`VACUUM INTO` + `age` / Argon2id+AES-GCM 备份封装）、Obsidian 兼容 ZIP 在线/离线导出、存储自检面板、PWA 离线外壳与移动端响应式布局（注：系统 `age` CLI 加密分支依赖宿主机安装 `age`）
- **M5 桌面端 ✅**：Tauri 2 轻客户端（系统钥匙串保存/快速解锁主密语、`⌥Space` 全局速记、断网只读缓存 + 离线待发队列；未做 macOS `.dmg` 公证打包）
- **M6 同步与移动 ✅**：基于 `sync_seq` 的多端增量双向同步（`GET /api/sync/pull`、`POST /api/sync/push`、乐观锁冲突检测、批量离线重连推送与界面 `SYNC #N` 状态）+ Tauri 2 移动端入口配置就绪（未在真实 iOS/Android 移动端交叉编译运行 `cargo tauri ios/android build`）
