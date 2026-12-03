#!/usr/bin/env bash
set -euo pipefail

# Motely 通用 Linux 一键安装 / 升级脚本（systemd 原生部署，兼容 RHEL/AlmaLinux/Ubuntu/Debian）

PACKAGE_PATH=""
VERSION=""
REPO="ChuakerLab/Motely"
DOMAIN=""
ADDR="127.0.0.1:8080"
DATA_DIR="/var/lib/motely"
INSTALL_DIR="/opt/motely"
WITH_CADDY=false
WITH_NGINX=false
WITH_CERTBOT=false
CERTBOT_EMAIL=""
ENABLE_BACKUP_TIMER=true

usage() {
  cat <<'EOF'
用法: sudo ./install.sh [选项]

选项:
  --package <tar.gz>       使用本地离线发布包安装/升级
  --version <tag>          从 GitHub Releases 下载指定版本（默认: latest，未指定 --package 时使用）
  --repo <owner/repo>      GitHub 仓库（默认: ChuakerLab/Motely）
  --domain <domain>        显式设置 MOTELY_DOMAIN（可选，未传时由反向代理 Host 自动推断）
  --addr <host:port>       服务监听地址（默认: 127.0.0.1:8080）
  --data-dir <dir>         数据目录（默认: /var/lib/motely）
  --install-dir <dir>      程序安装目录（默认: /opt/motely）
  --with-caddy             自动备份并向宿主机 Caddyfile 幂等添加反向代理配置
  --with-nginx             生成独立 Nginx 站点配置并执行 nginx -t 后重载（不修改原有站点）
  --with-certbot           配合 --with-nginx 使用 certbot 自动签发并配置 HTTPS 证书
  --email <email>          certbot 联系邮箱（可选，未传则使用 --register-unsafely-without-email）
  --no-backup-timer        不启用每日定时热备 timer（默认启用）
  -h, --help               显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --package) PACKAGE_PATH="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --addr) ADDR="${2:-}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:-}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --with-caddy) WITH_CADDY=true; shift ;;
    --with-nginx) WITH_NGINX=true; shift ;;
    --with-certbot) WITH_CERTBOT=true; shift ;;
    --email) CERTBOT_EMAIL="${2:-}"; shift 2 ;;
    --no-backup-timer) ENABLE_BACKUP_TIMER=false; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "$(id -u)" -ne 0 ]]; then
  echo "[motely-install] 请使用 root 或 sudo 执行本安装脚本。" >&2
  exit 1
fi

for cmd in systemctl curl; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "[motely-install] 缺少必要系统命令: ${cmd}" >&2
    exit 1
  fi
done

if ! command -v tar >/dev/null 2>&1 && ! command -v python3 >/dev/null 2>&1; then
  echo "[motely-install] 解压发布包需要 tar 或 python3。" >&2
  exit 1
fi

WORK_TMP="$(mktemp -d /tmp/motely-install-XXXXXX)"
trap 'rm -rf "${WORK_TMP}"' EXIT

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "amd64" ;;
    aarch64|arm64) echo "arm64" ;;
    *) echo "[motely-install] 不支持的 CPU 架构: $(uname -m)" >&2; exit 1 ;;
  esac
}

if [[ -z "${PACKAGE_PATH}" ]]; then
  ARCH="$(detect_arch)"
  if [[ -z "${VERSION}" || "${VERSION}" == "latest" ]]; then
    echo "==> 查询 GitHub 最新版本 (${REPO})..."
    VERSION="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
      | sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -n 1)"
    if [[ -z "${VERSION}" ]]; then
      echo "[motely-install] 无法获取最新版本，请改用 --package 指定本地压缩包。" >&2
      exit 1
    fi
  fi
  VER_NO_V="${VERSION#v}"
  ASSET_NAME="motely-${VER_NO_V}-linux-${ARCH}.tar.gz"
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  PACKAGE_PATH="${WORK_TMP}/${ASSET_NAME}"
  echo "==> 下载 ${ASSET_NAME}..."
  curl -fL "${BASE_URL}/${ASSET_NAME}" -o "${PACKAGE_PATH}"
  if curl -fsSL "${BASE_URL}/${ASSET_NAME}.sha256" -o "${PACKAGE_PATH}.sha256"; then
    (cd "${WORK_TMP}" && sha256sum -c "${ASSET_NAME}.sha256")
  fi
