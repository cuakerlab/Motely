#!/bin/sh
# shellcheck shell=sh
#
# Motely（私笺）服务端一键更新脚本
#
# 在已安装 Motely 的服务器上执行，自动完成：
#   检测当前版本 -> 查询最新版本 -> 下载并校验 -> 备份 -> 替换程序文件 -> 重启服务 -> 健康检查 -> 失败自动回滚
#
# 用法：
#   sudo sh update.sh                       # 更新到最新版本
#   sudo sh update.sh --version v0.1.2      # 更新到指定版本
#   sudo sh update.sh --package ./x.tar.gz  # 使用本地离线包更新
#   sudo sh update.sh --check              # 只检查是否有新版本，不执行更新
#   sudo sh update.sh --force              # 即使版本相同也强制重新安装
#   sudo sh update.sh --status             # 查看当前版本与运行状态
#
# 兼容 Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE，x86_64 与 aarch64。

set -eu

ETC_DIR="/etc/motely"
ENV_FILE="${ETC_DIR}/motely.env"
INSTALL_CONF="${ETC_DIR}/install.conf"
DEFAULT_REPO="cuakerlab/Motely"

# ───────────────────────────── 基础工具 ─────────────────────────────

init_vars() {
  ACTION="update"
  REPO="${MOTELY_REPO:-}"
  VERSION="${MOTELY_VERSION:-}"
  GH_PROXY="${MOTELY_GITHUB_PROXY:-}"
  PACKAGE_PATH=""
  FORCE=false
  CHECK_ONLY=false
  ARCH=""
  INSTALL_DIR=""
  DATA_DIR=""
  ADDR=""
  CUR_VERSION=""
  WORK_TMP=""
  STTY_CHANGED=false
  TTY=""
  NO_COLOR="${NO_COLOR:-}"
}

setup_colors() {
  if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
    C_R=$(printf '\033[31m'); C_G=$(printf '\033[32m'); C_Y=$(printf '\033[33m')
    C_C=$(printf '\033[36m'); C_B=$(printf '\033[1m'); C_0=$(printf '\033[0m')
  else
    C_R=""; C_G=""; C_Y=""; C_C=""; C_B=""; C_0=""
  fi
}

info() { printf '%s==>%s %s\n' "$C_C" "$C_0" "$*" >&2; }
ok()   { printf '%s ✔ %s %s\n' "$C_G" "$C_0" "$*" >&2; }
warn() { printf '%s[警告]%s %s\n' "$C_Y" "$C_0" "$*" >&2; }
die()  { printf '%s[错误]%s %s\n' "$C_R" "$C_0" "$*" >&2; exit 1; }
has()  { command -v "$1" >/dev/null 2>&1; }

cleanup() {
  if [ "$STTY_CHANGED" = true ] && [ -n "$TTY" ]; then
    stty echo <"$TTY" 2>/dev/null || true
  fi
  if [ -n "$WORK_TMP" ] && [ -d "$WORK_TMP" ]; then
    rm -rf "$WORK_TMP"
  fi
}

usage() {
  cat <<EOF
Motely 一键更新脚本

用法:
  sudo sh update.sh [选项]

选项:
  --version <tag>        更新到指定版本（如 v0.1.2 或 0.1.2），默认最新版本
  --package <tar.gz>     使用本地离线发布包更新（自动跳过联网查询）
  --check                仅检查是否有新版本，不执行更新
  --force                即使当前已是目标版本也强制重新安装
  --status               显示当前版本与运行状态
  -h, --help             显示帮助信息

环境变量:
  MOTELY_REPO            GitHub 仓库（默认 ${DEFAULT_REPO}）
  MOTELY_GITHUB_PROXY    GitHub 下载加速前缀（形如 https://<加速域名>/）
  MOTELY_VERSION         等价于 --version
EOF
}

need_arg() {
  [ -n "${2:-}" ] || die "参数 $1 缺少值。"
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --version) need_arg "$1" "${2:-}"; VERSION="$2"; shift 2 ;;
      --package) need_arg "$1" "${2:-}"; PACKAGE_PATH="$2"; shift 2 ;;
      --repo) need_arg "$1" "${2:-}"; REPO="$2"; shift 2 ;;
      --github-proxy) need_arg "$1" "${2:-}"; GH_PROXY="$2"; shift 2 ;;
      --check) CHECK_ONLY=true; shift ;;
      --force) FORCE=true; shift ;;
      --status) ACTION="status"; shift ;;
      -h|--help) usage; exit 0 ;;
      *) echo "未知参数: $1" >&2; usage; exit 1 ;;
    esac
  done
}

