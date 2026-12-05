# Motely（私笺）内网穿透部署完全指南（数据留内网方案）

> **CuakerLab（歘客实验室）出品** · 开源仓库：<https://github.com/cuakerlab/Motely>

为了彻底保障私人笔记与敏感附件的隐私和安全，Motely（私笺）**主推「数据留在家里内网 + 公网 VPS 仅作无状态内网穿透」的部署架构**。

把 Motely 部署在家里软路由、MiniPC、NAS 或旧笔记本等可控内网设备上，即使家用宽带**没有公网 IPv4** 或运营商**封禁了 `80/443` 端口**，只需搭配一台 1C512M 的低配公网 VPS 通过强制 TLS 的 `frp` 隧道转发流量，即可在手机和外网电脑上通过自己的域名以 HTTPS 安全访问。

仓库提供了双角色一键脚本 [install-frp.sh](./install-frp.sh) 与应用安装脚本 [install.sh](./install.sh)，全程引导配置，支持交互式部署与无人值守自动化部署。

---

## 一、为什么主推“数据留内网 + 内网穿透”

| 对比维度 | 直接托管在公网 VPS | **数据留内网 + 公网 VPS 内网穿透（主推）** |
|---|---|---|
| **数据物理存放地** | 云厂商公网服务器磁盘 | **家里 / 个人内网设备本地磁盘** |
| **VPS 被入侵或停服影响** | 数据库、附件和密钥可能全部暴露或丢失 | **VPS 上没有任何数据库、附件与密钥**，更换 VPS 后重连隧道即恢复 |
| **家庭宽带要求** | — | **无需公网 IP，无需开放家宽 `80/443`**（由内网主动向外连出） |
| **VPS 配置要求** | 需兼顾存储容量与备份空间 | **最低配 1C512M 即可**，仅运行 `frps` + Caddy/Nginx |
| **容量与扩展成本** | 云盘扩容与快照费用较高 | **直接使用内网现有硬盘容量**，可自由挂载大容量磁盘与本地备份 |

---

## 二、网络架构与四重安全边界

```text
  手机 / 电脑浏览器 ──HTTPS (443)──▶ 公网 VPS（Caddy / Nginx 终结 HTTPS）
                                          │
                                          │ 仅转发本机回环 127.0.0.1:18080
                                          │（外部公网绝对无法直连该端口）
                                          ▼
                                      frps（0.0.0.0:7000，强制 TLS）
                                          ▲
                                          │ frp TLS 加密隧道 + 48 位随机 auth.token
                                          │（家里主动向外建连，不暴露家庭端口）
                                          │
  家里内网设备 ──▶ frpc ──▶ Motely (127.0.0.1:8080) ──▶ /var/lib/motely（加密数据目录）
```

该架构具备四重安全边界：
1. **禁止明文旁路**：`frps` 设置 `proxyBindAddr = "127.0.0.1"`，转发端口 `18080` 只绑定在 VPS 本地回环地址；所有公网访问必须经过 Caddy / Nginx 的 HTTPS 终端，同时确保浏览器 `Secure` Cookie 与 WebAuthn 正常生效。
2. **强制隧道加密**：服务端开启 `transport.tls.force = true`，家里设备与公网 VPS 之间所有请求和响应都经由 TLS 隧道加密传输。
3. **高强度密钥隔离**：`auth.token` 默认自动生成 48 位随机十六进制密钥，写入权限为 `640`（`root:motely-frp`）的 `/etc/motely-frp/frps.toml` 与 `frpc.toml`，不落入进程命令行或历史配置文件。
4. **低权限服务隔离**：`frp` 二进制安装于 `/opt/motely-frp/bin/`，以独立低权限用户 `motely-frp` 运行独立服务 `motely-frps.service` / `motely-frpc.service`，不会与宿主机上已有的其他 `frp` 服务冲突。

---

## 三、部署前检查清单

### 1. 设备与系统要求

- **公网 VPS（入口节点）**：1 台具备公网 IPv4 的低配 Linux VPS（1 核 512MB 内存即可）。
- **家里内网设备（数据节点）**：1 台可长期开机运行的内网 Linux 主机（软路由、MiniPC、NAS 虚拟机、树莓派、旧笔记本等）。
- **支持发行版与架构**：Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE（需 systemd，支持 `x86_64` 与 `arm64`）。

### 2. 域名解析准备

