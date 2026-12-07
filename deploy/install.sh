#!/bin/sh
# shellcheck shell=sh
#
# Motely（私笺）一键安装 / 升级 / 卸载脚本（systemd 原生部署）
# 兼容 Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE，x86_64 与 aarch64。
#
# 一键安装（交互式向导，缺什么问什么）：
#   curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install.sh | sudo sh
#
# 无人值守安装（参数通过 `sh -s --` 传入，-y 跳过所有询问）：
#   curl -fsSL .../install.sh | sudo sh -s -- --domain notes.example.com --proxy caddy -y
#
# 其他操作：
#   curl -fsSL .../install.sh | sudo sh -s -- status      # 查看状态
#   curl -fsSL .../install.sh | sudo sh -s -- upgrade     # 沿用配置升级
#   curl -fsSL .../install.sh | sudo sh -s -- uninstall   # 卸载（默认保留数据）
#
# 说明：全部逻辑包在函数中，文件最后一行才调用 main，避免下载中断时执行半截脚本。

set -eu

DEFAULT_REPO="cuakerlab/Motely"
SCRIPT_URL="https://raw.githubusercontent.com/${DEFAULT_REPO}/main/deploy/install.sh"
ETC_DIR="/etc/motely"
ENV_FILE="${ETC_DIR}/motely.env"
BACKUP_ENV="${ETC_DIR}/backup.env"
INSTALL_CONF="${ETC_DIR}/install.conf"

# ───────────────────────────── 基础工具 ─────────────────────────────

init_vars() {
  ACTION=""
  REPO="${MOTELY_REPO:-}"
  VERSION="${MOTELY_VERSION:-}"
  GH_PROXY="${MOTELY_GITHUB_PROXY:-}"
  PACKAGE_PATH=""
  DOMAIN="${MOTELY_DOMAIN:-}"
  NO_DOMAIN=false
  ADDR="${MOTELY_ADDR:-}"
  DATA_DIR="${MOTELY_DATA_DIR:-}"
  INSTALL_DIR="${MOTELY_INSTALL_DIR:-}"
  PROXY="${MOTELY_PROXY:-}"
  CERTBOT="${MOTELY_CERTBOT:-}"
  EMAIL="${MOTELY_EMAIL:-}"
  INSTALL_DEPS="${MOTELY_INSTALL_DEPS:-}"
  BACKUP_MODE="${MOTELY_BACKUP:-}"
  BACKUP_AGE_RECIPIENT="${MOTELY_BACKUP_AGE_RECIPIENT:-}"
  BACKUP_AGE_AUTOGEN=false
  GENERATED_AGE_KEY=""
  BACKUP_PASSPHRASE="${MOTELY_BACKUP_PASSPHRASE:-}"
  BACKUP_TIMER="${MOTELY_BACKUP_TIMER:-}"
  RESTORE_FILE=""
  AGE_IDENTITY=""
  BACKUP_STORAGE_KEY=""
  OPEN_FIREWALL="${MOTELY_OPEN_FIREWALL:-}"
  ASSUME_YES=false
  PURGE=false
  CONFIG_ARGS=false

  TTY=""
  STTY_CHANGED=false
  WORK_TMP=""
  MODE=""
  PROXY_APPLY=false
  CADDY_FRESH=false
  DEPS=""
  FW_KIND=""
  FW_PORTS=""
  PUBLIC_IP=""
  HAVE_PREV=false
  SETUP_TOKEN=""
}

setup_colors() {
  if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
    C_R=$(printf '\033[31m'); C_G=$(printf '\033[32m'); C_Y=$(printf '\033[33m')
    C_C=$(printf '\033[36m'); C_B=$(printf '\033[1m'); C_D=$(printf '\033[2m'); C_0=$(printf '\033[0m')
  else
    C_R=""; C_G=""; C_Y=""; C_C=""; C_B=""; C_D=""; C_0=""
  fi
}

info() { printf '%s==>%s %s\n' "$C_C" "$C_0" "$*" >&2; }
ok()   { printf '%s ✔%s  %s\n' "$C_G" "$C_0" "$*" >&2; }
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

safe_rm() {
  case "$1" in
    ""|/|/bin|/boot|/dev|/etc|/home|/lib|/opt|/proc|/root|/sbin|/sys|/usr|/var|/var/lib)
      die "拒绝删除危险路径: '$1'" ;;
  esac
  rm -rf -- "$1"
}

usage() {
  cat <<EOF
Motely 一键安装 / 升级 / 卸载脚本

用法:
  curl -fsSL ${SCRIPT_URL} | sudo sh                  # 交互式向导
  curl -fsSL ${SCRIPT_URL} | sudo sh -s -- [操作] [选项]

操作（默认 install；已安装时会提示选择）:
  install | upgrade | reconfigure | status | backup | restore | uninstall

常用选项:
  --domain <域名>            对外访问域名（如 notes.example.com）
  --no-domain                不使用域名（通过 IP / SSH 隧道访问）
  --proxy <caddy|nginx|none> 反向代理：caddy 自动 HTTPS；nginx 配合 certbot；none 不配置
  --email <邮箱>             Let's Encrypt 证书联系邮箱（可选）
  --no-certbot               使用 nginx 时不自动申请证书
  --addr <ip:port>           Motely 监听地址（默认 127.0.0.1:8080）
  --backup-age-recipient <公钥>  启用每日备份并用 age / SSH 公钥加密
  --backup-age-autogen       自动生成 age 密钥对用于每日备份（私钥仅显示一次）
  --no-backup                暂不配置每日加密备份
  --no-backup-timer          不启用每日备份定时器
  --file <备份文件>          配合 restore：指定要恢复的 .motelybak / .age / .db 文件
  --age-identity <私钥文件>  配合 restore：解密 .age 备份所需的私钥文件
  --backup-storage-key <Hex> 配合 restore：跨服务器恢复时填写原 64 位 storage.key
  -y, --yes                  无人值守：不询问，未指定的项使用默认值

高级选项:
  --version <tag>            安装指定版本（默认 latest）
  --package <tar.gz>         使用本地离线发布包
  --repo <owner/repo>        GitHub 仓库（默认 ${DEFAULT_REPO}）
  --github-proxy <前缀>      GitHub 下载加速前缀（国内网络可用，形如 https://<加速域名>/）
  --data-dir <目录>          数据目录（默认 /var/lib/motely）
  --install-dir <目录>       程序目录（默认 /opt/motely）
  --install-deps | --no-install-deps   是否自动安装缺失的 caddy/nginx/certbot/age
  --open-firewall | --no-firewall      是否自动放行 ufw/firewalld 端口
  --purge                    配合 uninstall：同时删除数据目录与配置（不可恢复）

兼容旧参数: --with-caddy  --with-nginx  --with-certbot

环境变量（与选项等价，便于 CI）:
  MOTELY_DOMAIN  MOTELY_PROXY  MOTELY_EMAIL  MOTELY_ADDR  MOTELY_VERSION
  MOTELY_GITHUB_PROXY  MOTELY_BACKUP_AGE_RECIPIENT
  MOTELY_BACKUP_PASSPHRASE（独立备份口令，只通过环境变量传入，避免出现在进程参数中）
EOF
}

need_arg() {
  if [ $# -lt 2 ] || [ -z "$2" ]; then
    die "选项 $1 需要一个参数值"
  fi
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      install|upgrade|reconfigure|status|backup|restore|uninstall) ACTION="$1"; shift ;;
      --package) need_arg "$@"; PACKAGE_PATH="$2"; shift 2 ;;
      --version) need_arg "$@"; VERSION="$2"; shift 2 ;;
      --repo) need_arg "$@"; REPO="$2"; shift 2 ;;
      --github-proxy) need_arg "$@"; GH_PROXY="$2"; shift 2 ;;
      --domain) need_arg "$@"; DOMAIN="$2"; shift 2 ;;
      --no-domain) NO_DOMAIN=true; shift ;;
      --addr) need_arg "$@"; ADDR="$2"; shift 2 ;;
      --data-dir) need_arg "$@"; DATA_DIR="$2"; shift 2 ;;
      --install-dir) need_arg "$@"; INSTALL_DIR="$2"; shift 2 ;;
      --proxy) need_arg "$@"; PROXY="$2"; shift 2 ;;
      --with-caddy) PROXY="caddy"; shift ;;
      --with-nginx) PROXY="nginx"; shift ;;
      --with-certbot) CERTBOT="yes"; shift ;;
      --no-certbot) CERTBOT="no"; shift ;;
      --email) need_arg "$@"; EMAIL="$2"; shift 2 ;;
      --backup-age-recipient) need_arg "$@"; BACKUP_MODE="age"; BACKUP_AGE_RECIPIENT="$2"; shift 2 ;;
      --backup-age-autogen) BACKUP_MODE="age"; BACKUP_AGE_AUTOGEN=true; shift ;;
      --no-backup) BACKUP_MODE="none"; shift ;;
      --no-backup-timer) BACKUP_TIMER="no"; shift ;;
      --file) need_arg "$@"; RESTORE_FILE="$2"; shift 2 ;;
      --age-identity) need_arg "$@"; AGE_IDENTITY="$2"; shift 2 ;;
      --backup-storage-key) need_arg "$@"; BACKUP_STORAGE_KEY="$2"; shift 2 ;;
      --install-deps) INSTALL_DEPS="yes"; shift ;;
      --no-install-deps) INSTALL_DEPS="no"; shift ;;
      --open-firewall) OPEN_FIREWALL="yes"; shift ;;
      --no-firewall) OPEN_FIREWALL="no"; shift ;;
      --purge) PURGE=true; shift ;;
      -y|--yes|--non-interactive) ASSUME_YES=true; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "未知参数: $1（使用 --help 查看帮助）" ;;
    esac
  done

  case "$PROXY" in ""|caddy|nginx|none) ;; *) die "--proxy 仅支持 caddy / nginx / none" ;; esac
  case "$CERTBOT" in ""|yes|no) ;; *) die "MOTELY_CERTBOT 仅支持 yes / no" ;; esac

  if [ -z "$BACKUP_MODE" ]; then
    if [ -n "$BACKUP_AGE_RECIPIENT" ]; then BACKUP_MODE="age"
    elif [ -n "$BACKUP_PASSPHRASE" ]; then BACKUP_MODE="passphrase"
    fi
  fi

  if [ -n "$DOMAIN" ] || [ "$NO_DOMAIN" = true ] || [ -n "$PROXY" ] || [ -n "$ADDR" ] \
    || [ -n "$BACKUP_MODE" ] || [ -n "$CERTBOT" ] || [ -n "$EMAIL" ]; then
    CONFIG_ARGS=true
  fi
}

