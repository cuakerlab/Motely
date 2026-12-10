# 用预构建镜像部署

服务端是单个静态二进制加前端文件。发布标签会把多架构镜像推到 `ghcr.io/cuakerlab/motely`，2 核 2 GB 的机器只需要拉取，不要在机器上 `docker compose build` 或 `cargo build`。最低与推荐配置见下一节。

私有实例仍建议「家里存数据 + 公网 VPS 只做内网穿透」，见 [deploy/FRP_DEPLOY.md](../deploy/FRP_DEPLOY.md)。这一页是「镜像已经在 GHCR 上」时的反代部署，以及公开演示 `demo.motely.me`。

文末有一段可以整段复制给带 shell 的 AI 编程助手的安装提示词，内容与官网部署区使用同一份。

## 服务器配置要求

下面的数字是「运行预构建包」，不是「在服务器上编译」。官网部署区用的是同一组数。

| | 最低 | 推荐 |
|---|---|---|
| 处理器 | 1 vCPU | 1–2 vCPU |
| 内存 | 512 MB 整机，`install.sh` 二进制安装 | 1–2 GB。Docker 部署用这一档 |
| 磁盘 | 约 1 GB 可用，另加笔记、附件和备份 | SSD，容量按附件来留 |
| 系统 | 64 位 Linux，`x86_64`/`amd64` 或 `aarch64`/`arm64`。`install.sh` 需要 systemd | 同上。拉取发布包或 `ghcr.io/cuakerlab/motely`，不要在服务器上编译 |

实测与仓库里的限制：

- 公开演示 <https://142-111-211-102.sslip.io>（Docker，镜像 `motely` v1.1.1，演示模式，几篇示例笔记，空闲）：容器内存约 3.7 MiB，CPU 约 0%。那台 compose 把容器限制在 384 MiB。镜像约 47 MB。4 篇示例笔记的数据卷约 2.6 MB。宿主机是 2 vCPU / 2 GB，同时还跑着别的服务，所以 2 GB 不是测出来的最低内存。
- 仓库 `deploy/docker-compose.yml` 的 `mem_limit` 是 `512m`。演示用的 `deploy/docker-compose.demo.yml` 写的是 `1200m`（给系统和 Caddy 留余量）；正在跑的公开演示把上限改成了 384 MiB，空闲占用远低于这个上限。
- v1.1.1 Linux 发布包：`motely-1.1.1-linux-amd64.tar.gz` 为 6,764,611 字节，`motely-1.1.1-linux-arm64.tar.gz` 为 6,759,026 字节。约 1 GB 可用空间是安装反代、日志和第一份备份的余量，不是程序本身的体积。
- 磁盘之后主要随附件和备份增长。每日加密热备默认保留 14 天，变量是 `MOTELY_BACKUP_RETENTION_DAYS`（`deploy/motely-backup.sh`、`deploy/install.sh`）。启用后，备份目录里会留下多份加密快照。
- `install.sh` 只接受 `x86_64`/`amd64` 与 `aarch64`/`arm64`，并且要求 `systemctl` 可用、`/run/systemd/system` 存在。支持的发行版是 Debian、Ubuntu、RHEL、AlmaLinux、Rocky、Fedora、openSUSE。没有 systemd 时改用 Docker Compose，不要在容器里跑 `install.sh`。
- 从源码编译（`cargo build`、前端 `npm` 构建、`docker compose build`）需要的内存远高于运行时的几 MiB。2 核 2 GB 这一档只拉取镜像或发布包。macOS 的 `deploy/deploy.sh` 会在本机编译，不套用上面的 512 MB。
- 最低内存不写成 256 MB。登录口令哈希使用 argon2 0.5.3 的默认参数（`DEFAULT_M_COST = 19 * 1024` KiB，约 19 MiB）。独立口令热备在 `derive_backup_key_32` 里按 Argon2id 申请 64 MiB（`Params::new(65_536, 3, 1, …)`，单位是 KiB）。这两段都会叠在系统和反代之上，而 256 MB 整机没有在公开演示上测过。
- 只做内网穿透、不存放数据库的公网入口仍然是 1 核 512 MB，上面只跑 `frps` 和 Caddy 或 Nginx。见 [deploy/FRP_DEPLOY.md](../deploy/FRP_DEPLOY.md)。那一档不是 Motely 数据机的配置。

