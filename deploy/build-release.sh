#!/usr/bin/env bash
set -euo pipefail

# Motely 本地跨平台静态发布包构建脚本
# 产出：dist/motely-<version>-linux-<arch>.tar.gz 与 .sha256

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

ARCH="amd64"
VERSION="$(sed -nE 's/^version = "([^"]+)"/\1/p' "${ROOT_DIR}/Cargo.toml" | head -n 1)"
MIRROR="auto"
SKIP_WEB=false

usage() {
  cat <<'EOF'
用法: ./deploy/build-release.sh [选项]

选项:
  --arch <amd64|arm64>     目标架构（默认: amd64）
  --version <ver>          发布版本号（默认读取 Cargo.toml 中的 version）
  --mirror <auto|tuna|default>
                           Cargo 源模式（默认: auto，自动探测本机清华源缓存）
  --skip-web               跳过前端构建，直接复用现有 web/dist
  -h, --help               显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) ARCH="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --mirror) MIRROR="${2:-}"; shift 2 ;;
    --skip-web) SKIP_WEB=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

case "${ARCH}" in
  amd64)
    PLATFORM="linux/amd64"
    MUSL_TARGET="x86_64-unknown-linux-musl"
    GNU_INC="/usr/include/x86_64-linux-gnu"
    ;;
  arm64)
    PLATFORM="linux/arm64"
    MUSL_TARGET="aarch64-unknown-linux-musl"
    GNU_INC="/usr/include/aarch64-linux-gnu"
    ;;
  *)
    echo "[build-release] 不支持的架构: ${ARCH}（仅支持 amd64 或 arm64）" >&2
    exit 1
    ;;
esac

if ! command -v docker >/dev/null 2>&1; then
  echo "[build-release] 需要 Docker 来跨平台编译静态 Linux 二进制。" >&2
  exit 1
fi

echo "==> [1/4] 准备前端产物 web/dist"
if [[ "${SKIP_WEB}" == "false" ]]; then
  if command -v npm >/dev/null 2>&1 && [[ -d "${ROOT_DIR}/web/node_modules" ]]; then
    (cd "${ROOT_DIR}/web" && npm run build)
  else
    docker run --rm -v "${ROOT_DIR}/web:/work" -w /work node:22-alpine \
      sh -c "npm ci && npm run build"
  fi
fi
if [[ ! -f "${ROOT_DIR}/web/dist/index.html" ]]; then
  echo "[build-release] 未找到 web/dist/index.html，前端构建失败。" >&2
  exit 1
fi

echo "==> [2/4] 使用 Docker (${PLATFORM} / ${MUSL_TARGET}) 编译纯静态服务端二进制"
USE_TUNA=false
if [[ "${MIRROR}" == "tuna" ]]; then
  USE_TUNA=true
elif [[ "${MIRROR}" == "auto" ]] && compgen -G "${HOME}/.cargo/registry/cache/mirrors.tuna.tsinghua.edu.cn-*" >/dev/null 2>&1; then
  USE_TUNA=true
fi

DOCKER_ARGS=(
  --rm
  --platform "${PLATFORM}"
  -v "${ROOT_DIR}:/src:ro"
  -v "motely-cargo-target-${ARCH}:/build-target"
  -w /src
)

if [[ -d "${HOME}/.cargo/registry" ]]; then
  DOCKER_ARGS+=(-v "${HOME}/.cargo/registry:/usr/local/cargo/registry")
fi

DIST_DIR="${ROOT_DIR}/dist"
STAGE_NAME="motely-${VERSION}-linux-${ARCH}"
STAGE_DIR="${DIST_DIR}/${STAGE_NAME}"
rm -rf "${STAGE_DIR}"
mkdir -p "${STAGE_DIR}/bin" "${STAGE_DIR}/web" "${STAGE_DIR}/deploy"

TARGET_ENV="${MUSL_TARGET//-/_}"

if [[ "${USE_TUNA}" == "true" ]]; then
  echo "    已启用清华 Cargo 镜像与本地缓存加速"
  DOCKER_ARGS+=(-e "MOTELY_USE_TUNA=1")
fi

docker run "${DOCKER_ARGS[@]}" \
  -v "${STAGE_DIR}/bin:/out" \
  rust:1-bookworm \
  bash -euo pipefail -c '
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      musl-tools linux-libc-dev perl make pkg-config file >/dev/null
    rustup target add "'"${MUSL_TARGET}"'"
    export CARGO_TARGET_DIR=/build-target
    export CC_'"${TARGET_ENV}"'=musl-gcc
    export CFLAGS_'"${TARGET_ENV}"'="-idirafter '"${GNU_INC}"'"
    export RUSTFLAGS="-C target-feature=+crt-static"
    CARGO_FLAGS=()
    if [[ "${MOTELY_USE_TUNA:-0}" == "1" ]]; then
      CARGO_FLAGS+=(--config "source.crates-io.replace-with=\"tuna-sparse\"" --config "source.tuna-sparse.registry=\"sparse+https://mirrors.tuna.tsinghua.edu.cn/crates.io-index/\"")
    fi
    cargo build --release --locked --target "'"${MUSL_TARGET}"'" --bin motely "${CARGO_FLAGS[@]}"
    BIN_PATH="/build-target/'"${MUSL_TARGET}"'/release/motely"
    strip "${BIN_PATH}"
    cp "${BIN_PATH}" /out/motely
    chmod 755 /out/motely
    echo "--- 二进制链接检测 ---"
    FILE_OUT="$(file /out/motely)"
    echo "${FILE_OUT}"
    if ! echo "${FILE_OUT}" | grep -qE "statically linked|static-pie linked"; then
      echo "[build-release] 错误：二进制并非纯静态链接，请检查 musl 构建配置" >&2
      exit 1
    fi
    if [[ "'"${ARCH}"'" == "amd64" ]]; then
      /out/motely --help >/dev/null
    fi
  '

echo "==> [3/4] 组装发布目录 ${STAGE_NAME}"
cp -R "${ROOT_DIR}/web/dist" "${STAGE_DIR}/web/dist"
cp "${SCRIPT_DIR}/motely-backup.sh" "${STAGE_DIR}/bin/motely-backup.sh"
chmod 755 "${STAGE_DIR}/bin/motely-backup.sh"

for f in install.sh update.sh install-frp.sh FRP_DEPLOY.md motely.service motely-backup.service motely-backup.timer Caddyfile.example Caddyfile.docker.example nginx.conf.example docker-compose.yml frps.toml.example frpc.toml.example; do
  cp "${SCRIPT_DIR}/${f}" "${STAGE_DIR}/deploy/${f}"
done
chmod 755 "${STAGE_DIR}/deploy/install.sh" "${STAGE_DIR}/deploy/update.sh" "${STAGE_DIR}/deploy/install-frp.sh"

echo "==> [4/4] 打包压缩并生成 SHA256 校验"
TAR_FILE="${STAGE_NAME}.tar.gz"
(
  cd "${DIST_DIR}"
  COPYFILE_DISABLE=1 tar -czf "${TAR_FILE}" "${STAGE_NAME}"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${TAR_FILE}" > "${TAR_FILE}.sha256"
  else
    shasum -a 256 "${TAR_FILE}" > "${TAR_FILE}.sha256"
  fi
  rm -rf "${STAGE_DIR}"
)

echo "完成！发布包与校验文件已生成："
ls -lh "${DIST_DIR}/${TAR_FILE}" "${DIST_DIR}/${TAR_FILE}.sha256"
cat "${DIST_DIR}/${TAR_FILE}.sha256"