fi

if [[ ! -f "${PACKAGE_PATH}" ]]; then
  echo "[motely-install] 未找到安装包: ${PACKAGE_PATH}" >&2
  exit 1
fi

echo "==> 解压发布包..."
if command -v tar >/dev/null 2>&1; then
  tar -xzf "${PACKAGE_PATH}" -C "${WORK_TMP}"
else
  python3 -c 'import sys, tarfile; tarfile.open(sys.argv[1], "r:gz").extractall(sys.argv[2])' "${PACKAGE_PATH}" "${WORK_TMP}"
fi
PKG_ROOT="$(find "${WORK_TMP}" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [[ -z "${PKG_ROOT}" || ! -x "${PKG_ROOT}/bin/motely" ]]; then
  echo "[motely-install] 发布包结构不完整（缺少 bin/motely）。" >&2
  exit 1
fi

echo "==> 准备系统用户与安全目录..."
if ! id -u motely >/dev/null 2>&1; then
  NOLOGIN_BIN="/sbin/nologin"
  [[ -x /usr/sbin/nologin ]] && NOLOGIN_BIN="/usr/sbin/nologin"
  useradd --system --home-dir "${DATA_DIR}" --shell "${NOLOGIN_BIN}" motely
fi

mkdir -p "${INSTALL_DIR}/bin" "${INSTALL_DIR}/web" "${DATA_DIR}" /etc/motely
chown -R root:root "${INSTALL_DIR}"
chown -R motely:motely "${DATA_DIR}"
chmod 700 "${DATA_DIR}"
chown root:motely /etc/motely
chmod 750 /etc/motely

upsert_env() {
  local file="$1"
  local key="$2"
  local val="$3"
  if [[ -f "${file}" ]] && grep -q "^${key}=" "${file}"; then
    local escaped
    escaped="$(printf '%s' "${val}" | sed 's/[&/\]/\\&/g')"
    sed -i "s/^${key}=.*/${key}=${escaped}/" "${file}"
  else
    printf '%s=%s\n' "${key}" "${val}" >> "${file}"
  fi
}

ENV_FILE="/etc/motely/motely.env"
if [[ ! -f "${ENV_FILE}" ]]; then
  cat > "${ENV_FILE}" <<EOF
# Motely 服务端运行配置（绝不在此自动写入 storage.key，除非用户手工配置 MOTELY_STORAGE_KEY）
MOTELY_ADDR=${ADDR}
MOTELY_DATA_DIR=${DATA_DIR}
MOTELY_WEB_DIR=${INSTALL_DIR}/web/dist
EOF
  if [[ -n "${DOMAIN}" ]]; then
    echo "MOTELY_DOMAIN=${DOMAIN}" >> "${ENV_FILE}"
  fi
  echo "RUST_LOG=info" >> "${ENV_FILE}"
else
  upsert_env "${ENV_FILE}" "MOTELY_ADDR" "${ADDR}"
  upsert_env "${ENV_FILE}" "MOTELY_DATA_DIR" "${DATA_DIR}"
  upsert_env "${ENV_FILE}" "MOTELY_WEB_DIR" "${INSTALL_DIR}/web/dist"
  if [[ -n "${DOMAIN}" ]]; then
    upsert_env "${ENV_FILE}" "MOTELY_DOMAIN" "${DOMAIN}"
  fi
fi
chown root:motely "${ENV_FILE}"
chmod 640 "${ENV_FILE}"

