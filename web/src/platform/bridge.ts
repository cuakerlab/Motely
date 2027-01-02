import { tGlobal } from '../i18n';

export type ClientRuntime = 'web' | 'tauri' | 'harmony';
export type CloseBehavior = 'ask' | 'background' | 'quit';
export type SessionPersistence = 'encrypted_disk' | 'memory_only';
export type UpdateSource = 'auto' | 'github' | 'server' | 'custom';

export interface UpdateSettings {
  auto_check: boolean;
  source: UpdateSource;
  custom_url: string | null;
  skipped_version: string | null;
}

export interface UpdateSettingsPatch {
  auto_check?: boolean;
  source?: UpdateSource;
  custom_url?: string | null;
  skipped_version?: string | null;
  clear_skipped?: boolean;
}

export interface UpdateCheckResult {
  has_update: boolean;
  current_version: string;
  latest_version: string | null;
  mode: 'auto' | 'manual' | 'none';
  notes: string | null;
  pub_date: string | null;
  download_url: string | null;
  release_url: string | null;
  source_used: string | null;
  skipped: boolean;
  warning: string | null;
}

export interface UpdateProgressEvent {
  stage: 'downloading' | 'installing' | 'restarting';
  downloaded: number;
  total: number | null;
  percent: number | null;
}

export interface PlatformInfo {
  runtime: ClientRuntime;
  os: string;
  arch: string;
  version: string;
  is_mobile: boolean;
  shortcut: string;
  shortcut_registered: boolean;
  asset_origin: string;
  server_url: string | null;
  has_session: boolean;
  close_behavior?: CloseBehavior;
  session_persistence?: SessionPersistence;
}

export interface DesktopInfo {
  os: string;
  version: string;
  shortcut: string;
  shortcut_registered: boolean;
}

export interface ServerProbeResult {
  ok: boolean;
  version: string;
  normalized_url: string;
}

export interface NativeHttpReq {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body_text?: string;
  body_b64?: string;
  response_type?: 'text' | 'base64';
}

export interface NativeHttpRes {
  status: number;
  headers: Record<string, string>;
  body: string;
  is_base64: boolean;
}

export interface NativeUploadParams {
  path: string;
  fields: Record<string, string>;
  file_field: string;
  file_name: string;
  mime_type: string;
  bytes: Uint8Array;
}

export interface SharedUploadResult {
  ok: boolean;
  metaJson: string;
  error: string;
}

export interface PendingSharedFile {
  name: string;
  mime: string;
  size: number;
}

export interface TransferProgressEvent {
  transfer_id: string;
  direction: 'upload' | 'download';
  file_name: string;
  done_bytes: number;
  total_bytes: number;
  percent: number;
  stage: 'hashing' | 'transferring' | 'retrying' | 'verifying' | 'done' | 'cancelled';
  /** 附加提示（如重试原因），桌面端原生通道会下发 */
  note?: string;
}

export interface UploadedDropResult {
  path: string;
  file_name: string;
  item: unknown;
}

interface TauriInternals {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

/**
 * 鸿蒙 ArkWeb 通过 javaScriptProxy 注入的标准原生桥接契约（预留，Phase 4 对接）
 */
interface HarmonyBridgeInternals {
  getPlatformInfo(): Promise<string> | string;
  getServerUrl(): Promise<string | null> | string | null;
  setServerUrl(url: string): Promise<string> | string;
  clearServerUrl?(): Promise<void> | void;
  clearSession(): Promise<void> | void;
  probeServer(url: string): Promise<string> | string;
  httpRequest(reqJson: string): Promise<string> | string;
  uploadMultipart(reqJson: string): Promise<string> | string;
  downloadBytesB64(path: string): Promise<string> | string;
  saveFileB64(filename: string, b64: string): Promise<boolean> | boolean;
  consumeSharedFile(): Promise<string> | string;
  peekPendingShared?(): Promise<string> | string;
  clearPendingShared?(): Promise<void> | void;
  uploadSharedFiles(targetPath?: string): Promise<string> | string;
  copySecretWithTtl(text: string, ttlSecs: number): Promise<void> | void;
  openExternalUrl?(url: string): Promise<void> | void;
  exitApp?(): void;
  secureSet(account: string, secret: string): Promise<void> | void;
  secureGet(account: string): Promise<string | null> | string | null;
  secureDelete(account: string): Promise<void> | void;
  setSystemBarStyle?(dark: boolean): void;
}

function getTauriInternals(): TauriInternals | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ ?? null;
}