# ───────────────────────────── 交互输入 ─────────────────────────────

detect_tty() {
  TTY=""
  if [ "$ASSUME_YES" = false ] && (exec </dev/tty) 2>/dev/null; then
    TTY="/dev/tty"
  fi
}

interactive() { [ -n "$TTY" ]; }

say() { printf '%s\n' "$*" >"$TTY"; }

# prompt <变量名> <提示> [默认值]
prompt() {
  _p_var="$1"; _p_msg="$2"; _p_def="${3-}"
  if [ -n "$_p_def" ]; then
    printf '%s?%s %s %s[%s]%s: ' "$C_G" "$C_0" "$_p_msg" "$C_D" "$_p_def" "$C_0" >"$TTY"
  else
    printf '%s?%s %s: ' "$C_G" "$C_0" "$_p_msg" >"$TTY"
  fi
  _p_ans=""
  IFS= read -r _p_ans <"$TTY" || true
  [ -n "$_p_ans" ] || _p_ans="$_p_def"
  eval "$_p_var=\$_p_ans"
}

# prompt_secret <变量名> <提示>（不回显）
prompt_secret() {
  printf '%s?%s %s: ' "$C_G" "$C_0" "$2" >"$TTY"
  STTY_CHANGED=true
  stty -echo <"$TTY" 2>/dev/null || true
  _s_ans=""
  IFS= read -r _s_ans <"$TTY" || true
  stty echo <"$TTY" 2>/dev/null || true
  STTY_CHANGED=false
  printf '\n' >"$TTY"
  eval "$1=\$_s_ans"
}

# confirm <提示> <默认 y|n>，返回 0 表示“是”
confirm() {
  _c_def="$2"
  if [ "$_c_def" = y ]; then _c_hint="Y/n"; else _c_hint="y/N"; fi
  while :; do
    printf '%s?%s %s %s[%s]%s: ' "$C_G" "$C_0" "$1" "$C_D" "$_c_hint" "$C_0" >"$TTY"
    _c_ans=""
    IFS= read -r _c_ans <"$TTY" || true
    [ -n "$_c_ans" ] || _c_ans="$_c_def"
    case "$_c_ans" in
      y|Y|yes|YES|Yes|是) return 0 ;;
      n|N|no|NO|No|否) return 1 ;;
    esac
    say "    请输入 y 或 n"
  done
}

# choose <变量名> <标题> <默认值> "值|说明" ...
choose() {
  _ch_var="$1"; _ch_title="$2"; _ch_def="$3"; shift 3
  printf '\n%s?%s %s\n' "$C_G" "$C_0" "$_ch_title" >"$TTY"
  _ch_i=0; _ch_defidx=1
  for _ch_opt in "$@"; do
    _ch_i=$((_ch_i + 1))
    if [ "${_ch_opt%%|*}" = "$_ch_def" ]; then
      _ch_defidx=$_ch_i
      printf '    %s) %s %s(默认)%s\n' "$_ch_i" "${_ch_opt#*|}" "$C_D" "$C_0" >"$TTY"
    else
      printf '    %s) %s\n' "$_ch_i" "${_ch_opt#*|}" >"$TTY"
    fi
  done
  while :; do
    printf '    请输入序号 %s[%s]%s: ' "$C_D" "$_ch_defidx" "$C_0" >"$TTY"
    _ch_ans=""
    IFS= read -r _ch_ans <"$TTY" || true
    [ -n "$_ch_ans" ] || _ch_ans="$_ch_defidx"
    case "$_ch_ans" in
      *[!0-9]*) ;;
      *)
        if [ "$_ch_ans" -ge 1 ] && [ "$_ch_ans" -le $# ]; then
          _ch_i=0
          for _ch_opt in "$@"; do
            _ch_i=$((_ch_i + 1))
            if [ "$_ch_i" -eq "$_ch_ans" ]; then
              eval "$_ch_var=\${_ch_opt%%|*}"
              return 0
            fi
          done
        fi
        ;;
    esac
    say "    无效输入，请输入 1-$# 之间的序号"
  done
}

# ───────────────────────────── 校验与探测 ─────────────────────────────

normalize_domain() {
  printf '%s' "$1" | sed -E 's#^[A-Za-z]+://##; s#/.*$##; s#:[0-9]+$##' | tr 'A-Z' 'a-z'
}

valid_domain() {
  printf '%s' "$1" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
}

valid_email() {
  printf '%s' "$1" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
}

valid_addr() {
  _va_host="${1%:*}"; _va_port="${1##*:}"
  [ "$_va_host" != "$1" ] || return 1
  case "$_va_port" in ''|*[!0-9]*) return 1 ;; esac
  [ "$_va_port" -ge 1 ] && [ "$_va_port" -le 65535 ] || return 1
  printf '%s' "$_va_host" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'
}

valid_age_recipient() {
  printf '%s' "$1" | grep -Eq '^(age1[0-9a-z]{50,}|ssh-(ed25519|rsa) [A-Za-z0-9+/=]+.*)$'
}

probe_addr() {
  case "$1" in
    0.0.0.0:*) printf '127.0.0.1:%s' "${1#0.0.0.0:}" ;;
    *) printf '%s' "$1" ;;
  esac
}

# 输出监听指定端口的进程名；端口空闲时输出空字符串
port_owner() {
  has ss || return 0
  _po_lines="$(ss -ltnp "sport = :$1" 2>/dev/null | tail -n +2 || true)"
  [ -n "$_po_lines" ] || return 0
  _po_name="$(printf '%s\n' "$_po_lines" | sed -nE 's/.*users:\(\("([^"]+)".*/\1/p' | head -n 1)"
  printf '%s' "${_po_name:-未知进程}"
}

get_public_ip() {
  if [ -z "$PUBLIC_IP" ]; then
    PUBLIC_IP="$(curl -fsS4 --max-time 4 https://api.ipify.org 2>/dev/null \
      || curl -fsS4 --max-time 4 https://ifconfig.me 2>/dev/null || true)"
  fi
  printf '%s' "$PUBLIC_IP"
}

check_dns() {
  _dns_ips="$(getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
  if [ -z "$_dns_ips" ]; then
    warn "域名 $1 暂时无法解析。申请 HTTPS 证书前，请先把 A 记录指向本机公网 IP。"
    return 0
  fi
  _dns_pub="$(get_public_ip)"
  if [ -n "$_dns_pub" ] && ! printf ' %s' "$_dns_ips" | grep -q " ${_dns_pub} "; then
    warn "$1 解析到 ${_dns_ips}，与本机公网 IP ${_dns_pub} 不一致（若开启了 CDN 代理可忽略）。"
  else
    ok "域名 $1 已解析到 ${_dns_ips}"
  fi
}

detect_firewall() {
  FW_KIND=""
  if has ufw && ufw status 2>/dev/null | grep -q "Status: active"; then
    FW_KIND="ufw"
  elif has firewall-cmd && firewall-cmd --state >/dev/null 2>&1; then
    FW_KIND="firewalld"
  fi
}

conf_get() {
  [ -f "$1" ] || return 0
  sed -nE "s/^$2=(.*)$/\\1/p" "$1" | tail -n 1 | sed -E 's/^"(.*)"$/\1/'
}

caddy_bin() {
  if has caddy; then command -v caddy
  elif [ -x /usr/local/bin/caddy ]; then printf '/usr/local/bin/caddy'
  fi
}

# ───────────────────────────── 环境检查 ─────────────────────────────

banner() {
  printf '\n%s  Motely（私笺）一键部署%s  %s自托管加密 Markdown 笔记%s\n\n' "$C_B" "$C_0" "$C_D" "$C_0" >&2
}

require_root() {
  [ "$(id -u)" -eq 0 ] && return 0
  case "$0" in
    *.sh)
      if [ -f "$0" ] && has sudo; then
        info "需要 root 权限，正在通过 sudo 重新执行..."
        exec sudo sh "$0" "$@"
      fi
      ;;
  esac
  die "请使用 root 权限运行，例如：curl -fsSL ${SCRIPT_URL} | sudo sh"
}

detect_platform() {
  [ "$(uname -s)" = Linux ] || die "仅支持 Linux 服务器（当前：$(uname -s)）"
  case "$(uname -m)" in
    x86_64|amd64) ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) die "不支持的 CPU 架构: $(uname -m)" ;;
  esac
  if ! has systemctl || [ ! -d /run/systemd/system ]; then
    die "需要 systemd 环境。容器 / 无 systemd 系统请改用 Docker Compose 部署（见 README）。"
  fi

  OS_ID="unknown"; OS_LIKE=""; OS_NAME="Linux"
  if [ -r /etc/os-release ]; then
    OS_ID="$(. /etc/os-release && printf '%s' "${ID:-unknown}")"
    OS_LIKE="$(. /etc/os-release && printf '%s' "${ID_LIKE:-}")"
    OS_NAME="$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-Linux}")"
  fi

  PKG=""
  if has apt-get; then PKG="apt"
  elif has dnf; then PKG="dnf"
  elif has yum; then PKG="yum"
  elif has zypper; then PKG="zypper"
  fi

  for _cmd in tar sed awk grep install mktemp; do
    has "$_cmd" || die "缺少必要命令: $_cmd"
  done
  if ! has curl; then
    [ -n "$PKG" ] || die "缺少 curl，请先安装"
    info "安装 curl..."
    pkg_install curl || die "安装 curl 失败"
  fi
}