echo "==> 安装二进制与前端静态资源..."
install -m 755 "${PKG_ROOT}/bin/motely" "${INSTALL_DIR}/bin/motely.new"
mv -f "${INSTALL_DIR}/bin/motely.new" "${INSTALL_DIR}/bin/motely"
install -m 755 "${PKG_ROOT}/bin/motely-backup.sh" "${INSTALL_DIR}/bin/motely-backup.sh"

rm -rf "${INSTALL_DIR}/web/dist.new"
cp -R "${PKG_ROOT}/web/dist" "${INSTALL_DIR}/web/dist.new"
rm -rf "${INSTALL_DIR}/web/dist"
mv "${INSTALL_DIR}/web/dist.new" "${INSTALL_DIR}/web/dist"
chmod -R a+rX "${INSTALL_DIR}/web/dist"

escape_sed() {
  printf '%s' "$1" | sed 's/[&/\]/\\&/g'
}

ESC_INSTALL="$(escape_sed "${INSTALL_DIR}")"
ESC_DATA="$(escape_sed "${DATA_DIR}")"

sed -e "s|/opt/motely|${ESC_INSTALL}|g" -e "s|/var/lib/motely|${ESC_DATA}|g" \
  "${PKG_ROOT}/deploy/motely.service" > /etc/systemd/system/motely.service
sed -e "s|/opt/motely|${ESC_INSTALL}|g" -e "s|/var/lib/motely|${ESC_DATA}|g" \
  "${PKG_ROOT}/deploy/motely-backup.service" > /etc/systemd/system/motely-backup.service
cp "${PKG_ROOT}/deploy/motely-backup.timer" /etc/systemd/system/motely-backup.timer

echo "==> 启动 motely systemd 服务..."
systemctl daemon-reload
systemctl enable motely
systemctl restart motely

if [[ "${ENABLE_BACKUP_TIMER}" == "true" ]]; then
  systemctl enable --now motely-backup.timer
fi

PROBE_ADDR="${ADDR}"
if [[ "${PROBE_ADDR}" == 0.0.0.0:* ]]; then
  PROBE_ADDR="127.0.0.1:${PROBE_ADDR#0.0.0.0:}"
fi
HEALTH_URL="http://${PROBE_ADDR}/api/health"

echo "==> 等待服务就绪 (${HEALTH_URL})..."
HEALTH_OK=false
for _ in $(seq 1 30); do
  if curl -fsS "${HEALTH_URL}" >/dev/null 2>&1; then
    HEALTH_OK=true
    break
  fi
  sleep 0.5
done

if [[ "${HEALTH_OK}" != "true" ]]; then
  echo "[motely-install] 服务启动失败，最近日志：" >&2
  journalctl -u motely -n 40 --no-pager >&2 || true
  exit 1
fi

