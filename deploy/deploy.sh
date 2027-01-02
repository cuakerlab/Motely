#!/usr/bin/env bash
set -euo pipefail

# Motely 一键更新与部署（macOS / launchd）
#
# 一条命令完成全流程：拉取最新代码 → 构建 → 签名 → 部署 → 重启 → 健康检查 → 失败自动回滚
#
# 用法:
#   ./deploy/deploy.sh              # 拉取远端最新代码并升级部署
#   ./deploy/deploy.sh --local      # 用本地已有代码重新构建并部署（不拉取）
#   ./deploy/deploy.sh --backup-only # 只做一次数据备份后退出
#   ./deploy/deploy.sh --status     # 查看当前版本与运行状态
#   ./deploy/deploy.sh --install    # 安装为全局命令 motely-deploy（免 sudo）
#   ./deploy/deploy.sh --help       # 显示帮助
#
# 安装为全局命令（推荐，之后任意目录都能执行）：
#   ./deploy/deploy.sh --install
#   之后直接：motely-deploy
#
# 环境变量:
#   MOTELY_DATA_DIR   数据目录（默认 /data/Motely）
#   MOTELY_REPO_DIR   代码仓库目录（默认本脚本所在仓库）
#   MOTELY_ADDR       监听地址（默认 127.0.0.1:8080）
#   MOTELY_SKIP_BACKUP=1  跳过数据备份（不建议）