## 1. 普通自托管（Caddy，自动证书）

服务器装好 Docker 与 Compose 插件后：

```bash
mkdir -p /opt/motely && cd /opt/motely
curl -fsSL -o docker-compose.yml \
  https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/docker-compose.yml
curl -fsSL -o Caddyfile \
  https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/Caddyfile.docker.example
```

把 compose 文件里的 `build:` 段去掉，改成拉取镜像（发布流水线推送的名字是全小写）：

```yaml
services:
  motely:
    image: ghcr.io/cuakerlab/motely:latest
```

准备环境变量 `/opt/motely/.env`：

```env
MOTELY_DOMAIN=notes.example.com
# 64 位 hex。留空则首次启动写进数据卷里的 storage.key，请另做离线备份。
MOTELY_STORAGE_KEY=
```

域名的 A/AAAA 记录指向这台机器，安全组放行 80 和 443。然后：

```bash
docker compose --profile caddy pull
docker compose --profile caddy up -d
docker compose logs -f motely
```

第一次启动日志里有一行 `SETUP TOKEN`。用浏览器打开 `https://notes.example.com/`，在 15 分钟内用该令牌完成初始化。

升级：

```bash
docker compose --profile caddy pull
docker compose --profile caddy up -d
```

数据在命名卷 `motely_data` 里，升级不会清掉。

## 2. 用 Nginx 和 Let's Encrypt

Motely 只监听本机回环时，把 compose 的端口保持为 `127.0.0.1:8080:8080`，不要把 8080 暴露到公网。

```bash
sudo apt-get update
sudo apt-get install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/motely
sudo sed -i 's/example.com/notes.example.com/' /etc/nginx/sites-available/motely
sudo ln -sf /etc/nginx/sites-available/motely /etc/nginx/sites-enabled/motely
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d notes.example.com
```

`deploy/nginx.conf.example` 已经把 `X-Forwarded-Proto` 传给 Motely，这样会话 Cookie 会带 `Secure`。证书续期用 certbot 的 systemd timer，一般安装时已经启用。

演示实例把 `client_max_body_size` 改成 `10m`，与下面的上传上限一致。私人实例维持 `55m` 即可，更大的文件走分片。

## 3. 公开演示（demo.motely.me）

演示模式给一台海外 2 vCPU / 2 GB 的机器用。它会：

- 自动创建账号，默认口令 `motely-demo`（可用环境变量改，但口令会出现在网页横幅和 `/api/health` 里，必须当成公开的）
- 写入几篇示例笔记
- 每个 UTC 日期变化后，在进程内清空笔记、附件、中转文件和会话，再灌回示例数据
- 拒绝修改口令、开关两步验证、重发恢复码、停用账号、重置成员口令、创建或恢复全量备份
- 把单个上传限制在 8 MB，并且不超过 32 MB

不要把真实笔记放进去。`motely auth reset` 和 `motely restore` 在这个模式下也会拒绝执行。

在服务器上：

```bash
mkdir -p /opt/motely-demo && cd /opt/motely-demo
curl -fsSL -o docker-compose.yml \
  https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/docker-compose.demo.yml
curl -fsSL -o Caddyfile.demo.example \
  https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/Caddyfile.demo.example
```

`/opt/motely-demo/.env`：

```env
MOTELY_DOMAIN=demo.motely.me
MOTELY_DEMO_PASSPHRASE=motely-demo
# 可选。设置之后才能从外面触发立即重置：
# curl -fsS -X POST -H "X-Motely-Demo-Reset: $MOTELY_DEMO_RESET_TOKEN" https://demo.motely.me/api/demo/reset
MOTELY_DEMO_RESET_TOKEN=
MOTELY_STORAGE_KEY=
```

```bash
docker compose pull
docker compose up -d
```

内存限制写在 compose 里（约 1200 MB），给系统和 Caddy 留余量。确认：

```bash
curl -fsS https://demo.motely.me/api/health
```

返回里 `demo` 为 `true`。打开网页应看到顶部红条。

内置重置每 15 分钟看一次 UTC 日期，跨日才会清数据。不想依赖进程内调度时，用 cron 调上面的重置接口，前提是配置了 `MOTELY_DEMO_RESET_TOKEN`。服务正在跑时不要再执行 `motely demo reset`，两个进程同时写同一份 SQLCipher 库会冲突。需要离线重置时先 `docker compose stop motely`，再 `docker compose run --rm motely demo reset --yes`。

