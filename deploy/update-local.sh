#!/usr/bin/env bash
set -euo pipefail

# Motely 一键更新：本地代码 -> 打包 -> 上传 -> 服务器自动升级
#
# 适用于「本机是开发机、服务器是部署机」的场景：
# 拉取最新代码后执行本脚本，即可把本机服务自动更新到最新版本。
#
# 用法:
#   ./deploy/update-local.sh                      # 交互询问服务器地址，然后自动完成全部流程
#   ./deploy/update-local.sh --host root@1.2.3.4  # 指定服务器
#   ./deploy/update-local.sh --host root@1.2.3.4 --skip-build   # 复用已有发布包
#   ./deploy/update-local.sh --local-only         # 只在本机打包，不上传

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

HOST=""
SSH_PORT="22"
ARCH=""
MIRROR="auto"
SKIP_BUILD=false
LOCAL_ONLY=false
PACKAGE_PATH=""
DRY_RUN=false

usage() {
  cat <<'EOF'
用法: ./deploy/update-local.sh [选项]

选项:
  --host <user@ip>      目标服务器 SSH 地址（如 root@1.2.3.4；非 root 用户需具备 sudo 权限）
  --port <ssh_port>     SSH 端口（默认: 22）
  --arch <amd64|arm64>  目标架构（默认通过 SSH 自动探测）
  --mirror <auto|tuna|default>
                        传递给 build-release.sh 的 Cargo 源选项
  --skip-build          复用 dist/ 中已有的同版本发布包，不重新编译
  --local-only          只在本机打包，不上传、不升级远端
  --package <tar.gz>    直接使用已有发布包，跳过本地打包
  --dry-run             只打印将要执行的远端命令，不实际执行
  -h, --help            显示帮助信息

示例:
  # 拉取最新代码后一键更新本机部署的服务
  git pull && ./deploy/update-local.sh --host root@1.2.3.4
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
    --local-only) LOCAL_ONLY=true; shift ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

LOCAL_TTY=false
[[ -t 0 && -t 1 ]] && LOCAL_TTY=true

VERSION="$(sed -nE 's/^version = "([^"]+)"/\1/p' "${ROOT_DIR}/Cargo.toml" | head -n 1)"

if [[ -z "${PACKAGE_PATH}" ]]; then
  # ───────────────────────────── 1. 打包 ─────────────────────────────
  if [[ "${SKIP_BUILD}" == "false" ]]; then
    if ! command -v docker >/dev/null 2>&1; then
      echo "[update-local] 需要 Docker 才能构建 Linux 静态发布包。" >&2
      echo "            可改为先在服务器上执行：sudo sh deploy/update.sh" >&2
      exit 1
    fi
    # 先确定架构再打包，因此需要先能连上服务器
    :
  fi
fi

SSH_OPTS=(-p "${SSH_PORT}" -o StrictHostKeyChecking=accept-new)
SCP_OPTS=(-P "${SSH_PORT}" -o StrictHostKeyChecking=accept-new)

if [[ "${LOCAL_ONLY}" != "true" ]]; then
  # ───────────────────────────── 2. 连接服务器 ─────────────────────────────
  if [[ -z "${HOST}" ]]; then
    if [[ "${LOCAL_TTY}" != "true" ]]; then
      echo "[update-local] 非交互环境请通过 --host 指定服务器。" >&2
      exit 1
    fi
    while [[ -z "${HOST}" ]]; do
      read -r -p "? 目标服务器 SSH 地址（如 root@1.2.3.4）: " HOST
    done
    read -r -p "? SSH 端口 [${SSH_PORT}]: " _port
    SSH_PORT="${_port:-${SSH_PORT}}"
  fi

  echo "==> 检查 SSH 连通性 (${HOST}:${SSH_PORT})..."
  REMOTE_UNAME="$(ssh "${SSH_OPTS[@]}" "${HOST}" 'uname -m')" || {
    echo "[update-local] 无法通过 SSH 连接 ${HOST}，请检查地址、端口与密钥。" >&2
    exit 1
  }

  if [[ -z "${ARCH}" ]]; then
    case "${REMOTE_UNAME}" in
      x86_64|amd64) ARCH="amd64" ;;
      aarch64|arm64) ARCH="arm64" ;;
      *) echo "[update-local] 未识别的远端架构: ${REMOTE_UNAME}" >&2; exit 1 ;;
    esac
    echo "    远端架构: ${REMOTE_UNAME} -> ${ARCH}"
  fi
fi

# ───────────────────────────── 3. 构建发布包 ─────────────────────────────
if [[ -z "${PACKAGE_PATH}" ]]; then
  PACKAGE_PATH="${ROOT_DIR}/dist/motely-${VERSION}-linux-${ARCH}.tar.gz"
  if [[ "${SKIP_BUILD}" == "false" ]]; then
    echo "==> 构建发布包 motely-${VERSION}-linux-${ARCH}.tar.gz ..."
    "${SCRIPT_DIR}/build-release.sh" --arch "${ARCH}" --version "${VERSION}" --mirror "${MIRROR}"
  fi
fi

if [[ ! -f "${PACKAGE_PATH}" ]]; then
  echo "[update-local] 未找到发布包: ${PACKAGE_PATH}" >&2
  echo "              可先执行: ./deploy/build-release.sh --arch ${ARCH}" >&2
  exit 1
fi

echo "==> 发布包就绪: $(basename "${PACKAGE_PATH}") ($(du -h "${PACKAGE_PATH}" | cut -f1))"

if [[ "${LOCAL_ONLY}" == "true" ]]; then
  echo
  echo "✔ 打包完成（--local-only，未上传）。"
  echo "  发布包: ${PACKAGE_PATH}"
  exit 0
fi

# ───────────────────────────── 4. 上传并升级 ─────────────────────────────
PKG_BASENAME="$(basename "${PACKAGE_PATH}")"
REMOTE_TMP="$(ssh "${SSH_OPTS[@]}" "${HOST}" 'mktemp -d /tmp/motely-update-XXXXXX')"

echo "==> 上传发布包到 ${HOST}:${REMOTE_TMP} ..."
UPLOADS=("${PACKAGE_PATH}" "${SCRIPT_DIR}/update.sh")
[[ -f "${PACKAGE_PATH}.sha256" ]] && UPLOADS+=("${PACKAGE_PATH}.sha256")
scp "${SCP_OPTS[@]}" "${UPLOADS[@]}" "${HOST}:${REMOTE_TMP}/"

# POSIX 单引号转义，保证远端 sh/dash 也能正确解析参数
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

REMOTE_CMD="cd $(sq "${REMOTE_TMP}") || exit 1
trap \"rm -rf ${REMOTE_TMP}\" EXIT
if [ \"\$(id -u)\" -eq 0 ]; then SUDO=''; else SUDO='sudo'; fi
\$SUDO sh ./update.sh --package ./$(sq "${PKG_BASENAME}")"

if [[ "${DRY_RUN}" == "true" ]]; then
  echo
  echo "==> [dry-run] 将执行以下远端命令："
  echo "    ssh -p ${SSH_PORT} ${HOST} \"${REMOTE_CMD}\""
  exit 0
fi

echo "==> 在远端执行一键更新（自动备份 -> 替换 -> 重启 -> 健康检查 -> 失败回滚）..."
# shellcheck disable=SC2029
ssh "${SSH_OPTS[@]}" "${HOST}" "${REMOTE_CMD}"

echo
echo "✔ 更新流程执行完毕。"
echo "  查看状态: ssh -p ${SSH_PORT} ${HOST} 'sudo sh /opt/motely/update.sh --status'"
