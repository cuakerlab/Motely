# 更新日志

本文件记录 Motely（私笺）的版本变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

---


## [v1.1.1] — 2026-12-08

### 新增
- **中英双语（zh-CN / en-US）**：Web 与桌面端界面可跟随系统语言，也可在设置里切换「跟随系统 / 简体中文 / English」。文案集中于 `web/src/i18n/{zh-CN,en-US}.ts`

### 修复
- **Windows 桌面端编译**：`GlobalHotKeyManager` 在 Windows 上持有 HWND（`*mut c_void`），不满足 `Send + Sync`，放入 Tauri 的 `app.manage` 会触发 `error[E0277]`。热键管理器改为留在创建它的主线程上，`Alt+Space` 全局速记仍正常注册
- **家庭邀请链接 origin 重复**：拼接邀请 URL 时不再重复追加 origin 前缀

> v1.1.0 标签已带上中英双语，但 `build-windows-client` 编译失败，Release 里没有 Windows 安装包与 `latest.json`。本版本修好 Windows 桌面端编译，并把仓库版本号对齐到 1.1.1（此前 Cargo / Web / Tauri / 鸿蒙源码里仍是 1.0.0，安装包文件名来自 git tag）。

---

## [v1.1.0] — 2026-12-08

### 新增
- **多平台客户端发布**：CI 同时产出 Linux（AppImage / deb）、Windows（MSI / setup.exe）、macOS（dmg）、Android（APK）安装包与统一更新清单 `latest.json`
- **公开演示模式**：`MOTELY_DEMO=1` 启用只读体验实例（固定口令、示例笔记、每晚 UTC 重置、上传体积限制）；个人部署默认关闭（`/api/health` 返回 `demo: false`）
- **官网与文档站**（GitHub Pages）：`website/` 目录，含中英双语文案、功能图示与部署流程说明
- 补充 macOS Gatekeeper「应用已损坏」提示的说明文档

---

## [v1.0.0] — 2026-12-08

个人版正式定版，同时引入**家庭协作版**能力。

### 新增
- **家庭协作版**
  - 多成员数据隔离：笔记、保险库条目、附件与中转文件均带 `owner_id`，服务端逐行校验访问权
  - 三档可见性：`private` / `family_read` / `family_edit`；私密笔记（`is_locked`）始终不参与共享
  - 一次性邀请码：邀请码以哈希入库（`code_hash` + 唯一索引），用过即失效
  - 成员管理：修改成员角色、重置成员口令、撤销邀请与移除成员
  - 家庭中转站：中转文件同样支持家庭共享可见性档位
  - 按需开启：`family_enabled` 默认关闭，行为与个人版完全一致
- 新增 `crates/motely-auth/src/family.rs`、`crates/motely-server/src/routes/family.rs` 与前端 `FamilyJoinView`

### 数据库
- **纯增量迁移**：新增 `users` / `family_config` / `family_invites` 表，`notes` / `vault_items` / `drop_files` 增加 `owner_id` 与 `visibility` 列，并补建相关索引
- **无破坏性操作**：不含 `DROP` / `DELETE` / `RENAME`，现有笔记、附件、保险库与版本历史全部保留，`storage.key` 不会重新生成

### 接口
- `GET /api/family/overview`、`GET /api/family/config`、`PATCH /api/family/config`
- `GET /api/family/invites`、`POST /api/family/invites`、`DELETE /api/family/invites/:id`
- `GET /api/family/invites/:id`（免鉴权，用于加入页展示）、`POST /api/family/join`
- `PATCH /api/family/members/:id`、`POST /api/family/members/:id/reset-passphrase`

---

## [v0.2.4] — 2026-12-08

### 修复
- 修复 macOS 端中转站「复制文件」失败的问题
- 修复分享外链预览无响应的问题
- 修复公开取件页顶栏深浅色按钮错位、深色模式下卡片样式异常

### 文档
- README 与 CHANGELOG 同步至 v0.2.4

---

## [v0.2.3] — 2026-12-08

### 新增
- **暗房显影灯箱**：笔记内图片支持灯箱式大图查看（`ImageLightbox`），缩放与浏览体验更接近原生相册
- **笔记与中转站双向流转**：
  - 附件 → 中转站：`POST /api/drop/from-attachment`
  - 中转站 → 笔记附件：`POST /api/drop/:id/to-attachment`
  - 两条通路均为端到端加密流转，前端以「送到笔记」弹层（`SendToNoteModal`）承载
- **全端上传进度弹层**：Web、桌面端与鸿蒙端统一提供上传进度反馈（`UploadProgressModal`），大文件传输过程可见、可预期
- **分享目标选择器**：中转站分享支持选择目标文件，分享与撤销流程更清晰

### 改进
- 新增 `deploy/deploy.sh` 一键部署脚本：拉取代码 → 构建 → 签名 → 部署 → 重启 → 健康检查 → 失败自动回滚，支持 `--install` 安装为全局命令 `motely-deploy`（免 sudo），并能正确解析符号链接定位仓库

### 修复
- 修复中转站预览异常
- 修复 Markdown 预览与图片渲染相关问题

### 文档
- README 新增「免鉴权公开分享」「文件中转站 Drop」「客户端自动更新」「最小权限远程 MCP 协作」四个功能章节
- README 新增版本更新日志与新增 HTTP 接口附录
- README 补充一键部署脚本用法说明
- 新增本 CHANGELOG 文件

