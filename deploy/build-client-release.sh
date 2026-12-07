#!/usr/bin/env bash
set -euo pipefail

# Motely macOS 桌面客户端打包、Ed25519 签名与 latest.json 生成脚本
# 产出位于 dist/：
#   - motely-client-<version>-macos-<arch>.dmg (+ .sha256)
#   - motely-client-<version>-macos-<arch>.app.tar.gz (+ .sig)
#   - latest.json（增量合并多架构 platforms 条目，可直接上传至 GitHub Release 或服务器 $DATA/updates/）

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TAURI_DIR="${ROOT_DIR}/apps/client/src-tauri"
DIST_DIR="${ROOT_DIR}/dist"

VERSION="$(sed -nE 's/^version = "([^"]+)"/\1/p' "${ROOT_DIR}/Cargo.toml" | head -n 1)"
ARCH="host"
BASE_URL=""
NOTES="Motely · 私笺桌面端 v${VERSION} 更新"
KEY_PATH="${HOME}/.tauri/motely-updater.key"
SKIP_WEB=false
NO_SIGN=false

usage() {
  cat <<'EOF'
用法: ./deploy/build-client-release.sh [选项]

选项:
  --arch <host|arm64|x64>   目标 macOS 架构（默认: host，自动识别本机架构）
  --base-url <URL>          latest.json 中更新包下载前缀
                            默认: https://github.com/cuakerlab/Motely/releases/download/v<VER>
                            自托管示例: https://notes.example.com/api/updates
  --notes <文本|文件路径>    写入 latest.json 的更新日志文本或 Markdown 文件路径
  --key <文件路径>           Tauri updater 私钥路径（默认: ~/.tauri/motely-updater.key）
  --skip-web                跳过前端构建，复用已有 web/dist
  --no-sign                 跳过 updater 签名与 latest.json，仅构建 DMG 安装包
  -h, --help                显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) ARCH="${2:-}"; shift 2 ;;
    --base-url) BASE_URL="${2:-}"; shift 2 ;;
    --notes) NOTES="${2:-}"; shift 2 ;;
    --key) KEY_PATH="${2:-}"; shift 2 ;;
    --skip-web) SKIP_WEB=true; shift ;;
    --no-sign) NO_SIGN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || { echo "[build-client] 本脚本仅支持在 macOS 上构建桌面端。" >&2; exit 1; }

if [[ "${ARCH}" == "host" ]]; then
  case "$(uname -m)" in
    arm64|aarch64) ARCH="arm64" ;;
    x86_64|amd64) ARCH="x64" ;;
    *) echo "[build-client] 不支持的宿主架构: $(uname -m)" >&2; exit 1 ;;
  esac
fi

case "${ARCH}" in
  arm64)
    RUST_TARGET="aarch64-apple-darwin"
    UPDATER_PLATFORM="darwin-aarch64"
    ;;
  x64)
    RUST_TARGET="x86_64-apple-darwin"
    UPDATER_PLATFORM="darwin-x86_64"
    ;;
  *)
    echo "[build-client] 不支持的架构: ${ARCH}（仅支持 host / arm64 / x64）" >&2
    exit 1
    ;;
esac

if [[ -z "${BASE_URL}" ]]; then
  BASE_URL="https://github.com/cuakerlab/Motely/releases/download/v${VERSION}"
fi
BASE_URL="${BASE_URL%/}"

if [[ -f "${NOTES}" ]]; then
  NOTES="$(cat "${NOTES}")"
fi

if ! rustup target list --installed | grep -qx "${RUST_TARGET}"; then
  echo "==> 安装 Rust target: ${RUST_TARGET}"
  rustup target add "${RUST_TARGET}"
fi

if [[ "${SKIP_WEB}" == "false" ]]; then
  echo "==> [1/4] 构建前端资源 web/dist"
  (cd "${ROOT_DIR}/web" && npm run build)
fi
[[ -f "${ROOT_DIR}/web/dist/index.html" ]] || {
  echo "[build-client] 未找到 web/dist/index.html，请先构建前端。" >&2
  exit 1
}

if [[ "${NO_SIGN}" == "false" ]]; then
  if [[ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]]; then
    if [[ ! -f "${KEY_PATH}" ]]; then
      echo "[build-client] 未找到签名私钥 ${KEY_PATH}，请先运行 cargo tauri signer generate 或传入 --no-sign。" >&2
      exit 1
    fi
    export TAURI_SIGNING_PRIVATE_KEY="$(cat "${KEY_PATH}")"
  fi
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
  echo "==> [2/4] 使用 Ed25519 私钥签名并构建 Tauri 客户端 (${RUST_TARGET})"
