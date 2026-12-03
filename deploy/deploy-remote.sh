#!/usr/bin/env bash
set -euo pipefail

# Motely 一键远程部署脚本：本地静态打包 -> 上传远端服务器 -> 执行 install.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

HOST=""
SSH_PORT="22"
DOMAIN=""
ADDR="127.0.0.1:8080"
DATA_DIR="/var/lib/motely"
INSTALL_DIR="/opt/motely"
ARCH=""
MIRROR="auto"
PACKAGE_PATH=""
SKIP_BUILD=false
WITH_CADDY=false
WITH_NGINX=false
WITH_CERTBOT=false
CERTBOT_EMAIL=""
ENABLE_BACKUP_TIMER=true

usage() {
  cat <<'EOF'
用法: ./deploy/deploy-remote.sh --host <user@ip> [选项]

必选:
  --host <user@ip>         目标服务器 SSH 地址（如 root@1.2.3.4）

选项:
  --domain <domain>        对外域名（写入 MOTELY_DOMAIN，供反向代理与 Passkey RP_ID 使用）
  --with-caddy             自动备份并在远端 Caddyfile 中幂等添加站点反向代理
  --with-nginx             在远端生成独立 Nginx 站点配置并校验重载
  --with-certbot           配合 --with-nginx 使用 certbot 自动申请 HTTPS 证书
  --email <email>          certbot 联系邮箱（可选）
  --addr <host:port>       服务端监听地址（默认: 127.0.0.1:8080）
  --data-dir <dir>         远端数据目录（默认: /var/lib/motely）
  --install-dir <dir>      远端程序目录（默认: /opt/motely）
  --arch <amd64|arm64>     目标架构（默认自动通过 SSH 探测 uname -m）
  --port <ssh_port>        SSH 端口（默认: 22）
  --package <tar.gz>       直接使用已有发布包，跳过本地打包
  --skip-build             复用 dist/ 中最近匹配的发布包，跳过重新编译
  --mirror <auto|tuna|default>
                           传递给 build-release.sh 的 Cargo 源选项
  --no-backup-timer        不在远端启用每日备份 timer
  -h, --help               显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --port) SSH_PORT="${2:-}"; shift 2 ;;
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --addr) ADDR="${2:-}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:-}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --arch) ARCH="${2:-}"; shift 2 ;;
    --mirror) MIRROR="${2:-}"; shift 2 ;;
    --package) PACKAGE_PATH="${2:-}"; shift 2 ;;
    --skip-build) SKIP_BUILD=true; shift ;;
    --with-caddy) WITH_CADDY=true; shift ;;
    --with-nginx) WITH_NGINX=true; shift ;;
    --with-certbot) WITH_CERTBOT=true; shift ;;
    --email) CERTBOT_EMAIL="${2:-}"; shift 2 ;;
    --no-backup-timer) ENABLE_BACKUP_TIMER=false; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "${HOST}" ]]; then
  echo "[deploy-remote] 必须通过 --host 指定远端 SSH 地址。" >&2
  usage
  exit 1
fi

SSH_OPTS=(-p "${SSH_PORT}" -o StrictHostKeyChecking=accept-new)
SCP_OPTS=(-P "${SSH_PORT}" -o StrictHostKeyChecking=accept-new)

if [[ -z "${ARCH}" ]]; then
  echo "==> 探测远端主机 (${HOST}) 架构..."
  REMOTE_UNAME="$(ssh "${SSH_OPTS[@]}" "${HOST}" 'uname -m')"
  case "${REMOTE_UNAME}" in
    x86_64|amd64) ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) echo "[deploy-remote] 未识别的远端架构: ${REMOTE_UNAME}" >&2; exit 1 ;;
  esac
  echo "    远端架构: ${REMOTE_UNAME} -> ${ARCH}"
fi

VERSION="$(sed -nE 's/^version = "([^"]+)"/\1/p' "${ROOT_DIR}/Cargo.toml" | head -n 1)"

if [[ -z "${PACKAGE_PATH}" ]]; then
  EXPECTED_PKG="${ROOT_DIR}/dist/motely-${VERSION}-linux-${ARCH}.tar.gz"
  if [[ "${SKIP_BUILD}" == "false" ]]; then
    "${SCRIPT_DIR}/build-release.sh" --arch "${ARCH}" --version "${VERSION}" --mirror "${MIRROR}"
  fi
  PACKAGE_PATH="${EXPECTED_PKG}"
fi

if [[ ! -f "${PACKAGE_PATH}" ]]; then
  echo "[deploy-remote] 未找到发布包: ${PACKAGE_PATH}" >&2
  exit 1
fi

SHA_PATH="${PACKAGE_PATH}.sha256"
PKG_BASENAME="$(basename "${PACKAGE_PATH}")"

REMOTE_TMP="$(ssh "${SSH_OPTS[@]}" "${HOST}" 'mktemp -d /tmp/motely-deploy-XXXXXX')"
echo "==> 上传发布包到 ${HOST}:${REMOTE_TMP}..."
if [[ -f "${SHA_PATH}" ]]; then
  scp "${SCP_OPTS[@]}" "${PACKAGE_PATH}" "${SHA_PATH}" "${SCRIPT_DIR}/install.sh" "${HOST}:${REMOTE_TMP}/"
else
  scp "${SCP_OPTS[@]}" "${PACKAGE_PATH}" "${SCRIPT_DIR}/install.sh" "${HOST}:${REMOTE_TMP}/"
fi

INSTALL_ARGS=(
  --package "${REMOTE_TMP}/${PKG_BASENAME}"
  --addr "${ADDR}"
  --data-dir "${DATA_DIR}"
  --install-dir "${INSTALL_DIR}"
)
[[ -n "${DOMAIN}" ]] && INSTALL_ARGS+=(--domain "${DOMAIN}")
[[ "${WITH_CADDY}" == "true" ]] && INSTALL_ARGS+=(--with-caddy)
[[ "${WITH_NGINX}" == "true" ]] && INSTALL_ARGS+=(--with-nginx)
[[ "${WITH_CERTBOT}" == "true" ]] && INSTALL_ARGS+=(--with-certbot)
[[ -n "${CERTBOT_EMAIL}" ]] && INSTALL_ARGS+=(--email "${CERTBOT_EMAIL}")
[[ "${ENABLE_BACKUP_TIMER}" == "false" ]] && INSTALL_ARGS+=(--no-backup-timer)

QUOTED_ARGS="$(printf '%q ' "${INSTALL_ARGS[@]}")"

echo "==> 在远端主机执行安装与校验..."
ssh "${SSH_OPTS[@]}" "${HOST}" "
  set -euo pipefail
  trap 'rm -rf \"${REMOTE_TMP}\"' EXIT
  cd \"${REMOTE_TMP}\"
  if [[ -f \"${PKG_BASENAME}.sha256\" ]]; then
    sha256sum -c \"${PKG_BASENAME}.sha256\"
  fi
  chmod +x \"${REMOTE_TMP}/install.sh\"
  \"${REMOTE_TMP}/install.sh\" ${QUOTED_ARGS}
"

echo "==> 一键远程部署完成！"
if [[ -n "${DOMAIN}" ]]; then
  echo "    目标域名: https://${DOMAIN}（请确保 DNS A/AAAA 记录已指向服务器 IP）"
fi