load_existing() {
  CUR_DOMAIN="$(conf_get "$ENV_FILE" MOTELY_DOMAIN)"
  CUR_ADDR="$(conf_get "$ENV_FILE" MOTELY_ADDR)"
  CUR_DATA_DIR="$(conf_get "$ENV_FILE" MOTELY_DATA_DIR)"
  _cur_web="$(conf_get "$ENV_FILE" MOTELY_WEB_DIR)"
  CUR_INSTALL_DIR="$(conf_get "$INSTALL_CONF" MOTELY_INSTALL_DIR)"
  if [ -z "$CUR_INSTALL_DIR" ] && [ -n "$_cur_web" ]; then
    CUR_INSTALL_DIR="${_cur_web%/web/dist}"
  fi
  CUR_PROXY="$(conf_get "$INSTALL_CONF" MOTELY_PROXY)"
  if [ -z "$CUR_PROXY" ]; then
    if [ -f /etc/caddy/Caddyfile ] && grep -q '^# BEGIN MOTELY' /etc/caddy/Caddyfile 2>/dev/null; then
      CUR_PROXY="caddy"
    elif [ -f /etc/nginx/sites-available/motely ] || [ -f /etc/nginx/conf.d/motely.conf ]; then
      CUR_PROXY="nginx"
    fi
  fi
  CUR_CERTBOT="$(conf_get "$INSTALL_CONF" MOTELY_CERTBOT)"
  CUR_EMAIL="$(conf_get "$INSTALL_CONF" MOTELY_EMAIL)"
  CUR_REPO="$(conf_get "$INSTALL_CONF" MOTELY_REPO)"
  CUR_GH_PROXY="$(conf_get "$INSTALL_CONF" MOTELY_GITHUB_PROXY)"

  INSTALL_DIR="${INSTALL_DIR:-${CUR_INSTALL_DIR:-/opt/motely}}"
  if [ -n "$CUR_DATA_DIR" ] && [ -n "$DATA_DIR" ] && [ "$DATA_DIR" != "$CUR_DATA_DIR" ]; then
    warn "数据目录将从 ${CUR_DATA_DIR} 切换为 ${DATA_DIR}，旧数据不会自动迁移。"
  fi
  DATA_DIR="${DATA_DIR:-${CUR_DATA_DIR:-/var/lib/motely}}"
  REPO="${REPO:-${CUR_REPO:-$DEFAULT_REPO}}"
  GH_PROXY="${GH_PROXY:-$CUR_GH_PROXY}"

  INSTALLED=false; CUR_VERSION=""
  if [ -x "${INSTALL_DIR}/bin/motely" ]; then
    INSTALLED=true
    CUR_VERSION="$("${INSTALL_DIR}/bin/motely" --version 2>/dev/null | awk '{print $NF}' || true)"
  fi

  HAS_BACKUP_CONF=false
  if [ -n "$(conf_get "$BACKUP_ENV" MOTELY_BACKUP_AGE_RECIPIENT)" ] \
    || [ -n "$(conf_get "$BACKUP_ENV" MOTELY_BACKUP_PASSPHRASE)" ]; then
    HAS_BACKUP_CONF=true
  fi
}

# ───────────────────────────── 配置向导 ─────────────────────────────

decide_mode() {
  if [ "$INSTALLED" = false ]; then
    MODE="fresh"
    [ "$ACTION" = upgrade ] && warn "未检测到已安装的 Motely，将执行全新安装。"
    return 0
  fi
  case "$ACTION" in
    upgrade) MODE="upgrade"; return 0 ;;
    reconfigure) MODE="reconfigure"; return 0 ;;
  esac
  if interactive; then
    info "检测到已安装 Motely ${CUR_VERSION:-（版本未知）}，安装目录 ${INSTALL_DIR}"
    choose MODE "请选择要执行的操作" "upgrade" \
      "upgrade|升级到最新版本（沿用现有配置）" \
      "reconfigure|重新配置（域名 / 反向代理 / 备份）并升级" \
      "status|查看运行状态" \
      "backup|立即执行一次全量加密热备" \
      "restore|从加密备份文件恢复数据" \
      "uninstall|卸载 Motely"
  elif [ "$CONFIG_ARGS" = true ]; then
    MODE="reconfigure"
  else
    MODE="upgrade"
  fi
}

wizard_domain() {
  if [ "$NO_DOMAIN" = true ]; then
    DOMAIN=""
    return 0
  fi
  if [ -n "$DOMAIN" ]; then
    DOMAIN="$(normalize_domain "$DOMAIN")"
    valid_domain "$DOMAIN" || die "域名格式不正确: ${DOMAIN}"
  elif interactive; then
    say ""
    say "  ${C_B}第 1 步：访问域名${C_0}"
    say "  ${C_D}填写域名可自动配置 HTTPS（Passkey、Secure Cookie 依赖 HTTPS）。${C_0}"
    say "  ${C_D}留空则不使用域名，之后可通过 SSH 隧道或 IP 访问。${C_0}"
    while :; do
      if [ -n "$CUR_DOMAIN" ]; then
        prompt _in "对外访问域名（输入 - 清空）" "$CUR_DOMAIN"
      else
        prompt _in "对外访问域名（可留空）" ""
      fi
      [ "$_in" = "-" ] && _in=""
      _in="$(normalize_domain "$_in")"
      if [ -z "$_in" ] || valid_domain "$_in"; then
        DOMAIN="$_in"
        break
      fi
      say "    域名格式不正确，例如：notes.example.com"
    done
  else
    DOMAIN="$CUR_DOMAIN"
  fi
  if [ -n "$DOMAIN" ]; then
    check_dns "$DOMAIN"
  fi
}

wizard_proxy() {
  PROXY_APPLY=true
  if [ -z "$DOMAIN" ]; then
    if [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ]; then
      die "配置 ${PROXY} 反向代理需要先指定域名（--domain）"
    fi
    PROXY="none"
    return 0
  fi

  if [ -z "$PROXY" ]; then
    _cb="$(caddy_bin)"
    _p80="$(port_owner 80)"
    _def="${CUR_PROXY:-}"
    if [ -z "$_def" ]; then
      case "$_p80" in
        *nginx*) _def="nginx" ;;
        *) _def="caddy" ;;
      esac
    fi
    if interactive; then
      say ""
      say "  ${C_B}第 2 步：反向代理与 HTTPS${C_0}"
      [ -n "$_cb" ] && say "  ${C_D}已检测到 Caddy：${_cb}${C_0}"
      has nginx && say "  ${C_D}已检测到 Nginx：$(command -v nginx)${C_0}"
      [ -n "$_p80" ] && say "  ${C_D}80 端口当前由 ${_p80} 占用${C_0}"
      choose PROXY "如何对外提供 https://${DOMAIN} ？" "$_def" \
        "caddy|Caddy（自动申请并续期 HTTPS 证书，推荐）" \
        "nginx|Nginx + certbot（适合服务器上已有 Nginx 站点）" \
        "none|不配置（已有其他反代 / Cloudflare Tunnel 等，自行转发到 Motely）"
    else
      PROXY="${CUR_PROXY:-none}"
    fi
  fi

  if [ "$PROXY" = nginx ]; then
    if [ -z "$CERTBOT" ]; then
      if interactive; then
        if confirm "使用 certbot 自动申请 Let's Encrypt 证书？" y; then CERTBOT="yes"; else CERTBOT="no"; fi
      else
        CERTBOT="${CUR_CERTBOT:-yes}"
      fi
    fi
  else
    CERTBOT="no"
  fi

  if [ "$PROXY" = nginx ] && [ "$CERTBOT" = yes ] && [ -z "$EMAIL" ]; then
    if interactive; then
      while :; do
        prompt EMAIL "证书到期提醒邮箱（可留空）" "$CUR_EMAIL"
        if [ -z "$EMAIL" ] || valid_email "$EMAIL"; then break; fi
        say "    邮箱格式不正确"
      done
    else
      EMAIL="$CUR_EMAIL"
    fi
  fi
  if [ -n "$EMAIL" ] && ! valid_email "$EMAIL"; then
    die "邮箱格式不正确: ${EMAIL}"
  fi

  if [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ]; then
    for _port in 80 443; do
      _owner="$(port_owner "$_port")"
      if [ -n "$_owner" ] && ! printf '%s' "$_owner" | grep -q "$PROXY"; then
        warn "${_port} 端口已被 ${_owner} 占用，${PROXY} 可能无法启动或签发证书。"
        if interactive && ! confirm "仍然继续？" n; then
          die "已取消。可改选其他反代方式，或先停用占用端口的服务。"
        fi
      fi
    done
  fi
}

check_addr_port() {
  _cap_owner="$(port_owner "${1##*:}")"
  if [ -z "$_cap_owner" ] || [ "$_cap_owner" = motely ]; then
    return 0
  fi
  warn "端口 ${1##*:} 已被 ${_cap_owner} 占用"
  return 1
}

wizard_addr() {
  if [ -n "$ADDR" ]; then
    valid_addr "$ADDR" || die "监听地址格式不正确: ${ADDR}（示例 127.0.0.1:8080）"
    check_addr_port "$ADDR" || die "请通过 --addr 换一个端口"
    return 0
  fi
  if ! interactive; then
    ADDR="${CUR_ADDR:-127.0.0.1:8080}"
    check_addr_port "$ADDR" || die "请通过 --addr 换一个端口"
    return 0
  fi

  say ""
  say "  ${C_B}第 3 步：监听地址${C_0}"
  _cur_port="${CUR_ADDR##*:}"; [ -n "$CUR_ADDR" ] || _cur_port="8080"
  if [ -n "$DOMAIN" ]; then
    _def="${CUR_ADDR:-127.0.0.1:8080}"
    while :; do
      prompt ADDR "Motely 本地监听地址（反向代理转发目标）" "$_def"
      if ! valid_addr "$ADDR"; then say "    格式不正确，示例：127.0.0.1:8080"; continue; fi
      check_addr_port "$ADDR" && break
    done
  else
    _expose="local"
    case "$CUR_ADDR" in 0.0.0.0:*) _expose="public" ;; esac
    choose _expose "Motely 的访问方式" "$_expose" \
      "local|仅本机访问 127.0.0.1（推荐，通过 SSH 隧道使用）" \
      "public|对外开放 0.0.0.0（HTTP 明文，仅建议内网或临时使用）"
    while :; do
      prompt _port "监听端口" "$_cur_port"
      if [ "$_expose" = public ]; then ADDR="0.0.0.0:${_port}"; else ADDR="127.0.0.1:${_port}"; fi
      if ! valid_addr "$ADDR"; then say "    端口需为 1-65535 的数字"; continue; fi
      check_addr_port "$ADDR" && break
    done
  fi
}