- 在 DNS 服务商处添加一条 **A 记录**，将你要使用的域名（例如 `notes.example.com`）指向**公网 VPS 的公网 IP**。
- **提醒**：如果使用 Cloudflare 等 CDN，在首次签发 Let's Encrypt HTTPS 证书前，请先保持“**仅 DNS（灰云）**”状态，避免反向代理验证失败。

### 3. 公网 VPS 云厂商安全组规则

请在公网 VPS 控制台安全组按以下规则配置（家里内网路由器/光猫**无需配置任何端口映射或 DMZ**）：

| 端口 | 协议 | 公网安全组动作 | 用途说明 |
|---|---|---|---|
| `80` | TCP | **放行** | HTTP 自动跳转 HTTPS 及 ACME 证书验证 |
| `443` | TCP | **放行** | HTTPS 网页、手机浏览与客户端同步访问 |
| `7000` | TCP | **放行** | `frps` 与家里 `frpc` 的 TLS 加密隧道通信端口（可自定义） |
| `18080` | TCP | **严禁放行** | 仅 VPS 内部回环转发使用，放行会暴露旁路风险 |
| `8080` | TCP | **严禁放行** | 仅家里内网本机 `127.0.0.1:8080` 监听使用 |

---

## 四、四步完成部署（一键脚本）

### 第 1 步：确认域名解析已生效

在任意终端验证域名已经解析到公网 VPS 的 IP：

```bash
ping -c 2 notes.example.com
```

### 第 2 步：在公网 VPS 部署 `frps` + HTTPS 反向代理

登录公网 VPS，运行一键部署脚本：

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
```

> 若公网 VPS 访问 GitHub 较慢，可追加加速前缀：
> ```bash
> curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- --github-proxy https://ghfast.top/
> ```

向导将依次引导你完成以下配置（大部分保持默认回车即可）：
1. **选择部署角色**：选 `1) 公网 VPS 服务端（frps + HTTPS 反向代理）`
2. **输入访问域名**：填入 `notes.example.com`（脚本会自动检测域名解析状态）
3. **选择 HTTPS 反向代理**：推荐选 `1) Caddy（自动申请并续期 HTTPS 证书）`；若 VPS 已有 Nginx 可选 `2) Nginx + certbot`（缺失组件向导会自动询问安装）
4. **隧道通信端口 / 内部转发端口**：默认 `7000` 与 `18080`，直接回车
5. **隧道认证密钥（`auth.token`）**：直接回车将自动生成 48 位高强度随机密钥
6. **防火墙放行**：若服务器开启了 `ufw` 或 `firewalld`，确认放行 `80`、`443`、`7000`

<details>
<summary>展开：公网 VPS 无人值守部署命令示例</summary>

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- \
  --role server --domain notes.example.com --proxy caddy -y
```

</details>

部署成功后，终端会输出生成好的 `auth.token`，以及一条**专门用于家里内网设备的快速安装命令**，请妥善保存。

### 第 3 步：在家里内网设备部署 `frpc` + `Motely`

登录家里内网 Linux 设备（`sudo` 权限），有下面两种方式二选一：

#### 方式 A：交互式向导（推荐，Token 不在 shell 历史留痕）

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
```

国内家宽建议加上加速参数（同时会传给后续的 Motely 安装流程）：

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- --github-proxy https://ghfast.top/
```

向导步骤：
1. **选择部署角色**：选 `2) 家里内网电脑（frpc + Motely 笔记服务）`
2. **VPS 地址与端口**：输入公网 VPS 的 IP（或域名）、隧道端口 `7000`、转发端口 `18080`，脚本会自动测试 TCP 连通性
3. **输入认证密钥**：在终端隐式粘贴第 2 步生成的 `auth.token`
4. **本机 Motely 配置与安装**：本机监听地址保持默认 `127.0.0.1:8080`；若本机尚未安装 Motely，向导会提示**自动调用 `install.sh` 一键安装 Motely**（仅监听回环地址、不重复安装反代，同时可配置每日 `age` 加密热备）

#### 方式 B：无人值守快速接入

也可以直接复制第 2 步末尾打印的命令到家里设备执行，或按以下格式传入环境变量 `MOTELY_FRP_TOKEN`（避免 Token 进入命令行参数）：

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | \
  sudo env MOTELY_FRP_TOKEN='替换为你的48位token' sh -s -- \
  --role client --server-addr 1.2.3.4 --domain notes.example.com --with-motely -y
```

> 若出现 `TLS 穿透隧道已建立` 及 `公网端到端探测通过：https://你的域名/api/health`，说明整条链路已打通。