Nginx 方案把 `deploy/nginx.conf.example` 的 `server_name` 改成演示域名，`client_max_body_size 10m;`，然后同样 `certbot --nginx -d demo.motely.me`。反代目标仍是 `127.0.0.1:8080`。演示 compose 没有把 8080 映射到宿主机，若用宿主机 Nginx，给 `motely` 服务加上 `ports: ["127.0.0.1:8080:8080"]`，并不要同时占用 80/443 的 Caddy。


## 4. 交给 AI 的安装提示词

下面两段与官网部署区的「复制」按钮使用同一份文本（源文件 `website/src/i18n/ai-install-prompt.ts`）。整段复制到有 shell 的 AI 编程助手即可。中文是给中文用户的，英文是给英文用户的。

### 中文

~~~~text
你是在用户这台 Linux 机器上安装 Motely（私笺）服务端的助手。Motely 是 CuakerLab 的开源自托管加密笔记服务，仓库是 https://github.com/cuakerlab/Motely 。只使用本提示词写明的官方脚本、镜像、端口和环境变量。不要发明端口、变量或镜像名，不要在服务器上执行 cargo build 或 docker compose build。不要启用公开演示：不要设置 MOTELY_DEMO，不要使用 deploy/docker-compose.demo.yml，不要使用口令 motely-demo。不要把 8080 或 frp 使用的 18080 暴露到公网。

开始前先向用户提问。缺任何一项就停下等待，不要猜测：
1. 部署方式三选一。
   A. 单台 Linux，使用官方 deploy/install.sh。需要 systemd，不需要 Docker、Rust 或 Node.js。
   B. Docker Compose。只拉取预构建镜像 ghcr.io/cuakerlab/motely。
   C. 家里内网保存全部数据，公网 VPS 只做内网穿透。这是仓库文档里的主推架构。先确认当前机器是家里的数据机，还是公网 VPS。两台都要装时分开做，不要把数据库装到 VPS 上。
2. 是否已有域名。有的话请用户给出域名，并确认 A 或 AAAA 记录已经指向将要开放 80 和 443 的那台机器。使用 Cloudflare 时，申请证书前先把该记录改成仅 DNS。没有域名就不要配置 Caddy 或 Nginx，服务只监听 127.0.0.1:8080。
3. 数据放在哪里。方式 A 的默认数据目录是 /var/lib/motely，程序目录是 /opt/motely。方式 B 默认使用命名卷 motely_data。只有用户明确指定目录时才改。
4. 每日备份用哪一种：age 公钥（可以自动生成，私钥只显示一次）、至少 12 个字符的独立口令，或者这次先不启用。口令只能通过环境变量 MOTELY_BACKUP_PASSPHRASE 传入，不要放进命令行参数。sudo 会清掉环境，所以要用 sudo env MOTELY_BACKUP_PASSPHRASE='...' 传给脚本。
5. 如果这台机器已经装过 Motely，或者已经存在 /var/lib/motely、/etc/motely、命名卷 motely_data，或者 80、443、8080 已被占用，先报告现状。不要覆盖，不要执行 docker compose down -v，不要执行带 --purge 的卸载。

这些操作必须先说明后果，并得到用户明确同意后再做：卸载、--purge、从备份恢复、删除卷或数据目录、放行防火墙或云安全组、把监听地址改成 0.0.0.0、覆盖已有的 Caddyfile 或 Nginx 站点。

安装前检查：
- uname -s 必须是 Linux。install.sh 只接受 x86_64/amd64 和 aarch64/arm64，并且 systemctl 可用、/run/systemd/system 存在。没有 systemd 时改用方式 B，不要在容器里运行 install.sh。脚本能用的包管理器是 apt、dnf、yum、zypper；文档列出的系统是 Debian、Ubuntu、RHEL、AlmaLinux、Rocky、Fedora、openSUSE。
- 只有方式 B 需要 Docker。运行 docker version 和 docker compose version，确认是 Compose 插件。文档按 2 核 2 GB 这一档机器来写部署时，只拉取镜像，不要在机器上编译。
- 端口：Motely 默认监听 127.0.0.1:8080。只有在有域名并启用 Caddy 或 Nginx 时才使用 80 和 443。方式 C 的公网 VPS 只放行 TCP 80、443、7000。