wizard_backup() {
  case "$BACKUP_MODE" in
    age)
      if [ "$BACKUP_AGE_AUTOGEN" != true ]; then
        valid_age_recipient "$BACKUP_AGE_RECIPIENT" || die "公钥格式不正确（支持 age1... 或 ssh-ed25519/ssh-rsa 公钥）"
      fi
      ;;
    passphrase)
      [ "${#BACKUP_PASSPHRASE}" -ge 12 ] || die "MOTELY_BACKUP_PASSPHRASE 至少需要 12 个字符"
      ;;
    none|keep) ;;
    "")
      if interactive; then
        say ""
        say "  ${C_B}第 4 步：每日加密备份${C_0}"
        say "  ${C_D}每天 03:30 生成一致性快照并加密，保留 14 天；未配置加密方式时不会生成明文备份。${C_0}"
        if [ "$HAS_BACKUP_CONF" = true ]; then _def="keep"; else _def="none"; fi
        if [ "$HAS_BACKUP_CONF" = true ]; then
          choose BACKUP_MODE "备份加密方式" "$_def" \
            "keep|保留现有备份配置" \
            "age|age 公钥加密（推荐，支持自动生成或使用已有公钥）" \
            "passphrase|独立口令加密（Argon2id + AES-256-GCM）" \
            "none|关闭备份"
        else
          choose BACKUP_MODE "备份加密方式" "$_def" \
            "age|age 公钥加密（推荐，支持自动生成或使用已有公钥）" \
            "passphrase|独立口令加密（Argon2id + AES-256-GCM）" \
            "none|暂不配置（之后可编辑 ${BACKUP_ENV}）"
        fi
        if [ "$BACKUP_MODE" = age ]; then
          say "  ${C_D}直接回车将自动生成一组新密钥对（公钥留在服务器，私钥仅在最后显示一次）。${C_0}"
          say "  ${C_D}也可粘贴已有公钥：age-keygen 生成的 age1... 或本地 ~/.ssh/id_ed25519.pub。${C_0}"
          while :; do
            _age_in=""
            prompt _age_in "age / SSH 公钥（直接回车自动生成）" ""
            if [ -z "$_age_in" ]; then
              BACKUP_AGE_AUTOGEN=true
              break
            fi
            if valid_age_recipient "$_age_in"; then
              BACKUP_AGE_RECIPIENT="$_age_in"
              break
            fi
            say "    公钥格式不正确（需以 age1 或 ssh-ed25519 / ssh-rsa 开头）"
          done
        elif [ "$BACKUP_MODE" = passphrase ]; then
          say "  ${C_D}口令只写入服务器 ${BACKUP_ENV}（权限 600），请另行妥善保管，丢失将无法解密备份。${C_0}"
          while :; do
            prompt_secret BACKUP_PASSPHRASE "备份口令（至少 12 位）"
            if [ "${#BACKUP_PASSPHRASE}" -lt 12 ]; then say "    口令过短"; continue; fi
            _again=""
            prompt_secret _again "再次输入确认"
            [ "$_again" = "$BACKUP_PASSPHRASE" ] && break
            say "    两次输入不一致，请重试"
          done
        fi
      elif [ "$HAS_BACKUP_CONF" = true ]; then
        BACKUP_MODE="keep"
      else
        BACKUP_MODE="none"
      fi
      ;;
    *) die "未知备份方式: ${BACKUP_MODE}" ;;
  esac
  [ -n "$BACKUP_TIMER" ] || BACKUP_TIMER="yes"
}

wizard_firewall() {
  FW_PORTS=""
  if [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ]; then
    FW_PORTS="80 443"
  fi
  case "$ADDR" in 0.0.0.0:*) FW_PORTS="${FW_PORTS:+$FW_PORTS }${ADDR##*:}" ;; esac
  [ -n "$FW_PORTS" ] || { OPEN_FIREWALL="no"; return 0; }

  detect_firewall
  if [ -z "$FW_KIND" ]; then
    OPEN_FIREWALL="no"
    return 0
  fi
  if [ -z "$OPEN_FIREWALL" ]; then
    if interactive; then
      if confirm "检测到 ${FW_KIND} 已启用，是否放行 TCP 端口 ${FW_PORTS}？" y; then
        OPEN_FIREWALL="yes"
      else
        OPEN_FIREWALL="no"
      fi
    else
      OPEN_FIREWALL="yes"
    fi
  fi
}

plan_deps() {
  DEPS=""
  CADDY_FRESH=false
  if [ "$PROXY_APPLY" = true ]; then
    if [ "$PROXY" = caddy ] && [ -z "$(caddy_bin)" ]; then
      DEPS="caddy"; CADDY_FRESH=true
    fi
    if [ "$PROXY" = nginx ]; then
      has nginx || DEPS="${DEPS:+$DEPS }nginx"
      if [ "$CERTBOT" = yes ] && ! has certbot; then DEPS="${DEPS:+$DEPS }certbot"; fi
    fi
  fi
  if [ "$BACKUP_MODE" = age ]; then
    if ! has age || { [ "$BACKUP_AGE_AUTOGEN" = true ] && ! has age-keygen; }; then
      DEPS="${DEPS:+$DEPS }age"
    fi
  fi
  [ -n "$DEPS" ] || return 0

  if [ -z "$PKG" ]; then
    die "需要安装 ${DEPS}，但未识别到系统包管理器，请手动安装后重试。"
  fi
  if [ -z "$INSTALL_DEPS" ]; then
    if interactive; then
      if confirm "需要安装：${DEPS}（通过 ${PKG}），是否自动安装？" y; then
        INSTALL_DEPS="yes"
      else
        INSTALL_DEPS="no"
      fi
    else
      INSTALL_DEPS="yes"
    fi
  fi
  if [ "$INSTALL_DEPS" != yes ]; then
    die "缺少依赖：${DEPS}。请手动安装，或重新运行并选择其他方案。"
  fi
}

run_wizard() {
  if [ "$MODE" = upgrade ]; then
    DOMAIN="$CUR_DOMAIN"
    ADDR="${CUR_ADDR:-127.0.0.1:8080}"
    PROXY="${CUR_PROXY:-none}"
    CERTBOT="${CUR_CERTBOT:-no}"
    EMAIL="$CUR_EMAIL"
    PROXY_APPLY=false
    if [ "$HAS_BACKUP_CONF" = true ]; then BACKUP_MODE="keep"; else BACKUP_MODE="none"; fi
    [ -n "$BACKUP_TIMER" ] || BACKUP_TIMER="yes"
    OPEN_FIREWALL="no"
    DEPS=""
    return 0
  fi
  wizard_domain
  wizard_proxy
  wizard_addr
  wizard_backup
  wizard_firewall
  plan_deps
}

# ───────────────────────────── 版本与下载 ─────────────────────────────

resolve_version() {
  if [ -n "$PACKAGE_PATH" ]; then
    [ -f "$PACKAGE_PATH" ] || die "未找到离线发布包: ${PACKAGE_PATH}"
    _base="$(basename "$PACKAGE_PATH")"
    case "$_base" in
      *-linux-amd64.tar.gz) [ "$ARCH" = amd64 ] || die "发布包架构 (amd64) 与本机 (${ARCH}) 不符" ;;
      *-linux-arm64.tar.gz) [ "$ARCH" = arm64 ] || die "发布包架构 (arm64) 与本机 (${ARCH}) 不符" ;;
    esac
    VER="$(printf '%s' "$_base" | sed -nE 's/^motely-(.+)-linux-[a-z0-9]+\.tar\.gz$/\1/p')"
    TAG="v${VER:-local}"
    return 0
  fi

  GH_BASE="${GH_PROXY}https://github.com/${REPO}"
  if [ -z "$VERSION" ] || [ "$VERSION" = latest ]; then
    info "查询最新版本 (${REPO})..."
    _eff="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --max-time 20 "${GH_BASE}/releases/latest" 2>/dev/null || true)"
    TAG="${_eff##*/}"
    case "$TAG" in
      v[0-9]*|[0-9]*) ;;
      *)
        TAG="$(curl -fsSL --max-time 20 "https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null \
          | sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -n 1 || true)"
        ;;
    esac
    [ -n "$TAG" ] || die "无法获取最新版本号。可用 --version v0.1.0 指定版本，国内网络可加 --github-proxy <加速前缀>。"
  else
    case "$VERSION" in v*) TAG="$VERSION" ;; *) TAG="v${VERSION}" ;; esac
  fi
  VER="${TAG#v}"
  ASSET="motely-${VER}-linux-${ARCH}.tar.gz"
}

sha256_of() {
  if has sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif has shasum; then shasum -a 256 "$1" | awk '{print $1}'
  else printf ''
  fi
}

verify_sha() {
  _vs_expect="$(awk '{print $1; exit}' "$2")"
  _vs_actual="$(sha256_of "$1")"
  if [ -z "$_vs_actual" ]; then
    warn "系统缺少 sha256sum，跳过完整性校验"
  elif [ "$_vs_expect" = "$_vs_actual" ]; then
    ok "SHA256 校验通过"
  else
    die "SHA256 校验失败：期望 ${_vs_expect}，实际 ${_vs_actual}"
  fi
}

fetch_package() {
  if [ -n "$PACKAGE_PATH" ]; then
    PKG_FILE="$PACKAGE_PATH"
    if [ -f "${PACKAGE_PATH}.sha256" ]; then verify_sha "$PKG_FILE" "${PACKAGE_PATH}.sha256"; fi
    return 0
  fi
  _url="${GH_BASE}/releases/download/${TAG}/${ASSET}"
  PKG_FILE="${WORK_TMP}/${ASSET}"
  info "下载 ${ASSET}"
  if ! curl -fL --retry 3 --connect-timeout 15 --progress-bar -o "$PKG_FILE" "$_url"; then
    die "下载失败：${_url}
       国内服务器可加 --github-proxy <加速前缀>，或在本机下载后用 --package 离线安装。"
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
  for _f in motely.service motely-backup.service motely-backup.timer; do
    [ -f "${PKG_ROOT}/deploy/${_f}" ] || die "发布包缺少 deploy/${_f}"
  done
}