### 第 4 步：获取初始化令牌并登录使用

1. 如果这是首次在家里设备安装并启动 Motely，在安装末尾或查看日志即可找到 15 分钟有效的 `SETUP TOKEN`：
   ```bash
   sudo journalctl -u motely -n 50 --no-pager
   ```
   输出中会有类似信息：
   ```text
   [motely] │ SETUP TOKEN  MTLY-XXXX-XXXX-XXXX   (15 min) │
   ```
2. 在手机或电脑浏览器打开 `https://notes.example.com`：
   - 输入 `SETUP TOKEN`，设置高强度访问口令；
   - 妥善保存生成的 **10 个一次性恢复码**；
   - 进入工作区后建议在 **设置** 中开启 **TOTP 两步验证**，并初始化**零知识密码保险库**。

---

## 五、离线安装包与手工部署参考

### 1. 离线发布包安装（网络受限环境）

如果目标主机无法稳定访问 GitHub，可先通过其他渠道下载好 `frp` 与 `Motely` 发布包传到设备上：

```bash
# 家里内网离线安装 frpc（配合已准备好的 Motely 离线包）
sudo sh ./deploy/install-frp.sh --role client --frp-package ./frp_0.61.1_linux_amd64.tar.gz --no-motely
sudo sh ./deploy/install.sh --package ./motely-0.1.0-linux-amd64.tar.gz --domain notes.example.com --proxy none --addr 127.0.0.1:8080
```

### 2. 不使用一键脚本的手工配置参考