SCRIPT_ORIG="${BASH_SOURCE[0]}"
# 统一转为绝对路径后再解析符号链接，
# 保证从任意目录（含相对路径调用）都能正确定位脚本与仓库
SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
while [ -L "$SCRIPT_PATH" ]; do
  _target="$(readlink "$SCRIPT_PATH")"
  case "$_target" in
    /*) SCRIPT_PATH="$_target" ;;
    *)  SCRIPT_PATH="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)/$_target" ;;
  esac
done
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"

REPO="${MOTELY_REPO_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
DATA="${MOTELY_DATA_DIR:-/data/Motely}"
BIN="${DATA}/bin"
ADDR="${MOTELY_ADDR:-127.0.0.1:8080}"

# 签名身份（与现有部署保持一致；没有签名 keychain 时自动跳过）
KC="${MOTELY_KEYCHAIN:-$HOME/Library/Keychains/motely-signing.keychain-db}"
IDENT="${MOTELY_SIGN_IDENTITY:-Motely Local Signing}"
APPID="${MOTELY_BUNDLE_ID:-com.motely.server}"
LABEL="${MOTELY_LAUNCHD_LABEL:-space.aiepoch.motely}"

BACKUP_ROOT="$HOME/Library/Application Support/motely/backups"
TS="$(date +%Y%m%d-%H%M%S)"

log()  { printf '\033[36m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[32m✔\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[警告]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[31m✘\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '3,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# 安装为全局命令（无需 sudo，装到 ~/.local/bin）
install_self() {
  local target_dir="${1:-$HOME/.local/bin}"
  local target="$target_dir/motely-deploy"
  mkdir -p "$target_dir" || fail "无法创建目录：$target_dir"
  # 用解析后的绝对路径创建软链，确保从任意目录调用都能定位到脚本与仓库
  ln -sf "$SCRIPT_PATH" "$target" || fail "创建软链失败：$target"
  ok "已安装全局命令：$target"
  case ":$PATH:" in
    *":$target_dir:"*) echo "  现在可在任意目录直接执行：motely-deploy" ;;
    *) echo "  注意：$target_dir 不在 PATH 中，请加入 shell 配置：" ; echo "    export PATH=\"\$PATH:$target_dir\"" ;;
  esac
}

# ───────────────────────────── 公共检查 ─────────────────────────────

require_env() {
  [ "$(uname -s)" = "Darwin" ] || fail "本脚本仅适用于 macOS。"
  command -v git >/dev/null 2>&1 || fail "未找到 git。"
  command -v cargo >/dev/null 2>&1 || fail "未找到 cargo（请先安装 Rust 工具链）。"
  command -v npm  >/dev/null 2>&1 || fail "未找到 npm（请先安装 Node.js）。"
  [ -d "$REPO/.git" ] || fail "代码仓库不存在或不是 Git 仓库：$REPO"
  [ -x "$BIN/motely" ] || fail "未检测到已安装的 Motely（$BIN/motely），请先完成首次部署。"
}

current_version() {
  "$BIN/motely" --version 2>/dev/null | awk '{print $NF}' || echo "unknown"
}

show_status() {
  log "Motely 运行状态"
  printf '  安装目录: %s\n' "$DATA" >&2
  printf '  当前版本: %s\n' "$(current_version)" >&2
  printf '  仓库目录: %s\n' "$REPO" >&2
  printf '  代码分支: %s\n' "$(git -C "$REPO" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '-')" >&2
  if curl -sf --max-time 4 "http://$ADDR/api/health" >/dev/null 2>&1; then
    printf '  健康检查: \033[32m通过\033[0m (%s)\n' "$(curl -s --max-time 4 "http://$ADDR/api/health")" >&2
  else
    printf '  健康检查: \033[31m失败\033[0m\n' >&2
  fi
}

# ───────────────────────────── 数据备份 ─────────────────────────────

backup() {
  local dir="$BACKUP_ROOT/$TS"
  mkdir -p "$dir"
  # 用 motely 自带的备份命令生成一致性快照（包含数据库与全部加密附件）
  MOTELY_DATA_DIR="$DATA" "$BIN/motely" backup --out "$dir" >/dev/null \
    || fail "备份命令执行失败，终止升级。"
  cp -p "$DATA/storage.key" "$dir/storage.key"
  [ -d "$DATA/attachments" ] && cp -Rp "$DATA/attachments" "$dir/attachments"
  chmod -R go-rwx "$dir"
  # 备份必须包含数据库快照与存储密钥，否则视为失败
  ls "$dir"/*.db >/dev/null 2>&1 && [ -s "$dir/storage.key" ] || fail "备份不完整，终止升级"
  ok "数据已备份：$dir"
}

# ───────────────────────────── 拉取代码 ─────────────────────────────

# 拉取代码。
# 不直接依赖 `git pull` 的退出码：
#   - 代码已是最新时，pull 有时仍会非零退出（FETCH_HEAD 被并发覆盖、
#     跟踪分支缺失等），此时不应中断部署；
#   - 只有真正「无法快进到远端」或「工作区有冲突」才需要中止。
# 判定依据是与远端的实际提交差异。
pull_code() {
  log "拉取最新代码"
  cd "$REPO"

  local before
  before="$(git rev-parse HEAD)"

  # fetch 失败不致命，后续用本地已有引用判断
  git fetch --all --prune --force >/dev/null 2>&1 \
    || warn "git fetch 失败，改用本地已有引用判断差异"

  # 与远端的差异：0 表示已是最新
  local behind=0
  if git rev-parse --verify origin/main >/dev/null 2>&1; then
    behind="$(git rev-list --count HEAD..origin/main 2>/dev/null || echo 0)"
  fi

  if [ "${behind:-0}" -eq 0 ]; then
    ok "代码已是最新（$(git log --oneline -1)）"
    return 0
  fi

  # 工作区有未提交改动时，快进可能覆盖本地修改 —— 先确认能否安全快进
  if ! git diff --quiet 2>/dev/null || ! git diff --cached --quiet 2>/dev/null; then
    fail "本地有未提交的改动，无法安全快进到最新代码。请先提交或 stash 后再执行。"
  fi

  # 用 merge-base 判断能否快进（无分叉则可以）
  if ! git merge-base --is-ancestor HEAD origin/main 2>/dev/null; then
    fail "本地与远端已分叉（本地有远端没有的提交）。请先处理后再执行。"
  fi

  if ! git merge --ff-only origin/main >/dev/null 2>&1; then
    fail "快进到最新代码失败：$(git log --oneline -1 origin/main 2>/dev/null || echo '未知')"
  fi

  local after
  after="$(git rev-parse HEAD)"
  if [ "$before" != "$after" ]; then
    ok "代码已更新：$(git log --oneline -1)"
  else
    ok "代码已是最新（$(git log --oneline -1)）"
  fi
}

# ───────────────────────────── 构建 ─────────────────────────────

build() {
  cd "$REPO"
  mkdir -p .cargo-home
  printf '[net]\ngit-fetch-with-cli = true\n' > .cargo-home/config.toml

  log "构建前端"
  ( cd web && npm_config_cache=/tmp/motely-npm-cache npm ci --no-audit --no-fund >/dev/null 2>&1 \
    && npm_config_cache=/tmp/motely-npm-cache npm run build >/dev/null 2>&1 ) \
    || fail "前端构建失败"

  log "构建服务端"
  CARGO_HOME="$REPO/.cargo-home" cargo build --release --bin motely || fail "服务端构建失败"
}

sign() {
  SIGNED=/tmp/motely-unsigned
  cp "$REPO/target/release/motely" "$SIGNED"
  if [ -f "$KC" ]; then
    log "代码签名（固定身份 ${APPID}）"
    /usr/bin/codesign --force --identifier "$APPID" --sign "$IDENT" --keychain "$KC" "$SIGNED" 2>/dev/null
    /usr/bin/codesign --verify --strict "$SIGNED" || fail "签名校验失败"
  else
    warn "未找到签名 keychain（$KC），跳过签名"
  fi
}

# ───────────────────────────── 部署与重启 ─────────────────────────────

deploy() {
  log "部署到 $DATA"
  install -m 755 "$SIGNED" "$BIN/motely.new"
  cp -p "$BIN/motely" "$BIN/motely.prev.bak"
  mv -f "$BIN/motely.new" "$BIN/motely"
  rm -rf "$DATA/web/dist.new"
  cp -R "$REPO/web/dist" "$DATA/web/dist.new"
  rm -rf "$DATA/web/dist"
  mv "$DATA/web/dist.new" "$DATA/web/dist"

  log "重启服务"
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
}

verify() {
  local healthy=false
  for _ in $(seq 1 15); do
    sleep 2
    if curl -sf --max-time 4 "http://$ADDR/api/health" >/dev/null 2>&1; then
      healthy=true
      break
    fi
  done

  if [ "$healthy" = true ]; then
    ok "部署完成：$(curl -s --max-time 4 "http://$ADDR/api/health")"
    rm -rf "$REPO/.cargo-home" "$SIGNED"
    echo "  如 macOS 弹出访问授权（仅签名变更后首次），点一次「允许」即可。"
    return 0
  fi

  warn "健康检查失败，正在回滚到上一版本…"
  cp -p "$BIN/motely.prev.bak" "$BIN/motely"
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
  fail "已回滚到 $(current_version)。请检查日志：tail -50 ~/Library/Logs/motely/motely.log"
}

# ───────────────────────────── 主流程 ─────────────────────────────

main() {
  local mode="pull"
  case "${1:-}" in
    --local) mode="local" ;;
    --backup-only) mode="backup" ;;
    --status) mode="status" ;;
    --install) mode="install" ;;
    -h|--help) usage; exit 0 ;;
    "") ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac

  if [ "$mode" = "install" ]; then
    install_self "${2:-}"
    exit 0
  fi

  require_env

  if [ "$mode" = "status" ]; then
    show_status
    exit 0
  fi

  if [ "$mode" = "backup" ]; then
    backup
    exit 0
  fi

  local old_version
  old_version="$(current_version)"
  echo "当前版本：${old_version}"
  echo

  if [ "${MOTELY_SKIP_BACKUP:-0}" != "1" ]; then
    backup
  else
    warn "已跳过数据备份（MOTELY_SKIP_BACKUP=1）"
  fi

  [ "$mode" = "pull" ] && pull_code
  build
  sign
  deploy
  verify
}

main "$@"