# ───────────────────────────── 依赖安装 ─────────────────────────────

APT_UPDATED=false

pkg_install() {
  case "$PKG" in
    apt)
      if [ "$APT_UPDATED" = false ]; then
        DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null || true
        APT_UPDATED=true
      fi
      DEBIAN_FRONTEND=noninteractive apt-get install -y -q "$@" ;;
    dnf) dnf install -y -q "$@" ;;
    yum) yum install -y -q "$@" ;;
    zypper) zypper --non-interactive install "$@" ;;
    *) return 1 ;;
  esac
}

is_el() {
  [ "$OS_ID" != fedora ] || return 1
  case " ${OS_ID} ${OS_LIKE} " in *rhel*|*centos*|*fedora*) return 0 ;; esac
  return 1
}

ensure_epel() {
  if is_el && ! rpm -q epel-release >/dev/null 2>&1; then
    info "启用 EPEL 软件源..."
    pkg_install epel-release || warn "EPEL 启用失败，部分软件包可能无法安装"
  fi
}

install_caddy() {
  case "$PKG" in
    apt)
      pkg_install caddy 2>/dev/null && return 0
      info "系统源中没有 Caddy，添加 Caddy 官方软件源..."
      pkg_install gnupg ca-certificates debian-keyring debian-archive-keyring apt-transport-https >/dev/null 2>&1 \
        || pkg_install gnupg ca-certificates
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
        | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
        > /etc/apt/sources.list.d/caddy-stable.list
      APT_UPDATED=false
      pkg_install caddy
      ;;
    dnf|yum)
      pkg_install caddy 2>/dev/null && return 0
      ensure_epel
      pkg_install caddy 2>/dev/null && return 0
      "$PKG" install -y -q 'dnf-command(copr)' >/dev/null 2>&1 || true
      dnf copr enable -y @caddy/caddy && pkg_install caddy
      ;;
    *) pkg_install caddy ;;
  esac
}

install_deps() {
  [ -n "$DEPS" ] || return 0
  for _dep in $DEPS; do
    info "安装 ${_dep}..."
    case "$_dep" in
      caddy) install_caddy || die "Caddy 安装失败，请参考 https://caddyserver.com/docs/install 手动安装后重试" ;;
      nginx)
        pkg_install nginx || die "Nginx 安装失败"
        ;;
      certbot)
        case "$PKG" in dnf|yum) ensure_epel ;; esac
        pkg_install certbot python3-certbot-nginx || die "certbot 安装失败"
        ;;
      age)
        case "$PKG" in dnf|yum) ensure_epel ;; esac
        pkg_install age || die "age 安装失败（可改用独立口令备份）"
        ;;
    esac
    ok "${_dep} 已安装"
  done
}

# ───────────────────────────── 安装步骤 ─────────────────────────────

upsert_env() {
  if grep -q "^$2=" "$1" 2>/dev/null; then
    _ue_val="$(printf '%s' "$3" | sed 's/[&/\]/\\&/g')"
    sed -i "s/^$2=.*/$2=${_ue_val}/" "$1"
  else
    printf '%s=%s\n' "$2" "$3" >> "$1"
  fi
}

remove_env() {
  [ -f "$1" ] && sed -i "/^$2=/d" "$1"
  return 0
}

setup_user_and_dirs() {
  info "准备系统用户与目录..."
  if ! id -u motely >/dev/null 2>&1; then
    _nologin="/sbin/nologin"
    [ -x /usr/sbin/nologin ] && _nologin="/usr/sbin/nologin"
    useradd --system --home-dir "$DATA_DIR" --shell "$_nologin" motely
  fi
  mkdir -p "${INSTALL_DIR}/bin" "${INSTALL_DIR}/web" "$DATA_DIR" "$ETC_DIR"
  chown root:root "$INSTALL_DIR" "${INSTALL_DIR}/bin" "${INSTALL_DIR}/web"
  chown -R motely:motely "$DATA_DIR"
  chmod 700 "$DATA_DIR"
  chown root:motely "$ETC_DIR"
  chmod 750 "$ETC_DIR"
}

write_env() {
  if [ ! -f "$ENV_FILE" ]; then
    {
      printf '# Motely 服务端运行配置（由 install.sh 维护；storage.key 不会写入此文件）\n'
      printf 'RUST_LOG=info\n'
    } > "$ENV_FILE"
  fi
  upsert_env "$ENV_FILE" MOTELY_ADDR "$ADDR"
  upsert_env "$ENV_FILE" MOTELY_DATA_DIR "$DATA_DIR"
  upsert_env "$ENV_FILE" MOTELY_WEB_DIR "${INSTALL_DIR}/web/dist"
  if [ -n "$DOMAIN" ]; then
    upsert_env "$ENV_FILE" MOTELY_DOMAIN "$DOMAIN"
  else
    remove_env "$ENV_FILE" MOTELY_DOMAIN
  fi
  chown root:motely "$ENV_FILE"
  chmod 640 "$ENV_FILE"
}

generate_age_keypair() {
  [ "$BACKUP_MODE" = age ] && [ "$BACKUP_AGE_AUTOGEN" = true ] || return 0
  has age-keygen || die "缺少 age-keygen 命令，无法自动生成密钥对"
  _kf="${WORK_TMP}/age-autogen.key"
  _old_umask="$(umask)"
  umask 077
  age-keygen -o "$_kf" >/dev/null 2>&1 || { umask "$_old_umask"; die "age-keygen 生成密钥失败"; }
  umask "$_old_umask"
  BACKUP_AGE_RECIPIENT="$(sed -nE 's/^#[[:space:]]*public key:[[:space:]]*(age1[0-9a-z]+).*/\1/p' "$_kf" | head -n 1)"
  GENERATED_AGE_KEY="$(grep -E '^AGE-SECRET-KEY-1[0-9A-Z]+$' "$_kf" | head -n 1 || true)"
  rm -f "$_kf"
  [ -n "$BACKUP_AGE_RECIPIENT" ] && [ -n "$GENERATED_AGE_KEY" ] || die "解析生成的 age 密钥失败"
  ok "已自动生成 age 备份密钥对（服务器仅保存公钥，私钥将一次性展示）"
}

write_backup_env() {
  [ "$BACKUP_MODE" = keep ] && return 0
  _retention="$(conf_get "$BACKUP_ENV" MOTELY_BACKUP_RETENTION_DAYS)"
  _old_umask="$(umask)"
  umask 077
  {
    printf '# Motely 每日加密备份配置（由 install.sh 生成，权限 600，请勿提交到任何仓库）\n'
    printf '# 二选一：age 公钥（推荐）或独立口令；都为空时备份任务会跳过，绝不生成明文备份\n'
    if [ "$BACKUP_MODE" = age ]; then
      _esc_rec="$(printf '%s' "$BACKUP_AGE_RECIPIENT" | sed 's/\\/\\\\/g; s/"/\\"/g')"
      printf 'MOTELY_BACKUP_AGE_RECIPIENT="%s"\n' "$_esc_rec"
    else
      printf '# MOTELY_BACKUP_AGE_RECIPIENT=\n'
    fi
    if [ "$BACKUP_MODE" = passphrase ]; then
      _esc="$(printf '%s' "$BACKUP_PASSPHRASE" | sed 's/\\/\\\\/g; s/"/\\"/g')"
      printf 'MOTELY_BACKUP_PASSPHRASE="%s"\n' "$_esc"
    else
      printf '# MOTELY_BACKUP_PASSPHRASE=\n'
    fi
    printf 'MOTELY_BACKUP_RETENTION_DAYS=%s\n' "${_retention:-14}"
  } > "$BACKUP_ENV"
  umask "$_old_umask"
  chown root:root "$BACKUP_ENV"
  chmod 600 "$BACKUP_ENV"
}

install_files() {
  info "安装程序文件到 ${INSTALL_DIR}..."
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

  _esc_inst="$(printf '%s' "$INSTALL_DIR" | sed 's/[&#]/\\&/g')"
  _esc_data="$(printf '%s' "$DATA_DIR" | sed 's/[&#]/\\&/g')"
  for _unit in motely.service motely-backup.service motely-backup.timer; do
    sed -e "s#/opt/motely#${_esc_inst}#g" -e "s#/var/lib/motely#${_esc_data}#g" \
      "${PKG_ROOT}/deploy/${_unit}" > "/etc/systemd/system/${_unit}"
  done

  # 一键更新脚本：常驻到 /usr/local/bin/motely-update，便于后续直接执行
  if [ -f "${PKG_ROOT}/deploy/update.sh" ]; then
    install -m 755 "${PKG_ROOT}/deploy/update.sh" "${INSTALL_DIR}/bin/update.sh"
    install -m 755 "${PKG_ROOT}/deploy/update.sh" /usr/local/bin/motely-update
  fi
}

wait_health() {
  _wh_url="http://$(probe_addr "$ADDR")/api/health"
  _wh_i=0
  while [ "$_wh_i" -lt 40 ]; do
    if curl -fsS --max-time 2 "$_wh_url" >/dev/null 2>&1; then
      return 0
    fi
    _wh_i=$((_wh_i + 1))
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
    if wait_health; then warn "已回滚并恢复运行旧版本 ${CUR_VERSION}"; fi
  fi
}