---

## [v0.2.2] — 2026-12-07

### 新增
- **文件中转站（Drop）**：`crates/motely-core/src/drop.rs`、`crates/motely-server/src/routes/drop.rs`
  - 跨设备文件中转，支持置顶、备注、TTL 自动过期（默认 7 天）
  - 全链路 SHA-256 校验：分片上传逐片校验（`X-Chunk-SHA256`），服务端合并后校验整体摘要，任何一字节丢失或篡改均可检出
  - 断点续传：记录已上传分片集合，中断后仅补传缺失分片
  - 图片自动缩略，受 `MAX_IMAGE_DIM` / `MAX_IMAGE_PIXELS` 上限保护
  - 公开分享端点：`GET /api/drop-share/:token`、`GET /api/drop-share/:token/download`
- 前端 `DropView`、`SharedDropView` 与 `transferEngine`（分片传输引擎）

### 修复
- 移动端保存状态图标裁切问题
- 分享预览按钮无响应、Tauri 桌面端外链点击无响应
- 鸿蒙端版本号补齐与外链打开失效
- CI：macOS runner 配置、updater bundle 漏选、无头 DMG 打包

---

## [v0.2.1] — 2026-12-07

### 新增
- **客户端自动更新**：`apps/client/src-tauri/src/updater.rs`
  - 桌面端一键检查更新并升级
  - minisign 签名校验（内置公钥见 `tauri.conf.json` → `plugins.updater.pubkey`），签名不匹配的包拒绝安装
  - 服务端更新分发端点 `GET /api/updates/*file`，带目录穿越、隐藏文件、非法后缀与软链逃逸防护
- **免鉴权公开分享**：`crates/motely-server/src/routes/share.rs`
  - 笔记生成公开链接，访问者无需登录即可阅读
  - 附件按 `sha256` 精确寻址并隔离，不泄露笔记库其它附件
  - 分享可集中列出、一键撤销，并支持设置有效期
- `deploy/build-client-release.sh`：macOS 客户端包构建与 `.sha256` / `.sig` 签名生成
- MIT 开源协议文件

### 安全
- MCP 鉴权隔离强化，避免跨会话越权
- 桌面端会话加密
- 修复设置页滚动与复制问题

---

## [v0.2.0] — 2026-12-06

### 新增
- **一键更新脚本体系**
  - `deploy/update.sh`：服务端自更新（版本检测 → 下载校验 → 备份 → 替换 → 重启 → 健康检查 → 失败自动回滚），安装时部署至 `/usr/local/bin/motely-update`
  - `deploy/update-local.sh`：本地打包 + 上传 + 远端自动升级
  - `deploy/update-mac.sh`：macOS / launchd 部署的本机自更新（含代码签名与回滚）
  - `deploy/bump-version.sh`：统一提升 Cargo / Web / 桌面端 / 鸿蒙端版本号
- **最小权限远程 MCP 协作**：能力级细粒度授权，支持逐条吊销与一键吊销全部

### 修复
- 图片与笔记加载速度优化，新增呼吸加载动画与编辑态图片回显
- 修复跨洋链路下的加载卡顿与图片上传慢

### 修复（脚本）
- `install.sh` / `update.sh` 的 sed 分隔符与路径转义冲突，改用 `#` 分隔符
- 版本比较依赖 `sort -V` 在 BSD 上静默失效，改为 awk 逐段数字比较
- `update_install_conf` 避免使用 `sed -i`，兼容 GNU / BSD 差异

---

## [v0.1.1] — 2026-12-06

### 优化
- 修复跨洋链路下的加载卡顿与图片上传慢
- 鸿蒙端系统分享改为原生直传，并固定生成新的快速笔记
- 支持系统分享插入笔记与笔记左滑删除
- 修复大附件上传 502

### 修复
- 鸿蒙端分享目标匹配失败，补齐分享参数提取
- 软键盘避让与笔记切换残留旧内容
- 移动端笔记列表头部重复与新增按钮位置调整

---

## [v0.1.0] — 2026-12-04

### 新增
- HarmonyOS NEXT 原生客户端工程（ArkTS + ArkWeb + AssetStoreKit）
- 鸿蒙一键打包安装脚本与签名有效期说明
- 笔记乐观锁、全文检索、回收站与版本历史
- 保险库与私密笔记（PBKDF2 + AES-256-GCM + AAD）
- 一致性热备（`VACUUM INTO` + `age` / Argon2id + AES-256-GCM）
- Linux 一键安装脚本、frp 内网穿透方案、Docker Compose 部署

[Unreleased]: https://github.com/cuakerlab/Motely/compare/v0.2.3...HEAD
[v0.2.3]: https://github.com/cuakerlab/Motely/compare/v0.2.2...v0.2.3
[v0.2.2]: https://github.com/cuakerlab/Motely/compare/v0.2.1...v0.2.2
[v0.2.1]: https://github.com/cuakerlab/Motely/compare/v0.2.0...v0.2.1
[v0.2.0]: https://github.com/cuakerlab/Motely/compare/v0.1.1...v0.2.0
[v0.1.1]: https://github.com/cuakerlab/Motely/compare/v0.1.0...v0.1.1
[v0.1.0]: https://github.com/cuakerlab/Motely/releases/tag/v0.1.0
