#!/usr/bin/env bash
#
# 一键构建并安装 Motely 鸿蒙客户端到已连接设备。
#
#   ./apps/harmony/scripts/build-install.sh            # 构建 + 安装 + 启动
#   ./apps/harmony/scripts/build-install.sh --sync     # 先重新同步 web/dist 再构建
#   ./apps/harmony/scripts/build-install.sh --build-only
#
# 产物：apps/harmony/entry/build/default/outputs/default/entry-default-signed.hap
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HARMONY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ROOT_DIR="$(cd "${HARMONY_DIR}/../.." && pwd)"

DEVECO_APP="${DEVECO_APP:-/Applications/DevEco-Studio.app}"
export DEVECO_SDK_HOME="${DEVECO_SDK_HOME:-${DEVECO_APP}/Contents/sdk}"
export PATH="${DEVECO_APP}/Contents/tools/node/bin:${DEVECO_APP}/Contents/tools/hvigor/bin:${DEVECO_APP}/Contents/tools/ohpm/bin:${PATH}"

HDC="${DEVECO_APP}/Contents/sdk/default/openharmony/toolchains/hdc"
BUNDLE="space.aiepoch.motely"
HAP_DIR="${HARMONY_DIR}/entry/build/default/outputs/default"
HAP="${HAP_DIR}/entry-default-signed.hap"
UNSIGNED_HAP="${HAP_DIR}/entry-default-unsigned.hap"
BUILD_PROFILE="${HARMONY_DIR}/build-profile.json5"
SIGNING_LOCAL="${HARMONY_DIR}/signing.local.json5"

# 仓库里的 build-profile.json5 不带签名材料。本机若放了 signing.local.json5，
# 构建时临时套用其 signingConfigs，构建完立刻还原，保证仓库里始终没有凭据。
PROFILE_BACKUP=""
restore_build_profile() {
  if [[ -n "${PROFILE_BACKUP}" && -f "${PROFILE_BACKUP}" ]]; then
    mv -f "${PROFILE_BACKUP}" "${BUILD_PROFILE}"
    PROFILE_BACKUP=""
  fi
}
trap restore_build_profile EXIT

SYNC_WEB=0
BUILD_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --sync) SYNC_WEB=1 ;;
    --build-only) BUILD_ONLY=1 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

if [[ ! -d "${DEVECO_SDK_HOME}" ]]; then
  echo "✗ 未找到 HarmonyOS SDK: ${DEVECO_SDK_HOME}" >&2
  echo "  请安装 DevEco Studio，或用 DEVECO_APP / DEVECO_SDK_HOME 指定路径。" >&2
  exit 1
fi

if [[ "${SYNC_WEB}" -eq 1 ]]; then
  echo "==> 同步 web 前端产物 ..."
  "${SCRIPT_DIR}/sync-web.sh"
fi

# ---- 签名描述文件有效期 ----
# 调试描述文件约 30 天到期。过期后打出来的包装不上机，手机上已装的应用也会打不开，
# 所以在构建前就要拦住，不要等装完才发现。
resolve_profile() {
  local p=""
  if [[ -f "${SIGNING_LOCAL}" ]]; then
    p="$(python3 - "${SIGNING_LOCAL}" <<'PY' 2>/dev/null || true
import re, sys
s = open(sys.argv[1], encoding='utf-8').read()
m = re.search(r'"profile"\s*:\s*"([^"]+)"', s)
print(m.group(1) if m else '')
PY
)"
  fi
  if [[ -z "${p}" || ! -f "${p}" ]]; then
    p="$(ls "${HOME}/.ohos/config/"*"${BUNDLE}"*".p7b" 2>/dev/null | head -1 || true)"
  fi
  if [[ -z "${p}" || ! -f "${p}" ]]; then
    p="$(ls -t "${HOME}/.ohos/config/"*.p7b 2>/dev/null | head -1 || true)"
  fi
  printf '%s' "${p}"
}

# 输出描述文件的 not-after（epoch 秒）；取不到则输出空
profile_expiry_epoch() {
  local p="$1"
  [[ -n "${p}" && -f "${p}" ]] || return 0
  python3 - "${p}" <<'PY' 2>/dev/null || true
import json, re, subprocess, sys
out = subprocess.run(['openssl', 'pkcs7', '-inform', 'DER', '-in', sys.argv[1], '-print', '-noout'],
                     capture_output=True, text=True).stdout
m = re.search(r'd\.data:(.*)', out, re.S)
if not m:
    raise SystemExit(0)
hexs = []
for line in m.group(1).split('\n'):
    # 行格式： "  0000 - 7b 22 ... 6f-6e 2d 6e 61 6d 65 22   {"version-name""
    # 十六进制列与 ASCII 列之间用 2 个以上空格分隔，'-' 是列内折行标记
    mm = re.match(r'^\s*[0-9a-f]{4}\s*-\s*(.*)$', line)
    if mm:
        hexs.append(re.sub(r'[^0-9a-f]', '', re.split(r'\s{2,}', mm.group(1))[0]))
raw = bytes.fromhex(''.join(hexs)).decode('utf-8', 'ignore')
d = json.JSONDecoder().raw_decode(raw.lstrip())[0]
print(int(d.get('validity', {}).get('not-after', 0)))
PY
}