function getHarmonyInternals(): HarmonyBridgeInternals | null {
  const w = window as unknown as { __MOTELY_HARMONY__?: HarmonyBridgeInternals };
  return w.__MOTELY_HARMONY__ ?? null;
}

export function getRuntime(): ClientRuntime {
  if (getTauriInternals()) return 'tauri';
  if (getHarmonyInternals()) return 'harmony';
  return 'web';
}

export function isNativeApp(): boolean {
  return getRuntime() !== 'web';
}

export function isDesktopApp(): boolean {
  if (cachedPlatformInfo) {
    return isNativeApp() && !cachedPlatformInfo.is_mobile;
  }
  return getTauriInternals() !== null;
}

let cachedPlatformInfo: PlatformInfo | null = null;

export function getCachedPlatformInfo(): PlatformInfo | null {
  return cachedPlatformInfo;
}

export function isLocalOfflineMode(): boolean {
  return isNativeApp() && !cachedPlatformInfo?.server_url;
}

export function setSystemBarStyle(dark: boolean): void {
  const harmony = getHarmonyInternals();
  if (harmony?.setSystemBarStyle) {
    try {
      harmony.setSystemBarStyle(dark);
    } catch {
      /* ignore */
    }
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, i + CHUNK);
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function triggerBrowserDownload(blob: Blob, filename: string): boolean {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export async function desktopInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const tauri = getTauriInternals();
  if (!tauri) {
    throw new Error('当前非 Tauri 客户端环境');
  }
  return tauri.invoke<T>(cmd, args);
}

export async function getPlatformInfo(): Promise<PlatformInfo> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    const info = await desktopInvoke<PlatformInfo>('get_platform_info');
    cachedPlatformInfo = info;
    if (info.os) {
      document.documentElement.dataset.platform = info.os;
    }
    return info;
  }
  if (rt === 'harmony') {
    const h = getHarmonyInternals()!;
    const raw = await h.getPlatformInfo();
    const info = (typeof raw === 'string' ? JSON.parse(raw) : raw) as PlatformInfo;
    cachedPlatformInfo = info;
    document.documentElement.dataset.platform = 'harmonyos';
    return info;
  }
  const webInfo: PlatformInfo = {
    runtime: 'web',
    os: 'browser',
    arch: 'web',
    version: '0.2.0',
    is_mobile: window.innerWidth <= 900,
    shortcut: '',
    shortcut_registered: false,
    asset_origin: '',
    server_url: window.location.origin,
    has_session: false,
    close_behavior: 'ask',
  };
  cachedPlatformInfo = webInfo;
  return webInfo;
}

export async function getDesktopInfo(): Promise<DesktopInfo | null> {
  if (!isNativeApp()) return null;
  try {
    const info = await getPlatformInfo();
    if (info.is_mobile) return null;
    return {
      os: info.os,
      version: info.version,
      shortcut: info.shortcut,
      shortcut_registered: info.shortcut_registered,
    };
  } catch {
    return null;
  }
}

export async function getServerUrl(): Promise<string | null> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    const url = await desktopInvoke<string | null>('get_server_url');
    if (cachedPlatformInfo) cachedPlatformInfo = { ...cachedPlatformInfo, server_url: url };
    return url;
  }
  if (rt === 'harmony') {
    return await getHarmonyInternals()!.getServerUrl();
  }
  return window.location.origin;
}

