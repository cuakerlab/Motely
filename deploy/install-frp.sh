#!/bin/sh
# shellcheck shell=sh
#
# Motely（私笺）frp 内网穿透一键部署脚本（systemd 原生部署）
# 兼容 Debian / Ubuntu / RHEL / AlmaLinux / Rocky / Fedora / openSUSE，x86_64 与 aarch64。
#
# 一键部署（交互向导，自动区分 公网 VPS 服务端 / 家里内网客户端）：
#   curl -fsSL https://raw.githubusercontent.com/cuakerlab/Motely/main/deploy/install-frp.sh | sudo sh
#
# 无人值守示例（参数通过 `sh -s --` 传入，敏感 Token 请使用环境变量 MOTELY_FRP_TOKEN）：
#   curl -fsSL .../install-frp.sh | sudo sh -s -- --role server --domain notes.example.com --proxy caddy -y
#   curl -fsSL .../install-frp.sh | sudo env MOTELY_FRP_TOKEN=xxx sh -s -- --role client --server-addr 1.2.3.4 -y
#
# 其他操作：
#   curl -fsSL .../install-frp.sh | sudo sh -s -- status      # 查看 frps / frpc 状态
#   curl -fsSL .../install-frp.sh | sudo sh -s -- upgrade     # 沿用配置升级 frp 版本
#   curl -fsSL .../install-frp.sh | sudo sh -s -- uninstall   # 卸载 frp 服务与配置（不动 Motely 数据）
#
# 说明：全部逻辑包在函数中，文件末尾才调用 main，避免网络中断时执行半截脚本。

set -eu

DEFAULT_REPO="cuakerlab/Motely"
FRP_REPO="fatedier/frp"
SCRIPT_URL="https://raw.githubusercontent.com/${DEFAULT_REPO}/main/deploy/install-frp.sh"
MOTELY_INSTALL_URL="https://raw.githubusercontent.com/${DEFAULT_REPO}/main/deploy/install.sh"
SCRIPT_DIR="$(cd "$(dirname "$0")" 2>/dev/null && pwd || true)"
INSTALL_DIR="/opt/motely-frp"
ETC_DIR="/etc/motely-frp"
INSTALL_CONF="${ETC_DIR}/install.conf"
FRPS_CONF="${ETC_DIR}/frps.toml"
FRPC_CONF="${ETC_DIR}/frpc.toml"
FRP_USER="motely-frp"

# ───────────────────────────── 基础工具 ─────────────────────────────

init_vars() {
  ACTION=""
  ROLE="${MOTELY_FRP_ROLE:-}"
  DOMAIN="${MOTELY_DOMAIN:-}"
  NO_DOMAIN=false
  PROXY="${MOTELY_PROXY:-}"
  CERTBOT="${MOTELY_CERTBOT:-}"
  EMAIL="${MOTELY_EMAIL:-}"
  BIND_PORT="${MOTELY_FRP_BIND_PORT:-}"
  REMOTE_PORT="${MOTELY_FRP_REMOTE_PORT:-}"
  SERVER_ADDR="${MOTELY_FRP_SERVER_ADDR:-}"
  LOCAL_ADDR="${MOTELY_FRP_LOCAL_ADDR:-}"
  FRP_TOKEN="${MOTELY_FRP_TOKEN:-}"
  FRP_VERSION="${MOTELY_FRP_VERSION:-}"
  FRP_PACKAGE=""
  GH_PROXY="${MOTELY_GITHUB_PROXY:-}"
  WITH_MOTELY=""
  INSTALL_DEPS="${MOTELY_INSTALL_DEPS:-}"
  OPEN_FIREWALL="${MOTELY_OPEN_FIREWALL:-}"
  ASSUME_YES=false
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
  GENERATED_TOKEN=""
  PKG=""
  OS_ID=""
  OS_LIKE=""
  OS_NAME=""
  ARCH=""
  VER=""
  TAG=""
  ASSET=""
  GH_BASE=""
  PKG_FILE=""
  PKG_ROOT=""
  APT_UPDATED=false

  CUR_HAS_SERVER=false
  CUR_HAS_CLIENT=false
  CUR_SERVER_DOMAIN=""
  CUR_SERVER_PROXY=""
  CUR_SERVER_CERTBOT=""
  CUR_SERVER_EMAIL=""
  CUR_BIND_PORT=""
  CUR_REMOTE_PORT=""
  CUR_CLIENT_ADDR=""
  CUR_CLIENT_BIND_PORT=""
  CUR_CLIENT_REMOTE_PORT=""
  CUR_LOCAL_ADDR=""
  CUR_CLIENT_DOMAIN=""
  CUR_FRP_VER=""
  CUR_GH_PROXY=""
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
Motely（私笺）frp 内网穿透一键部署脚本

用法:
  curl -fsSL ${SCRIPT_URL} | sudo sh
  curl -fsSL ${SCRIPT_URL} | sudo sh -s -- [操作] [选项]

操作（默认 install；已安装时会提示选择）:
  install | upgrade | reconfigure | status | uninstall

通用选项:
  --role <server|client>     部署角色：server（公网 VPS）或 client（家里内网电脑）
  --bind-port <端口>         frps 隧道通信端口（默认 7000）
  --remote-port <端口>       VPS 上映射 Motely 的本地回环端口（默认 18080）
  --frp-version <tag>        指定 frp 版本（默认 latest）
  --frp-package <tar.gz>     使用本地离线 frp 发布包
  --github-proxy <前缀>      GitHub 下载加速前缀（如 https://ghfast.top/）
  --install-dir <目录>       frp 安装目录（默认 /opt/motely-frp）
  --install-deps | --no-install-deps   是否自动安装缺失的 caddy/nginx/certbot
  -y, --yes                  无人值守：不询问，未指定项使用默认值

服务端（--role server，公网 VPS）选项:
  --domain <域名>            对外访问域名（如 notes.example.com）
  --proxy <caddy|nginx|none> 反向代理：caddy 自动 HTTPS；nginx 配合 certbot；none 不配置
  --email <邮箱>             Let's Encrypt 证书联系邮箱（可选）
  --no-certbot               使用 nginx 时不自动申请证书
  --open-firewall | --no-firewall  是否放行 ufw/firewalld 端口（80/443/通信端口）

客户端（--role client，家里内网电脑）选项:
  --server-addr <IP或域名>   公网 VPS IP 或域名
  --local-addr <ip:port>     本机 Motely 监听地址（默认 127.0.0.1:8080）
  --domain <域名>            对外域名（可选，供同时安装 Motely 与连通自检使用）
  --no-domain                明确不传域名给 Motely 安装脚本
  --with-motely              若未安装 Motely，自动调用 install.sh 安装
  --no-motely                跳过 Motely 检查与安装

兼容旧参数: --with-caddy  --with-nginx  --with-certbot

环境变量（敏感 Token 仅通过环境变量或交互输入，不设 --token 命令行参数）:
  MOTELY_FRP_TOKEN           frp 认证密钥（客户端必传或交互输入；服务端留空将自动生成）
  MOTELY_FRP_ROLE  MOTELY_DOMAIN  MOTELY_PROXY  MOTELY_EMAIL
  MOTELY_FRP_BIND_PORT  MOTELY_FRP_REMOTE_PORT  MOTELY_FRP_SERVER_ADDR  MOTELY_FRP_LOCAL_ADDR
  MOTELY_FRP_VERSION  MOTELY_GITHUB_PROXY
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
      install|upgrade|reconfigure|status|uninstall) ACTION="$1"; shift ;;
      --role) need_arg "$@"; ROLE="$2"; shift 2 ;;
      --domain) need_arg "$@"; DOMAIN="$2"; shift 2 ;;
      --no-domain) NO_DOMAIN=true; shift ;;
      --proxy) need_arg "$@"; PROXY="$2"; shift 2 ;;
      --with-caddy) PROXY="caddy"; shift ;;
      --with-nginx) PROXY="nginx"; shift ;;
      --with-certbot) CERTBOT="yes"; shift ;;
      --no-certbot) CERTBOT="no"; shift ;;
      --email) need_arg "$@"; EMAIL="$2"; shift 2 ;;
      --bind-port) need_arg "$@"; BIND_PORT="$2"; shift 2 ;;
      --remote-port) need_arg "$@"; REMOTE_PORT="$2"; shift 2 ;;
      --server-addr) need_arg "$@"; SERVER_ADDR="$2"; shift 2 ;;
      --local-addr) need_arg "$@"; LOCAL_ADDR="$2"; shift 2 ;;
      --frp-version) need_arg "$@"; FRP_VERSION="$2"; shift 2 ;;
      --frp-package) need_arg "$@"; FRP_PACKAGE="$2"; shift 2 ;;
      --github-proxy) need_arg "$@"; GH_PROXY="$2"; shift 2 ;;
      --install-dir) need_arg "$@"; INSTALL_DIR="$2"; shift 2 ;;
      --with-motely) WITH_MOTELY="yes"; shift ;;
      --no-motely) WITH_MOTELY="no"; shift ;;
      --install-deps) INSTALL_DEPS="yes"; shift ;;
      --no-install-deps) INSTALL_DEPS="no"; shift ;;
      --open-firewall) OPEN_FIREWALL="yes"; shift ;;
      --no-firewall) OPEN_FIREWALL="no"; shift ;;
      -y|--yes|--non-interactive) ASSUME_YES=true; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "未知参数: $1（使用 --help 查看帮助）" ;;
    esac
  done

  case "$ROLE" in ""|server|client) ;; *) die "--role 仅支持 server 或 client" ;; esac
  case "$PROXY" in ""|caddy|nginx|none) ;; *) die "--proxy 仅支持 caddy / nginx / none" ;; esac
  case "$CERTBOT" in ""|yes|no) ;; *) die "MOTELY_CERTBOT 仅支持 yes / no" ;; esac

  if [ -n "$DOMAIN" ] || [ "$NO_DOMAIN" = true ] || [ -n "$PROXY" ] || [ -n "$CERTBOT" ] \
    || [ -n "$EMAIL" ] || [ -n "$BIND_PORT" ] || [ -n "$REMOTE_PORT" ] \
    || [ -n "$SERVER_ADDR" ] || [ -n "$LOCAL_ADDR" ] || [ -n "$FRP_TOKEN" ]; then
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