conf_get() {
  # 从配置文件中读取 key=value（忽略注释行）
  [ -f "$1" ] || return 0
  sed -nE "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*(.*)$/\1/p" "$1" | tail -n 1 | sed -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//'
}

# ───────────────────────────── 平台与现有安装检测 ─────────────────────────────

detect_platform() {
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|amd64) ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) die "不支持的架构: ${ARCH}（仅支持 amd64 或 arm64）" ;;
  esac
  if [ -f /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    OS_ID="${ID:-unknown}"
  else
    OS_ID="unknown"
  fi
}

load_existing() {
  INSTALL_DIR="$(conf_get "$INSTALL_CONF" MOTELY_INSTALL_DIR)"
  if [ -z "$INSTALL_DIR" ]; then
    _web="$(conf_get "$ENV_FILE" MOTELY_WEB_DIR)"
    [ -n "$_web" ] && INSTALL_DIR="${_web%/web/dist}"
  fi
  INSTALL_DIR="${INSTALL_DIR:-/opt/motely}"

  DATA_DIR="$(conf_get "$ENV_FILE" MOTELY_DATA_DIR)"
  DATA_DIR="${DATA_DIR:-/var/lib/motely}"

  ADDR="$(conf_get "$ENV_FILE" MOTELY_ADDR)"
  ADDR="${ADDR:-127.0.0.1:8080}"

  REPO="${REPO:-$(conf_get "$INSTALL_CONF" MOTELY_REPO)}"
  REPO="${REPO:-${DEFAULT_REPO}}"

  [ -n "$GH_PROXY" ] || GH_PROXY="$(conf_get "$INSTALL_CONF" MOTELY_GITHUB_PROXY)"

  if [ -x "${INSTALL_DIR}/bin/motely" ]; then
    CUR_VERSION="$("${INSTALL_DIR}/bin/motely" --version 2>/dev/null | awk '{print $NF}' || true)"
  fi
}

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    die "请使用 root 运行（例如：sudo sh $0）。"
  fi
}

require_installed() {
  [ -x "${INSTALL_DIR}/bin/motely" ] || die "未检测到已安装的 Motely（${INSTALL_DIR}/bin/motely），请先执行安装。"
}

# ───────────────────────────── 版本查询 ─────────────────────────────

sha256_of() {
  if has sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif has shasum; then shasum -a 256 "$1" | awk '{print $1}'
  else printf ''
  fi
}

verify_sha() {
  _expect="$(awk '{print $1; exit}' "$2")"
  _actual="$(sha256_of "$1")"
  if [ -z "$_actual" ]; then
    warn "系统缺少 sha256sum/shasum，跳过完整性校验"
  elif [ "$_expect" = "$_actual" ]; then
    ok "SHA256 校验通过"
  else
    die "SHA256 校验失败：期望 ${_expect}，实际 ${_actual}"
  fi
}

# 查询 GitHub 上的最新版本 tag
resolve_latest_tag() {
  GH_BASE="${GH_PROXY}https://github.com/${REPO}"
  info "查询最新版本 (${REPO})..."
  _eff="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --max-time 20 "${GH_BASE}/releases/latest" 2>/dev/null || true)"
  TAG="${_eff##*/}"
  case "$TAG" in
    v[0-9]*|[0-9]*) return 0 ;;
  esac
  TAG="$(curl -fsSL --max-time 20 "https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null \
    | sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -n 1 || true)"
  [ -n "$TAG" ] || die "无法获取最新版本号。可用 --version v0.1.0 指定版本，国内网络可加 --github-proxy <加速前缀>。"
}

