#!/usr/bin/env bash
# Build one Tauri desktop target and copy installers plus an updater fragment.
# Signing secrets are optional. An empty updater key skips latest.json for this
# platform. A partial Apple certificate set fails the job instead of producing
# a half-signed bundle.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${ROOT}"

: "${MOTELY_RUST_TARGET:?set MOTELY_RUST_TARGET}"
: "${MOTELY_UPDATER_PLATFORM:?set MOTELY_UPDATER_PLATFORM}"
: "${MOTELY_ARCH_LABEL:?set MOTELY_ARCH_LABEL}"
: "${MOTELY_DESKTOP_BUNDLES:?set MOTELY_DESKTOP_BUNDLES}"

if command -v python3 >/dev/null 2>&1; then
  PY=python3
else
  PY=python
fi

if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  echo "::warning title=Updater signing skipped::TAURI_SIGNING_PRIVATE_KEY is empty; ${MOTELY_UPDATER_PLATFORM} will not be added to latest.json"
  export REQUIRE_UPDATER_SIG=0
  unset TAURI_SIGNING_PRIVATE_KEY || true
  unset TAURI_SIGNING_PRIVATE_KEY_PASSWORD || true
else
  echo "Updater signing: TAURI_SIGNING_PRIVATE_KEY is set"
  export REQUIRE_UPDATER_SIG=1
fi

if [ -n "${APPLE_CERTIFICATE:-}" ] || [ -n "${APPLE_SIGNING_IDENTITY:-}" ] || [ -n "${APPLE_CERTIFICATE_PASSWORD:-}" ]; then
  if [ -n "${APPLE_CERTIFICATE:-}" ] && [ -n "${APPLE_CERTIFICATE_PASSWORD:-}" ] && [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
    echo "Apple codesign: enabled"
  else
    echo "::error::Apple signing secrets are incomplete. Set APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD and APPLE_SIGNING_IDENTITY together, or leave all three empty."
    exit 1
  fi
else
  unset APPLE_CERTIFICATE || true
  unset APPLE_CERTIFICATE_PASSWORD || true
  unset APPLE_SIGNING_IDENTITY || true
  echo "Apple codesign: skipped"
fi

if [ -z "${APPLE_ID:-}${APPLE_PASSWORD:-}${APPLE_API_KEY:-}${APPLE_API_KEY_ID:-}${APPLE_API_ISSUER:-}" ]; then
  unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_ID || true
  echo "Apple notarization: skipped"
else
  echo "Apple notarization inputs are present. Tauri notarizes only when codesign is also enabled."
fi

TAG="${GITHUB_REF_NAME:-}"
if [[ "${TAG}" == v* ]]; then
  VER="${TAG#v}"
else
  VER="$(sed -nE 's/^version = "([^"]+)"/\1/p' Cargo.toml | head -n 1)"
  TAG="v${VER}"
fi
REPO="${GITHUB_REPOSITORY:-cuakerlab/Motely}"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

CFG="$("${PY}" - <<'PY'
import json, os
cfg = {
    "build": {"beforeBuildCommand": ""},
    "bundle": {"createUpdaterArtifacts": os.environ.get("REQUIRE_UPDATER_SIG") == "1"},
}
thumb = os.environ.get("TAURI_WINDOWS_THUMBPRINT", "").strip()
if thumb:
    cfg["bundle"]["windows"] = {
        "certificateThumbprint": thumb,
        "digestAlgorithm": "sha256",
        "timestampUrl": "http://timestamp.digicert.com",
    }
print(json.dumps(cfg, separators=(",", ":")))
PY
)"

export CI="${CI:-true}"
export APPIMAGE_EXTRACT_AND_RUN=1

# macOS DMG 不走 Tauri 自带的 bundle_dmg.sh：新版 macOS（含 GitHub macos-latest）
# 上该脚本会因未转义正则失败。先打 .app（及 updater 产物），再用 make-dmg.sh。
TAURI_BUNDLES="${MOTELY_DESKTOP_BUNDLES}"
NEED_MACOS_DMG=0
case ",${TAURI_BUNDLES}," in
  *,dmg,*)
    NEED_MACOS_DMG=1
    TAURI_BUNDLES="$(
      "${PY}" - "${TAURI_BUNDLES}" <<'PY'
import sys
parts = [p.strip() for p in sys.argv[1].split(",") if p.strip() and p.strip() != "dmg"]
if not parts:
    parts = ["app"]
print(",".join(parts))
PY
    )"
    ;;