start_service() {
  info "启动 motely 服务..."
  systemctl daemon-reload
  systemctl enable motely >/dev/null 2>&1
  START_TS="$(date '+%Y-%m-%d %H:%M:%S')"
  systemctl restart motely
  if ! wait_health; then
    printf '%s\n' "------ 最近日志 ------" >&2
    journalctl -u motely -n 40 --no-pager >&2 || true
    rollback
    die "服务未能通过健康检查（$(probe_addr "$ADDR")/api/health）"
  fi
  rm -f "${INSTALL_DIR}/bin/motely.prev"
  rm -rf "${INSTALL_DIR}/web/dist.prev"
  ok "motely 服务运行中（$(probe_addr "$ADDR")）"

  if [ "$BACKUP_TIMER" = no ]; then
    systemctl disable --now motely-backup.timer >/dev/null 2>&1 || true
  else
    systemctl enable --now motely-backup.timer >/dev/null 2>&1 || warn "备份定时器启用失败"
  fi
}

caddy_strip_block() {
  awk 'index($0, "# BEGIN MOTELY") == 1 { skip = 1; next }
       index($0, "# END MOTELY") == 1 { skip = 0; next }
       !skip { print }' "$1"
}

apply_caddy() {
  _cb="$(caddy_bin)"
  [ -n "$_cb" ] || die "未找到 caddy 可执行文件"
  _cf="/etc/caddy/Caddyfile"
  _upstream="$(probe_addr "$ADDR")"
  mkdir -p /etc/caddy
  _bak=""
  if [ -f "$_cf" ]; then
    _bak="${_cf}.bak.$(date +%Y%m%d-%H%M%S)"
    cp -p "$_cf" "$_bak"
  fi
  if [ "$CADDY_FRESH" = true ] || [ ! -f "$_cf" ]; then
    : > "${WORK_TMP}/Caddyfile.base"
  else
    caddy_strip_block "$_cf" > "${WORK_TMP}/Caddyfile.base"
  fi
  {
    cat "${WORK_TMP}/Caddyfile.base"
    printf '\n# BEGIN MOTELY (%s)\n' "$DOMAIN"
    printf '%s {\n' "$DOMAIN"
    printf '\tencode gzip zstd\n'
    printf '\trequest_body {\n\t\tmax_size 55MB\n\t}\n'
    printf '\treverse_proxy %s {\n' "$_upstream"
    printf '\t\theader_up X-Forwarded-Proto {scheme}\n'
    printf '\t\theader_up X-Forwarded-Host {host}\n'
    printf '\t\theader_up X-Real-IP {remote_host}\n'
    # 内网穿透隧道重建期间上游会拒绝/重置连接，保持重试让请求自动恢复
    printf '\t\tlb_try_duration 20s\n'
    printf '\t\tlb_try_interval 5s\n'
    printf '\t}\n}\n'
    printf '# END MOTELY (%s)\n' "$DOMAIN"
  } > "${WORK_TMP}/Caddyfile.next"
  cat "${WORK_TMP}/Caddyfile.next" > "$_cf"

  if ! "$_cb" validate --adapter caddyfile --config "$_cf" >"${WORK_TMP}/caddy.log" 2>&1; then
    cat "${WORK_TMP}/caddy.log" >&2
    if [ -n "$_bak" ]; then cat "$_bak" > "$_cf"; fi
    die "Caddyfile 校验失败，已恢复原配置"
  fi
  systemctl enable caddy >/dev/null 2>&1 || true
  if systemctl is-active --quiet caddy; then
    systemctl reload caddy || systemctl restart caddy
  else
    systemctl start caddy || die "Caddy 启动失败，请查看 journalctl -u caddy"
  fi
  [ -n "$_bak" ] && info "原 Caddyfile 已备份至 ${_bak}"
  ok "Caddy 已配置 https://${DOMAIN}（首次访问时自动签发证书）"
}

write_nginx_conf() {
  _upstream="$(probe_addr "$ADDR")"
  _fullchain="/etc/letsencrypt/live/${DOMAIN}/fullchain.pem"
  _privkey="/etc/letsencrypt/live/${DOMAIN}/privkey.pem"
  _loc="    client_max_body_size 55m;

    location / {
        proxy_pass http://${_upstream};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 120s;
        proxy_next_upstream error timeout http_502 http_503 http_504;
        proxy_next_upstream_tries 3;
        proxy_next_upstream_timeout 20s;
    }"
  if [ -f "$_fullchain" ] && [ -f "$_privkey" ]; then
    cat > "$1" <<EOF
# 由 Motely install.sh 生成
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${DOMAIN};

    ssl_certificate ${_fullchain};
    ssl_certificate_key ${_privkey};

${_loc}
}
EOF
  else
    cat > "$1" <<EOF
# 由 Motely install.sh 生成
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

${_loc}
}
EOF
  fi
}

apply_nginx() {
  has nginx || die "未找到 nginx"
  if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
    _conf="/etc/nginx/sites-available/motely"; _link="/etc/nginx/sites-enabled/motely"
  else
    _conf="/etc/nginx/conf.d/motely.conf"; _link=""
  fi
  _bak=""
  if [ -f "$_conf" ]; then
    _bak="${WORK_TMP}/motely.nginx.bak"
    cp -p "$_conf" "$_bak"
  fi
  write_nginx_conf "$_conf"
  [ -n "$_link" ] && ln -sf "$_conf" "$_link"

  if ! nginx -t >"${WORK_TMP}/nginx.log" 2>&1; then
    cat "${WORK_TMP}/nginx.log" >&2
    if [ -n "$_bak" ]; then cp -p "$_bak" "$_conf"; else rm -f "$_conf"; [ -n "$_link" ] && rm -f "$_link"; fi
    die "Nginx 配置校验失败，已恢复"
  fi

  if has getenforce && [ "$(getenforce 2>/dev/null)" = Enforcing ] && has setsebool; then
    setsebool -P httpd_can_network_connect 1 >/dev/null 2>&1 || warn "设置 SELinux httpd_can_network_connect 失败"
  fi

  systemctl enable nginx >/dev/null 2>&1 || true
  if systemctl is-active --quiet nginx; then
    systemctl reload nginx || systemctl restart nginx
  else
    systemctl start nginx || die "Nginx 启动失败，请查看 journalctl -u nginx"
  fi
  ok "Nginx 站点配置已生效：${_conf}"

  if [ "$CERTBOT" = yes ] && [ ! -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
    if has certbot; then
      info "使用 certbot 申请 HTTPS 证书（${DOMAIN}）..."
      if [ -n "$EMAIL" ]; then
        _cb_mail="-m ${EMAIL}"
      else
        _cb_mail="--register-unsafely-without-email"
      fi
      # shellcheck disable=SC2086
      if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect $_cb_mail; then
        ok "HTTPS 证书已签发并自动续期"
      else
        warn "证书申请未成功（常见原因：DNS 未生效或 80 端口未放行）。确认后可手动执行："
        warn "  certbot --nginx -d ${DOMAIN} --agree-tos --redirect ${_cb_mail}"
      fi
    else
      warn "未安装 certbot，跳过证书申请"
    fi
  fi
}

apply_firewall() {
  [ "$OPEN_FIREWALL" = yes ] || return 0
  [ -n "$FW_KIND" ] || return 0
  info "放行防火墙端口：${FW_PORTS}"
  for _port in $FW_PORTS; do
    if [ "$FW_KIND" = ufw ]; then
      ufw allow "${_port}/tcp" >/dev/null || warn "ufw 放行 ${_port} 失败"
    else
      firewall-cmd --permanent --add-port="${_port}/tcp" >/dev/null || warn "firewalld 放行 ${_port} 失败"
    fi
  done
  [ "$FW_KIND" = firewalld ] && firewall-cmd --reload >/dev/null 2>&1
  return 0
}

run_doctor() {
  info "运行存储自检 (motely doctor)..."
  if su -s /bin/sh motely -c "set -a; . '${ENV_FILE}'; set +a; exec '${INSTALL_DIR}/bin/motely' doctor" \
    >"${WORK_TMP}/doctor.log" 2>&1; then
    ok "存储自检通过"
  else
    cat "${WORK_TMP}/doctor.log" >&2
    warn "存储自检未通过，请查看上方输出"
  fi
}

save_install_conf() {
  cat > "$INSTALL_CONF" <<EOF
# 由 install.sh 生成：记录安装选项，供升级时沿用（不含任何密钥）
MOTELY_INSTALL_DIR=${INSTALL_DIR}
MOTELY_PROXY=${PROXY}
MOTELY_CERTBOT=${CERTBOT}
MOTELY_EMAIL=${EMAIL}
MOTELY_REPO=${REPO}
MOTELY_GITHUB_PROXY=${GH_PROXY}
MOTELY_INSTALLED_VERSION=${VER}
EOF
  chmod 644 "$INSTALL_CONF"
}

fetch_setup_token() {
  SETUP_TOKEN=""
  _st="$(curl -fsS --max-time 3 "http://$(probe_addr "$ADDR")/api/auth/status" 2>/dev/null || true)"
  if printf '%s' "$_st" | grep -Eq '"initialized"[[:space:]]*:[[:space:]]*false'; then
    _i=0
    while [ "$_i" -lt 10 ] && [ -z "$SETUP_TOKEN" ]; do
      SETUP_TOKEN="$(journalctl -u motely --since "$START_TS" --no-pager -o cat 2>/dev/null \
        | grep -oE 'MTLY-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' | tail -n 1 || true)"
      [ -n "$SETUP_TOKEN" ] || sleep 0.5
      _i=$((_i + 1))
    done
    [ -n "$SETUP_TOKEN" ] || SETUP_TOKEN="(未能自动获取，请执行 journalctl -u motely | grep MTLY)"
  fi
}

# ───────────────────────────── 汇总输出 ─────────────────────────────

proxy_label() {
  case "$PROXY" in
    caddy) printf 'Caddy（自动 HTTPS）' ;;
    nginx) if [ "$CERTBOT" = yes ]; then printf 'Nginx + certbot'; else printf 'Nginx（不自动申请证书）'; fi ;;
    *) printf '不配置' ;;
  esac
}

backup_label() {
  case "$BACKUP_MODE" in
    age)
      if [ "$BACKUP_AGE_AUTOGEN" = true ]; then
        printf 'age 公钥加密（自动生成密钥对）'
      else
        printf 'age 公钥加密'
      fi ;;
    passphrase) printf '独立口令加密' ;;
    keep) printf '保留现有配置' ;;
    *) printf '未配置（不生成备份）' ;;
  esac
}

