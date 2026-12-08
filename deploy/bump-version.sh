#!/usr/bin/env bash
set -euo pipefail

# Motely 版本号统一管理
#
# 项目中多个地方都记录了版本号，手工修改容易遗漏：
#   Cargo.toml                      workspace.package.version（服务端 / CLI）
#   web/package.json                前端
#   apps/client/package.json        桌面客户端
#   apps/client/src-tauri/Cargo.toml
#   apps/client/src-tauri/tauri.conf.json
#   apps/harmony/AppScope/app.json5  鸿蒙客户端（versionName + versionCode）
#
# 用法:
#   ./deploy/bump-version.sh                 # 显示当前版本
#   ./deploy/bump-version.sh 0.1.2           # 统一设置为 0.1.2
#   ./deploy/bump-version.sh patch           # 自增补丁号 0.1.1 -> 0.1.2
#   ./deploy/bump-version.sh minor           # 自增次版本号 0.1.1 -> 0.2.0
#   ./deploy/bump-version.sh major           # 自增主版本号 0.1.1 -> 1.0.0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "$ROOT_DIR"

current_version() {
  sed -nE 's/^version = "([^"]+)"/\1/p' Cargo.toml | head -n 1
}

set_version() {
  _v="$1"

  # Cargo workspace（服务端 / CLI）
  python3 - "$_v" <<'PY'
import re, sys
v = sys.argv[1]
p = "Cargo.toml"
s = open(p, encoding="utf-8").read()
s = re.sub(r'(?m)^version = "[^"]+"', f'version = "{v}"', s, count=1)
open(p, "w", encoding="utf-8").write(s)
PY

  # web/package.json
  python3 - "$_v" <<'PY'
import json, sys, re
v = sys.argv[1]
for p in ("web/package.json", "apps/client/package.json"):
    s = open(p, encoding="utf-8").read()
    s = re.sub(r'("version"\s*:\s*")[^"]+(")', rf'\g<1>{v}\g<2>', s, count=1)
    open(p, "w", encoding="utf-8").write(s)
PY

  # apps/client/src-tauri/Cargo.toml
  python3 - "$_v" <<'PY'
import re, sys
v = sys.argv[1]
p = "apps/client/src-tauri/Cargo.toml"
s = open(p, encoding="utf-8").read()
s = re.sub(r'(?m)^version = "[^"]+"', f'version = "{v}"', s, count=1)
open(p, "w", encoding="utf-8").write(s)
PY

  # apps/client/src-tauri/tauri.conf.json
  python3 - "$_v" <<'PY'
import re, sys
v = sys.argv[1]
p = "apps/client/src-tauri/tauri.conf.json"
s = open(p, encoding="utf-8").read()
s = re.sub(r'("version"\s*:\s*")[^"]+(")', rf'\g<1>{v}\g<2>', s, count=1)
open(p, "w", encoding="utf-8").write(s)
PY

  # apps/harmony/AppScope/app.json5（versionName + versionCode）
  python3 - "$_v" <<'PY'
import re, sys
v = sys.argv[1]
p = "apps/harmony/AppScope/app.json5"
s = open(p, encoding="utf-8").read()
s = re.sub(r'("versionName"\s*:\s*")[^"]+(")', rf'\g<1>{v}\g<2>', s, count=1)

# versionCode 必须单调递增，否则应用市场会拒绝升级。
# 编码规则：主版本 * 1000000 + 次版本 * 1000 + 补丁版本
parts = (v.split(".") + ["0", "0", "0"])[:3]
code = int(parts[0]) * 1000000 + int(parts[1]) * 1000 + int(parts[2])

# 保证不小于当前的 versionCode（版本号回退时不破坏已发布版本）
m = re.search(r'"versionCode"\s*:\s*(\d+)', s)
if m and int(m.group(1)) > code:
    print(f"[提示] 保留原 versionCode={m.group(1)}（新计算值 {code} 更小，避免版本回退）")
else:
    s = re.sub(r'("versionCode"\s*:\s*)\d+', rf'\g<1>{code}', s, count=1)
open(p, "w", encoding="utf-8").write(s)
PY

  echo "✔ 版本号已统一更新为 ${_v}"
  echo

  # 同步更新 Cargo.lock 中的版本号。
  # 不更新会导致 build-release.sh 的 `cargo build --locked` 失败：
  # 「cannot update the lock file because --locked was passed」。
  if command -v cargo >/dev/null 2>&1; then
    cargo update --workspace --quiet >/dev/null 2>&1 || true
  fi

  echo "  Cargo.toml                        $(sed -nE 's/^version = "([^"]+)"/\1/p' Cargo.toml | head -n 1)"
  echo "  Cargo.lock (motely-core)          $(grep -A1 '^name = "motely-core"' Cargo.lock | sed -nE 's/^version = "([^"]+)"/\1/p' | head -n 1)"
  echo "  web/package.json                  $(grep -m1 '"version"' web/package.json | sed -E 's/.*"version": "([^"]+)".*/\1/')"
  echo "  apps/client/package.json          $(grep -m1 '"version"' apps/client/package.json | sed -E 's/.*"version": "([^"]+)".*/\1/')"
  echo "  apps/client/src-tauri/Cargo.toml  $(sed -nE 's/^version = "([^"]+)"/\1/p' apps/client/src-tauri/Cargo.toml | head -n 1)"
  echo "  apps/client/tauri.conf.json       $(grep -m1 '"version"' apps/client/src-tauri/tauri.conf.json | sed -E 's/.*"version": "([^"]+)".*/\1/')"
  echo "  apps/harmony/app.json5            $(grep -m1 'versionName' apps/harmony/AppScope/app.json5 | sed -E 's/.*"versionName": "([^"]+)".*/\1/')"
  echo
  echo "提示：提交后记得创建 Git 标签（tag），服务器端一键更新依赖 Releases："
  echo "  git tag -a v${_v} -m \"release v${_v}\" && git push --tags"
}

CUR="$(current_version)"

if [ $# -eq 0 ]; then
  echo "当前版本: ${CUR}"
  echo
  echo "用法:"
  echo "  ./deploy/bump-version.sh 0.1.2      # 设置为指定版本"
  echo "  ./deploy/bump-version.sh patch       # 自增补丁号 (${CUR} -> x.y.z+1)"
  echo "  ./deploy/bump-version.sh minor       # 自增次版本号"
  echo "  ./deploy/bump-version.sh major       # 自增主版本号"
  exit 0
fi

case "$1" in
  patch|minor|major)
    IFS='.' read -r MA MI PA <<< "$CUR"
    MA="${MA:-0}"; MI="${MI:-0}"; PA="${PA:-0}"
    case "$1" in
      patch) PA=$((PA + 1)) ;;
      minor) MI=$((MI + 1)); PA=0 ;;
      major) MA=$((MA + 1)); MI=0; PA=0 ;;
    esac
    NEW="${MA}.${MI}.${PA}"
    ;;
  v*)
    NEW="${1#v}"
    ;;
  *)
    NEW="$1"
    ;;
esac

case "$NEW" in
  *[!0-9.]*|'') echo "无效的版本号: ${NEW}（示例：0.1.2）" >&2; exit 1 ;;
esac

set_version "$NEW"