export async function setServerUrl(url: string): Promise<string> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    const normalized = await desktopInvoke<string>('set_server_url', { url });
    await getPlatformInfo();
    return normalized;
  }
  if (rt === 'harmony') {
    const normalized = await getHarmonyInternals()!.setServerUrl(url);
    await getPlatformInfo();
    return normalized;
  }
  return window.location.origin;
}

export async function clearServerUrl(): Promise<void> {
  const rt = getRuntime();
  if (rt === 'harmony') {
    const h = getHarmonyInternals();
    if (h?.clearServerUrl) {
      await h.clearServerUrl();
    } else if (h?.clearSession) {
      await h.clearSession();
    }
    await getPlatformInfo();
    return;
  }
  if (rt === 'tauri') {
    await desktopInvoke<void>('clear_session');
    if (cachedPlatformInfo) {
      cachedPlatformInfo = { ...cachedPlatformInfo, server_url: null, has_session: false };
    }
  }
}

export async function clearNativeSession(): Promise<void> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    await desktopInvoke<void>('clear_session');
    if (cachedPlatformInfo) cachedPlatformInfo = { ...cachedPlatformInfo, has_session: false };
    return;
  }
  if (rt === 'harmony') {
    await getHarmonyInternals()!.clearSession();
  }
}

export async function probeServer(url: string): Promise<ServerProbeResult> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    return await desktopInvoke<ServerProbeResult>('probe_server', { url });
  }
  if (rt === 'harmony') {
    const raw = await getHarmonyInternals()!.probeServer(url);
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as ServerProbeResult;
  }
  const res = await fetch('/api/health');
  const data = (await res.json()) as { ok: boolean; version: string };
  return { ok: data.ok, version: data.version, normalized_url: window.location.origin };
}

export async function nativeHttpRequest(req: NativeHttpReq): Promise<NativeHttpRes> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    return await desktopInvoke<NativeHttpRes>('native_http_request', { req });
  }
  if (rt === 'harmony') {
    const raw = await getHarmonyInternals()!.httpRequest(JSON.stringify(req));
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as NativeHttpRes;
  }
  throw new Error('Web 运行时不应调用 nativeHttpRequest');
}

export async function nativeUploadMultipart(params: NativeUploadParams): Promise<NativeHttpRes> {
  const rt = getRuntime();
  const bytes_b64 = bytesToBase64(params.bytes);
  if (rt === 'tauri') {
    return await desktopInvoke<NativeHttpRes>('native_upload_multipart', {
      path: params.path,
      fields: params.fields,
      fileField: params.file_field,
      fileName: params.file_name,
      mimeType: params.mime_type,
      bytesB64: bytes_b64,
    });
  }
  if (rt === 'harmony') {
    const raw = await getHarmonyInternals()!.uploadMultipart(
      JSON.stringify({
        path: params.path,
        fields: params.fields,
        file_field: params.file_field,
        file_name: params.file_name,
        mime_type: params.mime_type,
        bytes_b64,
      }),
    );
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as NativeHttpRes;
  }
  throw new Error('Web 运行时不应调用 nativeUploadMultipart');
}

/**
 * 原生侧直接上传已缓存的分享文件（仅鸿蒙端支持）。
 * 返回每个文件的上传结果：ok / metaJson / error。
 * targetPath 默认为 '/api/attachments'，在文件中转站页面时可传 '/api/drop'。
 */
export async function nativePeekSharedFiles(): Promise<PendingSharedFile[] | null> {
  if (getRuntime() !== 'harmony') {
    return [];
  }
  const h = getHarmonyInternals();
  if (!h?.peekPendingShared) {
    return null;
  }
  const raw = await h.peekPendingShared();
  if (!raw) {
    return [];
  }
  const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as PendingSharedFile[];
  return Array.isArray(parsed) ? parsed : [];
}