summary_row() {
  printf '  %s%s%s  %s\n' "$C_D" "$1" "$C_0" "$2" >&2
}

show_summary() {
  case "$MODE" in
    fresh) _mode_label="全新安装" ;;
    upgrade) _mode_label="升级（沿用现有配置）" ;;
    *) _mode_label="重新配置并安装" ;;
  esac
  _ver_label="$TAG"
  [ -n "$CUR_VERSION" ] && _ver_label="${TAG}（当前 ${CUR_VERSION}）"
  _proxy_label="$(proxy_label)"
  [ "$PROXY_APPLY" = false ] && [ "$PROXY" != none ] && _proxy_label="${_proxy_label}，保持现有配置"

  printf '\n%s部署计划%s\n' "$C_B" "$C_0" >&2
  summary_row "操作类型" "$_mode_label"
  summary_row "系统环境" "${OS_NAME}（${ARCH}）"
  summary_row "安装版本" "$_ver_label"
  summary_row "访问域名" "${DOMAIN:-（未设置）}"
  summary_row "反向代理" "$_proxy_label"
  [ -n "$EMAIL" ] && summary_row "证书邮箱" "$EMAIL"
  summary_row "监听地址" "$ADDR"
  summary_row "安装目录" "$INSTALL_DIR"
  summary_row "数据目录" "$DATA_DIR"
  summary_row "每日备份" "$(backup_label)"
  [ "$OPEN_FIREWALL" = yes ] && summary_row "防火墙　" "${FW_KIND} 放行 ${FW_PORTS}"
  [ -n "$DEPS" ] && summary_row "安装依赖" "$DEPS"
  printf '\n' >&2

  if interactive && ! confirm "确认开始部署？" y; then
    info "已取消，未做任何修改。"
    exit 0
  fi
}

final_report() {
  _pa="$(probe_addr "$ADDR")"
  if [ -n "$DOMAIN" ] && [ "$PROXY" = caddy ]; then
    _url="https://${DOMAIN}"
  elif [ -n "$DOMAIN" ] && [ "$PROXY" = nginx ]; then
    if [ -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then _url="https://${DOMAIN}"; else _url="http://${DOMAIN}"; fi
  elif [ -n "$DOMAIN" ]; then
    _url="https://${DOMAIN}（请将反向代理转发到 http://${_pa}）"
  else
    case "$ADDR" in
      0.0.0.0:*) _ip="$(get_public_ip)"; _url="http://${_ip:-<服务器IP>}:${ADDR##*:}" ;;
      *) _url="http://localhost:${ADDR##*:}（需先建立 SSH 隧道：ssh -L ${ADDR##*:}:${_pa} <用户>@<服务器IP>）" ;;
    esac
  fi

  printf '\n%s━━━━━━━━━━━━━━━━━━ 部署完成 ━━━━━━━━━━━━━━━━━━%s\n' "$C_G" "$C_0" >&2
  summary_row "当前版本" "$("${INSTALL_DIR}/bin/motely" --version 2>/dev/null | awk '{print $NF}')"
  summary_row "访问地址" "$_url"
  if [ -n "$SETUP_TOKEN" ]; then
    printf '\n  %s首次初始化令牌（15 分钟内有效）：%s %s%s%s\n' "$C_Y" "$C_0" "$C_B" "$SETUP_TOKEN" "$C_0" >&2
    printf '  %s打开上面的访问地址，输入令牌并设置访问口令，务必保存 10 个恢复码。%s\n' "$C_D" "$C_0" >&2
    printf '  %s令牌过期后执行 systemctl restart motely 重新生成。%s\n' "$C_D" "$C_0" >&2
  fi
  printf '\n  %s请务必离线备份存储密钥：%s/storage.key（丢失后数据无法解密）%s\n' "$C_Y" "$DATA_DIR" "$C_0" >&2
  if [ -n "$GENERATED_AGE_KEY" ]; then
    printf '\n  %s自动生成的每日备份密钥（私钥仅显示这一次，服务器未保存，请立即离线保管）：%s\n' "$C_Y" "$C_0" >&2
    printf '    公钥：%s\n' "$BACKUP_AGE_RECIPIENT" >&2
    printf '    私钥：%s%s%s\n' "$C_B" "$GENERATED_AGE_KEY" "$C_0" >&2
    printf '  %s恢复解密示例：将私钥存为 backup.key 后执行 age -d -i backup.key <备份>.age > motely.db%s\n' "$C_D" "$C_0" >&2
  fi
  if [ "$PROXY" != none ] || [ "${ADDR%%:*}" = 0.0.0.0 ]; then
    printf '  %s云服务器请确认安全组已放行 %s 端口。%s\n' "$C_D" "${FW_PORTS:-80 443}" "$C_0" >&2
  fi
  printf '\n  常用命令：\n' >&2
  printf '    systemctl status motely          查看服务状态\n' >&2
  printf '    journalctl -u motely -f          查看实时日志\n' >&2
  printf '    curl -fsSL %s | sudo sh   升级 / 重新配置\n' "$SCRIPT_URL" >&2
  printf '    curl -fsSL %s | sudo sh -s -- uninstall   卸载\n' "$SCRIPT_URL" >&2
  printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n\n' "$C_G" "$C_0" >&2
}

do_install() {
  WORK_TMP="$(mktemp -d /tmp/motely-install.XXXXXX)"
  install_deps
  generate_age_keypair
  fetch_package
  extract_package
  setup_user_and_dirs
  write_env
  write_backup_env
  install_files
  start_service
  if [ "$PROXY_APPLY" = true ]; then
    case "$PROXY" in
      caddy) apply_caddy ;;
      nginx) apply_nginx ;;
    esac
  fi
  apply_firewall
  run_doctor
  save_install_conf
  fetch_setup_token
  final_report
}

# ───────────────────────────── 状态 / 卸载 ─────────────────────────────

do_status() {
  if [ "$INSTALLED" = false ]; then
    info "未检测到已安装的 Motely（${INSTALL_DIR}）"
    return 0
  fi
  _addr="${CUR_ADDR:-127.0.0.1:8080}"
  if curl -fsS --max-time 3 "http://$(probe_addr "$_addr")/api/health" >/dev/null 2>&1; then
    _health="${C_G}正常${C_0}"
  else
    _health="${C_R}无响应${C_0}"
  fi
  printf '\n%sMotely 状态%s\n' "$C_B" "$C_0" >&2
  summary_row "当前版本" "${CUR_VERSION:-未知}"
  summary_row "服务状态" "$(systemctl is-active motely 2>/dev/null || true)"
  summary_row "健康检查" "$_health"
  summary_row "访问域名" "${CUR_DOMAIN:-（未设置）}"
  summary_row "反向代理" "${CUR_PROXY:-none}"
  summary_row "监听地址" "$_addr"
  summary_row "数据目录" "${DATA_DIR}（$(du -sh "$DATA_DIR" 2>/dev/null | awk '{print $1}')）"
  _next="$(systemctl list-timers motely-backup.timer --no-pager 2>/dev/null | sed -n '2p' | awk '{print $1, $2, $3}')"
  summary_row "下次备份" "${_next:-未启用}"
  _last="$(ls -1t "${DATA_DIR}/backups" 2>/dev/null | head -n 1 || true)"
  summary_row "最近备份" "${_last:-无}"
  printf '\n' >&2
}

do_backup() {
  [ "$INSTALLED" = true ] || die "未检测到已安装的 Motely（${INSTALL_DIR}）"
  if [ "$HAS_BACKUP_CONF" = true ] && [ -z "$BACKUP_PASSPHRASE" ]; then
    info "按 ${BACKUP_ENV} 配置执行加密热备..."
    su -s /bin/sh motely -c "set -a; [ -f '${ENV_FILE}' ] && . '${ENV_FILE}'; [ -f '${BACKUP_ENV}' ] && . '${BACKUP_ENV}'; set +a; exec '${INSTALL_DIR}/bin/motely-backup.sh'" \
      || die "执行热备失败"
    ok "加密热备完成，文件位于 ${DATA_DIR}/backups/"
    return 0
  fi

  if [ -z "$BACKUP_PASSPHRASE" ]; then
    if ! interactive; then
      die "未配置 ${BACKUP_ENV}，非交互模式请通过环境变量 MOTELY_BACKUP_PASSPHRASE 传入加密口令"
    fi
    say "  ${C_D}未配置 ${BACKUP_ENV}，将使用临时独立口令生成一次全量加密备份（.motelybak）。${C_0}"
    while :; do
      prompt_secret BACKUP_PASSPHRASE "备份加密口令（至少 12 位）"
      if [ "${#BACKUP_PASSPHRASE}" -lt 12 ]; then say "    口令过短"; continue; fi
      _again_bak=""
      prompt_secret _again_bak "再次输入确认"
      [ "$_again_bak" = "$BACKUP_PASSPHRASE" ] && break
      say "    两次输入不一致，请重试"
    done
  fi

  mkdir -p "${DATA_DIR}/backups"
  chown motely:motely "${DATA_DIR}/backups"
  chmod 700 "${DATA_DIR}/backups"
  info "正在生成全量加密备份（数据库 + 附件）..."
  _esc_pass="$(printf '%s' "$BACKUP_PASSPHRASE" | sed "s/'/'\\\\''/g")"
  su -s /bin/sh motely -c "set -a; [ -f '${ENV_FILE}' ] && . '${ENV_FILE}'; export MOTELY_BACKUP_PASSPHRASE='${_esc_pass}'; exec '${INSTALL_DIR}/bin/motely' --data-dir '${DATA_DIR}' backup --out '${DATA_DIR}/backups'" \
    || die "生成全量加密备份失败"
  ok "加密备份已生成并保存到 ${DATA_DIR}/backups/"
}

