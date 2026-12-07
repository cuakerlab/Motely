export type ClientRuntime = 'web' | 'tauri' | 'harmony';
export type CloseBehavior = 'ask' | 'background' | 'quit';
export type SessionPersistence = 'encrypted_disk' | 'memory_only';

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
  clearSession(): Promise<void> | void;
  probeServer(url: string): Promise<string> | string;
  httpRequest(reqJson: string): Promise<string> | string;
  uploadMultipart(reqJson: string): Promise<string> | string;
  downloadBytesB64(path: string): Promise<string> | string;
  saveFileB64(filename: string, b64: string): Promise<boolean> | boolean;
  consumeSharedFile(): Promise<string> | string;
  uploadSharedFiles(): Promise<string> | string;
  copySecretWithTtl(text: string, ttlSecs: number): Promise<void> | void;
  secureSet(account: string, secret: string): Promise<void> | void;
  secureGet(account: string): Promise<string | null> | string | null;
  secureDelete(account: string): Promise<void> | void;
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
    version: '0.1.1',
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
 * 返回每个文件的上传结果：ok / metaJson（服务端返回的 AttachmentMeta）/ error。
 * 这样大文件不必转成 base64 跨桥来回传两遍。
 */
export async function nativeUploadSharedFiles(): Promise<SharedUploadResult[]> {
  if (getRuntime() !== 'harmony') {
    return [];
  }
  const raw = await getHarmonyInternals()!.uploadSharedFiles();
  if (!raw) {
    return [];
  }
  const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as SharedUploadResult[];
  return Array.isArray(parsed) ? parsed : [];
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
