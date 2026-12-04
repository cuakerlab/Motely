#!/usr/bin/env bash
set -euo pipefail

# Motely 一键远程部署：本地静态打包 -> 上传到服务器 -> 在服务器上运行 install.sh 交互向导
# 适合目标服务器无法访问 GitHub、或想部署未发布的本地代码的场景。
# 未通过参数指定的配置项（域名 / 反代 / 备份等）会在远端终端中逐项引导填写。

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

HOST=""
SSH_PORT="22"
ARCH=""
MIRROR="auto"
PACKAGE_PATH=""
SKIP_BUILD=false
INSTALL_ARGS=()

usage() {
  cat <<'EOF'
用法: ./deploy/deploy-remote.sh [--host <user@ip>] [选项] [-- 透传给 install.sh 的其他参数]

不带参数运行时会交互询问服务器地址，其余配置在远端向导中填写。

本地选项:
  --host <user@ip>         目标服务器 SSH 地址（如 root@1.2.3.4；非 root 用户需具备 sudo 权限）
  --port <ssh_port>        SSH 端口（默认: 22）
  --arch <amd64|arm64>     目标架构（默认通过 SSH 自动探测）
  --package <tar.gz>       直接使用已有发布包，跳过本地打包
  --skip-build             复用 dist/ 中已有的同版本发布包
  --mirror <auto|tuna|default>
                           传递给 build-release.sh 的 Cargo 源选项

透传给远端 install.sh 的选项（不传则在向导中询问）:
  --domain <域名>  --proxy <caddy|nginx|none>  --email <邮箱>  --addr <ip:port>
  --data-dir <目录>  --install-dir <目录>  --no-certbot  --no-backup  --no-backup-timer
  --with-caddy  --with-nginx  --with-certbot  -y
  -h, --help               显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --port) SSH_PORT="${2:-}"; shift 2 ;;
    --arch) ARCH="${2:-}"; shift 2 ;;
    --mirror) MIRROR="${2:-}"; shift 2 ;;
    --package) PACKAGE_PATH="${2:-}"; shift 2 ;;
    --skip-build) SKIP_BUILD=true; shift ;;
    --domain|--proxy|--email|--addr|--data-dir|--install-dir|--backup-age-recipient)
      INSTALL_ARGS+=("$1" "${2:-}"); shift 2 ;;
    --with-caddy|--with-nginx|--with-certbot|--no-certbot|--no-domain|--no-backup|--no-backup-timer|-y|--yes)
      INSTALL_ARGS+=("$1"); shift ;;
    --) shift; INSTALL_ARGS+=("$@"); break ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

LOCAL_TTY=false
[[ -t 0 && -t 1 ]] && LOCAL_TTY=true

if [[ -z "${HOST}" ]]; then
  if [[ "${LOCAL_TTY}" != "true" ]]; then
    echo "[deploy-remote] 非交互环境请通过 --host 指定服务器。" >&2
    exit 1
  fi
  while [[ -z "${HOST}" ]]; do
    read -r -p "? 目标服务器 SSH 地址（如 root@1.2.3.4）: " HOST
  done
  read -r -p "? SSH 端口 [${SSH_PORT}]: " _port
  SSH_PORT="${_port:-${SSH_PORT}}"
fi

SSH_OPTS=(-p "${SSH_PORT}" -o StrictHostKeyChecking=accept-new)
SCP_OPTS=(-P "${SSH_PORT}" -o StrictHostKeyChecking=accept-new)

echo "==> 检查 SSH 连通性 (${HOST}:${SSH_PORT})..."
REMOTE_UNAME="$(ssh "${SSH_OPTS[@]}" "${HOST}" 'uname -m')" || {
  echo "[deploy-remote] 无法通过 SSH 连接 ${HOST}，请检查地址、端口与密钥。" >&2
  exit 1
}

if [[ -z "${ARCH}" ]]; then
  case "${REMOTE_UNAME}" in
    x86_64|amd64) ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) echo "[deploy-remote] 未识别的远端架构: ${REMOTE_UNAME}" >&2; exit 1 ;;
  esac
  echo "    远端架构: ${REMOTE_UNAME} -> ${ARCH}"
fi

VERSION="$(sed -nE 's/^version = "([^"]+)"/\1/p' "${ROOT_DIR}/Cargo.toml" | head -n 1)"

if [[ -z "${PACKAGE_PATH}" ]]; then
  PACKAGE_PATH="${ROOT_DIR}/dist/motely-${VERSION}-linux-${ARCH}.tar.gz"
  if [[ "${SKIP_BUILD}" == "false" && -f "${PACKAGE_PATH}" && "${LOCAL_TTY}" == "true" ]]; then
    read -r -p "? 发现已有发布包 $(basename "${PACKAGE_PATH}")，直接复用而不重新编译？[y/N]: " _reuse
    [[ "${_reuse}" =~ ^[Yy] ]] && SKIP_BUILD=true
  fi
  if [[ "${SKIP_BUILD}" == "false" ]]; then
    "${SCRIPT_DIR}/build-release.sh" --arch "${ARCH}" --version "${VERSION}" --mirror "${MIRROR}"
  fi
fi

if [[ ! -f "${PACKAGE_PATH}" ]]; then
  echo "[deploy-remote] 未找到发布包: ${PACKAGE_PATH}" >&2
  exit 1
fi

PKG_BASENAME="$(basename "${PACKAGE_PATH}")"
REMOTE_TMP="$(ssh "${SSH_OPTS[@]}" "${HOST}" 'mktemp -d /tmp/motely-deploy-XXXXXX')"

echo "==> 上传发布包到 ${HOST}:${REMOTE_TMP}..."
UPLOADS=("${PACKAGE_PATH}" "${SCRIPT_DIR}/install.sh")
[[ -f "${PACKAGE_PATH}.sha256" ]] && UPLOADS+=("${PACKAGE_PATH}.sha256")
scp "${SCP_OPTS[@]}" "${UPLOADS[@]}" "${HOST}:${REMOTE_TMP}/"

# POSIX 单引号转义，保证远端 sh/dash 也能正确解析参数
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

ARGS_STR="--package $(sq "${REMOTE_TMP}/${PKG_BASENAME}")"
for a in "${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"}"; do
  ARGS_STR+=" $(sq "${a}")"
done

REMOTE_CMD="cd $(sq "${REMOTE_TMP}") || exit 1
trap \"rm -rf ${REMOTE_TMP}\" EXIT
if [ \"\$(id -u)\" -eq 0 ]; then SUDO=''; else SUDO='sudo'; fi
\$SUDO sh ./install.sh ${ARGS_STR}"

# 本地有终端时分配远端 TTY，让 install.sh 的交互向导直接在当前终端中运行
TTY_OPT=(-T)
[[ "${LOCAL_TTY}" == "true" ]] && TTY_OPT=(-t)

echo "==> 在远端运行安装向导..."
# shellcheck disable=SC2029
ssh "${SSH_OPTS[@]}" "${TTY_OPT[@]}" "${HOST}" "${REMOTE_CMD}"