do_restore() {
  [ "$INSTALLED" = true ] || die "未检测到已安装的 Motely（${INSTALL_DIR}）"
  if [ -z "$RESTORE_FILE" ]; then
    if ! interactive; then
      die "非交互模式恢复请通过 --file 指定备份文件路径"
    fi
    _list="$(find "${DATA_DIR}/backups" -maxdepth 1 -type f \( -name '*.motelybak' -o -name '*.age' -o -name '*.db' \) 2>/dev/null | sort -r || true)"
    if [ -n "$_list" ]; then
      printf '\n  %s服务器已有备份：%s\n' "$C_B" "$C_0" >&2
      _idx=0
      for _f in $_list; do
        _idx=$((_idx + 1))
        [ "$_idx" -gt 10 ] && break
        printf '    %d) %s\n' "$_idx" "$_f" >&2
      done
    fi
    while :; do
      prompt RESTORE_FILE "请输入要恢复的备份文件完整路径" ""
      [ -n "$RESTORE_FILE" ] && [ -f "$RESTORE_FILE" ] && break
      say "    文件不存在：${RESTORE_FILE:-（空）}"
    done
  fi
  [ -f "$RESTORE_FILE" ] || die "备份文件不存在: ${RESTORE_FILE}"

  case "$RESTORE_FILE" in
    *.age)
      if [ -z "$AGE_IDENTITY" ]; then
        interactive || die "恢复 .age 备份请通过 --age-identity 指定私钥文件路径"
        while :; do
          prompt AGE_IDENTITY "age 解密私钥文件路径（如 ./backup.key）" ""
          [ -n "$AGE_IDENTITY" ] && [ -f "$AGE_IDENTITY" ] && break
          say "    私钥文件不存在"
        done
      fi
      [ -f "$AGE_IDENTITY" ] || die "私钥文件不存在: ${AGE_IDENTITY}"
      ;;
    *.motelybak)
      if [ -z "$BACKUP_PASSPHRASE" ]; then
        _saved_pass="$(conf_get "$BACKUP_ENV" MOTELY_BACKUP_PASSPHRASE)"
        if [ -n "$_saved_pass" ]; then
          if ! interactive || confirm "检测到 ${BACKUP_ENV} 中存有备份口令，是否使用该口令解密？" y; then
            BACKUP_PASSPHRASE="$_saved_pass"
          fi
        fi
      fi
      if [ -z "$BACKUP_PASSPHRASE" ]; then
        interactive || die "恢复 .motelybak 备份请通过环境变量 MOTELY_BACKUP_PASSPHRASE 提供口令"
        prompt_secret BACKUP_PASSPHRASE "请输入备份解密口令"
        [ -n "$BACKUP_PASSPHRASE" ] || die "备份口令不能为空"
      fi
      ;;
  esac

  if [ -z "$BACKUP_STORAGE_KEY" ] && interactive && confirm "是否需要跨服务器恢复（填写原服务器的 64 位 storage.key）？" n; then
    prompt_secret BACKUP_STORAGE_KEY "请输入原服务器 64 位 Hex storage.key"
  fi

  printf '\n%s即将恢复 Motely 数据%s\n' "$C_B" "$C_0" >&2
  summary_row "备份文件" "$RESTORE_FILE"
  summary_row "数据目录" "$DATA_DIR（恢复前将自动留底 pre-restore-*.db）"
  [ -n "$BACKUP_STORAGE_KEY" ] && summary_row "存储密钥" "将按输入的原 storage.key 切换"
  printf '\n' >&2

  if interactive; then
    confirm "确认停止服务并恢复数据？" n || { info "已取消恢复"; return 0; }
  elif [ "$ASSUME_YES" = false ]; then
    die "非交互模式恢复需要加 -y 确认"
  fi

  WORK_TMP="$(mktemp -d /tmp/motely-install.XXXXXX)"
  ADDR="${CUR_ADDR:-127.0.0.1:8080}"
  info "停止 motely 服务..."
  systemctl stop motely >/dev/null 2>&1 || true

  _restore_rc=0
  set -- --data-dir "$DATA_DIR" restore --file "$RESTORE_FILE" --yes
  [ -n "$AGE_IDENTITY" ] && set -- "$@" --age-identity "$AGE_IDENTITY"
  [ -n "$BACKUP_STORAGE_KEY" ] && set -- "$@" --backup-storage-key "$BACKUP_STORAGE_KEY"
  if [ -n "$BACKUP_PASSPHRASE" ]; then
    MOTELY_BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" "${INSTALL_DIR}/bin/motely" "$@" || _restore_rc=$?
  else
    "${INSTALL_DIR}/bin/motely" "$@" || _restore_rc=$?
  fi

  chown -R motely:motely "$DATA_DIR"
  chmod 700 "$DATA_DIR"
  [ -f "${DATA_DIR}/storage.key" ] && chmod 600 "${DATA_DIR}/storage.key"

  info "重启 motely 服务..."
  systemctl start motely
  if ! wait_health; then
    journalctl -u motely -n 30 --no-pager >&2 || true
    die "恢复后服务未能通过健康检查"
  fi
  [ "$_restore_rc" -eq 0 ] || die "数据恢复失败，已尝试恢复运行原服务"
  run_doctor
  ok "数据恢复并校验完成！"
}

do_uninstall() {
  if [ "$INSTALLED" = false ] && [ ! -f /etc/systemd/system/motely.service ]; then
    info "未检测到已安装的 Motely，无需卸载。"
    return 0
  fi
  printf '\n%s即将卸载 Motely%s\n' "$C_B" "$C_0" >&2
  summary_row "程序目录" "$INSTALL_DIR（删除）"
  summary_row "系统服务" "motely.service / motely-backup.*（删除）"
  [ -n "$CUR_PROXY" ] && [ "$CUR_PROXY" != none ] && summary_row "反向代理" "移除 ${CUR_PROXY} 中的 Motely 站点"
  summary_row "数据目录" "$DATA_DIR（$([ "$PURGE" = true ] && printf '删除' || printf '保留')）"
  printf '\n' >&2

  if interactive; then
    confirm "确认卸载？" n || { info "已取消"; return 0; }
    if [ "$PURGE" = false ] && confirm "是否同时删除数据目录 ${DATA_DIR} 与 ${ETC_DIR}（笔记、附件、storage.key，不可恢复）？" n; then
      _typed=""
      prompt _typed "请输入 DELETE 确认永久删除" ""
      if [ "$_typed" = DELETE ]; then PURGE=true; else info "未确认，保留数据"; fi
    fi
  elif [ "$ASSUME_YES" = false ]; then
    die "非交互模式卸载需要加 -y 确认（如需同时删除数据再加 --purge）"
  fi

  WORK_TMP="$(mktemp -d /tmp/motely-install.XXXXXX)"
  info "停止并移除 systemd 服务..."
  systemctl disable --now motely-backup.timer >/dev/null 2>&1 || true
  systemctl disable --now motely.service >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/motely.service /etc/systemd/system/motely-backup.service /etc/systemd/system/motely-backup.timer
  systemctl daemon-reload

  if [ -f /etc/caddy/Caddyfile ] && grep -q '^# BEGIN MOTELY' /etc/caddy/Caddyfile; then
    info "移除 Caddy 中的 Motely 站点..."
    _bak="/etc/caddy/Caddyfile.bak.$(date +%Y%m%d-%H%M%S)"
    cp -p /etc/caddy/Caddyfile "$_bak"
    caddy_strip_block "$_bak" > "${WORK_TMP}/Caddyfile.next"
    cat "${WORK_TMP}/Caddyfile.next" > /etc/caddy/Caddyfile
    _cb="$(caddy_bin)"
    if [ -n "$_cb" ] && ! "$_cb" validate --adapter caddyfile --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
      cat "$_bak" > /etc/caddy/Caddyfile
      warn "移除后 Caddyfile 校验失败，已恢复原文件，请手动删除 Motely 段落"
    else
      systemctl reload caddy >/dev/null 2>&1 || true
    fi
  fi
  for _nc in /etc/nginx/sites-enabled/motely /etc/nginx/sites-available/motely /etc/nginx/conf.d/motely.conf; do
    if [ -e "$_nc" ] || [ -L "$_nc" ]; then
      rm -f "$_nc"
      _nginx_changed=true
    fi
  done
  if [ "${_nginx_changed:-false}" = true ] && has nginx && nginx -t >/dev/null 2>&1; then
    systemctl reload nginx >/dev/null 2>&1 || true
    info "已移除 Nginx 中的 Motely 站点"
  fi

  safe_rm "$INSTALL_DIR"
  if [ "$PURGE" = true ]; then
    safe_rm "$DATA_DIR"
    safe_rm "$ETC_DIR"
    userdel motely >/dev/null 2>&1 || true
    ok "Motely 已完全卸载（数据已删除）"
  else
    ok "Motely 已卸载。数据 ${DATA_DIR} 与配置 ${ETC_DIR} 已保留，重新安装会自动沿用。"
  fi
}

# ───────────────────────────── 入口 ─────────────────────────────

main() {
  init_vars
  setup_colors
  parse_args "$@"
  trap cleanup EXIT
  trap 'exit 130' INT TERM
  banner
  require_root "$@"
  detect_platform
  detect_tty
  load_existing

  case "$ACTION" in
    status) do_status; return 0 ;;
    backup) do_backup; return 0 ;;
    restore) do_restore; return 0 ;;
    uninstall) do_uninstall; return 0 ;;
  esac

  if ! interactive && [ "$ASSUME_YES" = false ] && [ "$CONFIG_ARGS" = false ] && [ "$INSTALLED" = false ]; then
    warn "未检测到交互终端，将使用默认配置安装（仅本机监听 127.0.0.1:8080）。"
  fi

  decide_mode
  case "$MODE" in
    status) do_status; return 0 ;;
    backup) do_backup; return 0 ;;
    restore) do_restore; return 0 ;;
    uninstall) do_uninstall; return 0 ;;
  esac

  run_wizard
  resolve_version

  if [ "$MODE" = upgrade ] && [ -z "$PACKAGE_PATH" ] && [ -n "$CUR_VERSION" ] && [ "$CUR_VERSION" = "$VER" ]; then
    if interactive; then
      confirm "当前已是最新版本 ${TAG}，是否仍要重新安装？" n || { ok "已是最新版本，无需升级。"; return 0; }
    else
      ok "当前已是最新版本 ${TAG}，无需升级。"
      return 0
    fi
  fi

  show_summary
  do_install
}

main "$@"