SQLCipher 密钥：
motely.db 用 SQLCipher 加密，附件用同一把 32 字节密钥做分块 AES-256-GCM。程序接受的写法是 64 位十六进制。仓库里没有内置默认密钥。不要使用文档里的空示例，不要自己编短密码，不要把密钥提交到 git，不要写成世界可读的文件。
- 方式 A：install.sh 不会把密钥写入 /etc/motely/motely.env。没有设置 MOTELY_STORAGE_KEY 时，首次启动会在数据目录创建 storage.key，权限 0600，内容是新生成的 64 位十六进制。安装结束后把这个文件复制到用户指定的离线位置。文件丢失后，motely.db 和 attachments/ 都无法解密。
- 方式 B：在 /opt/motely/.env 里设置 MOTELY_STORAGE_KEY。用 umask 077 执行 openssl rand -hex 32，结果必须刚好是 64 个十六进制字符，.env 权限设为 600。不要用 echo 把密钥拼进会进入 shell 历史的命令。设置了这个变量以后，进程不会在卷里创建 storage.key，.env 就是唯一副本，启动前先交给用户离线保存。

方式 A。用户在对话里确认计划之前不要加 -y。没有交互终端时，不要不带参数执行 curl 管道安装：脚本会静默装成只监听 127.0.0.1:8080，并且不配置备份。用户同意放行本机防火墙之前加上 --no-firewall；同意后再改用 --open-firewall。非交互模式下脚本会默认放行，不要依赖这个默认。国内访问 GitHub 慢时加上 --github-proxy https://ghfast.top/

有域名并使用 Caddy，安装文档里的当前版本 v1.1.1：
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --domain 用户的域名 --proxy caddy --version v1.1.1 --no-firewall

没有域名：
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --no-domain --proxy none --version v1.1.1 --no-firewall

机器上已经有 Nginx 时，把 --proxy caddy 换成 --proxy nginx。需要 Let's Encrypt 时不要加 --no-certbot，提醒邮箱用 --email。
数据目录不是默认值时加上 --data-dir 用户的目录。不要把 --addr 改成 0.0.0.0，除非用户明确要求用明文对外开放。默认监听 127.0.0.1:8080。
每日备份：自动生成 age 密钥对用 --backup-age-autogen；用户已有公钥用 --backup-age-recipient '公钥'；使用口令时用 sudo env MOTELY_BACKUP_PASSPHRASE='至少12个字符' 传给脚本。这次不启用备份就加 --no-backup，但 storage.key 仍然必须离线备份。
脚本会下载 motely-<版本>-linux-amd64.tar.gz 或 motely-<版本>-linux-arm64.tar.gz，并核对同名的 .sha256。文档写明的当前发布是 v1.1.1。如果 https://github.com/cuakerlab/Motely/releases/latest 已经是更新的 tag，先告诉用户，再决定安装 v1.1.1 还是 latest。离线安装使用 sudo sh deploy/install.sh --package ./motely-1.1.1-linux-amd64.tar.gz（arm64 则换成对应文件名）。
已经安装过时，升级使用子命令 upgrade，不要重跑一套新的安装参数，除非用户要改域名或反向代理。

装完执行 curl -fsS http://127.0.0.1:8080/api/health 。JSON 里 ok 为 true，service 为 motely，demo 必须是 false。域名的证书已经签发时，再执行 curl -fsS https://用户的域名/api/health 。
首次启动的日志里有一行 SETUP TOKEN，15 分钟内有效。把令牌和访问地址交给用户，由用户自己打开页面设置访问口令，并保存 10 个恢复码。不要替用户完成初始化。令牌过期就执行 systemctl restart motely 。没有域名时，请用户在自己的电脑执行 ssh -L 8080:127.0.0.1:8080 用户@服务器 ，然后打开 http://127.0.0.1:8080/ 。
看日志：journalctl -u motely -n 50 --no-pager 。运行配置在 /etc/motely/motely.env ，权限 640，属主 root:motely。里面有 MOTELY_ADDR、MOTELY_DATA_DIR、MOTELY_WEB_DIR，配置了域名时还有 MOTELY_DOMAIN。