esac

(
  cd apps/client
  npx --yes @tauri-apps/cli@2.12.6 build \
    --target "${MOTELY_RUST_TARGET}" \
    --bundles "${TAURI_BUNDLES}" \
    --config "${CFG}"
)

BUNDLE_DIR="${ROOT}/apps/client/src-tauri/target/${MOTELY_RUST_TARGET}/release/bundle"

if [ "${NEED_MACOS_DMG}" = "1" ]; then
  case "${MOTELY_ARCH_LABEL}" in
    macos-arm64) DMG_ARCH="aarch64" ;;
    macos-x64) DMG_ARCH="x64" ;;
    *)
      echo "::error::macOS DMG requested but MOTELY_ARCH_LABEL is ${MOTELY_ARCH_LABEL}"
      exit 1
      ;;
  esac
  MOTELY_BUNDLE_DIR="${BUNDLE_DIR}" \
    MOTELY_DMG_ARCH="${DMG_ARCH}" \
    MOTELY_VERSION="${VER}" \
    bash apps/client/scripts/make-dmg.sh

  DMG_PATH="$(find "${BUNDLE_DIR}/dmg" -maxdepth 1 -name '*.dmg' | head -n 1 || true)"
  if [ -z "${DMG_PATH}" ] || [ ! -f "${DMG_PATH}" ]; then
    echo "::error::make-dmg.sh did not produce a .dmg under ${BUNDLE_DIR}/dmg"
    exit 1
  fi

  if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
    echo "Codesigning DMG with ${APPLE_SIGNING_IDENTITY}"
    codesign --force --sign "${APPLE_SIGNING_IDENTITY}" --timestamp "${DMG_PATH}"
  fi

  if [ -n "${APPLE_SIGNING_IDENTITY:-}" ] && {
    [ -n "${APPLE_API_KEY:-}" ] || { [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_PASSWORD:-}" ]; }
  }; then
    echo "Notarizing DMG"
    NOTARY_ARGS=(--wait)
    if [ -n "${APPLE_API_KEY:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ]; then
      KEY_FILE="${RUNNER_TEMP:-/tmp}/motely-notary-api-key.p8"
      printf '%s' "${APPLE_API_KEY}" > "${KEY_FILE}"
      NOTARY_ARGS+=(--key "${KEY_FILE}" --key-id "${APPLE_API_KEY_ID}" --issuer "${APPLE_API_ISSUER}")
    else
      NOTARY_ARGS+=(--apple-id "${APPLE_ID}" --password "${APPLE_PASSWORD}" --team-id "${APPLE_TEAM_ID}")
    fi
    xcrun notarytool submit "${DMG_PATH}" "${NOTARY_ARGS[@]}"
    xcrun stapler staple "${DMG_PATH}"
  else
    echo "Apple notarization: skipped for DMG"
  fi
fi

"${PY}" scripts/ci/collect-desktop-artifacts.py \
  --bundle-dir "apps/client/src-tauri/target/${MOTELY_RUST_TARGET}/release/bundle" \
  --platform "${MOTELY_UPDATER_PLATFORM}" \
  --arch-label "${MOTELY_ARCH_LABEL}" \
  --version "${VER}" \
  --base-url "${BASE_URL}" \
  --out-dir "${ROOT}/dist-client" \
  --require-sig "${REQUIRE_UPDATER_SIG}"
