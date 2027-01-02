# Motely（微记）系统设计方案 v0.3

> 只做四件事：**写**（Markdown）、**收**（图片/附件）、**藏**（密码保险库）、**找**（全文检索），每件都做精。

**已确定**：个人自托管（单用户）· 只加密保险库 · 后端 Rust · **无密码登录** · 高保真原型（见 `prototype/`）

**v0.3 变更**：身份体系从「WebAuthn Passkey + 设备配对 + PRF 解锁」简化为「**绑定码 + 设备密钥签名 + TOTP 二次认证**」；新增 M4 打磨与 M5 客户端的界面规范。安全设计见 §2，设计板见 `design/`。

---

## 1. 产品原则

| 原则 | 落地 |
|---|---|
| 少而精 | 刻意不做：协作、AI、插件、数据库视图、白板、多级目录 |
| 数据归你 | 一个二进制 + 一个 `data/` 目录；笔记就是 Markdown，随时导出 |
| 无密码 | 身份由「设备私钥 + 动态验证码」共同证明，没有可被撞库/钓鱼/爆破的口令 |
| 快 | 首屏 < 1s，检索 < 50ms，全键盘可操作 |

---

## 2. 安全方案（核心 · v0.3 重写）

### 2.1 威胁模型

| 威胁 | 对策 |
|---|---|
| 公网扫描、暴力破解 | 登录需要**设备私钥签名 + TOTP 双要素**同时成立；未知凭证与错误验证码都限速并记审计 |
| 钓鱼网站 | 绑定阶段记录**服务器公钥指纹**，客户端固定校验；动态码 30 秒窗口不可重放 |
| 会话劫持 | `__Host-` Cookie，`HttpOnly; Secure; SameSite=Strict`，绑定设备 ID；敏感操作要求 5 分钟内再验证 |
| 设备丢失 | 在任一已信任设备上吊销该设备及其绑定码；保险库 5 分钟自动锁定 |
| 服务器或备份泄露 | 保险库是零知识密文；笔记靠磁盘加密 + **age 加密备份**保护 |
| XSS 窃取保险库明文 | 严格 CSP（禁用内联脚本）；Markdown 用 DOMPurify 清洗；附件以 `Content-Disposition` + `CSP: sandbox` 返回，SVG 一律按附件下载 |
| 所有设备都丢了 | 恢复码（一次性）→ 兜底：SSH 到服务器执行 `motely auth reset` |

> [!IMPORTANT]
> 信任根是**服务器本身**：能登录服务器 shell 的人，就有权重置身份。对个人自托管来说，这比「邮箱找回密码」更简单，也更安全。

### 2.2 身份模型：三段式（v0.3 简化）

v0.2 使用 WebAuthn Passkey + PRF 扩展。实际使用中它有两个问题：浏览器兼容性参差、新增设备需要物理接触已信任设备才能完成 WebAuthn 握手，用户反馈「太重」。

v0.3 换成一套**三段式**模型，把「建立信任」和「每次使用」彻底分开：

```mermaid
flowchart TB
  subgraph P1["① 绑定 · 一次性"]
    A["新设备安装<br/>生成 ed25519 密钥对"] --> B["向服务器申请绑定码<br/>MTLY-XXXX-XXXX"]
    B --> C["已信任设备扫码<br/>双方核对同一绑定码"]
    C --> D["指纹批准<br/>服务器登记公钥"]
    D --> E["绑定码即刻作废<br/>不可复用"]
  end
  subgraph P2["② 每次使用 · 双要素"]
    F["设备私钥签名<br/>服务器随机 challenge"] --> H["输入 6 位 TOTP"]
    H --> I["双要素通过<br/>签发会话"]
  end
  subgraph P3["③ 保险库解锁 · 独立"]
    J["设备密钥"] --> K["Vault Key"]
    L["备用主密语"] --> K
    M["恢复密钥"] --> K
    K --> N["AES-256-GCM"]
  end
```

#### ① 绑定：双方认同后绑定该码