if [[ "${WITH_CADDY}" == "true" ]]; then
  CADDY_BIN="$(command -v caddy || true)"
  if [[ -z "${CADDY_BIN}" && -x /usr/local/bin/caddy ]]; then
    CADDY_BIN="/usr/local/bin/caddy"
  fi
  EFFECTIVE_DOMAIN="${DOMAIN}"
  if [[ -z "${EFFECTIVE_DOMAIN}" && -f "${ENV_FILE}" ]]; then
    EFFECTIVE_DOMAIN="$(sed -nE 's/^MOTELY_DOMAIN=(.*)$/\1/p' "${ENV_FILE}" | head -n 1 || true)"
  fi

  if [[ -z "${CADDY_BIN}" ]]; then
    echo "[motely-install] 未找到 caddy，跳过 Caddy 配置。" >&2
    exit 1
  fi
  if [[ -z "${EFFECTIVE_DOMAIN}" ]]; then
    echo "[motely-install] 开启 --with-caddy 时请传入 --domain <域名>。" >&2
    exit 1
  fi

  CADDYFILE="/etc/caddy/Caddyfile"
  mkdir -p "$(dirname "${CADDYFILE}")"
  if [[ -f "${CADDYFILE}" ]]; then
    BACKUP_CADDY="${CADDYFILE}.bak.$(date +%Y%m%d-%H%M%S)"
    cp -a "${CADDYFILE}" "${BACKUP_CADDY}"
    echo "==> 已备份原 Caddyfile 至 ${BACKUP_CADDY}"
  else
    touch "${CADDYFILE}"
    BACKUP_CADDY=""
  fi

  MARKER_START="# BEGIN MOTELY (${EFFECTIVE_DOMAIN})"
  MARKER_END="# END MOTELY (${EFFECTIVE_DOMAIN})"

  python3_or_awk_clean() {
    awk -v s="${MARKER_START}" -v e="${MARKER_END}" '
      $0 == s { skip = 1; next }
      $0 == e { skip = 0; next }
      !skip { print }
    ' "${CADDYFILE}" > "${WORK_TMP}/Caddyfile.cleaned"
  }
  python3_or_awk_clean

  cat "${WORK_TMP}/Caddyfile.cleaned" > "${WORK_TMP}/Caddyfile.next"
  {
    printf '\n%s\n' "${MARKER_START}"
    printf '%s {\n' "${EFFECTIVE_DOMAIN}"
    printf '\tencode gzip zstd\n'
    printf '\trequest_body {\n'
    printf '\t\tmax_size 55MB\n'
    printf '\t}\n'
    printf '\treverse_proxy %s {\n' "${PROBE_ADDR}"
    printf '\t\theader_up X-Forwarded-Proto {scheme}\n'
    printf '\t\theader_up X-Forwarded-Host {host}\n'
    printf '\t\theader_up X-Real-IP {remote_host}\n'
    printf '\t}\n'
    printf '}\n'
    printf '%s\n' "${MARKER_END}"
  } >> "${WORK_TMP}/Caddyfile.next"

  mv "${WORK_TMP}/Caddyfile.next" "${CADDYFILE}"
  if ! "${CADDY_BIN}" validate --config "${CADDYFILE}"; then
    echo "[motely-install] Caddyfile 校验失败，正在自动回滚..." >&2
    if [[ -n "${BACKUP_CADDY}" ]]; then
      cp -a "${BACKUP_CADDY}" "${CADDYFILE}"
    fi
    exit 1
  fi

  echo "==> 应用 Caddy 配置..."
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
fi