else
  echo "==> [2/4] 构建 Tauri 客户端安装包 (${RUST_TARGET}，未启用签名)"
fi

mkdir -p "${DIST_DIR}"
BUNDLES="app,dmg,updater"
TAURI_CONFIG='{"build":{"beforeBuildCommand":""}}'
if [[ "${NO_SIGN}" == "true" ]]; then
  BUNDLES="app,dmg"
  TAURI_CONFIG='{"build":{"beforeBuildCommand":""},"bundle":{"createUpdaterArtifacts":false}}'
fi
(
  cd "${ROOT_DIR}/apps/client"
  # 传入 CI=true 使 tauri-bundler 向 bundle_dmg.sh 添加 --skip-jenkins，跳过无头环境下会失败的 Finder AppleScript
  CI=true cargo tauri build \
    --target "${RUST_TARGET}" \
    --bundles "${BUNDLES}" \
    --config "${TAURI_CONFIG}"
)

BUNDLE_DIR="${TAURI_DIR}/target/${RUST_TARGET}/release/bundle"
DMG_SRC="$(find "${BUNDLE_DIR}/dmg" -maxdepth 1 -name '*.dmg' | head -n 1 || true)"
[[ -n "${DMG_SRC}" && -f "${DMG_SRC}" ]] || {
  echo "[build-client] 未找到构建生成的 .dmg 产物。" >&2
  exit 1
}

DMG_NAME="motely-client-${VERSION}-macos-${ARCH}.dmg"
cp -f "${DMG_SRC}" "${DIST_DIR}/${DMG_NAME}"
(
  cd "${DIST_DIR}"
  shasum -a 256 "${DMG_NAME}" > "${DMG_NAME}.sha256"
)

echo "==> [3/4] 已输出 DMG: dist/${DMG_NAME}"

TAR_SRC="$(find "${BUNDLE_DIR}/macos" -maxdepth 1 -name '*.app.tar.gz' | head -n 1 || true)"
SIG_SRC="$(find "${BUNDLE_DIR}/macos" -maxdepth 1 -name '*.app.tar.gz.sig' | head -n 1 || true)"

if [[ "${NO_SIGN}" == "false" && -n "${TAR_SRC}" && -f "${TAR_SRC}" && -n "${SIG_SRC}" && -f "${SIG_SRC}" ]]; then
  TAR_NAME="motely-client-${VERSION}-macos-${ARCH}.app.tar.gz"
  SIG_NAME="${TAR_NAME}.sig"
  cp -f "${TAR_SRC}" "${DIST_DIR}/${TAR_NAME}"
  cp -f "${SIG_SRC}" "${DIST_DIR}/${SIG_NAME}"

  echo "==> [4/4] 生成/更新 dist/latest.json (${UPDATER_PLATFORM})"
  python3 - "${DIST_DIR}/latest.json" "${VERSION}" "${NOTES}" "${UPDATER_PLATFORM}" "${BASE_URL}/${TAR_NAME}" "${DIST_DIR}/${SIG_NAME}" <<'PY'
import datetime, json, os, sys

manifest_path, version, notes, platform_key, dl_url, sig_path = sys.argv[1:7]
signature = open(sig_path, "r", encoding="utf-8").read().strip()

data = {}
if os.path.exists(manifest_path):
    try:
        loaded = json.load(open(manifest_path, "r", encoding="utf-8"))
        if loaded.get("version") == version:
            data = loaded
    except Exception:
        data = {}

platforms = data.get("platforms", {})
if not isinstance(platforms, dict):
    platforms = {}

platforms[platform_key] = {
    "signature": signature,
    "url": dl_url,
}

out = {
    "version": version,
    "notes": notes,
    "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "platforms": platforms,
}

with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
  echo "✔ 客户端更新产物已就绪："
  ls -lh "${DIST_DIR}/${DMG_NAME}" "${DIST_DIR}/${TAR_NAME}" "${DIST_DIR}/${SIG_NAME}" "${DIST_DIR}/latest.json"
else
  echo "==> [4/4] 跳过 latest.json（未生成 updater 签名包或已指定 --no-sign）"
  ls -lh "${DIST_DIR}/${DMG_NAME}" "${DIST_DIR}/${DMG_NAME}.sha256"
fi