valid_port() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

valid_addr() {
  _va_host="${1%:*}"; _va_port="${1##*:}"
  [ "$_va_host" != "$1" ] || return 1
  valid_port "$_va_port" || return 1
  printf '%s' "$_va_host" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'
}

valid_host() {
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._:-]+$'
}

valid_token() {
  [ "${#1}" -ge 8 ] || return 1
  ! printf '%s' "$1" | grep -q '[[:space:]"\\]'
}

gen_token() {
  if has openssl; then
    openssl rand -hex 24
  elif [ -r /dev/urandom ]; then
    od -An -tx1 -N24 /dev/urandom | tr -d ' \n'
  else
    die "无法生成随机密钥，请手动设置 MOTELY_FRP_TOKEN"
  fi
}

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
    warn "域名 $1 暂时无法解析。签发证书前请先将 A 记录指向当前公网 VPS IP。"
    return 0
  fi
  _dns_pub="$(get_public_ip)"
  if [ -n "$_dns_pub" ] && ! printf ' %s' "$_dns_ips" | grep -q " ${_dns_pub} "; then
    warn "$1 解析到 ${_dns_ips}，与本机公网 IP ${_dns_pub} 不一致（若已套 CDN 可忽略）。"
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

toml_token_get() {
  [ -f "$1" ] || return 0
  sed -nE 's/^auth\.token[[:space:]]*=[[:space:]]*"([^"]*)".*/\1/p' "$1" | head -n 1
}

caddy_bin() {
  if has caddy; then command -v caddy
  elif [ -x /usr/local/bin/caddy ]; then printf '/usr/local/bin/caddy'
  fi
}

probe_tcp() {
  _pt_host="$1"; _pt_port="$2"
  if has nc; then
    nc -z -w 3 "$_pt_host" "$_pt_port" >/dev/null 2>&1
    return $?
  fi
  if has curl; then
    # 连接建立后遇到非 HTTP 协议会返回非 7 错误（如 52/56），exit 7/28 才表示连接失败或超时
    curl --silent --connect-timeout 3 --max-time 3 "http://${_pt_host}:${_pt_port}" >/dev/null 2>&1
    _rc=$?
    [ "$_rc" -ne 7 ] && [ "$_rc" -ne 28 ]
    return $?
  fi
  return 0
}

# ───────────────────────────── 环境检查 ─────────────────────────────

banner() {
  printf '\n%s  Motely（私笺）frp 内网穿透部署%s  %s家庭服务器 ◄─TLS─► 公网 VPS%s\n\n' "$C_B" "$C_0" "$C_D" "$C_0" >&2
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
    die "需要 systemd 环境。"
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
  CUR_HAS_SERVER="$(conf_get "$INSTALL_CONF" HAS_SERVER)"
  CUR_HAS_CLIENT="$(conf_get "$INSTALL_CONF" HAS_CLIENT)"
  [ "$CUR_HAS_SERVER" = true ] || [ -f "$FRPS_CONF" ] && CUR_HAS_SERVER=true || CUR_HAS_SERVER=false
  [ "$CUR_HAS_CLIENT" = true ] || [ -f "$FRPC_CONF" ] && CUR_HAS_CLIENT=true || CUR_HAS_CLIENT=false

  CUR_SERVER_DOMAIN="$(conf_get "$INSTALL_CONF" SERVER_DOMAIN)"
  CUR_SERVER_PROXY="$(conf_get "$INSTALL_CONF" SERVER_PROXY)"
  CUR_SERVER_CERTBOT="$(conf_get "$INSTALL_CONF" SERVER_CERTBOT)"
  CUR_SERVER_EMAIL="$(conf_get "$INSTALL_CONF" SERVER_EMAIL)"
  CUR_BIND_PORT="$(conf_get "$INSTALL_CONF" BIND_PORT)"
  CUR_REMOTE_PORT="$(conf_get "$INSTALL_CONF" REMOTE_PORT)"

  CUR_CLIENT_ADDR="$(conf_get "$INSTALL_CONF" CLIENT_ADDR)"
  CUR_CLIENT_BIND_PORT="$(conf_get "$INSTALL_CONF" CLIENT_BIND_PORT)"
  CUR_CLIENT_REMOTE_PORT="$(conf_get "$INSTALL_CONF" CLIENT_REMOTE_PORT)"
  CUR_LOCAL_ADDR="$(conf_get "$INSTALL_CONF" LOCAL_ADDR)"
  CUR_CLIENT_DOMAIN="$(conf_get "$INSTALL_CONF" CLIENT_DOMAIN)"

  CUR_FRP_VER="$(conf_get "$INSTALL_CONF" FRP_VERSION)"
  CUR_GH_PROXY="$(conf_get "$INSTALL_CONF" GITHUB_PROXY)"
  _saved_dir="$(conf_get "$INSTALL_CONF" INSTALL_DIR)"
  [ -n "$_saved_dir" ] && [ "$INSTALL_DIR" = "/opt/motely-frp" ] && INSTALL_DIR="$_saved_dir"
  GH_PROXY="${GH_PROXY:-$CUR_GH_PROXY}"

  if [ -z "$CUR_FRP_VER" ]; then
    if [ -x "${INSTALL_DIR}/bin/frps" ]; then
      CUR_FRP_VER="$("${INSTALL_DIR}/bin/frps" --version 2>/dev/null | head -n 1 || true)"
    elif [ -x "${INSTALL_DIR}/bin/frpc" ]; then
      CUR_FRP_VER="$("${INSTALL_DIR}/bin/frpc" --version 2>/dev/null | head -n 1 || true)"
    fi
  fi
}

# ───────────────────────────── 向导决策 ─────────────────────────────