if [[ "${WITH_NGINX}" == "true" ]]; then
  NGINX_BIN="$(command -v nginx || true)"
  if [[ -z "${NGINX_BIN}" ]]; then
    echo "[motely-install] 未找到 nginx，跳过 Nginx 配置。" >&2
    exit 1
  fi
  EFFECTIVE_DOMAIN="${DOMAIN}"
  if [[ -z "${EFFECTIVE_DOMAIN}" && -f "${ENV_FILE}" ]]; then
    EFFECTIVE_DOMAIN="$(sed -nE 's/^MOTELY_DOMAIN=(.*)$/\1/p' "${ENV_FILE}" | head -n 1 || true)"
  fi
  if [[ -z "${EFFECTIVE_DOMAIN}" ]]; then
    echo "[motely-install] 开启 --with-nginx 时请传入 --domain <域名>。" >&2
    exit 1
  fi

  if [[ -d /etc/nginx/sites-available && -d /etc/nginx/sites-enabled ]]; then
    NGINX_CONF="/etc/nginx/sites-available/motely"
    NGINX_LINK="/etc/nginx/sites-enabled/motely"
  else
    NGINX_CONF="/etc/nginx/conf.d/motely.conf"
    NGINX_LINK=""
  fi

  NGINX_BACKUP=""
  if [[ -f "${NGINX_CONF}" ]]; then
    NGINX_BACKUP="${WORK_TMP}/motely.nginx.bak"
    cp -a "${NGINX_CONF}" "${NGINX_BACKUP}"
  fi

  CERT_FULLCHAIN="/etc/letsencrypt/live/${EFFECTIVE_DOMAIN}/fullchain.pem"
  CERT_PRIVKEY="/etc/letsencrypt/live/${EFFECTIVE_DOMAIN}/privkey.pem"

  if [[ -f "${CERT_FULLCHAIN}" && -f "${CERT_PRIVKEY}" ]]; then
    cat > "${NGINX_CONF}" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${EFFECTIVE_DOMAIN};
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${EFFECTIVE_DOMAIN};

    ssl_certificate ${CERT_FULLCHAIN};
    ssl_certificate_key ${CERT_PRIVKEY};

    client_max_body_size 55m;

    location / {
        proxy_pass http://${PROBE_ADDR};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 120s;
    }
}
EOF
  else
    cat > "${NGINX_CONF}" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${EFFECTIVE_DOMAIN};

    client_max_body_size 55m;

    location / {
        proxy_pass http://${PROBE_ADDR};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 120s;
    }
}
EOF
  fi

  if [[ -n "${NGINX_LINK}" ]]; then
    ln -sf "${NGINX_CONF}" "${NGINX_LINK}"
  fi

  if ! "${NGINX_BIN}" -t; then
    echo "[motely-install] Nginx 配置校验失败，正在自动回滚 Motely 站点配置..." >&2
    if [[ -n "${NGINX_BACKUP}" ]]; then
      cp -a "${NGINX_BACKUP}" "${NGINX_CONF}"
    else
      [[ -n "${NGINX_LINK}" ]] && rm -f "${NGINX_LINK}"
      rm -f "${NGINX_CONF}"
    fi
    exit 1
  fi

  echo "==> 重载 Nginx 配置..."
  systemctl reload nginx || systemctl restart nginx

  if [[ "${WITH_CERTBOT}" == "true" && ! -f "${CERT_FULLCHAIN}" ]]; then
    if command -v certbot >/dev/null 2>&1; then
      echo "==> 使用 certbot 自动申请并配置 HTTPS 证书 (${EFFECTIVE_DOMAIN})..."
      CERTBOT_ARGS=(--nginx -d "${EFFECTIVE_DOMAIN}" --non-interactive --agree-tos --redirect)
      if [[ -n "${CERTBOT_EMAIL}" ]]; then
        CERTBOT_ARGS+=(-m "${CERTBOT_EMAIL}")
      else
        CERTBOT_ARGS+=(--register-unsafely-without-email)
      fi
      if ! certbot "${CERTBOT_ARGS[@]}"; then
        echo "[motely-install] 警告：certbot 申请证书未成功（常见原因为 DNS 尚未生效）。请确认域名解析生效后手工运行：" >&2
        echo "  certbot ${CERTBOT_ARGS[*]}" >&2
      fi
    else
      echo "[motely-install] 警告：未安装 certbot，跳过自动签发 HTTPS 证书。" >&2
    fi
  fi
fi

echo "==> 运行存储自检 (motely doctor)..."
su -s /bin/sh motely -c "\"${INSTALL_DIR}/bin/motely\" --data-dir \"${DATA_DIR}\" doctor"

AUTH_STATUS="$(curl -fsS "http://${PROBE_ADDR}/api/auth/status" || true)"
echo "==> 服务接口状态: ${AUTH_STATUS}"
if echo "${AUTH_STATUS}" | grep -q '"initialized":false'; then
  TOKEN_LINE="$(journalctl -u motely -n 80 --no-pager | grep -oE 'MTLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' | tail -n 1 || true)"
  if [[ -n "${TOKEN_LINE}" ]]; then
    echo "============================================================"
    echo "检测到首次初始化，一次性 SETUP TOKEN: ${TOKEN_LINE}"
    echo "请在浏览器访问你的域名或通过 SSH 隧道访问 ${HEALTH_URL%/api/health} 完成初始化。"
    echo "============================================================"
  fi
fi

echo "[motely-install] 安装与部署完成！"