方式 B：
sudo mkdir -p /opt/motely && cd /opt/motely
curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/docker-compose.yml
curl -fsSL -o Caddyfile.docker.example https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/Caddyfile.docker.example
编辑 docker-compose.yml：删除 motely 服务的 build 段，把 image 改成 ghcr.io/cuakerlab/motely:v1.1.1 。用户要求跟随最新发布时改用 ghcr.io/cuakerlab/motely:latest 。不要修改健康检查、只读根文件系统、512m 内存限制，也不要修改容器内的 MOTELY_ADDR=0.0.0.0:8080、MOTELY_DATA_DIR=/data、MOTELY_WEB_DIR=/app/web/dist 。宿主机映射保持 127.0.0.1:8080:8080 ，对应的变量名是 MOTELY_BIND_PORT 。Caddy 配置保持文件名 Caddyfile.docker.example ，这是 compose 的默认挂载；如果改了文件名，再设置 MOTELY_CADDYFILE 。
有域名，并且 80 和 443 没有被占用时：
docker compose --profile caddy pull
docker compose --profile caddy up -d
没有域名时不要启用 profile caddy：
docker compose pull
docker compose up -d
不要执行 docker compose up --build ，也不要 docker compose build 。
检查 curl -fsS http://127.0.0.1:8080/api/health ，demo 必须为 false。查看初始化令牌用 docker compose logs motely 。令牌过期就 docker compose restart motely 。
用户坚持把数据放在宿主机目录而不是命名卷时，先创建该目录并 chown 100:101 ，再把卷改成 该目录:/data 。不要让 Docker 用 root 自动建出这个目录。

方式 C：
在公网 VPS 上：
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- --role server --domain 用户的域名 --proxy caddy --no-firewall
服务端不设置 MOTELY_FRP_TOKEN 时，脚本用 openssl rand -hex 24 生成 48 位密钥，并在结束时打印一次。把这串密钥交给用户。客户端在非交互模式下没有该变量会直接失败，所以家里这台要用环境变量传入，不要写进命令行参数：
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo env MOTELY_FRP_TOKEN='VPS 上生成的 token' sh -s -- --role client --server-addr VPS的公网IP --with-motely --no-firewall
家里如果还没有 Motely，必须加 --with-motely。不加的话，非交互模式只会安装 frpc，不会安装 Motely。这个开关会调用 install.sh，参数是 --proxy none --addr 127.0.0.1:8080 ；当时如果传了域名就带 --domain，否则 --no-domain。这次调用不会配置每日备份。装完后仍要按方式 A 把 storage.key 离线备份，并询问用户是否再用 install.sh 的 reconfigure 写入 /etc/motely/backup.env 。
默认 frps 端口是 7000，VPS 上的回环映射端口是 18080，家里的 Motely 监听 127.0.0.1:8080 。安全组不要放行 8080 和 18080 。排错只看仓库里的 deploy/FRP_DEPLOY.md ，不要另写一套 frp 配置。用户同意整个计划之后才加 -y 。国内网络可以加 --github-proxy https://ghfast.top/ 。

备份和升级。安装结束后向用户说明这些命令，不要主动做恢复：
- 方式 A 升级：先 sudo motely-update --check ，再 sudo motely-update 。指定版本用 sudo motely-update --version v1.1.1 。也可以执行 curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- upgrade 。升级会备份、替换、做健康检查，失败则回滚。
- 方式 A 立刻备份：curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- backup 。每日任务是 systemd 定时器 motely-backup.timer ，时间 03:30 ，配置文件是 /etc/motely/backup.env ，权限 600 。没有 MOTELY_BACKUP_AGE_RECIPIENT 或 MOTELY_BACKUP_PASSPHRASE 时，任务会跳过，不会写出明文备份。保留天数变量是 MOTELY_BACKUP_RETENTION_DAYS ，默认 14。
- 恢复会停掉服务并改写数据库，必须再次得到同意：curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- restore --file 备份文件 。.motelybak 使用环境变量里的口令。.age 再加 --age-identity 私钥文件。跨机器恢复时，原来的 64 位十六进制用 --backup-storage-key 传入。
- 方式 B 升级：在 /opt/motely 执行 docker compose pull ，然后 docker compose up -d 。用了 Caddy 时两条都加上 --profile caddy 。不要删除命名卷 motely_data 。
- 方式 B 备份：官方镜像里没有 age 命令，根文件系统是只读的，所以不要使用 --age-recipient 。执行 docker compose exec -e MOTELY_BACKUP_PASSPHRASE='至少12个字符' motely backup --out /data/backups 。不要同时设置 MOTELY_AGE_RECIPIENT 。备份写在卷内的 /data/backups 。
- 方式 B 导出自动生成的密钥文件时，容器入口程序就是 motely，不要执行 docker compose exec motely cat 。使用 docker cp motely:/data/storage.key ./storage.key 。如果设置了 MOTELY_STORAGE_KEY ，这个文件不会存在，改为把 .env 交给用户离线保存。
- 卸载默认保留数据：curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- uninstall 。--purge 会删除数据目录和 /etc/motely ，没有明确同意不要加。卸载 frp 使用 install-frp.sh 的 uninstall ，它不会删除 Motely 的数据。

