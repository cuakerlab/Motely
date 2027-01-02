# 更新日志

本文件记录 Motely（私笺）的版本变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

---


## [Unreleased]

---

## [v1.2.0] — 2026-12-28

### 新增
- **笔记二级分组**：每个笔记本下可再建分组，一篇笔记归属一个分组
  - 侧边栏在笔记本行上提供新建分组；分组支持折叠/展开、拖拽排序、重命名、删除
  - 没有分组的笔记直接归在笔记本列表里；删除分组时组内笔记回到笔记本，不会被删
  - 笔记右键菜单可「移到分组」或「移回笔记本」；分组视图下新建的笔记落到当前分组
  - 分组变更纳入增量同步（`group_since` 游标 + 墓碑），离线缓存同步保存分组
  - 分组不跨笔记本：笔记换本时自动清空分组
  - 全端生效：桌面端、浏览器、移动端与 HarmonyOS 均复用同一套 Web 界面
- **可新建自建笔记本**：侧边栏「笔记本」标题右侧的「+」新建，新笔记本只对创建者可见
  - 自建笔记本可改名与删除；删除时其中笔记回收到收件箱，不删笔记
  - 同一用户可见范围内不允许重名，名称最长 40 字符
- **上传可随时取消**：上传弹层新增「取消上传」按钮（`Esc` 亦可），桌面端与 Web 端均生效
  - 桌面端经 `native_cancel_upload` 立即中断在途分片，并清理服务端分片会话
  - Web 端用 `AbortController` 中断在途请求，取消后同样清理服务端分片会话
- **上传重试可见**：分片失败重试时进度条显示失败原因与重试次数，不再长时间静默
- **关闭窗口时的上传提示**：上传进行中关闭窗口会提示可后台继续，或到上传弹层取消
- **网页登录自托管滑块拼图验证码**：登录与恢复码登录前需完成行为验证；验证码由本机服务签发，不依赖第三方
- **修改保险库主密码**：验证当前主密码或恢复密钥后，用新主密码重新封装保险库密钥，现有条目密文无需重加密

### 变更
- **笔记本可改名**：可见的笔记本（含自建）都支持按用户改名；改名只影响自己，清空即恢复默认名
- **侧边栏分组入口收敛到笔记本行**：笔记本行提供新建分组与「⋯」菜单；触屏端常显该菜单
- **macOS 安装包**：本机与发布流水线先打 `.app`，再用独立脚本生成 DMG，避开 Tauri 自带 `bundle_dmg.sh` 在新版 macOS 上的失败
- **鸿蒙本机签名**：仓库继续不收录签名材料；本机可用覆盖层签名，描述文件过期会中止构建，临近到期会预警

### 修复
- **多条私密笔记在列表里无法区分**
  - 上锁后可按需保留一段截断到 60 字符的标题线索，列表显示为「私密 · 线索」
  - 已上锁笔记可随时补设、修改或清除线索；真实标题与正文仍只存在于客户端密文中
- **笔记内非图片附件无法下载（各端）**
  - 鸿蒙端保存框显式声明文件后缀，重名时自动回退
  - Web / 手机浏览器改为取回字节后本地另存，避免移动浏览器忽略 `<a download>`
  - 桌面 / 安卓下载失败时给出明确提示
- **删除笔记本 / 分组时的同步序号**：整批搬动的记录改为逐条递增序号，避免分页时漏同步
- **分组改名 / 删除 / 排序的权限**：先校验分组所属笔记本对调用者可见
- **网页前端构建**：登录验证码改动误引入了尚未落地的本地离线模块，`tsc` 失败；已恢复为走服务端 API，并保留验证码接口
- **`deploy.sh` 拉取**：代码已是最新时不再把 `git pull` 的偶发非零退出当成失败
- **发布流水线**：macOS 任务改为独立生成 arm64 / x64 DMG；Android 任务在 Maven Central 429 等瞬时错误时自动重试

### 官网与文档
- 官网端侧表述统一为「移动端 APP」，HarmonyOS NEXT 作为当前实现方式在括注中说明

