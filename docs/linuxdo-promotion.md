# Motely（私笺）· LINUX DO 开源推广帖

> 本文件是「发帖文案 + 发布须知」的完整交付稿。**必须由作者本人手动发帖**（社区规定不可由 AI 代发），
> 正文中标记为「需截图发布」的部分请用配套图片 `docs/linuxdo/post-part1.png`、`docs/linuxdo/post-part2.png` 上传，或自行改写为本人表述。

---

## 一、帖子元信息

| 项 | 内容 |
|---|---|
| 标题 | `【开源推广】Motely 私笺：把笔记和密钥留在家里内网，公网 VPS 只做无状态穿透的加密笔记本` |
| 标签 | `开源推广`（必选）· `软件开发`（可选）· **不要打 `原创`** |
| 分类 | 开发调优（社区内 #开源推广 帖多发于此；资源荟萃亦可） |
| 项目仓库 | <https://github.com/cuakerlab/Motely> |
| 当前版本 | v0.2.0（Release 已提供 Linux amd64 / arm64 发布包） |
| 协议 | MIT |

备选标题（更短/更强调痛点，二选一）：

- `【开源推广】Motely 私笺：自建加密笔记，笔记和密钥都不出家门`
- `【开源推广】不想把笔记放云上的话——Motely，一个单用户的零知识加密笔记本`

---

## 二、发布须知（发帖前逐项核对）

