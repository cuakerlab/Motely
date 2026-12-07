# Motely · 私笺

> **专为你一人而设的私有加密笺簿与零知识金库——一库仅侍一主，数据留于自家内网，思想与密钥唯你可阅。**
>
> **CuakerLab（歘客实验室）出品** · 开源仓库：<https://github.com/cuakerlab/Motely>

<p align="center">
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

### 3. 多端协同、移动浏览与离线增量同步

- **Web 端（桌面 + 手机浏览器自适应 + PWA）**：桌面端为三栏工作区；移动端（`<= 900px`）自动切换为侧边滑出抽屉、笔记/保险库主从全屏切换、双行编辑器工具栏、横向可滚表格与刘海屏安全区适配，并自带 PWA 离线外壳。
- **跨端轻客户端（`apps/client` / `apps/harmony`）**：
  - Tauri 2 桌面与移动端（`apps/client`）：支持系统钥匙串保存/快速解锁主密语、`⌥Space` 全局速记、断网只读缓存与离线待发队列。
  - HarmonyOS NEXT 原生壳（`apps/harmony`）：基于 ArkTS + ArkWeb，对接 `AssetStoreKit` 安全凭据存储、加密附件拦截代理、原生文件选择器与定时清空剪贴板，见 [apps/harmony/README.md](apps/harmony/README.md)。
- **增量双向同步**：基于单调递增 `sync_seq` 游标的 `GET /api/sync/pull` 与 `POST /api/sync/push` 接口，支持断网重连批量提交与按条目的乐观锁冲突提示。

### 4. 可视化与自动化加密备份

- **Web 页面可视化运维**：在 **设置 → `// 05 数据自检、备份与恢复`** 中（经 Step-up 口令验证后），可一键自检存储、创建含数据库与全部加密附件的 `.motelybak`（`MBK2`）全量备份、下载归档，或上传本地备份原子热恢复。
- **服务端自动热备**：依托 SQLite `VACUUM INTO` 一致性快照，配合 systemd 定时器每日生成 `age` 公钥加密或 Argon2id + AES-256-GCM 独立口令加密备份。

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
sudo motely-update --version v0.2.0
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
# 完整升级：备份 → 拉代码 → 构建 → 签名 → 部署 → 重启 → 健康检查（失败自动回滚）
./deploy/update-mac.sh

# 只做一次数据备份
./deploy/update-mac.sh --backup-only

# 本地已是目标代码时跳过 git pull
./deploy/update-mac.sh --no-pull
```

> 默认数据目录 `/data/Motely`、监听地址 `127.0.0.1:8080`，可通过 `MOTELY_DATA_DIR`、`MOTELY_ADDR` 覆盖。

**发布新版本的标准流程**：

```bash
# 1. 统一提升版本号（同步 Cargo / web / 桌面端 / 鸿蒙端）
./deploy/bump-version.sh patch        # 或 minor / major，或直接指定 0.2.0

# 2. 提交并打标签（服务器端一键更新依赖 GitHub Release）
git commit -am "release v0.2.0"
git tag -a v0.2.0 -m "release v0.2.0" && git push --tags

# 3. 构建发布包并上传到 GitHub Release（产物名为 motely-0.2.0-linux-amd64.tar.gz）
./deploy/build-release.sh --arch amd64
```

> 服务器端更新脚本默认从 GitHub Releases 拉取最新版本；国内网络可加 `--github-proxy https://ghfast.top/`，或改用 `--package ./motely-0.2.0-linux-amd64.tar.gz` 使用离线包更新。

### 方案四（备选）：Docker Compose 部署

```bash
cd deploy
# 启动 Motely（默认仅监听 127.0.0.1:8080，数据持久化在命名卷 motely_data）
MOTELY_DOMAIN=notes.example.com docker compose up -d --build

# 同时启动内置 Caddy 自动签发 HTTPS 证书
MOTELY_DOMAIN=notes.example.com docker compose --profile caddy up -d --build
```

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
│   ├── motely-core/           # SQLCipher 存储、AES-GCM 附件分块加密、CJK FTS5 检索、增量同步、保险库
│   ├── motely-auth/           # SETUP TOKEN、Argon2id 口令、TOTP、会话、限速、配对、恢复码、审计
│   ├── motely-server/         # Axum HTTP 服务、认证中间件与静态前端托管
│   └── motely-cli/            # `motely` 命令行入口（serve / doctor / export / backup / restore / auth reset）
├── apps/
│   ├── client/                # Tauri 2 跨端客户端（macOS/Windows/Android/iOS 工程；钥匙串与全局速记）
│   └── harmony/               # HarmonyOS NEXT 原生客户端（ArkTS + ArkWeb + AssetStoreKit）
├── web/                       # React 19 + Vite + CodeMirror 6 前端（含桌面/移动端自适应、PWA 与离线同步）
├── deploy/                    # 一键安装 / 一键更新、frp 内网穿透指南与脚本、Docker Compose、Caddy/Nginx/systemd 模板
├── prototype/                 # 高保真静态交互原型（纯 HTML/CSS/JS）
└── design/                    # 视觉参考与设计素材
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

- 预览桌面客户端开发态：`cd apps/client && npm run dev:mac`（打包 macOS 安装包：`npm run build:mac`）。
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

---

## 开源与出品

- **出品团队**：**CuakerLab（歘客实验室）**
- **项目定位**：专为你一人定制的私有加密笔记与零知识密码金库（*Bespoke Single-Owner Private Notes & Vault*）
- **开源协议**：MIT（[LICENSE](LICENSE)）
- **开源仓库**：<https://github.com/cuakerlab/Motely>

## 认可与致谢

本项目认可并感谢 [LINUX DO](https://linux.do/) 社区，欢迎佬友们来提 Issue 和 PR。