---

## [v1.1.2] — 2026-12-11

### 安全
- **登录防护**：公开部署上的登录失败限速更严
- **口令强度**：新建或修改口令时会拒绝过弱的口令。已经在用的口令仍可登录

### 修复
- **笔记工具栏共享范围**：可见性选项的文字不再被预览/编辑开关挡住，标签完整显示
- **邀请链接**：生成成员邀请链接时不再把站点地址拼两次
- **邀请到期时间**：设置页正确显示邀请何时到期，未过期的邀请不再被标成已过期
- **草稿列表**：删掉的草稿会从列表消失；同一篇草稿不会在保存时变成两条笔记；较慢返回的旧列表不会盖掉更新的列表。请求被拒绝时不再拿过期的离线副本冒充当前内容

### 改进
- **协作空间**：界面用语从「家庭」改为更通用的「共享空间」。邀请注册页说明账号和密码由成员自己设定，连不上服务器、网关暂时不可用或浏览器没保存登录状态时会给出可操作的提示
- **品牌标识**：Web 端展示 CuakerLab 标识

### 官网与文档
- 官网围绕自托管私密笔记重做，补充功能图示、部署流程，以及未签名 macOS 安装包触发 Gatekeeper「应用已损坏」时的处理办法
- 部署区可以复制一段安装提示词，覆盖官方 Linux 安装路径（安装脚本、预构建镜像、内网穿透）
- 部署说明旁补充服务器硬件要求
- 营销站使用不写入 Cookie 的访问统计

---

## [v1.1.1] — 2026-12-08

### 新增
- **中英双语（zh-CN / en-US）**：Web 与桌面端界面可跟随系统语言，也可在设置里切换「跟随系统 / 简体中文 / English」。文案集中于 `web/src/i18n/{zh-CN,en-US}.ts`

### 修复
- **Windows 桌面端编译**：`GlobalHotKeyManager` 在 Windows 上持有 HWND（`*mut c_void`），不满足 `Send + Sync`，放入 Tauri 的 `app.manage` 会触发 `error[E0277]`。热键管理器改为留在创建它的主线程上，`Alt+Space` 全局速记仍正常注册

> v1.1.0 标签已带上中英双语，但 `build-windows-client` 编译失败，Release 里没有 Windows 安装包与 `latest.json`。本版本修好 Windows 桌面端编译，并把仓库版本号对齐到 1.1.1（此前 Cargo / Web / Tauri / 鸿蒙源码里仍是 1.0.0，安装包文件名来自 git tag）。邀请链接地址被拼两次的修复在该标签之后才进入 `main`，记在 v1.1.2。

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

[Unreleased]: https://github.com/cuakerlab/Motely/compare/v1.2.0...HEAD
[v1.2.0]: https://github.com/cuakerlab/Motely/compare/v1.1.2...v1.2.0
[v1.1.2]: https://github.com/cuakerlab/Motely/compare/v1.1.1...v1.1.2
[v1.1.1]: https://github.com/cuakerlab/Motely/compare/v1.1.0...v1.1.1
[v1.1.0]: https://github.com/cuakerlab/Motely/compare/v1.0.0...v1.1.0
[v1.0.0]: https://github.com/cuakerlab/Motely/compare/v0.2.4...v1.0.0
[v0.2.4]: https://github.com/cuakerlab/Motely/compare/v0.2.3...v0.2.4
[v0.2.3]: https://github.com/cuakerlab/Motely/compare/v0.2.2...v0.2.3
[v0.2.2]: https://github.com/cuakerlab/Motely/compare/v0.2.1...v0.2.2
[v0.2.1]: https://github.com/cuakerlab/Motely/compare/v0.2.0...v0.2.1
[v0.2.0]: https://github.com/cuakerlab/Motely/compare/v0.1.1...v0.2.0
[v0.1.1]: https://github.com/cuakerlab/Motely/compare/v0.1.0...v0.1.1
[v0.1.0]: https://github.com/cuakerlab/Motely/releases/tag/v0.1.0