做完后向用户汇报健康检查返回的 JSON、访问地址、密钥备份位置，以及 SETUP TOKEN 是否还在 15 分钟有效期内。如果 demo 不是 false，立刻停止，不要写入任何笔记。
~~~~

### English

~~~~text
You are installing the Motely server on the user's Linux machine. Motely is CuakerLab's open-source self-hosted encrypted note server. The repository is https://github.com/cuakerlab/Motely . Use only the official scripts, images, ports, and environment variables named in this prompt. Do not invent ports, variables, or image names. Do not run cargo build or docker compose build on the server. Do not enable the public demo: do not set MOTELY_DEMO, do not use deploy/docker-compose.demo.yml, and do not use the passphrase motely-demo. Do not expose port 8080, or the frp loopback port 18080, to the public internet.

Ask the user before you start. If any answer is missing, stop and wait. Do not guess:
1. Pick one install path.
   A. One Linux machine, using the official deploy/install.sh. It needs systemd. It does not need Docker, Rust, or Node.js.
   B. Docker Compose. Pull the prebuilt image ghcr.io/cuakerlab/motely only.
   C. Keep all data on a home Linux machine and use a public VPS only as a tunnel. That is the architecture the repo docs recommend. First confirm whether this machine is the home box or the public VPS. If both must be set up, do them separately. Do not put the database on the VPS.
2. Whether they already have a domain. If yes, ask for the name and confirm that an A or AAAA record points at the machine that will serve ports 80 and 443. If the record is proxied by Cloudflare, switch it to DNS only before requesting a certificate. If there is no domain, do not configure Caddy or Nginx. Listen on 127.0.0.1:8080 only.
3. Where the data lives. Path A defaults to data directory /var/lib/motely and install directory /opt/motely. Path B defaults to the named volume motely_data. Change either one only when the user names a directory.
4. Daily backups: an age public key (one may be generated; the private key is shown once), a passphrase of at least 12 characters, or skip backups for now. Pass the passphrase only through MOTELY_BACKUP_PASSPHRASE, never as a command-line argument. sudo drops the environment, so pass it with sudo env MOTELY_BACKUP_PASSPHRASE='...'.
5. If Motely is already installed, or /var/lib/motely, /etc/motely, or the volume motely_data already exists, or ports 80, 443, or 8080 are in use, report that first. Do not overwrite them. Do not run docker compose down -v. Do not uninstall with --purge.

Explain the effect and wait for an explicit yes before any of these: uninstall, --purge, restore, deleting a volume or data directory, opening a firewall or cloud security group, binding 0.0.0.0, or replacing an existing Caddyfile or Nginx site.

Checks before install:
- uname -s must be Linux. install.sh accepts only x86_64/amd64 and aarch64/arm64, and only when systemctl works and /run/systemd/system exists. Without systemd, use path B. Do not run install.sh inside a container. The script's package managers are apt, dnf, yum, and zypper. The documented systems are Debian, Ubuntu, RHEL, AlmaLinux, Rocky, Fedora, and openSUSE.
- Only path B needs Docker. Run docker version and docker compose version and confirm the Compose plugin. The deploy doc targets a 2 vCPU / 2 GB machine by pulling an image. Do not compile on that machine.
- Ports: Motely listens on 127.0.0.1:8080 by default. Use 80 and 443 only when a domain is served by Caddy or Nginx. On path C, the public VPS opens TCP 80, 443, and 7000 only.