export async function nativeClearSharedFiles(): Promise<void> {
  if (getRuntime() !== 'harmony') {
    return;
  }
  const h = getHarmonyInternals();
  if (h?.clearPendingShared) {
    await h.clearPendingShared();
  }
}

export async function nativeUploadSharedFiles(targetPath?: string): Promise<SharedUploadResult[]> {
  if (getRuntime() !== 'harmony') {
    return [];
  }
  const raw = await getHarmonyInternals()!.uploadSharedFiles(targetPath);
  if (!raw) {
    return [];
  }
  const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as SharedUploadResult[];
  return Array.isArray(parsed) ? parsed : [];
}

/** Tauri 桌面端：原生文件选择器并走分片+SHA-256校验上传到文件中转站 */
export async function pickAndUploadDropFiles(opts?: {
  note?: string;
  pinned?: boolean;
  ttlSecs?: number;
}): Promise<UploadedDropResult[]> {
  return await desktopInvoke<UploadedDropResult[]>('native_pick_and_upload_drop_files', {
    note: opts?.note ?? null,
    pinned: opts?.pinned ?? null,
    ttlSecs: opts?.ttlSecs ?? null,
  });
}

/** Tauri 桌面端：将本地文件路径数组分片校验上传到文件中转站（用于原生拖拽与系统剪贴板粘贴） */
export async function uploadPathsToDrop(
  paths: string[],
  opts?: { note?: string; pinned?: boolean; ttlSecs?: number },
): Promise<UploadedDropResult[]> {
  if (!paths.length) return [];
  return await desktopInvoke<UploadedDropResult[]>('native_upload_paths_to_drop', {
    paths,
    note: opts?.note ?? null,
    pinned: opts?.pinned ?? null,
    ttlSecs: opts?.ttlSecs ?? null,
  });
}

/** Tauri 桌面端：读取操作系统文件剪贴板中的本地文件路径列表 */
export async function readClipboardFilePaths(): Promise<string[]> {
  if (getRuntime() !== 'tauri') return [];
  return await desktopInvoke<string[]>('native_read_clipboard_files');
}

/** Tauri 桌面端：Range 断点校验下载中转站文件并弹出系统保存对话框 */
export async function downloadDropFileAndSave(
  id: string,
  origName: string,
  expectedSha256: string,
  expectedSize: number,
): Promise<boolean> {
  return await desktopInvoke<boolean>('native_drop_download_and_save', {
    id,
    origName,
    expectedSha256,
    expectedSize,
  });
}

/** Tauri 桌面端：Range 校验下载中转站文件后直接写入操作系统文件剪贴板 */
export async function copyDropFileToClipboard(
  id: string,
  origName: string,
  expectedSha256: string,
  expectedSize: number,
): Promise<void> {
  await desktopInvoke<void>('native_drop_copy_to_clipboard', {
    id,
    origName,
    expectedSha256,
    expectedSize,
  });
}

export async function nativeDownloadBytes(path: string): Promise<ArrayBuffer> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    return await desktopInvoke<ArrayBuffer>('native_download_bytes', { path });
  }
  if (rt === 'harmony') {
    const b64 = await getHarmonyInternals()!.downloadBytesB64(path);
    const bytes = base64ToBytes(b64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  const res = await fetch(path);
  if (!res.ok) throw new Error(`下载失败: HTTP ${res.status}`);
  return res.arrayBuffer();
}

export async function nativeDownloadAndSave(
  path: string,
  fallbackFilename: string,
): Promise<boolean> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    return await desktopInvoke<boolean>('native_download_and_save', {
      path,
      fallbackFilename,
    });
  }
  const buf = await nativeDownloadBytes(path);
  return saveFile(new Blob([buf]), fallbackFilename);
}

