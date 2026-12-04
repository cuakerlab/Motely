# Motely 家庭内网服务器 + 公网 VPS（frp 内网穿透）部署指南

当你想把 **Motely 笔记数据留在家里内网 Linux 电脑**（例如软路由、MiniPC、NAS、旧笔记本），同时通过公网域名提供稳定的 HTTPS 访问，且家庭宽带没有公网 IPv4 或封禁了 `80/443` 端口时，可以使用一台带公网 IP 的低配 VPS 运行 `frps` + HTTPS 反向代理，家里运行 `frpc` + Motely。

仓库提供双角色一键部署脚本 [install-frp.sh](./install-frp.sh)，与 [install.sh](./install.sh) 同风格，支持交互式引导与无人值守安装。

---

## 一、架构与安全设计

```text
浏览器 ──HTTPS (443)──▶ 公网 VPS（Caddy / Nginx）
                             │ 仅转发本机回环 127.0.0.1:18080（外部不可直连）
                             ▼
                         frps (0.0.0.0:7000，强制 TLS)
                             ▲ TLS 加密隧道 + 48 位随机 auth.token
                             │（家里主动向外连接 VPS，无需公网 IP / 80 / 443）
                         frpc（家里内网电脑）──▶ Motely (127.0.0.1:8080)
```

安全边界：
- **禁止明文旁路**：`frps` 配置 `proxyBindAddr = "127.0.0.1"`，转发端口 `18080` 只绑定在 VPS 本地回环地址，所有公网访问必须经过 Caddy / Nginx 的 HTTPS 终端，保证 `Secure` Cookie 与 Passkey 正常工作。
- **强制隧道加密**：服务端设置 `transport.tls.force = true`，家里电脑与 VPS 之间的所有明文与加密报文均经 TLS 隧道传输。
- **高强度密钥隔离**：`auth.token` 自动生成 48 位随机十六进制密钥，仅写入权限为 `640`（`root:motely-frp`）的 `/etc/motely-frp/frps.toml` 与 `frpc.toml`，不会暴露在进程参数或 `install.conf` 中。
- **宿主机隔离**：二进制放在 `/opt/motely-frp/bin/`，运行在独立低权限用户 `motely-frp` 与独立单元 `motely-frps.service` / `motely-frpc.service` 下，不与宿主机已有的其他 `frp` 服务冲突。

---

## 二、前置准备

1. **一台公网 Linux VPS**（Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE，`x86_64` 或 `arm64`，1C512M 即可）与**一台家里内网 Linux 电脑**（同样需 systemd）。
2. **域名解析**：将你的域名（例如 `notes.example.com`）的 **A 记录** 指向公网 VPS IP（申请 Let's Encrypt 证书期间请勿开启 CDN 小黄云代理）。
3. **公网 VPS 云厂商安全组放行规则**：

| 端口 | 协议 | 是否放行 | 用途 |
|---|---|---|---|
| `80` | TCP | **放行** | HTTP 跳转与 ACME 证书验证 |
| `443` | TCP | **放行** | HTTPS 网页与同步 API 访问 |
| `7000` | TCP | **放行** | `frps` 与家里 `frpc` 之间的 TLS 隧道（可自定义） |
| `18080` | TCP | **切勿放行** | 仅 VPS 内部回环转发使用 |
| `8080` | TCP | **切勿放行** | 仅家里本机 Motely 监听使用 |

---

## 三、一键部署（推荐）

### 第 1 步：在公网 VPS 部署服务端（`frps` + HTTPS 反代）

登录公网 VPS 运行交互向导：

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
```

向导将依次引导填写：
1. **角色**：选择 `1) 公网 VPS 服务端（frps + HTTPS 反向代理）`
2. **访问域名**：输入 `notes.example.com`（会自动检查 DNS 解析）
3. **HTTPS 反向代理**：推荐选 `1) Caddy（自动申请并续期 HTTPS 证书）`，未安装时可自动安装；若已有 Nginx 可选 `2) Nginx + certbot`
4. **隧道通信端口 / 内部转发端口**：默认 `7000` 与 `18080`，直接回车即可
5. **隧道认证密钥（`auth.token`）**：直接回车将自动生成 48 位随机密钥
6. **防火墙**：若服务器启用了 `ufw` 或 `firewalld`，确认放行 `80`、`443`、`7000`

<details>
<summary>无人值守 / 国内服务器加速命令示例</summary>

```bash
# 无人值守部署服务端
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- \
  --role server --domain notes.example.com --proxy caddy -y

# 国内网络可加 GitHub 下载加速前缀
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- \
  --github-proxy https://ghfast.top/