resolve_version() {
  if [ -n "$PACKAGE_PATH" ]; then
    [ -f "$PACKAGE_PATH" ] || die "未找到离线发布包: ${PACKAGE_PATH}"
    _base="$(basename "$PACKAGE_PATH")"
    case "$_base" in
      *-linux-amd64.tar.gz) [ "$ARCH" = amd64 ] || die "发布包架构 (amd64) 与本机 (${ARCH}) 不符" ;;
      *-linux-arm64.tar.gz) [ "$ARCH" = arm64 ] || die "发布包架构 (arm64) 与本机 (${ARCH}) 不符" ;;
    esac
    VER="$(printf '%s' "$_base" | sed -nE 's/^motely-(.+)-linux-[a-z0-9]+\.tar\.gz$/\1/p')"
    [ -n "$VER" ] || die "无法从文件名解析版本号: ${_base}"
    TAG="v${VER}"
    return 0
  fi

  if [ -z "$VERSION" ] || [ "$VERSION" = latest ]; then
    resolve_latest_tag
  else
    case "$VERSION" in v*) TAG="$VERSION" ;; *) TAG="v${VERSION}" ;; esac
  fi
  VER="${TAG#v}"
  ASSET="motely-${VER}-linux-${ARCH}.tar.gz"
}

# 版本比较：返回 0 表示 a == b，1 表示 a > b，2 表示 a < b
# 使用 awk 按数字段逐段比较，纯 POSIX，兼容 GNU / BusyBox / BSD 工具链
ver_cmp() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    na = split(a, x, "."); nb = split(b, y, ".");
    n = (na > nb) ? na : nb;
    for (i = 1; i <= n; i++) {
      # 非数字段（如 v 前缀、预发布后缀）按字符串比较，数字优先
      xa = (i <= na) ? x[i] : 0;
      ya = (i <= nb) ? y[i] : 0;
      if (xa ~ /^[0-9]+$/ && ya ~ /^[0-9]+$/) {
        if (xa + 0 > ya + 0) { exit 1 }
        if (xa + 0 < ya + 0) { exit 2 }
      } else {
        if (xa > ya) { exit 1 }
        if (xa < ya) { exit 2 }
      }
    }
    exit 0;
  }'
}

# ───────────────────────────── 下载与安装 ─────────────────────────────

fetch_package() {
  if [ -n "$PACKAGE_PATH" ]; then
    PKG_FILE="$PACKAGE_PATH"
    if [ -f "${PACKAGE_PATH}.sha256" ]; then
      verify_sha "$PKG_FILE" "${PACKAGE_PATH}.sha256"
    else
      warn "离线包缺少 .sha256 校验文件，跳过校验"
    fi
    return 0
  fi

  _url="${GH_BASE}/releases/download/${TAG}/${ASSET}"
  PKG_FILE="${WORK_TMP}/${ASSET}"
  info "下载 ${ASSET}"
  if ! curl -fL --retry 3 --connect-timeout 15 --progress-bar -o "$PKG_FILE" "$_url"; then
    die "下载失败：${_url}
       国内服务器可加 --github-proxy <加速前缀>，或在本机下载后用 --package 离线更新。"
  fi
  if curl -fsSL --retry 2 --connect-timeout 15 -o "${PKG_FILE}.sha256" "${_url}.sha256" 2>/dev/null; then
    verify_sha "$PKG_FILE" "${PKG_FILE}.sha256"
  else
    warn "未找到 SHA256 校验文件，跳过校验"
  fi
}

extract_package() {
  mkdir -p "${WORK_TMP}/pkg"
  tar -xzf "$PKG_FILE" -C "${WORK_TMP}/pkg"
  PKG_ROOT="$(find "${WORK_TMP}/pkg" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [ -z "$PKG_ROOT" ] || [ ! -f "${PKG_ROOT}/bin/motely" ] || [ ! -d "${PKG_ROOT}/web/dist" ]; then
    die "发布包结构不完整（缺少 bin/motely 或 web/dist）"
  fi
}

backup_current() {
  BACKUP_DIR="${DATA_DIR}/backups"
  mkdir -p "$BACKUP_DIR"
  BK_TS="$(date '+%Y%m%d-%H%M%S')"
  BK_PATH="${BACKUP_DIR}/pre-update-${BK_TS}"
  mkdir -p "$BK_PATH"
  if [ -d "${DATA_DIR}" ]; then
    # 备份数据库与附件（排除 backups 目录自身，避免递归增长）
    for _item in motely.db motely.db-wal motely.db-shm storage.key attachments; do
      [ -e "${DATA_DIR}/${_item}" ] && cp -a "${DATA_DIR}/${_item}" "${BK_PATH}/" 2>/dev/null || true
    done
  fi
  if [ -f "${INSTALL_DIR}/bin/motely" ]; then
    cp -a "${INSTALL_DIR}/bin/motely" "${BK_PATH}/motely.bin.prev" 2>/dev/null || true
  fi
  ok "更新前备份已保存到 ${BK_PATH}"
}