decide_role_and_mode() {
  # 未显式指定 role 时推断默认角色
  if [ -z "$ROLE" ]; then
    if [ -n "$SERVER_ADDR" ]; then
      ROLE="client"
    elif [ "$CUR_HAS_SERVER" = true ] && [ "$CUR_HAS_CLIENT" = false ]; then
      ROLE="server"
    elif [ "$CUR_HAS_CLIENT" = true ] && [ "$CUR_HAS_SERVER" = false ]; then
      ROLE="client"
    elif interactive; then
      choose ROLE "当前机器在穿透架构中的角色？" "server" \
        "server|公网 VPS 服务端（frps + HTTPS 反向代理）" \
        "client|家里内网电脑（frpc + Motely 笔记服务）"
    else
      die "非交互模式请通过 --role server 或 --role client 指定角色"
    fi
  fi

  _role_installed=false
  if [ "$ROLE" = server ] && [ "$CUR_HAS_SERVER" = true ] && [ -x "${INSTALL_DIR}/bin/frps" ]; then
    _role_installed=true
  elif [ "$ROLE" = client ] && [ "$CUR_HAS_CLIENT" = true ] && [ -x "${INSTALL_DIR}/bin/frpc" ]; then
    _role_installed=true
  fi

  if [ "$_role_installed" = false ]; then
    MODE="fresh"
    [ "$ACTION" = upgrade ] && warn "未检测到已部署的 ${ROLE}，将执行全新安装。"
    return 0
  fi

  case "$ACTION" in
    upgrade) MODE="upgrade"; return 0 ;;
    reconfigure) MODE="reconfigure"; return 0 ;;
  esac

  if interactive; then
    info "检测到已部署 frp ${ROLE}（版本 ${CUR_FRP_VER:-未知}）"
    choose MODE "请选择要执行的操作" "upgrade" \
      "upgrade|升级 frp 版本（沿用现有配置）" \
      "reconfigure|重新配置参数并应用" \
      "status|查看运行状态" \
      "uninstall|卸载"
  elif [ "$CONFIG_ARGS" = true ]; then
    MODE="reconfigure"
  else
    MODE="upgrade"
  fi
}

# ───────────────────────────── 服务端向导 ─────────────────────────────

wizard_server() {
  if [ "$MODE" = upgrade ]; then
    DOMAIN="$CUR_SERVER_DOMAIN"
    PROXY="${CUR_SERVER_PROXY:-none}"
    CERTBOT="${CUR_SERVER_CERTBOT:-no}"
    EMAIL="$CUR_SERVER_EMAIL"
    BIND_PORT="${CUR_BIND_PORT:-7000}"
    REMOTE_PORT="${CUR_REMOTE_PORT:-18080}"
    [ -n "$FRP_TOKEN" ] || FRP_TOKEN="$(toml_token_get "$FRPS_CONF")"
    [ -n "$FRP_TOKEN" ] || die "升级模式未找到现有 auth.token，请检查 ${FRPS_CONF}"
    PROXY_APPLY=false
    OPEN_FIREWALL="no"
    DEPS=""
    return 0
  fi

  # 1. 域名
  if [ "$NO_DOMAIN" = true ]; then
    DOMAIN=""
  elif [ -n "$DOMAIN" ]; then
    DOMAIN="$(normalize_domain "$DOMAIN")"
    valid_domain "$DOMAIN" || die "域名格式不正确: ${DOMAIN}"
  elif interactive; then
    say ""
    say "  ${C_B}第 1 步：公网访问域名${C_0}"
    say "  ${C_D}域名需先解析到这台公网 VPS；用于申请 HTTPS 证书并反向代理到家里服务器。${C_0}"
    while :; do
      prompt _in "对外访问域名（如 notes.example.com）" "$CUR_SERVER_DOMAIN"
      _in="$(normalize_domain "$_in")"
      if [ -n "$_in" ] && valid_domain "$_in"; then
        DOMAIN="$_in"
        break
      fi
      say "    请输入有效域名，例如：notes.example.com"
    done
  else
    DOMAIN="$CUR_SERVER_DOMAIN"
  fi
  [ -n "$DOMAIN" ] && check_dns "$DOMAIN"

  # 2. 反向代理
  PROXY_APPLY=true
  if [ -z "$DOMAIN" ]; then
    if [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ]; then
      die "配置 ${PROXY} 需要先指定域名（--domain）"
    fi
    PROXY="none"
  elif [ -z "$PROXY" ]; then
    _def="${CUR_SERVER_PROXY:-}"
    if [ -z "$_def" ]; then
      case "$(port_owner 80)" in *nginx*) _def="nginx" ;; *) _def="caddy" ;; esac
    fi
    if interactive; then
      say ""
      say "  ${C_B}第 2 步：HTTPS 反向代理${C_0}"
      [ -n "$(caddy_bin)" ] && say "  ${C_D}已检测到 Caddy：$(caddy_bin)${C_0}"
      has nginx && say "  ${C_D}已检测到 Nginx：$(command -v nginx)${C_0}"
      choose PROXY "如何对外提供 https://${DOMAIN} ？" "$_def" \
        "caddy|Caddy（自动申请并续期 HTTPS 证书，推荐）" \
        "nginx|Nginx + certbot（适合服务器上已有 Nginx 站点）" \
        "none|不配置（已有其他反代，手动转发到 127.0.0.1:<转发端口>）"
    else
      PROXY="${CUR_SERVER_PROXY:-none}"
    fi
  fi

  if [ "$PROXY" = nginx ]; then
    if [ -z "$CERTBOT" ]; then
      if interactive; then
        if confirm "使用 certbot 自动申请 Let's Encrypt 证书？" y; then CERTBOT="yes"; else CERTBOT="no"; fi
      else
        CERTBOT="${CUR_SERVER_CERTBOT:-yes}"
      fi
    fi
  else
    CERTBOT="no"
  fi

  if [ "$PROXY" = nginx ] && [ "$CERTBOT" = yes ] && [ -z "$EMAIL" ]; then
    if interactive; then
      while :; do
        prompt EMAIL "证书到期提醒邮箱（可留空）" "$CUR_SERVER_EMAIL"
        if [ -z "$EMAIL" ] || valid_email "$EMAIL"; then break; fi
        say "    邮箱格式不正确"
      done
    else
      EMAIL="$CUR_SERVER_EMAIL"
    fi
  fi
  [ -n "$EMAIL" ] && ! valid_email "$EMAIL" && die "邮箱格式不正确: ${EMAIL}"

  if [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ]; then
    for _port in 80 443; do
      _owner="$(port_owner "$_port")"
      if [ -n "$_owner" ] && ! printf '%s' "$_owner" | grep -q "$PROXY"; then
        warn "${_port} 端口已被 ${_owner} 占用，${PROXY} 可能无法启动。"
        if interactive && ! confirm "仍然继续？" n; then
          die "已取消。"
        fi
      fi
    done
  fi

  # 3. 端口设置
  _def_bind="${CUR_BIND_PORT:-7000}"
  _def_remote="${CUR_REMOTE_PORT:-18080}"
  if [ -n "$BIND_PORT" ]; then
    valid_port "$BIND_PORT" || die "通信端口无效: ${BIND_PORT}"
  elif interactive; then
    say ""
    say "  ${C_B}第 3 步：frps 隧道端口与内部转发端口${C_0}"
    while :; do
      prompt BIND_PORT "frps 隧道通信端口（供家里 frpc 连接）" "$_def_bind"
      valid_port "$BIND_PORT" || { say "    端口需为 1-65535"; continue; }
      _ow="$(port_owner "$BIND_PORT")"
      if [ -n "$_ow" ] && [ "$_ow" != frps ]; then
        warn "端口 ${BIND_PORT} 已被 ${_ow} 占用"
        confirm "仍使用该端口？" n || continue
      fi
      break
    done
  else
    BIND_PORT="$_def_bind"
  fi

  if [ -n "$REMOTE_PORT" ]; then
    valid_port "$REMOTE_PORT" || die "转发端口无效: ${REMOTE_PORT}"
  elif interactive; then
    while :; do
      prompt REMOTE_PORT "VPS 内部转发端口（仅监听 127.0.0.1，反代转发目标）" "$_def_remote"
      valid_port "$REMOTE_PORT" || { say "    端口需为 1-65535"; continue; }
      [ "$REMOTE_PORT" != "$BIND_PORT" ] || { say "    转发端口不能与通信端口相同"; continue; }
      _ow="$(port_owner "$REMOTE_PORT")"
      if [ -n "$_ow" ] && [ "$_ow" != frps ]; then
        warn "端口 ${REMOTE_PORT} 已被 ${_ow} 占用"
        confirm "仍使用该端口？" n || continue
      fi
      break
    done
  else
    REMOTE_PORT="$_def_remote"
  fi
  [ "$REMOTE_PORT" != "$BIND_PORT" ] || die "转发端口不能与通信端口相同"

  # 4. 认证密钥
  _existing_tok="$(toml_token_get "$FRPS_CONF")"
  if [ -n "$FRP_TOKEN" ]; then
    valid_token "$FRP_TOKEN" || die "MOTELY_FRP_TOKEN 至少 8 个字符，且不能包含空白、引号或反斜杠"
  elif interactive; then
    say ""
    say "  ${C_B}第 4 步：隧道认证密钥（auth.token）${C_0}"
    while :; do
      if [ -n "$_existing_tok" ]; then
        prompt_secret _tok_in "认证密钥（直接回车沿用已有密钥）"
        [ -n "$_tok_in" ] || _tok_in="$_existing_tok"
      else
        prompt_secret _tok_in "认证密钥（直接回车自动生成随机 48 位密钥，推荐）"
        if [ -z "$_tok_in" ]; then
          FRP_TOKEN="$(gen_token)"
          GENERATED_TOKEN="$FRP_TOKEN"
          break
        fi
      fi
      if valid_token "$_tok_in"; then
        FRP_TOKEN="$_tok_in"
        break
      fi
      say "    密钥至少需要 8 个字符，且不能含空格、引号或反斜杠"
    done
  elif [ -n "$_existing_tok" ]; then
    FRP_TOKEN="$_existing_tok"
  else
    FRP_TOKEN="$(gen_token)"
    GENERATED_TOKEN="$FRP_TOKEN"
  fi

  # 5. 防火墙（绝不放行 REMOTE_PORT）
  FW_PORTS="$BIND_PORT"
  if [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ]; then
    FW_PORTS="80 443 ${BIND_PORT}"
  fi
  detect_firewall
  if [ -z "$FW_KIND" ]; then
    OPEN_FIREWALL="no"
  elif [ -z "$OPEN_FIREWALL" ]; then
    if interactive; then
      if confirm "检测到 ${FW_KIND} 已启用，是否放行 TCP 端口 ${FW_PORTS}（内部端口 ${REMOTE_PORT} 不放行）？" y; then
        OPEN_FIREWALL="yes"
      else
        OPEN_FIREWALL="no"
      fi
    else
      OPEN_FIREWALL="yes"
    fi
  fi

  # 6. 依赖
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
  if [ -n "$DEPS" ]; then
    [ -n "$PKG" ] || die "缺少 ${DEPS} 且未识别到系统包管理器，请手动安装后重试。"
    if [ -z "$INSTALL_DEPS" ]; then
      if interactive; then
        if confirm "需要安装：${DEPS}（通过 ${PKG}），是否自动安装？" y; then INSTALL_DEPS="yes"; else INSTALL_DEPS="no"; fi
      else
        INSTALL_DEPS="yes"
      fi
    fi
    [ "$INSTALL_DEPS" = yes ] || die "缺少依赖：${DEPS}"
  fi
}