PROFILE="$(resolve_profile)"
EXPIRY_EPOCH="$(profile_expiry_epoch "${PROFILE}")"
if [[ -n "${EXPIRY_EPOCH}" && "${EXPIRY_EPOCH}" -gt 0 ]]; then
  NOW_EPOCH="$(date +%s)"
  if [[ "${EXPIRY_EPOCH}" -le "${NOW_EPOCH}" ]]; then
    echo "✗ 签名描述文件已于 $(date -r "${EXPIRY_EPOCH}" '+%Y-%m-%d %H:%M') 过期，已中止打包。" >&2
    echo "  过期包装不上机，手机上已装的应用也会因签名失效而无法启动。" >&2
    echo "  请先在 DevEco Studio 重新自动签名（或改用发布证书），并更新 ${SIGNING_LOCAL}。" >&2
    exit 1
  fi
  REMAIN_H=$(( (EXPIRY_EPOCH - NOW_EPOCH) / 3600 ))
  if [[ "${REMAIN_H}" -lt 48 ]]; then
    echo "⚠️  签名描述文件将于 $(date -r "${EXPIRY_EPOCH}" '+%Y-%m-%d %H:%M') 到期（还剩约 ${REMAIN_H} 小时）"
    echo "    到期后手机上已装的 ${BUNDLE} 将无法启动或更新，务必在此之前完成安装。"
  fi
fi

echo "==> 构建 HAP ..."
cd "${HARMONY_DIR}"
if [[ -f "${SIGNING_LOCAL}" ]]; then
  echo "==> 套用本机签名配置（${SIGNING_LOCAL}，已 gitignore）"
  PROFILE_BACKUP="$(mktemp)"
  cp "${BUILD_PROFILE}" "${PROFILE_BACKUP}"
  python3 - "${BUILD_PROFILE}" "${SIGNING_LOCAL}" <<'PY'
import re, sys
bp, sl = sys.argv[1], sys.argv[2]
src = open(bp, encoding='utf-8').read()
local = open(sl, encoding='utf-8').read()
m = re.search(r'"signingConfigs"\s*:\s*\[.*?\]', local, re.S)
if not m:
    sys.exit('signing.local.json5 里没有 signingConfigs 数组')
block = m.group(0)
# 1) 填入 signingConfigs
new, n = re.subn(r'"signingConfigs"\s*:\s*\[[^\]]*\]', lambda _m: block, src, count=1, flags=re.S)
if n == 0:
    sys.exit('build-profile.json5 里找不到 signingConfigs 字段')
# 2) 取第一个签名配置名
name = re.search(r'"name"\s*:\s*"([^"]+)"', block)
if not name:
    sys.exit('signing.local.json5 里第一个签名配置缺少 name')
signing_name = name.group(1)
# 3) 给产品块补上 "signingConfig" 引用，否则 hvigor 不会执行签名
products = re.search(r'"products"\s*:\s*\[', new)
if not products:
    sys.exit('build-profile.json5 里找不到 products')
head = new[:products.end()]
tail = new[products.end():]
if '"signingConfig"' not in tail.split(']')[0]:
    tail, k = re.subn(r'("name"\s*:\s*"[^"]+"\s*,)',
                      lambda mm: mm.group(1) + f'\n        "signingConfig": "{signing_name}",',
                      tail, count=1)
    if k == 0:
        sys.exit('无法在 products 里定位 name 字段')
new = head + tail
open(bp, 'w', encoding='utf-8').write(new)
PY
fi
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
restore_build_profile

if [[ ! -f "${HAP}" && -f "${UNSIGNED_HAP}" ]]; then
  HAP="${UNSIGNED_HAP}"
  echo "==> 本次产物未签名。DevEco 的自动签名或发布证书只保存在本机，不要写回 build-profile.json5。"
  echo "    未签名包不能装到关闭了开发者模式的设备上。"
fi
if [[ ! -f "${HAP}" ]]; then
  echo "✗ 未生成 HAP（已查找签名包与未签名包）: ${HAP_DIR}" >&2
  exit 1
fi

# 打印签名有效期，避免装完才发现包已过期
if [[ -n "${PROFILE}" && -n "${EXPIRY_EPOCH}" && "${EXPIRY_EPOCH}" -gt 0 ]]; then
  echo "==> 签名描述文件到期时间: $(date -r "${EXPIRY_EPOCH}" '+%Y-%m-%d %H:%M')"
  echo "    (调试签名有效期约 30 天；到期后需在 DevEco Studio 重新自动签名并重装)"
fi

if [[ "${BUILD_ONLY}" -eq 1 ]]; then
  echo "✔ 构建完成（未安装）: ${HAP}"
  exit 0
fi

if [[ ! -x "${HDC}" ]]; then
  echo "✗ 未找到 hdc: ${HDC}" >&2
  exit 1
fi

TARGETS="$("${HDC}" list targets 2>/dev/null | tr -d '\r' | grep -v '^$')"
if [[ -z "${TARGETS}" ]]; then
  echo "✗ 没有检测到已连接的设备，请插好数据线并开启 USB 调试。" >&2
  echo "  构建产物: ${HAP}"
  exit 1
fi
echo "==> 目标设备: $(echo "${TARGETS}" | tr '\n' ' ')"

echo "==> 安装 ..."
"${HDC}" install -r "${HAP}"

echo "==> 启动 ..."
"${HDC}" shell aa start -a EntryAbility -b "${BUNDLE}" || true

echo
echo "✔ 完成"
echo "  安装包: ${HAP}"
echo "  包名:   ${BUNDLE}"
