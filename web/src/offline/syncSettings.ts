const KEY_SYNC_INTERVAL_SECS = 'motely-sync-interval-secs';
const KEY_PRIVACY_ACCEPTED = 'motely-privacy-accepted';

export const SYNC_INTERVAL_OPTIONS = [0, 60, 300, 900, 1800] as const;
export type SyncIntervalOption = (typeof SYNC_INTERVAL_OPTIONS)[number];

const DEFAULT_SYNC_INTERVAL_SECS = 300;

/**
 * 读取自动同步上传时间间隔（秒），0 表示仅手动同步
 */
export function getSyncIntervalSecs(): number {
  try {
    const raw = localStorage.getItem(KEY_SYNC_INTERVAL_SECS);
    if (raw === null) return DEFAULT_SYNC_INTERVAL_SECS;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return DEFAULT_SYNC_INTERVAL_SECS;
}

/**
 * 保存自动同步上传时间间隔（秒）
 */
export function setSyncIntervalSecs(secs: number): void {
  try {
    const normalized = Number.isFinite(secs) && secs >= 0 ? Math.floor(secs) : DEFAULT_SYNC_INTERVAL_SECS;
    localStorage.setItem(KEY_SYNC_INTERVAL_SECS, String(normalized));
  } catch {
    // ignore
  }
}

/**
 * 是否已同意《隐私政策》
 */
export function isPrivacyAccepted(): boolean {
  try {
    return localStorage.getItem(KEY_PRIVACY_ACCEPTED) === '1';
  } catch {
    return false;
  }
}

/**
 * 记录用户已同意《隐私政策》
 */
export function setPrivacyAccepted(): void {
  try {
    localStorage.setItem(KEY_PRIVACY_ACCEPTED, '1');
  } catch {
    // ignore
  }
}