# ───────────────────────────── 客户端向导 ─────────────────────────────

wizard_client() {
  if [ "$MODE" = upgrade ]; then
    SERVER_ADDR="$CUR_CLIENT_ADDR"
    BIND_PORT="${CUR_CLIENT_BIND_PORT:-7000}"
    REMOTE_PORT="${CUR_CLIENT_REMOTE_PORT:-18080}"
    LOCAL_ADDR="${CUR_LOCAL_ADDR:-127.0.0.1:8080}"
    DOMAIN="$CUR_CLIENT_DOMAIN"
    [ -n "$FRP_TOKEN" ] || FRP_TOKEN="$(toml_token_get "$FRPC_CONF")"
    [ -n "$FRP_TOKEN" ] || die "升级模式未找到现有 auth.token，请检查 ${FRPC_CONF}"
    [ -n "$WITH_MOTELY" ] || WITH_MOTELY="no"
    return 0
  fi

  # 1. 公网 VPS 地址与端口
  if [ -n "$SERVER_ADDR" ]; then
    valid_host "$SERVER_ADDR" || die "VPS 地址格式不正确: ${SERVER_ADDR}"
  elif interactive; then
    say ""
    say "  ${C_B}第 1 步：公网 VPS 连接信息${C_0}"
    while :; do
      prompt SERVER_ADDR "公网 VPS IP 或域名（勿填带 CDN 代理的域名）" "$CUR_CLIENT_ADDR"
      if [ -n "$SERVER_ADDR" ] && valid_host "$SERVER_ADDR"; then break; fi
      say "    请输入有效的 IP 或主机名"
    done
  elif [ -n "$CUR_CLIENT_ADDR" ]; then
    SERVER_ADDR="$CUR_CLIENT_ADDR"
  else
    die "请通过 --server-addr 指定公网 VPS IP 或域名"
  fi

  _def_bind="${CUR_CLIENT_BIND_PORT:-7000}"
  if [ -n "$BIND_PORT" ]; then
    valid_port "$BIND_PORT" || die "通信端口无效: ${BIND_PORT}"
  elif interactive; then
    while :; do
      prompt BIND_PORT "VPS 上 frps 通信端口" "$_def_bind"
      valid_port "$BIND_PORT" && break
      say "    端口需为 1-65535"
    done
  else
    BIND_PORT="$_def_bind"
  fi

  if ! probe_tcp "$SERVER_ADDR" "$BIND_PORT"; then
    warn "当前无法连通 ${SERVER_ADDR}:${BIND_PORT}（请确认 VPS 已运行 frps 且安全组已放行 ${BIND_PORT}）。"
  else
    ok "TCP 连通性正常：${SERVER_ADDR}:${BIND_PORT}"
  fi

  _def_remote="${CUR_CLIENT_REMOTE_PORT:-18080}"
  if [ -n "$REMOTE_PORT" ]; then
    valid_port "$REMOTE_PORT" || die "转发端口无效: ${REMOTE_PORT}"
  elif interactive; then
    while :; do
      prompt REMOTE_PORT "VPS 内部转发端口（需与服务端一致）" "$_def_remote"
      valid_port "$REMOTE_PORT" && break
      say "    端口需为 1-65535"
    done
  else
    REMOTE_PORT="$_def_remote"
  fi

  # 2. 认证密钥
  _existing_tok="$(toml_token_get "$FRPC_CONF")"
  if [ -n "$FRP_TOKEN" ]; then
    valid_token "$FRP_TOKEN" || die "MOTELY_FRP_TOKEN 格式不合法"
  elif interactive; then
    say ""
    say "  ${C_B}第 2 步：认证密钥（与 VPS 端一致）${C_0}"
    while :; do
      if [ -n "$_existing_tok" ]; then
        prompt_secret _tok_in "认证密钥（直接回车沿用已有密钥）"
        [ -n "$_tok_in" ] || _tok_in="$_existing_tok"
      else
        prompt_secret _tok_in "粘贴服务端输出的 auth.token"
      fi
      if valid_token "$_tok_in"; then
        FRP_TOKEN="$_tok_in"
        break
      fi
      say "    密钥不能为空（至少 8 个字符，无空格/引号）"
    done
  elif [ -n "$_existing_tok" ]; then
    FRP_TOKEN="$_existing_tok"
  else
    die "非交互模式请通过环境变量 MOTELY_FRP_TOKEN 传入认证密钥"
  fi

  # 3. 本地 Motely 地址与可选域名
  _def_local="${CUR_LOCAL_ADDR:-127.0.0.1:8080}"
  if [ -n "$LOCAL_ADDR" ]; then
    valid_addr "$LOCAL_ADDR" || die "本地地址格式不正确: ${LOCAL_ADDR}（示例 127.0.0.1:8080）"
  elif interactive; then
    say ""
    say "  ${C_B}第 3 步：本机 Motely 服务${C_0}"
    while :; do
      prompt LOCAL_ADDR "本机 Motely 监听地址" "$_def_local"
      valid_addr "$LOCAL_ADDR" && break
      say "    格式不正确，示例：127.0.0.1:8080"
    done
  else
    LOCAL_ADDR="$_def_local"
  fi

  if [ "$NO_DOMAIN" = true ]; then
    DOMAIN=""
  elif [ -n "$DOMAIN" ]; then
    DOMAIN="$(normalize_domain "$DOMAIN")"
    valid_domain "$DOMAIN" || die "域名格式不正确: ${DOMAIN}"
  elif interactive; then
    while :; do
      prompt _din "对外域名（可选，供同时安装 Motely 与访问验证）" "$CUR_CLIENT_DOMAIN"
      _din="$(normalize_domain "$_din")"
      if [ -z "$_din" ] || valid_domain "$_din"; then
        DOMAIN="$_din"
        break
      fi
      say "    域名格式不正确"
    done
  else
    DOMAIN="$CUR_CLIENT_DOMAIN"
  fi

  # 4. 检查本机是否已安装 Motely
  if [ -z "$WITH_MOTELY" ]; then
    if [ -x /opt/motely/bin/motely ]; then
      WITH_MOTELY="no"
    elif interactive; then
      if confirm "未检测到本机 Motely，是否顺带安装 Motely（仅监听 ${LOCAL_ADDR}，不配本地反代）？" y; then
        WITH_MOTELY="yes"
      else
        WITH_MOTELY="no"
      fi
    else
      WITH_MOTELY="no"
    fi
  fi
}

