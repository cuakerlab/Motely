#!/usr/bin/env bash
set -euo pipefail

# Motely 本机一键更新（macOS / launchd 部署）
#
# 与服务器端的 deploy/update.sh 相对应，覆盖 Mac mini 这类「本机既是开发机又是部署机」的场景。
# 流程：备份数据 → 拉取代码 → 构建前端与二进制 → 代码签名 → 替换并重启 → 健康检查（失败自动回滚）
#
# 用法:
#   ./deploy/update-mac.sh              # 完整升级
#   ./deploy/update-mac.sh --backup-only # 只做一次数据备份
#   ./deploy/update-mac.sh --no-pull     # 跳过 git pull（本地已有目标代码时使用）
#
# 环境变量:
#   MOTELY_DATA_DIR   数据目录（默认 /data/Motely）
#   MOTELY_REPO_DIR   代码仓库目录（默认本脚本所在仓库）
#   MOTELY_ADDR       监听地址（默认 127.0.0.1:8080）

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${MOTELY_REPO_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
DATA="${MOTELY_DATA_DIR:-/data/Motely}"
BIN="${DATA}/bin"
ADDR="${MOTELY_ADDR:-127.0.0.1:8080}"

# 签名身份（与现有部署保持一致；无签名需求时可跳过）
KC="${MOTELY_KEYCHAIN:-$HOME/Library/Keychains/motely-signing.keychain-db}"
IDENT="${MOTELY_SIGN_IDENTITY:-Motely Local Signing}"
APPID="${MOTELY_BUNDLE_ID:-com.motely.server}"
LABEL="${MOTELY_LAUNCHD_LABEL:-space.aiepoch.motely}"

BACKUP_ROOT="$HOME/Library/Application Support/motely/backups"
TS="$(date +%Y%m%d-%H%M%S)"

log()  { printf '==> %s\n' "$*"; }
ok()   { printf '✔ %s\n' "$*"; }
fail() { printf '✘ %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "本脚本仅适用于 macOS。"

backup() {
  local dir="$BACKUP_ROOT/$TS"
  mkdir -p "$dir"
  # 用 motely 自带的备份命令生成一致性快照（包含数据库与全部加密附件）
  MOTELY_DATA_DIR="$DATA" "$BIN/motely" backup --out "$dir" >/dev/null
  cp -p "$DATA/storage.key" "$dir/storage.key"
  [ -d "$DATA/attachments" ] && cp -Rp "$DATA/attachments" "$dir/attachments"
  chmod -R go-rwx "$dir"
  # 备份必须包含数据库快照与存储密钥，否则视为失败
  ls "$dir"/*.db >/dev/null 2>&1 && [ -s "$dir/storage.key" ] || fail "备份不完整，终止升级"
  ok "数据已备份：$dir"
}

if [ "${1:-}" = "--backup-only" ]; then
  backup
  exit 0
fi

SKIP_PULL=false
[ "${1:-}" = "--no-pull" ] && SKIP_PULL=true

backup

cd "$REPO"

if [ "$SKIP_PULL" = false ]; then
  log "拉取最新代码"
  git fetch --all --prune
  git pull --ff-only
fi

mkdir -p .cargo-home
printf '[net]\ngit-fetch-with-cli = true\n' > .cargo-home/config.toml

log "构建前端"
( cd web && npm_config_cache=/tmp/motely-npm-cache npm ci --no-audit --no-fund >/dev/null 2>&1 \
  && npm_config_cache=/tmp/motely-npm-cache npm run build >/dev/null 2>&1 ) \
  || fail "前端构建失败"

log "构建服务端"
CARGO_HOME="$REPO/.cargo-home" cargo build --release --bin motely || fail "服务端构建失败"

# 有签名 keychain 时执行签名；没有则跳过（未签名二进制仍可运行）
SIGNED=/tmp/motely-unsigned
cp target/release/motely "$SIGNED"
if [ -f "$KC" ]; then
  log "签名（固定身份 ${APPID}）"
  /usr/bin/codesign --force --identifier "$APPID" --sign "$IDENT" --keychain "$KC" "$SIGNED" 2>/dev/null
  /usr/bin/codesign --verify --strict "$SIGNED" || fail "签名校验失败"
else
  log "未找到签名 keychain，跳过签名"
fi

log "部署"
install -m 755 "$SIGNED" "$BIN/motely.new"
cp -p "$BIN/motely" "$BIN/motely.prev.bak"
mv -f "$BIN/motely.new" "$BIN/motely"
rm -rf "$DATA/web/dist.new"
cp -R web/dist "$DATA/web/dist.new"
rm -rf "$DATA/web/dist"
mv "$DATA/web/dist.new" "$DATA/web/dist"

log "重启服务"
launchctl kickstart -k "gui/$(id -u)/$LABEL"

healthy=false
for _ in $(seq 1 15); do
  sleep 2
  if curl -sf --max-time 4 "http://$ADDR/api/health" >/dev/null 2>&1; then
    healthy=true
    break
  fi
done

if [ "$healthy" = true ]; then
  ok "升级完成：$(curl -s --max-time 4 "http://$ADDR/api/health")"
  rm -rf .cargo-home "$SIGNED"
  echo "提示：若 macOS 弹出访问授权（仅签名变更后首次），点一次「允许」即可。"
else
  fail "健康检查失败，正在回滚到上一版本…"
  cp -p "$BIN/motely.prev.bak" "$BIN/motely"
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
  exit 1
fi