社区依据：[社区基本规范](https://linux.do/guidelines) · [关于开源推广类主题的补充公告](https://linux.do/t/topic/1776670) · [官方开源推广声明模板](https://linux.do/t/topic/1776558)

- [x] **帖子已打 `#开源推广` 标签** —— 发帖时在标签里选上，否则不予通过。
- [x] **项目完整开源** —— 后端（`crates/*`）、前端（`web/`）、桌面端（`apps/client`）、鸿蒙端（`apps/harmony`）、部署脚本（`deploy/`）全部在仓库内，无闭源核心、无付费墙、无隐藏服务。
- [x] **项目已链接认可 LINUX DO 社区** —— 仓库 `README.md` 顶部有 LINUX DO 徽章与友链，底部「认可与致谢」段落有 <https://linux.do/> 超链接（本次已补齐）。
- [x] **开源许可证** —— 仓库根目录已补 `LICENSE`（MIT，与 `Cargo.toml` 中 `license = "MIT"` 一致）。
- [x] **正文以截图形式发出** —— 社区要求 AI 生成/润色的项目介绍不能直接以大段富文本粘贴，需截图上传。本目录已提供 `docs/linuxdo/post-part1.png` 与 `docs/linuxdo/post-part2.png`，可直接上传。
- [x] **不要打 `#原创` 标签** —— 该标签的定义是「非 AI 生成、润色内容」，本帖正文为 AI 润色并以截图发出，不适用；社区另有 `AIGC未截图` 违规标记，正是要求用截图形式发布 AIGC 内容。
- [x] **不诱导求赞 / 不刷量 / 不引流** —— 文案内没有「求 star」「求点赞」「加群」等表述，仅保留「欢迎提 Issue 和 PR」。
- [x] **无未授权素材** —— 配图请用自己运行 Motely 时的真实截图（仓库 `design/refs/*.png` 是**设计稿**，不要当作真机截图发布）。
- [x] **声明模板五项如实填写** —— 全部为「是」，前提是上面各项已落实。

> ⚠️ 声明模板里承诺「永久有效，接受社区和佬友监督」，所以 README 的 LINUX DO 友链**请勿删除**。

---

## 三、声明模板（发帖时插入，文字照抄官方原文）

编辑器右上角 `</>` → 「插入模版」→ 选「开源推广发帖模板」，然后把五项都改成「是」；或在正文最前面直接粘贴：

```markdown
#### 本帖使用社区开源推广，符合推广要求。我申明并遵循社区要求的以下内容：
* **我的帖子已经打上 开源推广 标签：** 是
* **我的开源项目完整开源，无未开源部分：** 是
* **我的开源项目已链接认可 LINUX DO 社区：** 是（项目 README.md 已添加 LINUX DO 友链）
* **我帖子内的项目介绍，AI生成、润色内容部分已截图发出：** 是
* **以上选择我承诺是永久有效的，接受社区和佬友监督：** 是

*以下为项目介绍正文内容，AI生成、润色内容已使用截图方式发出*

---
```

---

## 四、正文内容（需截图发布）

> 下面这段就是帖子的正文。**请以截图形式发出**（用 `docs/linuxdo/post-part1.png` + `docs/linuxdo/post-part2.png`），或按同样的信息量改写成自己的话。
> 建议贴图顺序：先贴「项目是什么」，再贴「架构图」，再贴「界面截图」，最后贴「部署命令」。

### 4.1 开场

佬友们好，给大家分享一个自己写的工具：**Motely（私笺）**——一个单用户的加密笔记，数据和密钥都留在自己家里内网，公网上那台机器只当一个不带任何数据的入口。

它不是 Notion 的替代品，也没有协作和团队权限，就是想自己安静写点东西、存点不想外泄的东西。

### 4.2 它只做四件事

- **写**：Markdown 编辑 + 预览（CodeMirror 6），`attachment://<sha256>` 直接内联引用附件
- **收**：图片和文件拖进笔记，附件加密后落盘
- **藏**：零知识密码保险库 + 单篇私密笔记，客户端端到端加密，服务端只存密文
- **找**：SQLite FTS5 + 中文分字索引，1 个字也能搜到，命中直接给行号；支持 `#标签`、`in:<笔记本>`、`has:image`、`has:file`、`is:pinned` 组合过滤（`⌘K` / `Ctrl+K`）

### 4.3 架构上最不一样的一点：公网那台机器是无状态的

大多数自托管方案是「数据库直接跑在公网 VPS 上」，端口一开就等于把库摆在公网上。

Motely 主推的是另一套：**家里内网存数据 + 公网低配 VPS 做无状态内网穿透**。

```
手机 / 电脑浏览器 / 桌面客户端
            │  HTTPS(443) + 客户端零知识加解密
            ▼
公网 VPS（1C512M 即可，无状态）
  Caddy/Nginx 签 HTTPS 证书 → frps(TLS + 48 位随机 auth.token)
            ▲  frp TLS 隧道，由内网主动向外发起
            │
家里内网设备（软路由 / MiniPC / NAS / 旧笔记本）
  frpc → Motely 服务端（127.0.0.1:8080，不监听公网网卡）
  └── motely.db(SQLCipher 全库加密) · attachments/(分块 AES-256-GCM) · storage.key · backups/
```

也就是说：**公网那台 VPS 上没有数据库、没有附件、没有存储密钥、没有访问口令**。它停费、被重装甚至被攻破，笔记本体还在家里，这台机器只是个转发隧道。反向连接是内网主动向外发，所以不需要公网 IP，也不用在路由器上开 80/443。

### 4.4 安全细节

- 落盘：数据库 SQLCipher（AES-256）全库加密；附件按两级 SHA-256 分桶 + 流式分块 AES-256-GCM；`storage.key` 单独存放，不入库
- 零知识：保险库条目与私密笔记正文/附件走客户端 PBKDF2 + AES-256-GCM + AAD 端到端加密，服务端只见密文和必要索引元数据
- 身份：无用户名设计，口令用 Argon2id 存储，登录失败指数退避限速 + 审计日志；首次启动终端打印 15 分钟有效的 `SETUP TOKEN` 完成初始化
- 两步验证：RFC 6238 TOTP；新设备用 6 位配对码 + 4 个 Emoji 在已登录设备上批准；另有 10 个一次性恢复码
- Step-up：改口令、启停 TOTP、吊销设备、恢复备份等敏感操作前要再验一次口令
- 速记 Token 只能往收件箱写入速记，读不到任何数据
- 附件隔离：只有白名单位图（PNG/JPEG/WebP/GIF/AVIF）能内联预览，其余一律走下载卡片，响应强制 `Content-Disposition: attachment` + `nosniff` + `CSP: sandbox`，挡掉 SVG/HTML 跨站脚本

### 4.5 日常体验

- Web 端自适应：桌面三栏工作区，手机浏览器自动切成抽屉式布局，还带 PWA 离线外壳
- Tauri 2 跨端客户端：系统钥匙串快速解锁、`⌥Space` 全局速记、断网只读缓存 + 离线待发队列
- HarmonyOS NEXT 原生壳：ArkTS + ArkWeb，对接 `AssetStoreKit` 安全凭据存储、加密附件拦截代理、原生文件选择器、定时清空剪贴板
- 增量双向同步：`sync_seq` 单调游标 + `GET /api/sync/pull` / `POST /api/sync/push`，断网重连批量提交，冲突按条目提示
- 防误覆盖：更新接口用 `base_version` 乐观锁，内置 30 天版本历史与回收站
- 导出：`motely export --offline` 导出兼容 Obsidian 目录结构的 Markdown / ZIP
- 备份：Web 设置页一键生成 `.motelybak`（MBK2）加密全量备份并支持热恢复；服务端用 SQLite `VACUUM INTO` 做每日一致性快照，可选 `age` 公钥或独立口令加密

### 4.6 部署

家里内网设备 + 公网 VPS 穿透（主推）：

```bash
# 公网 VPS 上执行，向导选 1) 公网 VPS 服务端
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh

# 家里内网设备上执行，向导选 2) 家里内网电脑（可顺带装 Motely 与每日加密热备）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
```

单台 Linux 服务器直接部署：

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh
```

支持 Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE，`x86_64` 与 `arm64` 均可，**不需要预装 Rust、Node.js 或 Docker**。国内网络慢可以加 `--github-proxy https://ghfast.top/`。

装完统一用 `sudo motely-update` 升级：自动「打包 → 备份 → 替换 → 重启 → 健康检查 → 失败回滚」，也可以 `--check` 只查版本。

完整的内网穿透排查手册在 <https://github.com/cuakerlab/Motely/blob/main/deploy/FRP_DEPLOY.md>。

### 4.7 说清楚边界

- 这是**单用户自用**工具，没有多人协作、团队空间和权限体系
- 目前 Release 里提供 Linux 的 amd64 / arm64 服务端包；桌面端（macOS / Windows）打包脚本在仓库里自行构建，暂未做 Apple 公证签名；鸿蒙 / Android / iOS 工程还没在物理设备上联调
- WebAuthn Passkey 实时签名还需在生产 HTTPS 环境继续验证
- `storage.key`、10 个一次性恢复码、`age` 备份私钥请务必离线备份——丢了就真的解不开了

### 4.8 收尾

仓库：<https://github.com/cuakerlab/Motely>（MIT，v0.2.0）
README.md 已添加 LINUX DO 友链：<https://linux.do/>

项目还在早期，架构、加密、部署哪块觉得有问题，或者踩坑了，欢迎来提 Issue 和 PR。

声明：本项目为独立社区项目，与 LINUX DO 官方无任何关联，未获其背书。

---

## 五、配图建议（按顺序上传）

1. **正文长图（两张）** —— `docs/linuxdo/post-part1.png`（项目是什么 / 四件事 / 架构）、`docs/linuxdo/post-part2.png`（安全细节 / 日常体验 / 部署 / 边界），均已生成好，可直接上传
2. **架构图** —— 把 README 里的 ASCII 架构图导成图片（`https://github.com/cuakerlab/Motely` 的 README 中有同款），重点突出「公网 VPS 无状态」
3. **界面截图** —— 请用自己部署后的真实截图：主界面（左侧笔记本树 + 中间列表 + 右侧编辑）、保险库、设置里的备份面板。仓库 `design/refs/notes.png` 等是**设计稿**，不建议当作真机截图发布
4. **移动端截图** —— 手机浏览器打开的效果（抽屉式布局）

> 贴图时请遮盖真实的域名、IP、令牌、恢复码、笔记内容。

---

## 六、回帖准备（作者自己心里有数就行）

- 「怎么装」「frp 报什么错」→ 指向 `deploy/FRP_DEPLOY.md` 的排查章节
- 「能多用户吗」→ 目前是单用户定位，多用户是明确不做的方向（减法工程）
- 「能替代 Obsidian 吗」→ 可以导出兼容 Obsidian 目录结构的 Markdown/ZIP，双向同步不在计划内
- 「安全吗 / 能审计吗」→ 诚实说明这是个人自用项目，没有做过第三方审计；审计过的部分可以摊开讲（SQLCipher / AES-GCM / Argon2id / TOTP 都是标准实现）
- 「数据丢了怎么办」→ 强调离线备份 `storage.key` 与恢复码；备份机制就是为这件事设计的