# ───────────────────────────── 下载与校验 frp ─────────────────────────────

resolve_frp_version() {
  if [ -n "$FRP_PACKAGE" ]; then
    [ -f "$FRP_PACKAGE" ] || die "未找到离线 frp 压缩包: ${FRP_PACKAGE}"
    _base="$(basename "$FRP_PACKAGE")"
    case "$_base" in
      *linux_amd64*) [ "$ARCH" = amd64 ] || die "压缩包架构 (amd64) 与本机 (${ARCH}) 不符" ;;
      *linux_arm64*) [ "$ARCH" = arm64 ] || die "压缩包架构 (arm64) 与本机 (${ARCH}) 不符" ;;
    esac
    VER="$(printf '%s' "$_base" | sed -nE 's/^frp_([0-9]+\.[0-9]+\.[0-9]+[^_]*)_linux_.+\.tar\.gz$/\1/p')"
    TAG="v${VER:-local}"
    return 0
  fi

  GH_BASE="${GH_PROXY}https://github.com/${FRP_REPO}"
  if [ -z "$FRP_VERSION" ] || [ "$FRP_VERSION" = latest ]; then
    info "查询 frp 最新版本 (${FRP_REPO})..."
    _eff="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --max-time 20 "${GH_BASE}/releases/latest" 2>/dev/null || true)"
    TAG="${_eff##*/}"
    case "$TAG" in
      v[0-9]*|[0-9]*) ;;
      *)
        TAG="$(curl -fsSL --max-time 20 "https://api.github.com/repos/${FRP_REPO}/releases/latest" 2>/dev/null \
          | sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -n 1 || true)"
        ;;
    esac
    [ -n "$TAG" ] || die "无法获取 frp 最新版本号，可用 --frp-version 指定（如 v0.72.0），国内网络可加 --github-proxy。"
  else
    case "$FRP_VERSION" in v*) TAG="$FRP_VERSION" ;; *) TAG="v${FRP_VERSION}" ;; esac
  fi
  VER="${TAG#v}"
  ASSET="frp_${VER}_linux_${ARCH}.tar.gz"
}

sha256_of() {
  if has sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif has shasum; then shasum -a 256 "$1" | awk '{print $1}'
  else printf ''
  fi
}

fetch_frp() {
  if [ -n "$FRP_PACKAGE" ]; then
    PKG_FILE="$FRP_PACKAGE"
    return 0
  fi
  _url="${GH_BASE}/releases/download/${TAG}/${ASSET}"
  _sum_url="${GH_BASE}/releases/download/${TAG}/frp_sha256_checksums.txt"
  PKG_FILE="${WORK_TMP}/${ASSET}"
  info "下载 ${ASSET}"
  if ! curl -fL --retry 3 --connect-timeout 15 --progress-bar -o "$PKG_FILE" "$_url"; then
    die "下载失败：${_url}
       国内服务器可加 --github-proxy <加速前缀>，或手工下载后通过 --frp-package 指定。"
  fi
  if curl -fsSL --retry 2 --connect-timeout 15 -o "${WORK_TMP}/checksums.txt" "$_sum_url" 2>/dev/null; then
    _expect="$(awk -v name="$ASSET" '$2 == name || $2 == "*"name {print $1; exit}' "${WORK_TMP}/checksums.txt")"
    _actual="$(sha256_of "$PKG_FILE")"
    if [ -z "$_expect" ] || [ -z "$_actual" ]; then
      warn "未匹配到校验条目，跳过 SHA256 校验"
    elif [ "$_expect" = "$_actual" ]; then
      ok "frp SHA256 校验通过"
    else
      die "frp SHA256 校验失败：期望 ${_expect}，实际 ${_actual}"
    fi
  else
    warn "未下载到校验文件，跳过 SHA256 校验"
  fi
}

extract_frp() {
  mkdir -p "${WORK_TMP}/pkg"
  tar -xzf "$PKG_FILE" -C "${WORK_TMP}/pkg"
  PKG_ROOT="$(find "${WORK_TMP}/pkg" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -n "$PKG_ROOT" ] || die "frp 压缩包解压失败"
  if [ "$ROLE" = server ] && [ ! -f "${PKG_ROOT}/frps" ]; then
    die "frp 压缩包缺少 frps"
  fi
  if [ "$ROLE" = client ] && [ ! -f "${PKG_ROOT}/frpc" ]; then
    die "frp 压缩包缺少 frpc"
  fi
}

# ───────────────────────────── 依赖安装与反代 ─────────────────────────────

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
    pkg_install epel-release || warn "EPEL 启用失败"
  fi
}

install_caddy() {
  case "$PKG" in
    apt)
      pkg_install caddy 2>/dev/null && return 0
      info "添加 Caddy 官方软件源..."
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
      caddy) install_caddy || die "Caddy 安装失败，请手动安装后重试" ;;
      nginx) pkg_install nginx || die "Nginx 安装失败" ;;
      certbot)
        case "$PKG" in dnf|yum) ensure_epel ;; esac
        pkg_install certbot python3-certbot-nginx || die "certbot 安装失败" ;;
    esac
    ok "${_dep} 已安装"
  done
}

caddy_strip_block() {
  awk 'index($0, "# BEGIN MOTELY-FRP") == 1 { skip = 1; next }
       index($0, "# END MOTELY-FRP") == 1 { skip = 0; next }
       !skip { print }' "$1"
}