export async function saveFile(blob: Blob, filename: string): Promise<boolean> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return await desktopInvoke<boolean>('save_bytes_dialog', {
      filename,
      bytesB64: bytesToBase64(bytes),
    });
  }
  if (rt === 'harmony') {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return await getHarmonyInternals()!.saveFileB64(filename, bytesToBase64(bytes));
  }
  return triggerBrowserDownload(blob, filename);
}

/**
 * 解析附件静态资源 URL（Web 端返回相对路径，原生端映射到自定义拦截协议，自动携带会话鉴权）
 */
export function resolveAssetUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  if (!isNativeApp()) return path;
  const origin = cachedPlatformInfo?.asset_origin || 'motely-asset://localhost';
  return `${origin.replace(/\/+$/, '')}${path}`;
}

export async function startWindowDrag(): Promise<void> {
  if (getRuntime() !== 'tauri' || cachedPlatformInfo?.is_mobile) return;
  try {
    await desktopInvoke<void>('start_window_drag');
  } catch {
    /* ignore */
  }
}

export async function toggleWindowMaximize(): Promise<void> {
  if (getRuntime() !== 'tauri' || cachedPlatformInfo?.is_mobile) return;
  try {
    await desktopInvoke<void>('toggle_window_maximize');
  } catch {
    /* ignore */
  }
}

export async function setCloseBehavior(behavior: CloseBehavior): Promise<CloseBehavior> {
  if (getRuntime() !== 'tauri') return behavior;
  const saved = await desktopInvoke<CloseBehavior>('set_close_behavior', { behavior });
  if (cachedPlatformInfo) {
    cachedPlatformInfo = { ...cachedPlatformInfo, close_behavior: saved };
  }
  return saved;
}

export async function setSessionPersistence(
  mode: SessionPersistence,
): Promise<SessionPersistence> {
  if (getRuntime() !== 'tauri') return mode;
  const saved = await desktopInvoke<SessionPersistence>('set_session_persistence', { mode });
  if (cachedPlatformInfo) {
    cachedPlatformInfo = { ...cachedPlatformInfo, session_persistence: saved };
  }
  return saved;
}

export async function hideMainWindow(): Promise<void> {
  if (getRuntime() !== 'tauri' || cachedPlatformInfo?.is_mobile) return;
  try {
    await desktopInvoke<void>('hide_main_window');
  } catch {
    /* ignore */
  }
}

export async function quitNativeApp(): Promise<void> {
  if (getRuntime() !== 'tauri') return;
  try {
    await desktopInvoke<void>('quit_app');
  } catch {
    /* ignore */
  }
}

export async function copyTextNative(text: string): Promise<boolean> {
  const rt = getRuntime();
  if (rt === 'tauri' && !cachedPlatformInfo?.is_mobile) {
    try {
      await desktopInvoke<void>('copy_secret_with_ttl', { text, ttlSecs: 0 });
      return true;
    } catch {
      return false;
    }
  }
  if (rt === 'harmony') {
    try {
      await getHarmonyInternals()!.copySecretWithTtl(text, 0);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function copySecretWithTtl(text: string, ttlSecs = 30): Promise<void> {
  const rt = getRuntime();
  if (rt === 'tauri' && !cachedPlatformInfo?.is_mobile) {
    try {
      await desktopInvoke<void>('copy_secret_with_ttl', { text, ttlSecs });
      return;
    } catch {
      /* 回退浏览器剪贴板 */
    }
  } else if (rt === 'harmony') {
    try {
      await getHarmonyInternals()!.copySecretWithTtl(text, ttlSecs);
      return;
    } catch {
      /* fallback */
    }
  }
  await navigator.clipboard?.writeText(text).catch(() => {});
  if (ttlSecs > 0) {
    window.setTimeout(() => {
      void navigator.clipboard?.writeText('').catch(() => {});
    }, ttlSecs * 1000);
  }
}

export async function keychainSet(account: string, secret: string): Promise<void> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    await desktopInvoke<void>('keychain_set', { account, secret });
    return;
  }
  if (rt === 'harmony') {
    await getHarmonyInternals()!.secureSet(account, secret);
    return;
  }
  throw new Error('当前非原生客户端环境');
}

export async function keychainGet(account: string): Promise<string | null> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    try {
      return await desktopInvoke<string | null>('keychain_get', { account });
    } catch {
      return null;
    }
  }
  if (rt === 'harmony') {
    try {
      return await getHarmonyInternals()!.secureGet(account);
    } catch {
      return null;
    }
  }
  return null;
}