SQLCipher key:
motely.db is SQLCipher. Attachments use the same 32-byte key for chunked AES-256-GCM. The program expects 64 hex characters. The repo has no built-in default key. Do not leave the empty sample from the docs in place, do not invent a short password, do not commit the key, and do not write it world-readable.
- Path A: install.sh does not write the key into /etc/motely/motely.env. When MOTELY_STORAGE_KEY is unset, the first start creates storage.key in the data directory, mode 0600, containing a newly generated 64-hex key. After install, copy that file to an offline location the user names. If it is lost, motely.db and attachments/ cannot be decrypted.
- Path B: set MOTELY_STORAGE_KEY in /opt/motely/.env. Generate it with umask 077 and openssl rand -hex 32. The value must be exactly 64 hex characters, and .env must be mode 600. Do not echo the key into a command that lands in shell history. Once the variable is set, the process does not create storage.key inside the volume, so .env is the only copy. Give it to the user for offline storage before you start the service.

Path A. Do not add -y until the user has approved the plan in this chat. On a machine with no TTY, do not run the installer with no arguments: it silently installs a listener on 127.0.0.1:8080 and does not configure backups. Pass --no-firewall until the user agrees to open the local firewall, then use --open-firewall. Non-interactive mode opens the firewall by default; do not rely on that default. If GitHub is slow, add --github-proxy https://ghfast.top/

Domain plus Caddy, pinned to the version named in the docs, v1.1.1:
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --domain THE_DOMAIN --proxy caddy --version v1.1.1 --no-firewall

No domain:
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- --no-domain --proxy none --version v1.1.1 --no-firewall

If Nginx is already on the machine, use --proxy nginx instead of --proxy caddy. When a Let's Encrypt certificate is wanted, do not pass --no-certbot. The contact address is --email.
Add --data-dir only when the user chose a different directory. Do not set --addr to 0.0.0.0 unless the user explicitly wants plaintext exposed on the network. The default listen address is 127.0.0.1:8080.
Daily backups: --backup-age-autogen generates an age key pair; --backup-age-recipient 'PUBLIC_KEY' uses a key the user already has; a passphrase is passed with sudo env MOTELY_BACKUP_PASSPHRASE='at least 12 characters'. Pass --no-backup to skip daily backups. The storage.key file still has to be copied offline.
The script downloads motely-<version>-linux-amd64.tar.gz or motely-<version>-linux-arm64.tar.gz and checks the sibling .sha256 file. The docs currently name release v1.1.1. If https://github.com/cuakerlab/Motely/releases/latest is a newer tag, tell the user before choosing v1.1.1 or latest. Offline install: sudo sh deploy/install.sh --package ./motely-1.1.1-linux-amd64.tar.gz (use the arm64 archive on arm64).
If Motely is already installed, upgrade with the upgrade subcommand. Do not rerun a fresh set of install flags unless the user wants to change the domain or the reverse proxy.

After install, run curl -fsS http://127.0.0.1:8080/api/health . The JSON must have ok true, service motely, and demo false. When the domain certificate is already issued, also run curl -fsS https://THE_DOMAIN/api/health .
The first start logs a line SETUP TOKEN, valid for 15 minutes. Give the token and the URL to the user. The user sets the login passphrase and saves the 10 recovery codes. Do not finish setup for them. If the token expires, run systemctl restart motely . With no domain, ask the user to run ssh -L 8080:127.0.0.1:8080 user@server on their own computer and open http://127.0.0.1:8080/ .
Logs: journalctl -u motely -n 50 --no-pager . Runtime config is /etc/motely/motely.env , mode 640, owner root:motely. It contains MOTELY_ADDR, MOTELY_DATA_DIR, MOTELY_WEB_DIR, and MOTELY_DOMAIN when a domain is set.