1. 从 [fatedier/frp Releases](https://github.com/fatedier/frp/releases) 下载对应平台包。
2. **公网 VPS**：
   - 参考 [frps.toml.example](./frps.toml.example) 替换 `auth.token` 与 `allowPorts` 后运行 `frps -c frps.toml`；
   - 参考 [Caddyfile.example](./Caddyfile.example)，将其中的反代目标 `127.0.0.1:8080` 改为 `127.0.0.1:18080`（即 `frps` 绑定端口）。
3. **家里内网设备**：
   - 仅本地启动 Motely（如 `motely serve --addr 127.0.0.1:8080 --domain notes.example.com --data-dir /var/lib/motely`）；
   - 参考 [frpc.toml.example](./frpc.toml.example) 填入 `serverAddr`、`auth.token` 与 `remotePort = 18080` 后运行 `frpc -c frpc.toml`。

---

## 六、其他内网穿透方案简述

除了仓库默认提供一键脚本支持的 `frp` 外，常见内网穿透方案还有如下两种，可根据你的基础设施按需取舍：

| 方案 | 公网 VPS 需求 | TLS / 访问入口 | 特点与适用建议 |
|---|---|---|---|
| **`frp` + 自有 VPS（本项目主推）** | 需要 1 台低配 VPS | VPS 上 Caddy/Nginx 终结 HTTPS | **内置一键部署脚本**；流量完全经由自有 VPS，延迟可控、不经第三方应用层解密、支持手机/外部任意设备直接访问 |
| **Cloudflare Tunnel (`cloudflared`)** | 无需 VPS（需域名托管于 Cloudflare） | Cloudflare 边缘节点提供 HTTPS | 省去公网 VPS，但数据链路会在 Cloudflare 边缘解密（仍受你自身的零知识保险库保护），国内部分网络直连边缘节点可能波动较大 |
| **Tailscale / WireGuard（仅个人组网）** | 无需公网域名与 VPS | 内网虚拟局域网 IP 或 MagicDNS | 不对外暴露任何公网端口，安全性极高；但**所有要访问的手机和电脑都必须安装并登录组网客户端**，且非 HTTPS 域名模式下 WebAuthn 等特性受限 |

---

## 七、日常运维、升级与卸载

`install-frp.sh` 与 `install.sh` 均内置完整生命周期管理（在 VPS 或家里设备上均可直接执行）：

```bash
# 1. 查看 frps / frpc 版本、运行状态与端口映射
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- status

# 2. 沿用现有配置平滑升级 frp
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- upgrade

# 3. 重新修改域名 / 端口 / 密钥
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- reconfigure

# 4. 卸载 frp 隧道服务与配置（不影响 Motely 数据目录 /var/lib/motely）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- uninstall
```

常用 `systemd` 排查命令：
- **公网 VPS**：`systemctl status motely-frps`、`journalctl -u motely-frps -f`、`systemctl status caddy`
- **家里内网设备**：`systemctl status motely-frpc motely`、`journalctl -u motely-frpc -f`、`journalctl -u motely -f`

---

## 八、常见问题排查

| 现象 | 常见原因与排查方法 |
|---|---|
| `frpc` 报连接超时或 `connection refused` | 检查公网 VPS 云厂商**安全组**与本机防火墙（`ufw`/`firewalld`）是否已放行 `7000/tcp`；在 VPS 确认 `systemctl status motely-frps` 为 `active`。 |
| `frpc` 报 `authorization failed` | 公网 VPS `/etc/motely-frp/frps.toml` 与家里 `/etc/motely-frp/frpc.toml` 中的 `auth.token` 不一致；可分别检查后用 `reconfigure` 重新同步。 |
| 浏览器打不开 HTTPS 或证书签发失败 | 确认域名 A 记录已生效并指向 VPS；`80` 与 `443` 端口均已放行；若启用了 Cloudflare 代理，签发证书时先暂时切为“仅 DNS（灰云）”。 |
| 访问域名返回 `502 Bad Gateway` | 隧道已通但家里 Motely 未启动或停机：在家里执行 `systemctl status motely` 与 `curl http://127.0.0.1:8080/api/health` 确认服务健康。 |
| **上传大附件时返回 502，且日志伴随 `failed to get work connection: timeout` / `client exit success`** | **FRP 默认开启 TCP mux**：所有流量与心跳共用同一条连接，上传大文件时数据流挤占心跳通道，frpc 心跳超时后主动断线，正在传输的请求被网关回 502。**修复：frps 与 frpc 两端同时设置 `transport.tcpMux = false` 并放宽心跳（`transport.heartbeatTimeout = 240`）**，两端必须成对修改，否则 frpc 会直接连不上（登录握手失败）。反向代理侧建议同时开启上游重试（Caddy `lb_try_duration 15s` / Nginx `proxy_next_upstream error timeout http_502 http_503 http_504`），让请求在隧道重连后自动恢复。 |
| 找不到首次启动的 `SETUP TOKEN`（或已过期） | 查看日志 `sudo journalctl -u motely -n 100 --no-pager`；若超过 15 分钟未使用，在家里执行 `sudo -u motely motely --data-dir /var/lib/motely auth reset`（或重启服务在未初始化状态下重新生成）。 |
| **改完 `tcpMux` 后隧道彻底连不上（frps 侧 0 连接、`client login` 无日志）** | 两端 `tcpMux` 不一致，frpc 登录握手直接失败。必须**成对修改**：VPS `frps.toml` 与家里 `frpc.toml` 同时改、同时重启。家里这台是 macOS 且 frpc 由 launchd 托管时，手工改配置容易踩「路径含空格」和「找错配置」的坑，可直接用仓库自带的一键修复脚本（自动定位配置、备份、校验、失败回滚）：<br>`curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/fix-frpc-mux.py -o /tmp/fix-frpc-mux.py && python3 /tmp/fix-frpc-mux.py`<br>回滚用 `python3 /tmp/fix-frpc-mux.py --mux true`。 |
| 国内设备下载 GitHub Releases 超时或失败 | 在安装命令后追加 `--github-proxy https://ghfast.top/`（或自建加速前缀），或预先下载压缩包通过 `--frp-package` / `--package` 离线安装。 |

---

## 九、家庭内网数据灾备建议

把数据留在家里解决了云端隐私和泄漏问题，但家用主机的单盘故障、意外断电或硬件老化仍需兜底。建议建立 **“本地加密快照 + 异地密文同步 + 密钥分离保管”** 三保险：

1. **开启每日自动加密热备**：在家里安装 Motely 时选择 `age` 公钥加密（推荐）或独立高强度口令加密，每日 `03:30` 自动向 `/var/lib/motely/backups/` 输出只含密文的快照；也可随时在 Web **设置 → `// 05 数据自检、备份与恢复`** 中下载 `.motelybak`（`MBK2`）全量归档到本地。
2. **定时把密文同步到异地**：使用 `rclone`、NAS 同步任务或对象存储定时把 `/var/lib/motely/backups/` 同步到网盘或另一台机器。因为备份文件本身已强加密，网盘看不到任何明文内容。
3. **离线妥善保管三样恢复凭证**：
   - `/var/lib/motely/storage.key`（用于解密 `motely.db` 与 `attachments/`）；
   - 备份加密用的 `age` 私钥（或 `.motelybak` 独立备份口令）；
   - 初始化时生成的 10 个一次性恢复码。