export async function keychainDelete(account: string): Promise<void> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    try {
      await desktopInvoke<void>('keychain_delete', { account });
    } catch {
      /* ignore */
    }
    return;
  }
  if (rt === 'harmony') {
    try {
      await getHarmonyInternals()!.secureDelete(account);
    } catch {
      /* ignore */
    }
  }
}

const LOCAL_UPDATE_SETTINGS_KEY = 'motely-update-settings';
const DEFAULT_GITHUB_RELEASE_URL = 'https://github.com/cuakerlab/Motely/releases/latest';

function readLocalUpdateSettings(): UpdateSettings {
  try {
    const raw = localStorage.getItem(LOCAL_UPDATE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UpdateSettings>;
      const source: UpdateSource =
        parsed.source === 'github' || parsed.source === 'server' || parsed.source === 'custom'
          ? parsed.source
          : 'auto';
      return {
        auto_check: parsed.auto_check !== false,
        source,
        custom_url: typeof parsed.custom_url === 'string' && parsed.custom_url.trim()
          ? parsed.custom_url.trim()
          : null,
        skipped_version: typeof parsed.skipped_version === 'string' && parsed.skipped_version.trim()
          ? parsed.skipped_version.trim()
          : null,
      };
    }
  } catch {
    /* ignore */
  }
  return {
    auto_check: getRuntime() !== 'harmony',
    source: 'auto',
    custom_url: null,
    skipped_version: null,
  };
}