| 步骤 | 动作 |
|---|---|
| 1 | 新设备首次打开，生成 **ed25519 密钥对**，私钥存系统钥匙串（macOS Keychain / Windows DPAPI / Android Keystore），**永不上传** |
| 2 | 新设备向服务器申请**绑定码**（形如 `MTLY-7F3K-92QD`，5 分钟有效、一次性），同时展示服务器公钥指纹 `SHA256:9f2c…a1e0` |
| 3 | 已信任设备扫码或输入绑定码，**双方屏幕显示同一绑定码**，用户肉眼核对一致 |
| 4 | 已信任设备用指纹/Touch ID 批准，服务器登记新设备公钥 |
| 5 | 绑定码立即作废，任何人无法用旧码重放 |

> [!TIP]
> 「双方核对同一绑定码」是关键一步：它把「你在给谁授权」变成一个人眼可验的事实，比纯协议确认更抗中间人。

首次部署时没有已信任设备，退回 v0.2 的**初始化令牌**流程：服务器终端打印一次性 `SETUP TOKEN`，用它完成第一个设备绑定。

#### ② 每次使用：设备签名 + TOTP 双要素

```
设备                                  服务器
 ├─ 读取服务器 challenge a7f3…21b9 ─────▶
 ├─ 用本地私钥签名 ─────────────────────▶  验签（公钥）
 │                                        ├─ 要求 TOTP：6 位动态码
 │◀───────────── 提示输入 6 位动态码 ─────┤
 ├─ 用户输入（来自手机验证器 App）──────▶  校验 TOTP + 防重放
 │                                        └─ 签发会话 Cookie（绑定设备 ID）
```

**为什么 TOTP 由服务器校验、而不是让设备自行判断？**

TOTP 的本质是「你手上有服务器也持有的共享密钥」。若共享密钥只存在服务器侧，服务器就能自己生成验证码——等于给了服务器一把万能钥匙。因此 v0.3 明确：

- **TOTP 密钥存在服务器的 `totp_secrets` 表中，但只有它自己校验**；服务器在 v0.2 是信任根的前提下，这已经是可接受的取舍。
- **真正阻止服务器冒充你的，是设备私钥**——它不在服务器上，服务器无法签出合法 challenge 响应。
- 换言之：**TOTP 防的是「攻击者拿到你的设备/会话」，设备私钥防的是「攻击者只攻破服务器」**。两者叠加，覆盖两类威胁。

若追求更严格的「服务器也无法冒充」，可把 TOTP 改为**客户端侧校验**：服务器下发时间同步的 challenge 计数，设备本地比对，服务器只验签不验码。本版本先落地服务器侧校验，客户端侧校验列入备选。

| 因子 | 载体 | 作用 | 丢失后 |
|---|---|---|---|
| 设备私钥 | 设备钥匙串 | 防「只攻破服务器」 | 该设备需重新绑定 |
| TOTP 码 | 手机验证器 App | 防「拿到设备或会话」 | 用恢复码重新绑定 |
| 服务器指纹 | 双方核对 | 防中间人与钓鱼 | 重新绑定 |

#### ③ 敏感操作：5 分钟内再验证

导出全部笔记、吊销设备、重置绑定码、重新生成恢复码——这些操作要求 **5 分钟内完成过一次 TOTP 验证**。会话表记录 `last_step_up_at`，超时的请求返回 `428 Precondition Required`，前端引导用户重新输入动态码。

### 2.3 保险库加密（零知识，指纹即解锁）

> [!NOTE]
> v0.2 用通行密钥的 PRF 扩展派生 KEK。v0.3 移除 PRF 依赖——PRF 在 Firefox 与部分旧系统上不可用，且它把「解锁保险库」和「浏览器 WebAuthn 实现」绑死了。

保险库解锁改为**三把互相独立的钥匙**，任何一把泄露都不影响其他两把：

```mermaid
flowchart LR
  DK["设备密钥<br/>ed25519 私钥"] -->|"HKDF-SHA256"| K1["KEK₁"]
  PP["备用主密语"] -->|"Argon2id m=64MB t=3"| K2["KEK₂"]
  RK["保险库恢复密钥<br/>256bit"] --> K3["KEK₃"]
  K1 & K2 & K3 -->|"各自解封一份"| VK["Vault Key 256bit"]
  VK -->|"AES-256-GCM（条目标题也加密）"| C[("vault_items 密文")]
```

