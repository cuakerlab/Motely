# 更新日志

本文件记录 Motely（私笺）的版本变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

---


## [Unreleased]

### 新增
- **笔记二级分组**：每个笔记本下可再建分组，一篇笔记归属一个分组
  - 侧边栏在当前选中的笔记本下展开分组列表，支持折叠/展开、拖拽排序、新建、重命名、删除
  - 「未分组」为虚拟节点：历史笔记（`group_id` 为空）自动归入其中，数据库不写入额外分组记录，不污染存量数据
  - 删除分组时组内笔记回落「未分组」而非被删除，避免误删
  - 笔记右键菜单新增「移到分组」，在分组视图下新建的笔记直接落到当前分组
  - 分组变更纳入增量同步（`group_since` 游标 + 墓碑），离线缓存同步保存分组
  - 分组不跨笔记本：笔记换本时自动清空分组
  - 全端生效：桌面端、浏览器、移动端与 HarmonyOS 均复用同一套 Web 界面
- **上传可随时取消**：上传弹层新增「取消上传」按钮（`Esc` 亦可），桌面端与 Web 端均生效
  - 桌面端原生通道：新增 `native_cancel_upload` 命令，通过广播通道立即中断在途分片请求，并回调 `DELETE /api/uploads/{id}` 清理服务端分片会话
  - Web 传输引擎：改用 `AbortController` 中断在途 `XHR`/`fetch`，取消后同样清理服务端分片会话
- **上传重试可见**：分片失败重试时进度条会显示「第 N 片上传失败（原因），正在重试（n/4）」，不再长时间静默无反馈
- **关闭窗口时的上传提示**：上传进行中关闭窗口会提示「后台运行可继续上传 / 可在上传弹层取消」

### 新增
- **可新建自建笔记本**：侧边栏「// 笔记本」标题右侧的「+」新建（`POST /api/notebooks`），新笔记本只对创建者可见并追加在末尾
  - `notebooks` 新增 `owner_id`：内置四个默认笔记本为 NULL（所有人可见），自建笔记本带创建者，只有本人侧边栏能看到
  - 自建笔记本可改名（同一套 `PUT /api/notebooks/:id`）与删除（`DELETE /api/notebooks/:id`）；删除时其中笔记回收到收件箱、笔记版本与同步序号递增、分组随笔记本一并移除，不删笔记
  - 同一用户可见范围内不允许重名（自定义名也参与去重），名称最长 40 字符（按 Unicode 字符计）

### 变更
- **笔记本可改名**：可见的笔记本（含自建）都支持按用户改名（新表 `notebook_names` 与 `PUT /api/notebooks/:id`）
  - 改名只写调用者自己的记录，家庭成员互不影响；默认名仍留在 `notebooks.name`，清空或全空白即恢复默认
  - 名称最长 40 字符（按 Unicode 字符计），共享空间 `family` 的名字继续走家庭配置，不受理这里的改名
  - 侧边栏「笔记本」列表的称呼随之变化，`/api/bootstrap` 一并下发 `custom_name`，全端一致
- **侧边栏分组入口收敛到笔记本行**
  - 笔记本行右侧悬停浮出「+」直接为它建分组，底部「+ 新建分组」文字按钮与「未分组」虚拟节点一并移除
  - 没有分组的笔记直接归在笔记本（父级）列表里，点笔记本看到的就是该本全部笔记，在这里新建的笔记也不带分组
  - 删除分组后组内笔记回到笔记本列表；笔记右键「移到分组 → 移回笔记本」可把笔记移出分组
  - 触屏端没有 hover：常显「⋯」菜单，新建分组、重命名、恢复默认名都在菜单里

### 修复
- **多条私密笔记在列表里无法区分（手机端发现，各端一并修复）**
  - 上锁后服务端把标题统一覆盖为占位符「🔒 私密笔记」，列表里所有私密笔记长得一模一样，无从判断哪篇是哪篇
  - 新增**标题线索**（`notes.title_hint`）：上锁时按需保留一段截断到 60 字符的标题片段（按 Unicode 字符切，不切坏中文与 emoji），列表显示为「私密 · 信用卡账单」
  - 已上锁的笔记可在右键菜单「设置标题线索」随时补设、修改或清除；清除后回退为「私密笔记」
  - 线索是**用户显式授权公开**的短片段，真实标题与正文依旧只存在于客户端密文中，服务端仍看不到明文，E2EE 边界不变；不保留线索即为原行为
  - 存量私密笔记不回填线索，保持原样；解锁时线索一并清空，未上锁笔记不写入线索
  - 线索随增量同步下发（`SyncNoteDelta.title_hint`）并纳入离线缓存，桌面端、浏览器、移动端与 HarmonyOS 表现一致
- **笔记内非图片附件无法下载（移动端发现，各端一并修复）**
  - **鸿蒙端**：`DocumentSaveOptions` 未声明 `fileSuffixChoices`，系统保存框生成的是无扩展名的 `application/octet-stream` 文件，下载后无任何应用可识别；用户把文件名改成已存在的名字时保存框还会直接报错。现在显式声明后缀，并在重名时自动回退为「文件名 (1).后缀」
  - **Web / 手机浏览器**：附件卡片原先是 `<a download>`，移动浏览器普遍忽略该属性，把附件当页面打开、甚至直接跳走当前笔记。改为 `fetch` 取字节后本地另存，失败会给出明确提示
  - **桌面 / 安卓（Tauri）**：原生保存通道保留，但下载失败时不再静默——按钮进入「下载中…」态并把错误显示在悬浮提示里
  - **E2EE 加密附件**：解密下载改用 `saveFile` 统一通道（鸿蒙端不再把整份文件 base64 跨 JS 桥传输），用户取消保存框不再误报失败
- **附件下载按钮状态**：统一为「下载 / 下载中…」并带失败提示，与「存中转站」按钮行为一致
- **删除笔记本 / 分组时的同步序号**：整批搬动的笔记与分组原先共用同一个 `sync_seq`，客户端游标按「本页最后一条的序号」前进，单本笔记超过一页（200 条）时被截断的同序号行会被当成已读跳过。现在每条各占一个递增序号
- **分组改名 / 删除 / 排序的权限**：先校验分组所属笔记本对调用者可见，分组 id 不再能绕过笔记本权限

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

[Unreleased]: https://github.com/cuakerlab/Motely/compare/v0.2.3...HEAD
[v0.2.3]: https://github.com/cuakerlab/Motely/compare/v0.2.2...v0.2.3
[v0.2.2]: https://github.com/cuakerlab/Motely/compare/v0.2.1...v0.2.2
[v0.2.1]: https://github.com/cuakerlab/Motely/compare/v0.2.0...v0.2.1
[v0.2.0]: https://github.com/cuakerlab/Motely/compare/v0.1.1...v0.2.0
[v0.1.1]: https://github.com/cuakerlab/Motely/compare/v0.1.0...v0.1.1
[v0.1.0]: https://github.com/cuakerlab/Motely/releases/tag/v0.1.0