install_files() {
  info "替换程序文件到 ${INSTALL_DIR}..."
  HAVE_PREV=false
  if [ -f "${INSTALL_DIR}/bin/motely" ]; then
    cp -p "${INSTALL_DIR}/bin/motely" "${INSTALL_DIR}/bin/motely.prev"
    HAVE_PREV=true
  fi
  install -m 755 "${PKG_ROOT}/bin/motely" "${INSTALL_DIR}/bin/motely.new"
  mv -f "${INSTALL_DIR}/bin/motely.new" "${INSTALL_DIR}/bin/motely"
  if [ -f "${PKG_ROOT}/bin/motely-backup.sh" ]; then
    install -m 755 "${PKG_ROOT}/bin/motely-backup.sh" "${INSTALL_DIR}/bin/motely-backup.sh"
  fi

  rm -rf "${INSTALL_DIR}/web/dist.new" "${INSTALL_DIR}/web/dist.prev"
  cp -R "${PKG_ROOT}/web/dist" "${INSTALL_DIR}/web/dist.new"
  if [ -d "${INSTALL_DIR}/web/dist" ]; then
    mv "${INSTALL_DIR}/web/dist" "${INSTALL_DIR}/web/dist.prev"
  fi
  mv "${INSTALL_DIR}/web/dist.new" "${INSTALL_DIR}/web/dist"
  chmod -R a+rX "${INSTALL_DIR}/web/dist"

  # systemd 单元文件：保持与当前安装目录一致
  # 使用 # 作为 sed 分隔符（路径中几乎不会出现），并转义 & 与分隔符本身
  _esc_inst="$(printf '%s' "$INSTALL_DIR" | sed 's/[&#]/\\&/g')"
  _esc_data="$(printf '%s' "$DATA_DIR" | sed 's/[&#]/\\&/g')"
  for _unit in motely.service motely-backup.service motely-backup.timer; do
    if [ -f "${PKG_ROOT}/deploy/${_unit}" ]; then
      sed -e "s#/opt/motely#${_esc_inst}#g" -e "s#/var/lib/motely#${_esc_data}#g" \
        "${PKG_ROOT}/deploy/${_unit}" > "/etc/systemd/system/${_unit}"
    fi
  done
}

wait_health() {
  _url="http://${ADDR}/api/health"
  _i=0
  while [ "$_i" -lt 40 ]; do
    if curl -fsS --max-time 2 "$_url" >/dev/null 2>&1; then
      return 0
    fi
    _i=$((_i + 1))
    sleep 0.5
  done
  return 1
}

rollback() {
  if [ "$HAVE_PREV" = true ]; then
    warn "新版本启动失败，正在回滚到旧版本..."
    mv -f "${INSTALL_DIR}/bin/motely.prev" "${INSTALL_DIR}/bin/motely"
    if [ -d "${INSTALL_DIR}/web/dist.prev" ]; then
      rm -rf "${INSTALL_DIR}/web/dist"
      mv "${INSTALL_DIR}/web/dist.prev" "${INSTALL_DIR}/web/dist"
    fi
    systemctl restart motely || true
    if wait_health; then
      warn "已回滚并恢复运行旧版本 ${CUR_VERSION}"
    else
      warn "回滚后仍未通过健康检查，请手动检查：journalctl -u motely -n 50"
    fi
  fi
}

restart_service() {
  info "重启 motely 服务..."
  systemctl daemon-reload
  systemctl enable motely >/dev/null 2>&1 || true
  systemctl restart motely
  if ! wait_health; then
    printf '%s\n' "------ 最近日志 ------" >&2
    journalctl -u motely -n 40 --no-pager >&2 || true
    rollback
    die "服务未能通过健康检查（http://${ADDR}/api/health），已尝试回滚。"
  fi
  rm -f "${INSTALL_DIR}/bin/motely.prev"
  rm -rf "${INSTALL_DIR}/web/dist.prev"
}