- Vault Key 随机生成，**每种解锁方式各包裹一份**（`vault_wrapped_keys` 表）。增删设备时不需要重新加密所有条目。
- **恢复码只能恢复登录，解不开保险库**。要解开保险库需要设备密钥、主密语或恢复密钥三选一——这是刻意保留的分工。
- 解锁后 Vault Key 只存在页面内存里（不可导出的 `CryptoKey`），锁定时丢弃；复制到剪贴板的内容 30 秒后清空；明文显示 15 秒后自动隐藏。
- 笔记中只存引用 ` ```secret:<item-id>``` `，所以导出、备份、检索索引里都不会出现明文。

### 2.4 网络与存储

- 内置 `rustls` 和 ACME 自动证书。**域名在初始化时就确定下来**（绑定码绑定公钥指纹后，域名变更会让已有绑定失效）。
- 推荐的部署方式：只在内网访问 + Tailscale 远程访问。确实要暴露到公网时，可以在前面加一层 Cloudflare Access。
- 笔记明文存在 SQLite 里（这样才能做全文检索和缩略图），建议服务器开启磁盘加密（LUKS / FileVault）。
- 每天 03:00 用 `VACUUM INTO` 生成快照，再用 **age 公钥**加密，私钥离线保存。

---

## 3. 四大功能（简述）

- **写**：CodeMirror 6 Live Preview；一级笔记本 + `#标签` + 置顶；800ms 自动保存；版本历史 30 天（见 §7.2）。
- **收**：粘贴、拖拽上传；按 SHA-256 内容寻址去重；生成 WebP 缩略图；剥离 EXIF（见 §7.4）。
- **藏**：登录、银行卡、Wi‑Fi、SSH、API Key、安全笔记；TOTP 动态码；密码生成器；可反查「被哪些笔记引用」。
- **找**：SQLite FTS5 `trigram`（支持中文子串）；按块索引并记录行号，回车后跳到命中行；过滤语法 `#标签 in:笔记本 has:image is:pinned`；保险库条目只在客户端解锁后，在内存里检索。

---

## 4. Rust 架构

```
motely/
├─ crates/
│  ├─ motely-core     领域模型 · rusqlite(bundled, FTS5) · 检索 · 附件 · 版本
│  ├─ motely-auth     绑定码 · ed25519 签名 · TOTP 校验 · 会话 · 审计
│  ├─ motely-server   axum · tower-http(CSP/压缩) · rust-embed 内嵌前端 · rustls-acme
│  └─ motely-cli      serve | auth reset | backup | export   (clap)
├─ web/               React + TS + Vite + CodeMirror 6 · WebCrypto / argon2-wasm
└─ apps/desktop/      Tauri 2 —— 直接复用 motely-core，可离线
```

| 关注点 | crate |
|---|---|
| HTTP | `axum`、`tokio`、`tower-http` |
| 存储 / 检索 | `rusqlite`（bundled + fts5），单写线程 + 读连接池 |
| 认证 | `ed25519-dalek`、`totp-rs`、`argon2` |
| 附件 | `sha2`、`image`（缩略图、去除 EXIF） |
| 备份 | `age` |
| 可观测 | `tracing` |

> [!TIP]
> 后端选 Rust 有个额外好处：Tauri 客户端可以直接链接 `motely-core`，桌面端离线时就在本地跑同一套存储和检索逻辑，同步只需要交换变更记录。

### 4.1 依赖变化（v0.2 → v0.3）

| crate | v0.2 | v0.3 | 原因 |
|---|---|---|---|
| 认证 | `webauthn-rs` | `ed25519-dalek` + `totp-rs` | 移除浏览器 WebAuthn 依赖，降低实现与兼容成本 |
| 密钥派生 | WebAuthn PRF | `hkdf` | PRF 支持面窄 |
| 密码哈希 | `argon2` | `argon2`（不变） | 仍用于主密语与恢复码 |
| 移除 | — | `webauthn-rs`、`prf` 相关 | 复杂度下降约 1/3 |

---

## 5. 数据模型（v0.3）

