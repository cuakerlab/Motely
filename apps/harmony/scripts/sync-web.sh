#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HARMONY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ROOT_DIR="$(cd "${HARMONY_DIR}/../.." && pwd)"
WEB_DIR="${ROOT_DIR}/web"
TARGET_DIR="${HARMONY_DIR}/entry/src/main/resources/rawfile/web"

echo "==> 构建 web 前端产物..."
(
  cd "${WEB_DIR}"
  npm run build
)

echo "==> 同步 web/dist 至 ${TARGET_DIR} ..."
rm -rf "${TARGET_DIR}"
mkdir -p "${TARGET_DIR}"
cp -R "${WEB_DIR}/dist/." "${TARGET_DIR}/"

echo " ✔ 同步完成：$(find "${TARGET_DIR}" -type f | wc -l | tr -d ' ') 个静态文件已写入 rawfile/web/"
