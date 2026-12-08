# 用预构建镜像部署

服务端是单个静态二进制加前端文件。发布标签会把多架构镜像推到 `ghcr.io/cuakerlab/motely`，2 核 2 GB 的机器只需要拉取，不要在机器上 `docker compose build` 或 `cargo build`。

私有实例仍建议「家里存数据 + 公网 VPS 只做内网穿透」，见 [deploy/FRP_DEPLOY.md](../deploy/FRP_DEPLOY.md)。这一页是「镜像已经在 GHCR 上」时的反代部署，以及公开演示 `demo.motely.me`。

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