```sql
notebooks(id, name, sort)
notes(id, notebook_id, title, body_md, pinned, version, created_at, updated_at, deleted_at)
note_revisions(id, note_id, body_md, created_at)
attachments(sha256 PK, mime, size, w, h, created_at);  note_attachments(note_id, sha256)
blocks_fts  -- FTS5(note_id UNINDEXED, line_no UNINDEXED, heading, content, tokenize='trigram')

-- 身份（v0.3 重写）
devices(id, name, kind, public_key, device_secret_pub NULL, created_at, last_seen_at, revoked_at)
pair_codes(id, code_hash, device_pubkey, expires_at, used_at, requested_from_ip)
totp_secrets(id, secret_enc, confirmed_at, last_used_counter)
sessions(id_hash, device_id, expires_at, last_step_up_at)
recovery_codes(id, code_hash, used_at)
server_fingerprint(sha256_pubkey, created_at)   -- 绑定时钉住的服务器公钥指纹
audit_log(id, at, event, device_id, ip, ok)

-- 保险库
vault_wrapped_keys(id, method{device|passphrase|recovery}, device_id NULL, kdf_params, salt, wrapped_key)
vault_items(id, ciphertext, nonce, version, updated_at)
```

| 变化 | 说明 |
|---|---|
| `credentials` → `devices.public_key` | 不再有独立的 WebAuthn 凭证表，设备公钥即凭证 |
| 新增 `pair_codes` | 绑定码哈希 + 一次性 + 过期 |
| 新增 `totp_secrets` | TOTP 共享密钥（服务端校验模式） |
| 新增 `server_fingerprint` | 钉住服务器公钥指纹，防中间人 |
| `vault_wrapped_keys.method` | `prf` → `device`，解锁来源从「浏览器 PRF」改为「设备密钥」 |
| `sessions` | 保留 `last_step_up_at`，改为记录 TOTP 再验证时间 |

---

## 6. API（v0.3）

```
-- 绑定
GET  /api/pair/code              -- 新设备申请绑定码（返回 code + server_fingerprint）
POST /api/pair/approve           -- 已信任设备批准（需 TOTP 再验证）
POST /api/setup/verify-token     -- 首次部署：初始化令牌
GET  /api/setup/token

-- 登录（双要素）
POST /api/auth/challenge         -- {device_id?} → challenge + 需要 TOTP
POST /api/auth/verify            -- {sig, totp} → 会话 Cookie
POST /api/recovery/redeem        -- 恢复码（只恢复登录，不解保险库）

-- 数据
GET|POST|PATCH|DELETE /api/notes[/:id]    GET /api/search?q=
POST /api/attachments    GET /a/:sha256?w=480
GET  /api/vault/keys   GET|PUT|DELETE /api/vault/items[/:id]   (只传输密文)
GET  /api/devices   DELETE /api/devices/:id   GET /api/audit   GET /api/export
```

| 端点 | 变化 |
|---|---|
| `/api/webauthn/register/*`、`/api/webauthn/login/*` | **删除**，替换为 `/api/auth/challenge` + `/api/auth/verify` |
| `/api/pair/start`、`/api/pair/:id/poll` | 简化为 `/api/pair/code` + `/api/pair/approve`（去掉轮询，批准方主动推送） |
| `/api/vault/keys` | 解封来源从 PRF 改为设备密钥 / 主密语 / 恢复密钥 |

---

## 7. 界面规范（v0.3 新增部分）

已有界面（官网、初始化、登录、笔记、⌘K、保险库、设置）见 `prototype/`。以下为 v0.3 补充的设计板，源文件在 `design/`。

### 7.1 绑定流程（设计板 `motely-01-bind`）

四个面板依次对应 §2.2 的绑定四步：

| 面板 | 内容 |
|---|---|
| 01 · BIND | 新设备：申请绑定码、显示 `MTLY-7F3K-92QD` 与二维码、服务器指纹 `SHA256:9f2c…a1e0` |
| 02 · CONFIRM | 已信任设备：核对同一绑定码、绿色对勾「与二维码内容一致」、指纹批准 |
| 03 · 服务器 | 终端记录 `device bound` / `public key ed25519:7d3f…c91a` / `pairing code consumed` |
| 04 · 已绑定设备 | 设备列表：公钥、绑定时间、最近使用、吊销入口；当前设备红色左边框 |

### 7.2 版本历史与深色模式（设计板 `motely-04-polish`）