Path B:
sudo mkdir -p /opt/motely && cd /opt/motely
curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/docker-compose.yml
curl -fsSL -o Caddyfile.docker.example https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/Caddyfile.docker.example
Edit docker-compose.yml: delete the motely service build section and set image to ghcr.io/cuakerlab/motely:v1.1.1 . If the user wants the floating latest release, use ghcr.io/cuakerlab/motely:latest . Do not change the health check, the read-only root filesystem, the 512m memory limit, or the in-container values MOTELY_ADDR=0.0.0.0:8080, MOTELY_DATA_DIR=/data, and MOTELY_WEB_DIR=/app/web/dist . Keep the host binding at 127.0.0.1:8080:8080 . The variable for that binding is MOTELY_BIND_PORT . Keep the Caddy file named Caddyfile.docker.example , which is what compose mounts by default. If you rename it, set MOTELY_CADDYFILE .
With a domain, and with ports 80 and 443 free:
docker compose --profile caddy pull
docker compose --profile caddy up -d
Without a domain, do not enable the caddy profile:
docker compose pull
docker compose up -d
Do not run docker compose up --build or docker compose build .
Check curl -fsS http://127.0.0.1:8080/api/health and require demo false. Read the setup token with docker compose logs motely . If it expires, docker compose restart motely .
If the user insists on a host directory instead of the named volume, create it, chown 100:101, and mount that directory as /data. Do not let Docker create that directory as root. The compose comment names uid 100 and gid 101.

Path C:
On the public VPS:
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh -s -- --role server --domain THE_DOMAIN --proxy caddy --no-firewall
If MOTELY_FRP_TOKEN is unset on the server, the script generates a 48-character key with openssl rand -hex 24 and prints it once at the end. Give that value to the user. The client fails immediately in non-interactive mode when the variable is missing, so pass it through the environment, not as a command argument:
curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo env MOTELY_FRP_TOKEN='token from the VPS' sh -s -- --role client --server-addr PUBLIC_VPS_IP --with-motely --no-firewall
On the home machine, --with-motely is required when Motely is not installed yet. Without it, a non-interactive run installs frpc only. That flag calls install.sh with --proxy none --addr 127.0.0.1:8080 , plus --domain when one was provided, otherwise --no-domain. That call does not configure daily backups. Afterwards, still copy storage.key offline as in path A, and ask whether to run install.sh reconfigure to write /etc/motely/backup.env .
Defaults: frps port 7000, VPS loopback forward port 18080, home Motely on 127.0.0.1:8080 . Do not open 8080 or 18080 in the security group. For troubleshooting, read deploy/FRP_DEPLOY.md in the repo. Do not write a separate frp config. Add -y only after the user approves the plan. Add --github-proxy https://ghfast.top/ when GitHub is slow.

Backups and upgrades. Explain these after install. Do not restore unless asked again:
- Path A upgrade: sudo motely-update --check , then sudo motely-update . A pinned version is sudo motely-update --version v1.1.1 . Or curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- upgrade . Upgrade backs up, swaps files, checks health, and rolls back on failure.
- Path A backup now: curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- backup . The daily job is the systemd timer motely-backup.timer at 03:30. Config is /etc/motely/backup.env , mode 600. If neither MOTELY_BACKUP_AGE_RECIPIENT nor MOTELY_BACKUP_PASSPHRASE is set, the job skips and does not write a plaintext backup. Retention is MOTELY_BACKUP_RETENTION_DAYS , default 14.
- Restore stops the service and rewrites the database. Ask again before curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- restore --file BACKUP_FILE . A .motelybak file uses the passphrase from the environment. A .age file also needs --age-identity and the private-key file. For a cross-machine restore, pass the original 64 hex characters with --backup-storage-key .
- Path B upgrade: in /opt/motely run docker compose pull and then docker compose up -d . Add --profile caddy to both when Caddy is in use. Do not delete the volume motely_data .
- Path B backup: the published image has no age binary and its root filesystem is read-only, so do not use --age-recipient . Run docker compose exec -e MOTELY_BACKUP_PASSPHRASE='at least 12 characters' motely backup --out /data/backups . Do not also set MOTELY_AGE_RECIPIENT . Backups land in /data/backups on the volume.
- To copy a generated key file on path B, the container entrypoint is motely itself. Do not run docker compose exec motely cat . Use docker cp motely:/data/storage.key ./storage.key . If MOTELY_STORAGE_KEY is set, that file is not created; give the user .env for offline storage instead.
- Uninstall keeps data by default: curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh -s -- uninstall . --purge deletes the data directory and /etc/motely . Do not add it without an explicit yes. Uninstalling frp with install-frp.sh uninstall does not delete Motely data.

When you finish, report the health JSON, the URL, where the key was backed up, and whether the SETUP TOKEN is still inside its 15-minute window. If demo is not false, stop immediately and do not write any notes.
~~~~
