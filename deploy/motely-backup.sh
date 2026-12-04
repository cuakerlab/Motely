#!/usr/bin/env bash
set -euo pipefail

# 每日一致性加密热备脚本：仅在配置了加密公钥或独立口令时执行，绝不明文落盘
# 口令通过环境变量 MOTELY_BACKUP_PASSPHRASE 交给 motely（clap env），不出现在进程参数中
INSTALL_DIR="${MOTELY_INSTALL_DIR:-/opt/motely}"
DATA_DIR="${MOTELY_DATA_DIR:-/var/lib/motely}"
BACKUP_DIR="${MOTELY_BACKUP_DIR:-${DATA_DIR}/backups}"
RETENTION_DAYS="${MOTELY_BACKUP_RETENTION_DAYS:-14}"
MOTELY_BIN="${INSTALL_DIR}/bin/motely"

if [[ ! -x "${MOTELY_BIN}" ]]; then
  echo "[motely-backup] 未找到可执行文件: ${MOTELY_BIN}" >&2
  exit 1
fi

if [[ -n "${MOTELY_BACKUP_AGE_RECIPIENT:-}" ]]; then
  mkdir -p "${BACKUP_DIR}"
  chmod 700 "${BACKUP_DIR}"
  echo "[motely-backup] 使用 age 公钥执行一致性加密热备..."
  # 清除口令变量，避免与 --age-recipient 同时生效导致冲突
  env -u MOTELY_BACKUP_PASSPHRASE -u MOTELY_AGE_RECIPIENT \
    "${MOTELY_BIN}" --data-dir "${DATA_DIR}" backup --out "${BACKUP_DIR}" --age-recipient "${MOTELY_BACKUP_AGE_RECIPIENT}"
elif [[ -n "${MOTELY_BACKUP_PASSPHRASE:-}" ]]; then
  mkdir -p "${BACKUP_DIR}"
  chmod 700 "${BACKUP_DIR}"
  echo "[motely-backup] 使用 Argon2id + AES-256-GCM 独立口令执行一致性加密热备..."
  export MOTELY_BACKUP_PASSPHRASE
  env -u MOTELY_AGE_RECIPIENT \
    "${MOTELY_BIN}" --data-dir "${DATA_DIR}" backup --out "${BACKUP_DIR}"
else
  echo "[motely-backup] 未在 /etc/motely/backup.env 中配置 MOTELY_BACKUP_AGE_RECIPIENT 或 MOTELY_BACKUP_PASSPHRASE，已跳过以免明文落盘。"
  exit 0
fi

if [[ "${RETENTION_DAYS}" =~ ^[0-9]+$ ]] && [[ "${RETENTION_DAYS}" -gt 0 ]]; then
  find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name '*.age' -o -name '*.motelybak' \) -mtime +"${RETENTION_DAYS}" -delete
fi