apply_caddy() {
  _cb="$(caddy_bin)"
  [ -n "$_cb" ] || die "未找到 caddy 可执行文件"
  _cf="/etc/caddy/Caddyfile"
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
    printf '\n# BEGIN MOTELY-FRP (%s)\n' "$DOMAIN"
    printf '%s {\n' "$DOMAIN"
    printf '\tencode gzip zstd\n'
    printf '\trequest_body {\n\t\tmax_size 55MB\n\t}\n'
    printf '\treverse_proxy 127.0.0.1:%s {\n' "$REMOTE_PORT"
    printf '\t\theader_up X-Forwarded-Proto {scheme}\n'
    printf '\t\theader_up X-Forwarded-Host {host}\n'
    printf '\t\theader_up X-Real-IP {remote_host}\n'
    printf '\t}\n}\n'
    printf '# END MOTELY-FRP (%s)\n' "$DOMAIN"
  } > "${WORK_TMP}/Caddyfile.next"
  cat "${WORK_TMP}/Caddyfile.next" > "$_cf"

  if ! "$_cb" validate --adapter caddyfile --config "$_cf" >"${WORK_TMP}/caddy.log" 2>&1; then
    cat "${WORK_TMP}/caddy.log" >&2
    [ -n "$_bak" ] && cat "$_bak" > "$_cf"
    die "Caddyfile 校验失败，已恢复原配置"
  fi
  systemctl enable caddy >/dev/null 2>&1 || true
  if systemctl is-active --quiet caddy; then
    systemctl reload caddy || systemctl restart caddy
  else
    systemctl start caddy || die "Caddy 启动失败，请查看 journalctl -u caddy"
  fi
  [ -n "$_bak" ] && info "原 Caddyfile 已备份至 ${_bak}"
  ok "Caddy 已配置 https://${DOMAIN} -> 127.0.0.1:${REMOTE_PORT}"
}

write_nginx_conf() {
  _fullchain="/etc/letsencrypt/live/${DOMAIN}/fullchain.pem"
  _privkey="/etc/letsencrypt/live/${DOMAIN}/privkey.pem"
  _loc="    client_max_body_size 55m;

    location / {
        proxy_pass http://127.0.0.1:${REMOTE_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 120s;
    }"
  if [ -f "$_fullchain" ] && [ -f "$_privkey" ]; then
    cat > "$1" <<EOF
# 由 Motely install-frp.sh 生成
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
# 由 Motely install-frp.sh 生成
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
    _conf="/etc/nginx/sites-available/motely-frp"; _link="/etc/nginx/sites-enabled/motely-frp"
  else
    _conf="/etc/nginx/conf.d/motely-frp.conf"; _link=""
  fi
  _bak=""
  if [ -f "$_conf" ]; then
    _bak="${WORK_TMP}/motely-frp.nginx.bak"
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
      if [ -n "$EMAIL" ]; then _cb_mail="-m ${EMAIL}"; else _cb_mail="--register-unsafely-without-email"; fi
      # shellcheck disable=SC2086
      if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect $_cb_mail; then
        ok "HTTPS 证书已签发"
      else
        warn "证书申请未成功（请确认 DNS 与 80 端口放行），稍后可手动运行："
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

# ───────────────────────────── 安装落地 ─────────────────────────────

setup_user_and_dirs() {
  if ! id -u "$FRP_USER" >/dev/null 2>&1; then
    _nologin="/sbin/nologin"
    [ -x /usr/sbin/nologin ] && _nologin="/usr/sbin/nologin"
    useradd --system --no-create-home --home-dir "$INSTALL_DIR" --shell "$_nologin" "$FRP_USER"
  fi
  mkdir -p "${INSTALL_DIR}/bin" "$ETC_DIR"
  chown root:root "$INSTALL_DIR" "${INSTALL_DIR}/bin"
  chown root:"$FRP_USER" "$ETC_DIR"
  chmod 750 "$ETC_DIR"
}

install_frp_bin() {
  _bin="$1"
  info "安装 ${_bin} ${TAG} 到 ${INSTALL_DIR}/bin/..."
  install -m 755 "${PKG_ROOT}/${_bin}" "${INSTALL_DIR}/bin/${_bin}.new"
  mv -f "${INSTALL_DIR}/bin/${_bin}.new" "${INSTALL_DIR}/bin/${_bin}"
}

write_frps_toml() {
  _old_umask="$(umask)"
  umask 077
  cat > "$FRPS_CONF" <<EOF
# Motely frps 配置（由 install-frp.sh 生成，权限 640）
bindAddr = "0.0.0.0"
bindPort = ${BIND_PORT}
proxyBindAddr = "127.0.0.1"

auth.method = "token"
auth.token = "${FRP_TOKEN}"

transport.tls.force = true
transport.heartbeatTimeout = 240
# 必须与 frpc 端成对配置：两端不一致会直接连不上
transport.tcpMux = false

allowPorts = [
  { single = ${REMOTE_PORT} },
]

log.to = "console"
log.level = "info"
EOF
  umask "$_old_umask"
  chown root:"$FRP_USER" "$FRPS_CONF"
  chmod 640 "$FRPS_CONF"
  "${INSTALL_DIR}/bin/frps" verify -c "$FRPS_CONF" >/dev/null 2>&1 \
    || die "frps 配置校验失败，请检查 ${FRPS_CONF}"
  ok "frps 配置校验通过（proxyBindAddr=127.0.0.1，强制 TLS）"
}

write_frpc_toml() {
  _local_ip="${LOCAL_ADDR%:*}"
  _local_port="${LOCAL_ADDR##*:}"
  _old_umask="$(umask)"
  umask 077
  cat > "$FRPC_CONF" <<EOF
# Motely frpc 配置（由 install-frp.sh 生成，权限 640）
serverAddr = "${SERVER_ADDR}"
serverPort = ${BIND_PORT}
loginFailExit = false

auth.method = "token"
auth.token = "${FRP_TOKEN}"

transport.tls.enable = true
transport.heartbeatInterval = 30
transport.heartbeatTimeout = 240
# 必须与 frps 端成对配置：两端不一致会直接连不上
transport.tcpMux = false

log.to = "console"
log.level = "info"

[[proxies]]
name = "motely-http"
type = "tcp"
localIP = "${_local_ip}"
localPort = ${_local_port}
remotePort = ${REMOTE_PORT}
EOF
  umask "$_old_umask"
  chown root:"$FRP_USER" "$FRPC_CONF"
  chmod 640 "$FRPC_CONF"
  "${INSTALL_DIR}/bin/frpc" verify -c "$FRPC_CONF" >/dev/null 2>&1 \
    || die "frpc 配置校验失败，请检查 ${FRPC_CONF}"
  ok "frpc 配置校验通过"
}

write_systemd_unit() {
  _unit_role="$1"
  if [ "$_unit_role" = server ]; then
    _bin_name="frps"; _conf="$FRPS_CONF"; _desc="Motely frps Tunnel Server"
  else
    _bin_name="frpc"; _conf="$FRPC_CONF"; _desc="Motely frpc Tunnel Client"
  fi
  cat > "/etc/systemd/system/motely-${_bin_name}.service" <<EOF
[Unit]
Description=${_desc}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${FRP_USER}
Group=${FRP_USER}
ExecStart=${INSTALL_DIR}/bin/${_bin_name} -c ${_conf}
Restart=always
RestartSec=5s
MemoryMax=128M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true

[Install]
WantedBy=multi-user.target
EOF
}

save_install_conf() {
  if [ "$ROLE" = server ]; then
    CUR_HAS_SERVER=true
    CUR_SERVER_DOMAIN="$DOMAIN"
    CUR_SERVER_PROXY="$PROXY"
    CUR_SERVER_CERTBOT="$CERTBOT"
    CUR_SERVER_EMAIL="$EMAIL"
    CUR_BIND_PORT="$BIND_PORT"
    CUR_REMOTE_PORT="$REMOTE_PORT"
  else
    CUR_HAS_CLIENT=true
    CUR_CLIENT_ADDR="$SERVER_ADDR"
    CUR_CLIENT_BIND_PORT="$BIND_PORT"
    CUR_CLIENT_REMOTE_PORT="$REMOTE_PORT"
    CUR_LOCAL_ADDR="$LOCAL_ADDR"
    CUR_CLIENT_DOMAIN="$DOMAIN"
  fi
  cat > "$INSTALL_CONF" <<EOF
# 由 install-frp.sh 生成（仅记录非敏感安装参数，不含密钥）
INSTALL_DIR=${INSTALL_DIR}
FRP_VERSION=${VER}
GITHUB_PROXY=${GH_PROXY}
HAS_SERVER=${CUR_HAS_SERVER}
SERVER_DOMAIN=${CUR_SERVER_DOMAIN}
SERVER_PROXY=${CUR_SERVER_PROXY}
SERVER_CERTBOT=${CUR_SERVER_CERTBOT}
SERVER_EMAIL=${CUR_SERVER_EMAIL}
BIND_PORT=${CUR_BIND_PORT}
REMOTE_PORT=${CUR_REMOTE_PORT}
HAS_CLIENT=${CUR_HAS_CLIENT}
CLIENT_ADDR=${CUR_CLIENT_ADDR}
CLIENT_BIND_PORT=${CUR_CLIENT_BIND_PORT}
CLIENT_REMOTE_PORT=${CUR_CLIENT_REMOTE_PORT}
LOCAL_ADDR=${CUR_LOCAL_ADDR}
CLIENT_DOMAIN=${CUR_CLIENT_DOMAIN}
EOF
  chmod 644 "$INSTALL_CONF"
}

maybe_install_motely() {
  [ "$WITH_MOTELY" = yes ] || return 0
  if [ -x /opt/motely/bin/motely ]; then
    ok "本机已安装 Motely，跳过"
    return 0
  fi
  _mi_script=""
  if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/install.sh" ]; then
    _mi_script="${SCRIPT_DIR}/install.sh"
  else
    _mi_script="${WORK_TMP}/motely-install.sh"
    info "下载 Motely 安装脚本..."
    curl -fsSL --retry 2 --connect-timeout 15 \
      "${GH_PROXY}${MOTELY_INSTALL_URL}" -o "$_mi_script" \
      || die "下载 Motely 安装脚本失败，可稍后手动执行：curl -fsSL ${MOTELY_INSTALL_URL} | sudo sh"
  fi
  info "开始安装 Motely（仅本地监听 ${LOCAL_ADDR}）..."
  set -- install --proxy none --addr "$LOCAL_ADDR"
  if [ -n "$DOMAIN" ]; then set -- "$@" --domain "$DOMAIN"; else set -- "$@" --no-domain; fi
  [ -n "$GH_PROXY" ] && set -- "$@" --github-proxy "$GH_PROXY"
  [ "$ASSUME_YES" = true ] && set -- "$@" -y
  if interactive; then
    sh "$_mi_script" "$@" </dev/tty || die "Motely 安装失败"
  else
    sh "$_mi_script" "$@" || die "Motely 安装失败"
  fi
}

summary_row() {
  printf '  %s%s%s  %s\n' "$C_D" "$1" "$C_0" "$2" >&2
}

show_summary() {
  printf '\n%s部署计划（frp %s）%s\n' "$C_B" "$([ "$ROLE" = server ] && printf '服务端 / 公网 VPS' || printf '客户端 / 家庭内网')" "$C_0" >&2
  summary_row "系统环境" "${OS_NAME}（${ARCH}）"
  summary_row "frp 版本" "${TAG}${CUR_FRP_VER:+（当前 ${CUR_FRP_VER}）}"
  summary_row "安装目录" "$INSTALL_DIR"
  if [ "$ROLE" = server ]; then
    summary_row "访问域名" "${DOMAIN:-（未设置）}"
    summary_row "反向代理" "${PROXY} -> 127.0.0.1:${REMOTE_PORT}"
    summary_row "通信端口" "$BIND_PORT"
    [ "$OPEN_FIREWALL" = yes ] && summary_row "防火墙　" "${FW_KIND} 放行 ${FW_PORTS}"
    [ -n "$DEPS" ] && summary_row "安装依赖" "$DEPS"
  else
    summary_row "服务端　" "${SERVER_ADDR}:${BIND_PORT}"
    summary_row "映射关系" "本地 ${LOCAL_ADDR} -> VPS 127.0.0.1:${REMOTE_PORT}"
    summary_row "安装Motely" "$([ "$WITH_MOTELY" = yes ] && printf '是' || printf '否')"
  fi
  printf '\n' >&2
  if interactive && ! confirm "确认开始部署？" y; then
    info "已取消，未做任何修改。"
    exit 0
  fi
}

do_server_install() {
  WORK_TMP="$(mktemp -d /tmp/motely-frp.XXXXXX)"
  install_deps
  fetch_frp
  extract_frp
  setup_user_and_dirs
  install_frp_bin frps
  write_frps_toml
  write_systemd_unit server

  info "启动 motely-frps 服务..."
  systemctl daemon-reload
  systemctl enable motely-frps >/dev/null 2>&1
  systemctl restart motely-frps
  sleep 1
  if ! systemctl is-active --quiet motely-frps; then
    journalctl -u motely-frps -n 30 --no-pager >&2 || true
    die "motely-frps 启动失败"
  fi
  ok "motely-frps 运行中（通信端口 ${BIND_PORT}，回环端口 127.0.0.1:${REMOTE_PORT}）"

  if [ "$PROXY_APPLY" = true ]; then
    case "$PROXY" in
      caddy) apply_caddy ;;
      nginx) apply_nginx ;;
    esac
  fi
  apply_firewall
  save_install_conf

  _pub_ip="$(get_public_ip)"
  _vps_host="${_pub_ip:-<VPS公网IP>}"
  printf '\n%s━━━━━━━━━━━━━━━━━━ VPS 服务端部署完成 ━━━━━━━━━━━━━━━━━━%s\n' "$C_G" "$C_0" >&2
  summary_row "frp 版本" "$("$INSTALL_DIR/bin/frps" --version 2>/dev/null | head -n 1)"
  summary_row "公网地址" "${DOMAIN:+https://${DOMAIN}（反代至 127.0.0.1:${REMOTE_PORT}）}"
  summary_row "安全组　" "请确认云服务器安全组已放行 TCP 80、443、${BIND_PORT}（切勿放行 ${REMOTE_PORT}）"
  if [ -n "$GENERATED_TOKEN" ]; then
    printf '\n  %s自动生成的认证密钥（auth.token，请保存并用于家里电脑）：%s\n' "$C_Y" "$C_0" >&2
    printf '  %s%s%s\n' "$C_B" "$GENERATED_TOKEN" "$C_0" >&2
  fi
  printf '\n  下一步：在家里内网 Linux 电脑执行以下命令连接此 VPS：\n' >&2
  if [ -n "$GENERATED_TOKEN" ]; then
    printf "  %scurl -fsSL %s | sudo env MOTELY_FRP_TOKEN='%s' sh -s -- --role client --server-addr %s --bind-port %s --remote-port %s%s%s\n" \
      "$C_C" "$SCRIPT_URL" "$GENERATED_TOKEN" "$_vps_host" "$BIND_PORT" "$REMOTE_PORT" \
      "${DOMAIN:+ --domain ${DOMAIN}}" "$C_0" >&2
  else
    printf '  %scurl -fsSL %s | sudo sh -s -- --role client --server-addr %s --bind-port %s --remote-port %s%s%s\n' \
      "$C_C" "$SCRIPT_URL" "$_vps_host" "$BIND_PORT" "$REMOTE_PORT" \
      "${DOMAIN:+ --domain ${DOMAIN}}" "$C_0" >&2
  fi
  printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n\n' "$C_G" "$C_0" >&2
}

