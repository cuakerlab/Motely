#!/usr/bin/env bash
# 生成 macOS 安装镜像（.dmg）。
#
# 为什么不直接用 `cargo tauri build --bundles dmg`：
#   Tauri 自带的 bundle_dmg.sh 在新版 macOS 上会因为一行未转义的正则而中断——
#   `grep '/dev/disk27s'` 里的方括号被当成字符类，报 "brackets ([ ]) not balanced"，
#   脚本随即误判「临时映像未找到」并退出，导致 DMG 打包失败（.app 本身是好的）。
#   这里改用 hdiutil 两步生成：先 UDRW 再转 UDZO，稳定且产物可被 verify/attach 校验。
#
# 用法：bash scripts/make-dmg.sh
#   前置：已产出 Motely.app
#   可选环境变量：
#     MOTELY_BUNDLE_DIR  Tauri bundle 目录。本机默认 src-tauri/target/release/bundle；
#                        CI 交叉编译时传入 target/<triple>/release/bundle
#     MOTELY_DMG_ARCH    写入文件名的架构（aarch64 / x64）。缺省按 uname -m
#     MOTELY_VERSION     缺省读 tauri.conf.json，再退回 package.json
set -euo pipefail

cd "$(dirname "$0")/.."

BUNDLE_DIR="${MOTELY_BUNDLE_DIR:-src-tauri/target/release/bundle}"
APP_PATH="$BUNDLE_DIR/macos/Motely.app"
# 版本以 tauri.conf.json 为准——打进 .app 的就是它；读不到再退回 package.json，
# 避免只升了一处时产物文件名和 app 内版本对不上
VERSION="${MOTELY_VERSION:-}"
if [[ -z "$VERSION" ]]; then
  VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version" 2>/dev/null \
    || node -p "require('./package.json').version" 2>/dev/null \
    || echo 0.0.0)"
fi
if [[ -n "${MOTELY_DMG_ARCH:-}" ]]; then
  DMG_ARCH="$MOTELY_DMG_ARCH"
else
  case "$(uname -m)" in
    arm64|aarch64) DMG_ARCH="aarch64" ;;
    x86_64|amd64) DMG_ARCH="x64" ;;
    *) DMG_ARCH="$(uname -m)" ;;
  esac
fi
DMG_OUT="$BUNDLE_DIR/dmg/Motely_${VERSION}_${DMG_ARCH}.dmg"
STAGE_DIR="$(mktemp -d)"
# 中间映像单独放在临时目录：固定 /tmp 路径在两台构建机并跑时会互相覆盖
IMG_DIR="$(mktemp -d)"
RW_IMG="$IMG_DIR/motely_rw.dmg"

if [[ ! -d "$APP_PATH" ]]; then
  echo "找不到 $APP_PATH，请先构建 macOS .app" >&2
  exit 1
fi

cleanup() {
  rm -rf "$STAGE_DIR"
  rm -rf "$IMG_DIR"
}
trap cleanup EXIT

echo "==> 准备 DMG 内容"
cp -R "$APP_PATH" "$STAGE_DIR/"
ln -s /Applications "$STAGE_DIR/Applications"

echo "==> 创建中间映像（UDRW）"
hdiutil create -volname "Motely" -srcfolder "$STAGE_DIR" -ov -format UDRW -fs HFS+ "$RW_IMG" >/dev/null

echo "==> 压缩为 UDZO"
mkdir -p "$BUNDLE_DIR/dmg"
rm -f "$DMG_OUT"
hdiutil convert "$RW_IMG" -format UDZO -imagekey zlib-level=9 -o "$DMG_OUT" >/dev/null

echo "==> 校验"
hdiutil verify "$DMG_OUT" | tail -1

echo "完成：$DMG_OUT"