- **版本历史**：右侧抽屉，五个快照行，每行显示时间、类型（自动保存）、`+12 −3` 增删统计；最新一条标 `CURRENT`；底部「恢复此版本」恢复动作把当前内容另存为新版本。
- **深色模式（Ink）**：`--bg #0f0e15`、`--surface #16151e`、`--side #121119`，红色仅用于焦点与主按钮。
- **附件图库**：4×3 缩略图网格，每张下方显示 SHA-256 前缀与体积；角标 `EXIF 已剥离`；被引用的缩略图红色描边 + 「已引用 3」徽标。
- **PWA 安装**：安装卡片 + 离线可用状态 + 已同步绿点。

### 7.3 客户端形态（设计板 `motely-05-clients`）

| 形态 | 关键点 |
|---|---|
| Tauri 桌面端 | 原生窗口，复用 `motely-core`，离线可用 |
| 全局速记 | `⌥Space` 唤起小浮窗，一行输入 + 笔记本选择，`⌘↵` 直接写入收件箱 |
| 移动端 | Tauri 2 for iOS/Android，笔记列表与编辑器两栏 |
| 同步状态 | 顶栏「离线 · 3 条待同步」琥珀点，冲突条目红色标记 |

### 7.4 安全架构图（设计板 `motely-03-arch`）

三条泳道：绑定（一次性）、每次使用（双要素）、保险库解锁（三种独立解封）。图例区分「服务器可见 / 仅本地可见 / 校验方向 / 可离线」。

### 7.5 登录与二次认证（设计板 `motely-02-signin`）

| 面板 | 内容 |
|---|---|
| DEVICE PROOF | 极简深色屏，无任何密码输入框；显示 `challenge a7f3…21b9` 与「设备签名已验证 · ed25519」 |
| 二次认证 | 6 个数字格 + 23s 倒计时环，提示「打开你的验证器 App」；备用「用恢复码」 |
| 再次验证 | 敏感操作弹窗，徽标「上次验证 3 分钟前」，提示导出/吊销/重置都需此步 |
| AUTO-LOCK | 锁定倒计时 4:12、会话绑定信息、立即锁定与查看审计日志 |

### 7.6 视觉规范

沿用 cindy.cn 的配色：cream `#F3EDE2`、paper `#FAF6EE`、ink `#0F0E15`、强调红 `#F43D3F`。字体是 Anton（展示标题）、Geist（界面和正文）、Geist Mono（元信息）；分区编号用 `// 01`，配合十字准星角标和扫描线动效。应用内部保持克制，红色只用在焦点、主按钮和保险库上。

---

## 8. 路线图（v0.3）

| 阶段 | 内容 | 状态 |
|---|---|---|
| **M0 原型** | 高保真 HTML：官网、初始化、登录、笔记、⌘K、保险库、设置与安全 | ✅ |
| **M1 核心** | Rust workspace、笔记 CRUD、附件、FTS5 检索与行定位、导出 | 计划 |
| **M2 身份** | **绑定码**、设备密钥签名、TOTP 双要素、会话、恢复码、审计 | 计划 |
| **M3 保险库** | 设备密钥 / 主密语 / 恢复密钥三种解封、条目 CRUD、secret 引用、TOTP、生成器 | 计划 |
| **M4 打磨** | 版本历史、深色模式、附件图库、PWA、age 备份、官网上线 | 计划 |
| **M5 客户端** | Tauri 桌面端（设备密钥、全局速记、离线），之后做移动端 | 计划 |

### 8.1 v0.3 带来的工作量变化

| 项 | v0.2 | v0.3 | 说明 |
|---|---|---|---|
| 身份依赖 | `webauthn-rs`（重） | `ed25519-dalek` + `totp-rs`（轻） | 去掉 attestation / UV 协商 / PRF 三块复杂度 |
| 新增工作量 | — | TOTP 校验、防重放、绑定码生命周期 | 量级小于删掉的 WebAuthn 部分 |
| 用户步骤 | 新设备需物理接触已信任设备完成 WebAuthn 握手 | 扫码 + 核对 6 位码 + 指纹 | 步骤更少、更易讲清楚 |
| 弱化 | — | 无跨设备通行密钥自动同步 | 换设备要重新绑定一次 |