update_install_conf() {
  [ -f "$INSTALL_CONF" ] || return 0
  # 使用 # 作为分隔符，且用 [^#]* 限定匹配范围，避免 .* 跨分隔符贪婪匹配
  if grep -q '^MOTELY_INSTALLED_VERSION=' "$INSTALL_CONF" 2>/dev/null; then
    # 不用 sed -i：GNU 与 BSD 的 -i 行为不同，改用临时文件保证可移植
    _tmp_conf="${INSTALL_CONF}.tmp.$$"
    sed "s#^MOTELY_INSTALLED_VERSION=.*#MOTELY_INSTALLED_VERSION=${VER}#" \
      "$INSTALL_CONF" > "$_tmp_conf"
    cat "$_tmp_conf" > "$INSTALL_CONF"
    rm -f "$_tmp_conf"
  else
    printf 'MOTELY_INSTALLED_VERSION=%s\n' "$VER" >> "$INSTALL_CONF"
  fi
  chmod 644 "$INSTALL_CONF" 2>/dev/null || true
}

show_status() {
  printf '%sMotely 运行状态%s\n' "$C_B" "$C_0" >&2
  printf '  安装目录: %s\n' "$INSTALL_DIR" >&2
  printf '  数据目录: %s\n' "$DATA_DIR" >&2
  printf '  监听地址: %s\n' "$ADDR" >&2
  printf '  当前版本: %s\n' "${CUR_VERSION:-（未知）}" >&2
  if systemctl is-active --quiet motely 2>/dev/null; then
    printf '  服务状态: %s运行中%s\n' "$C_G" "$C_0" >&2
  else
    printf '  服务状态: %s未运行%s\n' "$C_R" "$C_0" >&2
  fi
  if curl -fsS --max-time 3 "http://${ADDR}/api/health" >/dev/null 2>&1; then
    printf '  健康检查: %s通过%s\n' "$C_G" "$C_0" >&2
  else
    printf '  健康检查: %s失败%s\n' "$C_R" "$C_0" >&2
  fi
}

# ───────────────────────────── 主流程 ─────────────────────────────

do_update() {
  require_installed
  resolve_version

  if [ "$CHECK_ONLY" = true ]; then
    if [ -n "$CUR_VERSION" ] && [ "$CUR_VERSION" = "$VER" ]; then
      ok "当前已是最新版本 ${TAG}，无需更新。"
    else
      info "发现新版本: ${CUR_VERSION:-（未知）} -> ${TAG}"
    fi
    return 0
  fi

  if [ -z "$PACKAGE_PATH" ] && [ "$FORCE" = false ] && [ -n "$CUR_VERSION" ] && [ "$CUR_VERSION" = "$VER" ]; then
    ok "当前已是最新版本 ${TAG}，无需更新（如需强制重装请加 --force）。"
    return 0
  fi

  if [ -n "$CUR_VERSION" ]; then
    info "当前版本 ${CUR_VERSION} -> 目标版本 ${TAG}"
    # ver_cmp 返回: 0=相等, 1=目标更高, 2=目标更低（降级）
    _cmp_rc=0
    ver_cmp "$VER" "$CUR_VERSION" || _cmp_rc=$?
    if [ "$_cmp_rc" = "2" ]; then
      warn "目标版本 ${TAG} 低于当前版本 ${CUR_VERSION}，这是一次降级操作，请确认数据兼容性。"
    fi
  else
    info "目标版本 ${TAG}"
  fi
  WORK_TMP="$(mktemp -d /tmp/motely-update.XXXXXX)"
  fetch_package
  extract_package

  backup_current
  install_files
  restart_service
  update_install_conf

  NEW_VERSION="$("${INSTALL_DIR}/bin/motely" --version 2>/dev/null | awk '{print $NF}' || true)"
  ok "更新完成：${CUR_VERSION:-（未知）} -> ${NEW_VERSION:-${VER}}"
  printf '  服务地址: http://%s\n' "$ADDR" >&2
  printf '  查看状态: sudo sh %s --status\n' "$0" >&2
}

main() {
  init_vars
  setup_colors
  parse_args "$@"
  trap cleanup EXIT
  trap 'exit 130' INT TERM

  require_root
  detect_platform
  load_existing

  if [ "$ACTION" = status ]; then
    show_status
    return 0
  fi

  do_update
}

main "$@"