```

</details>

部署完成后，终端会输出生成的 `auth.token` 和一条**可直接复制到家里电脑执行的一键命令**。

### 第 2 步：在家里内网电脑部署客户端（`frpc` + `Motely`）

直接复制第 1 步末尾输出的命令到家里电脑执行，或运行交互向导：

```bash
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
```

在向导中：
1. **角色**：选择 `2) 家里内网电脑（frpc + Motely 笔记服务）`
2. **公网 VPS 连接信息**：输入 VPS 公网 IP 与端口（`7000`、`18080`），脚本会自动检测 TCP 连通性
3. **认证密钥**：隐式粘贴第 1 步输出的 `auth.token`
4. **本机 Motely 地址与安装**：保持默认 `127.0.0.1:8080`，若尚未安装 Motely，向导会询问**一键顺带安装 Motely**（仅本地监听，不装多余反代）
5. 等待出现 `TLS 穿透隧道已建立`，即可在浏览器访问 `https://notes.example.com`，输入 Motely 首次启动打印的 `SETUP TOKEN` 完成初始化。

> 如需跳过安全风险在命令历史留痕，可在家里电脑直接运行交互命令不带 `MOTELY_FRP_TOKEN`，由脚本在终端隐式读取。

---

## 四、手工部署参考（不使用一键脚本时）

如需自行编排或使用自建配置：

1. 从 [fatedier/frp Releases](https://github.com/fatedier/frp/releases) 下载对应架构包。
2. **公网 VPS**：参考 [frps.toml.example](./frps.toml.example) 替换 `auth.token` 后运行 `frps -c frps.toml`；Caddy 参考 [Caddyfile.example](./Caddyfile.example)，将反代目标改为 `127.0.0.1:18080`。
3. **家里内网电脑**：
   - 使用 [install.sh](./install.sh) 仅本地部署 Motely：`curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --domain notes.example.com --proxy none --addr 127.0.0.1:8080`
   - 参考 [frpc.toml.example](./frpc.toml.example) 填入 `serverAddr` 与相同的 `auth.token` 后运行 `frpc -c frpc.toml`。

---

## 五、日常运维与管理

`install-frp.sh` 支持与 `install.sh` 一致的管理子命令（在 VPS 或家里电脑均可执行）：

```bash
# 查看 frps / frpc 版本、运行状态与端口映射
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- status

# 沿用现有配置升级 frp 到最新版本
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- upgrade

# 重新配置域名 / 端口 / 密钥
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- reconfigure

# 卸载 frp 服务与配置（不动 Motely 数据目录 /var/lib/motely）
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- uninstall
```

常用 `systemd` 日志命令：
- VPS 端：`systemctl status motely-frps`、`journalctl -u motely-frps -f`
- 家里端：`systemctl status motely-frpc motely`、`journalctl -u motely-frpc -f`

---

## 六、常见问题排查

| 现象 | 常见原因与排查方法 |
|---|---|
| `frpc` 日志提示连接超时或 `dial tcp ... connect: connection refused` | 检查 VPS 云厂商**安全组**及系统防火墙（`ufw`/`firewalld`）是否放行了 `7000/tcp`；确认 VPS 上 `systemctl status motely-frps` 处于 `active`。 |
| `frpc` 日志提示 `authorization failed` | VPS `/etc/motely-frp/frps.toml` 与家里 `/etc/motely-frp/frpc.toml` 中的 `auth.token` 不一致。 |
| 浏览器打不开 HTTPS 或证书签发失败 | 确认域名 A 记录已生效且指向 VPS IP；`80` 与 `443` 端口已放行；若套了 Cloudflare CDN，签发前先暂时切为“仅 DNS（灰云）”。 |
| 访问域名返回 `502 Bad Gateway` | 隧道已通但家里 Motely 未启动（在家里执行 `systemctl status motely` 与 `curl http://127.0.0.1:8080/api/health` 确认），或家里宽带暂时离线。 |
| 国内服务器下载 GitHub Releases 缓慢或失败 | 加上 `--github-proxy https://ghfast.top/`（或自建加速前缀），或预先下载压缩包通过 `--frp-package` 离线安装。 |

---

## 七、家庭服务器异地备份建议

家用设备相比云主机更容易受断电、磁盘损坏影响，建议按以下两步做好灾备：

1. **开启每日加密热备**：在家里安装 Motely 时，在向导第 4 步选择 `age` 公钥加密（私钥离线保存在另一台设备或密码管理器中），每日 `03:30` 自动把加密快照输出到 `/var/lib/motely/backups/`。
2. **定时异地同步**：配合 `rclone` 或网盘同步脚本把 `/var/lib/motely/backups/`（全部为强加密密文）同步到对象存储/网盘，并**单独离线备份 `/var/lib/motely/storage.key`**。