function compareSemverClient(a: string, b: string): number {
  const clean = (s: string) => s.trim().replace(/^v/i, '').split('-', 1)[0];
  const pa = clean(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = clean(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function getUpdateSettings(): Promise<UpdateSettings> {
  if (getRuntime() === 'tauri') {
    return await desktopInvoke<UpdateSettings>('get_update_settings');
  }
  return readLocalUpdateSettings();
}

export async function setUpdateSettings(patch: UpdateSettingsPatch): Promise<UpdateSettings> {
  if (getRuntime() === 'tauri') {
    return await desktopInvoke<UpdateSettings>('set_update_settings', { patch });
  }
  const cur = readLocalUpdateSettings();
  const next: UpdateSettings = {
    auto_check: patch.auto_check ?? cur.auto_check,
    source: patch.source ?? cur.source,
    custom_url: patch.custom_url !== undefined ? (patch.custom_url?.trim() || null) : cur.custom_url,
    skipped_version: patch.clear_skipped
      ? null
      : patch.skipped_version !== undefined
        ? (patch.skipped_version?.trim() || null)
        : cur.skipped_version,
  };
  try {
    localStorage.setItem(LOCAL_UPDATE_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export async function checkAppUpdate(manual = false): Promise<UpdateCheckResult> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    return await desktopInvoke<UpdateCheckResult>('check_app_update', { manual });
  }

  const info = cachedPlatformInfo ?? (await getPlatformInfo());
  const current = info.version || '0.2.0';
  if (rt === 'harmony') {
    const settings = readLocalUpdateSettings();
    let manifest: {
      version?: string;
      notes?: string;
      pub_date?: string;
      platforms?: Record<string, { url?: string }>;
    } | null = null;
    let usedSource: string | null = null;

    if (
      (settings.source === 'auto' || settings.source === 'server') &&
      info.server_url
    ) {
      try {
        const res = await nativeHttpRequest({ method: 'GET', path: '/api/updates/latest.json' });
        if (res.status >= 200 && res.status < 300) {
          manifest = JSON.parse(res.body);
          usedSource = 'server';
        }
      } catch {
        /* 尝试回退 GitHub Releases API */
      }
    }

    if (!manifest && settings.source !== 'server' && settings.source !== 'custom') {
      try {
        const resp = await fetch('https://api.github.com/repos/cuakerlab/Motely/releases/latest');
        if (resp.ok) {
          const gh = (await resp.json()) as {
            tag_name?: string;
            body?: string;
            published_at?: string;
            html_url?: string;
            assets?: Array<{ name?: string; browser_download_url?: string }>;
          };
          const latest = (gh.tag_name || '').replace(/^v/i, '');
          const hapAsset = (gh.assets || []).find((a) => (a.name || '').toLowerCase().endsWith('.hap'));
          const hasNew = Boolean(latest && compareSemverClient(current, latest) < 0);
          return {
            has_update: hasNew,
            current_version: current,
            latest_version: latest || null,
            mode: hasNew ? 'manual' : 'none',
            notes: gh.body || null,
            pub_date: gh.published_at || null,
            download_url: hapAsset?.browser_download_url || gh.html_url || DEFAULT_GITHUB_RELEASE_URL,
            release_url: gh.html_url || DEFAULT_GITHUB_RELEASE_URL,
            source_used: 'github',
            skipped: Boolean(latest && settings.skipped_version === latest),
            warning: hasNew ? tGlobal('err.harmonyManualInstall') : null,
          };
        }
      } catch {
        if (manual) throw new Error(tGlobal('err.checkUpdateFailed'));
      }
    }

    if (manifest?.version) {
      const latest = manifest.version.replace(/^v/i, '');
      const hasNew = compareSemverClient(current, latest) < 0;
      const dl =
        manifest.platforms?.['harmonyos-arm64']?.url ||
        manifest.platforms?.harmonyos?.url ||
        (info.server_url ? `${info.server_url.replace(/\/+$/, '')}/api/updates/` : DEFAULT_GITHUB_RELEASE_URL);
      return {
        has_update: hasNew,
        current_version: current,
        latest_version: latest,
        mode: hasNew ? 'manual' : 'none',
        notes: manifest.notes || null,
        pub_date: manifest.pub_date || null,
        download_url: dl,
        release_url: DEFAULT_GITHUB_RELEASE_URL,
        source_used: usedSource,
        skipped: Boolean(settings.skipped_version === latest),
        warning: hasNew ? tGlobal('err.harmonyManualUpdate') : null,
      };
    }
    if (manual) {
      throw new Error(tGlobal('err.noUpdateManifest'));
    }
  }

  return {
    has_update: false,
    current_version: current,
    latest_version: null,
    mode: 'none',
    notes: null,
    pub_date: null,
    download_url: null,
    release_url: null,
    source_used: null,
    skipped: false,
    warning: null,
  };
}

export async function installAppUpdate(): Promise<void> {
  if (getRuntime() !== 'tauri') {
    throw new Error(tGlobal('err.inAppUpdateUnsupported'));
  }
  await desktopInvoke<void>('download_and_install_update');
}

export async function openExternalUrl(url: string): Promise<void> {
  const rt = getRuntime();
  if (rt === 'tauri') {
    await desktopInvoke<void>('open_external_url', { url });
    return;
  }
  if (rt === 'harmony') {
    const h = getHarmonyInternals();
    if (h?.openExternalUrl) {
      await h.openExternalUrl(url);
      return;
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function setAppLocale(locale: 'zh-CN' | 'en-US'): Promise<void> {
  if (getRuntime() !== 'tauri') return;
  try {
    await desktopInvoke<void>('set_app_locale', { locale });
  } catch {
    /* ignore on unsupported targets */
  }
}

export function exitNativeApp(): void {
  const rt = getRuntime();
  if (rt === 'harmony') {
    getHarmonyInternals()?.exitApp?.();
  }
}