do_client_install() {
  WORK_TMP="$(mktemp -d /tmp/motely-frp.XXXXXX)"
  maybe_install_motely
  fetch_frp
  extract_frp
  setup_user_and_dirs
  install_frp_bin frpc
  write_frpc_toml
  write_systemd_unit client

  info "启动 motely-frpc 服务..."
  systemctl daemon-reload
  systemctl enable motely-frpc >/dev/null 2>&1
  _start_ts="$(date '+%Y-%m-%d %H:%M:%S')"
  systemctl restart motely-frpc

  _ok_tunnel=false
  _i=0
  while [ "$_i" -lt 20 ]; do
    if journalctl -u motely-frpc --since "$_start_ts" --no-pager -o cat 2>/dev/null | grep -q "start proxy success"; then
      _ok_tunnel=true
      break
    fi
    sleep 0.5
    _i=$((_i + 1))
  done

  if ! systemctl is-active --quiet motely-frpc; then
    journalctl -u motely-frpc -n 30 --no-pager >&2 || true
    die "motely-frpc 进程未保持运行"
  fi
  if [ "$_ok_tunnel" = true ]; then
    ok "TLS 穿透隧道已建立：本机 ${LOCAL_ADDR} ◄─TLS─► ${SERVER_ADDR} (127.0.0.1:${REMOTE_PORT})"
  else
    warn "motely-frpc 已启动，但 10 秒内未检测到注册成功日志（常见原因：VPS 未放行 ${BIND_PORT} 或 auth.token 不一致）。"
    warn "请执行 journalctl -u motely-frpc -n 30 --no-pager 查看连接详情。"
  fi
  save_install_conf

  if [ -n "$DOMAIN" ]; then
    if curl -fsS --max-time 6 "https://${DOMAIN}/api/health" >/dev/null 2>&1; then
      ok "公网端到端探测通过：https://${DOMAIN}/api/health"
    else
      warn "暂未通过 https://${DOMAIN}/api/health 连通（可能是 DNS/证书尚在签发，或本机 Motely 未启动）。"
    fi
  fi

  printf '\n%s━━━━━━━━━━━━━━━━━━ 客户端部署完成 ━━━━━━━━━━━━━━━━━━%s\n' "$C_G" "$C_0" >&2
  summary_row "frp 版本" "$("$INSTALL_DIR/bin/frpc" --version 2>/dev/null | head -n 1)"
  summary_row "映射关系" "本地 ${LOCAL_ADDR} -> VPS 127.0.0.1:${REMOTE_PORT}"
  [ -n "$DOMAIN" ] && summary_row "公网访问" "https://${DOMAIN}"
  printf '\n  常用命令：\n' >&2
  printf '    systemctl status motely-frpc     查看隧道状态\n' >&2
  printf '    journalctl -u motely-frpc -f     查看隧道日志\n' >&2
  printf '    curl -fsSL %s | sudo sh -s -- status      查看配置概览\n' "$SCRIPT_URL" >&2
  printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n\n' "$C_G" "$C_0" >&2
}

# ───────────────────────────── 状态 / 卸载 ─────────────────────────────

do_status() {
  if [ "$CUR_HAS_SERVER" = false ] && [ "$CUR_HAS_CLIENT" = false ]; then
    info "未检测到已部署的 motely-frp。"
    return 0
  fi
  printf '\n%sMotely frp 状态%s\n' "$C_B" "$C_0" >&2
  summary_row "frp 版本" "${CUR_FRP_VER:-未知}"
  if [ "$CUR_HAS_SERVER" = true ]; then
    summary_row "服务端　" "$(systemctl is-active motely-frps 2>/dev/null || true)（通信端口 ${CUR_BIND_PORT:-?} -> 127.0.0.1:${CUR_REMOTE_PORT:-?}）"
    [ -n "$CUR_SERVER_DOMAIN" ] && summary_row "反代域名" "https://${CUR_SERVER_DOMAIN}（${CUR_SERVER_PROXY:-none}）"
  fi
  if [ "$CUR_HAS_CLIENT" = true ]; then
    summary_row "客户端　" "$(systemctl is-active motely-frpc 2>/dev/null || true)（${CUR_LOCAL_ADDR:-?} -> ${CUR_CLIENT_ADDR:-?}:${CUR_CLIENT_BIND_PORT:-?} -> ${CUR_CLIENT_REMOTE_PORT:-?}）"
  fi
  printf '\n' >&2
}

do_uninstall() {
  if [ "$CUR_HAS_SERVER" = false ] && [ "$CUR_HAS_CLIENT" = false ] \
    && [ ! -f /etc/systemd/system/motely-frps.service ] && [ ! -f /etc/systemd/system/motely-frpc.service ]; then
    info "未检测到已部署的 motely-frp，无需卸载。"
    return 0
  fi

  _rm_server=false; _rm_client=false
  if [ -n "$ROLE" ]; then
    if [ "$ROLE" = server ]; then _rm_server=true; else _rm_client=true; fi
  else
    [ "$CUR_HAS_SERVER" = true ] || [ -f /etc/systemd/system/motely-frps.service ] && _rm_server=true
    [ "$CUR_HAS_CLIENT" = true ] || [ -f /etc/systemd/system/motely-frpc.service ] && _rm_client=true
  fi

  printf '\n%s即将卸载 Motely frp%s\n' "$C_B" "$C_0" >&2
  [ "$_rm_server" = true ] && summary_row "服务端　" "停止并移除 motely-frps、反向代理站点与 frps.toml"
  [ "$_rm_client" = true ] && summary_row "客户端　" "停止并移除 motely-frpc 与 frpc.toml（保留 Motely 数据）"
  printf '\n' >&2

  if interactive; then
    confirm "确认卸载？" n || { info "已取消"; return 0; }
  elif [ "$ASSUME_YES" = false ]; then
    die "非交互模式卸载需要加 -y 确认"
  fi

  WORK_TMP="$(mktemp -d /tmp/motely-frp.XXXXXX)"
  if [ "$_rm_server" = true ]; then
    systemctl disable --now motely-frps.service >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/motely-frps.service "$FRPS_CONF" "${INSTALL_DIR}/bin/frps"
    CUR_HAS_SERVER=false
    if [ -f /etc/caddy/Caddyfile ] && grep -q '^# BEGIN MOTELY-FRP' /etc/caddy/Caddyfile; then
      _bak="/etc/caddy/Caddyfile.bak.$(date +%Y%m%d-%H%M%S)"
      cp -p /etc/caddy/Caddyfile "$_bak"
      caddy_strip_block "$_bak" > "${WORK_TMP}/Caddyfile.next"
      cat "${WORK_TMP}/Caddyfile.next" > /etc/caddy/Caddyfile
      _cb="$(caddy_bin)"
      if [ -n "$_cb" ] && ! "$_cb" validate --adapter caddyfile --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
        cat "$_bak" > /etc/caddy/Caddyfile
        warn "移除后 Caddyfile 校验失败，已恢复原文件"
      else
        systemctl reload caddy >/dev/null 2>&1 || true
      fi
    fi
    for _nc in /etc/nginx/sites-enabled/motely-frp /etc/nginx/sites-available/motely-frp /etc/nginx/conf.d/motely-frp.conf; do
      if [ -e "$_nc" ] || [ -L "$_nc" ]; then rm -f "$_nc"; _ng_changed=true; fi
    done
    if [ "${_ng_changed:-false}" = true ] && has nginx && nginx -t >/dev/null 2>&1; then
      systemctl reload nginx >/dev/null 2>&1 || true
    fi
  fi

  if [ "$_rm_client" = true ]; then
    systemctl disable --now motely-frpc.service >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/motely-frpc.service "$FRPC_CONF" "${INSTALL_DIR}/bin/frpc"
    CUR_HAS_CLIENT=false
  fi
  systemctl daemon-reload

  if [ "$CUR_HAS_SERVER" = false ] && [ "$CUR_HAS_CLIENT" = false ]; then
    safe_rm "$INSTALL_DIR"
    safe_rm "$ETC_DIR"
    userdel "$FRP_USER" >/dev/null 2>&1 || true
  else
    ROLE="$( [ "$CUR_HAS_SERVER" = true ] && printf server || printf client )"
    save_install_conf
  fi
  ok "Motely frp 卸载完成。"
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
    uninstall) do_uninstall; return 0 ;;
  esac

  decide_role_and_mode
  case "$MODE" in
    status) do_status; return 0 ;;
    uninstall) do_uninstall; return 0 ;;
  esac

  if [ "$ROLE" = server ]; then
    wizard_server
  else
    wizard_client
  fi

  resolve_frp_version
  if [ "$MODE" = upgrade ] && [ -z "$FRP_PACKAGE" ] && [ -n "$CUR_FRP_VER" ] && [ "$CUR_FRP_VER" = "$VER" ]; then
    if interactive; then
      confirm "frp 当前已是最新版本 ${TAG}，是否仍要重新安装？" n || { ok "已是最新版本，无需升级。"; return 0; }
    else
      ok "frp 当前已是最新版本 ${TAG}，无需升级。"
      return 0
    fi
  fi

  show_summary
  if [ "$ROLE" = server ]; then
    do_server_install
  else
    do_client_install
  fi
}

main "$@"
