import { tGlobal, translateError } from '../i18n';
import {
  base64ToBytes,
  isLocalOfflineMode,
  isNativeApp,
  nativeHttpRequest,
  nativeUploadMultipart,
} from '../platform/bridge';
import { localApi } from '../offline/localStore';
import {
  TransferHttpError,
  type TransferProgress,
  downloadVerifiedBytes,
  uploadFileReliably,
} from '../utils/transferEngine';

export interface Notebook {
  id: string;
  name: string;
  sort: number;
  note_count: number;
  scope?: 'personal' | 'family' | string;
  /** 当前用户给这个笔记本起的名字；缺省表示沿用默认名 */
  custom_name?: string | null;
  /** 自建笔记本的创建者；缺省表示内置默认笔记本 */
  owner_id?: string | null;
}

/** 笔记二级分组，归属某个笔记本；未分组的笔记 group_id 为 null，不落分组实体 */
export interface NoteGroup {
  id: string;
  notebook_id: string;
  name: string;
  sort: number;
  collapsed: boolean;
  note_count: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface AttachmentMeta {
  sha256: string;
  orig_name: string;
  mime: string;
  is_image: boolean;
  e2ee: boolean;
  enc_nonce?: string | null;
  size: number;
  width?: number;
  height?: number;
  created_at: number;
}

export interface NoteSummary {
  id: string;
  notebook_id: string;
  group_id?: string | null;
  title: string;
  excerpt: string;
  is_locked: boolean;
  /** 私密笔记标题线索：上锁时用户选择保留的短标题片段，用于列表区分 */
  title_hint?: string | null;
  pinned: boolean;
  version: number;
  updated_at: number;
  tags: string[];
  has_image: boolean;
  has_file: boolean;
  owner_id?: string;
  owner_name?: string;
  visibility?: 'private' | 'family_read' | 'family_edit' | string;
  last_editor_id?: string | null;
  last_editor_name?: string | null;
  can_edit?: boolean;
  can_delete?: boolean;
}

export interface Note {
  id: string;
  notebook_id: string;
  group_id?: string | null;
  title: string;
  body_md: string;
  is_locked: boolean;
  enc_nonce?: string | null;
  /** 私密笔记标题线索：上锁时用户选择保留的短标题片段 */
  title_hint?: string | null;
  pinned: boolean;
  version: number;
  created_at: number;
  updated_at: number;
  tags: string[];
  attachments: AttachmentMeta[];
  owner_id?: string;
  owner_name?: string;
  visibility?: 'private' | 'family_read' | 'family_edit' | string;
  last_editor_id?: string | null;
  last_editor_name?: string | null;
  can_edit?: boolean;
  can_delete?: boolean;
}

export interface VaultWrappedKey {
  id: string;
  method: 'passphrase' | 'recovery' | 'prf' | 'keychain' | string;
  credential_id: string | null;
  kdf_params: string | null;
  salt_hex: string | null;
  wrapped_key_hex: string;
}

export interface VaultKeysResponse {
  initialized: boolean;
  keys: VaultWrappedKey[];
  item_count: number;
}

export interface VaultItemRecord {
  id: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  sync_seq: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface VaultRevisionRecord {
  id: string;
  item_id: string;
  ciphertext_hex: string;
  nonce_hex: string;
  version: number;
  created_at: number;
}

export interface DoctorReport {
  sqlcipher_ok: boolean;
  integrity: string;
  notes_count: number;
  locked_notes_count: number;
  vault_items_count: number;
  revisions_count: number;
  fts_blocks: number;
  attachments_count: number;
  orphan_attachments_count: number;
  attachments_dir_ok: boolean;
}

export interface BlobVerifyFailure {
  scope: 'attachment' | 'drop' | string;
  id: string;
  orig_name: string;
  reason: string;
}

export interface BlobIntegrityReport {
  checked_at: number;
  attachments_checked: number;
  drop_files_checked: number;
  ok_count: number;
  failed: BlobVerifyFailure[];
}

export interface DropFile {
  id: string;
  orig_name: string;
  mime: string;
  is_image: boolean;
  size: number;
  sha256: string;
  note: string;
  source_device: string;
  pinned: boolean;
  download_count: number;
  created_at: number;
  expires_at: number | null;
  owner_id?: string;
  owner_name?: string;
  visibility?: 'private' | 'family' | string;
}

export interface DropStats {
  total_count: number;
  pinned_count: number;
  total_bytes: number;
}

export interface DropListResponse {
  items: DropFile[];
  stats: DropStats;
  max_bytes: number;
}

export interface DropShareInfo {
  id: string;
  file_id: string;
  share_url: string;
  max_downloads: number | null;
  download_count: number;
  expires_at: number | null;
  created_at: number;
}

export interface DropShareStatus {
  active: boolean;
  share: Omit<DropShareInfo, 'share_url'> | null;
}

export interface PublicDropShare {
  file: {
    id: string;
    orig_name: string;
    mime: string;
    is_image: boolean;
    size: number;
    sha256: string;
    note: string;
    source_device: string;
    created_at: number;
  };
  max_downloads: number | null;
  download_count: number;
  expires_at: number | null;
}

export interface BackupFileInfo {
  name: string;
  kind: 'mbk2' | 'mbk1' | 'age' | 'db' | string;
  size: number;
  modified_at: number;
  restorable_in_web: boolean;
}

export interface BackupManifest {
  created_at: string;
  snapshot_file: string;
  snapshot_sha256: string;
  snapshot_size: number;
  notes_count: number;
  locked_notes_count: number;
  vault_items_count: number;
  attachments_count: number;
  encrypted_with: string;
  storage_key_included: boolean;
}

export interface RestoreSummary {
  restored_from: string;
  format: string;
  notes_count: number;
  locked_notes_count: number;
  vault_items_count: number;
  attachments_restored: number;
  pre_restore_snapshot: string;
  storage_key_updated: boolean;
}

export type VaultItemType = 'login' | 'card' | 'wifi' | 'key' | 'apikey' | 'note';

export interface VaultField {
  k: string;
  v: string;
  secret?: boolean;
}

export interface VaultItemPayload {
  type: VaultItemType;
  title: string;
  sub?: string;
  url?: string;
  fields: VaultField[];
  totp_secret?: string;
  notes?: string;
}

export interface DecryptedVaultItem {
  id: string;
  version: number;
  updated_at: number;
  deleted_at: number | null;
  payload: VaultItemPayload;
}

export interface NoteRevision {
  id: string;
  note_id: string;
  body_md: string;
  created_at: number;
  editor_id?: string | null;
  editor_name?: string | null;
}

export interface SearchHit {
  note_id: string;
  notebook_id: string;
  title: string;
  heading: string;
  line_no: number;
  snippet: string;
  score: number;
}

export interface PublicUserInfo {
  id: string;
  username: string;
  display_name: string;
  avatar_color: string;
  role: 'owner' | 'member' | string;
  totp_enabled: boolean;
  status: 'active' | 'disabled' | string;
  created_at: number;
}

export interface FamilyConfig {
  enabled: boolean;
  family_name: string;
  updated_at: number;
}

export interface FamilyInviteRecord {
  id: string;
  display_hint: string;
  created_by: string;
  expires_at: number;
  used_by: string | null;
  used_at: number | null;
  created_at: number;
}

export interface FamilyOverview {
  config: FamilyConfig;
  me: PublicUserInfo | null;
  members: PublicUserInfo[];
  invites: FamilyInviteRecord[];
}

export interface PublicInviteInfo {
  valid: boolean;
  family_name?: string;
  display_hint?: string;
  expires_at?: number;
  error?: string;
}

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  totp_enabled: boolean;
  device_id: string | null;
  public_domain: string | null;
  family_enabled?: boolean;
  family_name?: string;
  has_multiple_users?: boolean;
  user?: PublicUserInfo | null;
  demo?: boolean;
}

export interface HealthInfo {
  ok: boolean;
  version: string;
  demo?: boolean;
  demo_passphrase?: string | null;
  demo_max_upload_bytes?: number | null;
  demo_message?: string | null;
}

export interface DeviceInfo {
  id: string;
  name: string;
  kind: string;
  created_at: number;
  last_seen_at: number;
}

export interface AuditEntry {
  id: string;
  at: number;
  event: string;
  device_id: string | null;
  ip: string | null;
  ok: boolean;
}

export interface CaptureTokenInfo {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface McpTokenInfo {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface McpNoteGrantInfo {
  id: string;
  note_id: string;
  note_title: string;
  source: 'created_by_mcp' | 'shared_link' | string;
  mcp_token_id: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
}

export interface CreateNoteAiGrantResult {
  grant: McpNoteGrantInfo;
  grant_token: string;
  note_url: string;
}

export interface NoteShareInfo {
  id: string;
  note_id: string;
  note_title: string;
  token: string;
  share_url: string;
  created_at: number;
  expires_at: number | null;
}

export interface NoteShareStatus {
  active: boolean;
  share: NoteShareInfo | null;
}

export interface PublicShareNote {
  id: string;
  title: string;
  body_md: string;
  updated_at: number;
  tags: string[];
  attachments: AttachmentMeta[];
  share_expires_at: number | null;
}

export interface PairStartInfo {
  pair_id: string;
  code: string;
  emojis: string[];
  expires_in_secs: number;
}

export interface CaptchaChallengeInfo {
  challenge_id: string;
  bg_image: string;
  piece_image: string;
  y: number;
  width: number;
  height: number;
  piece_size: number;
  expires_in_secs: number;
}

export interface CaptchaTrailPoint {
  x: number;
  y: number;
  t: number;
}

export interface PairLookupInfo {
  pair_id: string;
  code: string;
  device_name: string;
  ip: string;
  emojis: string[];
}

export interface SyncNoteDelta extends Note {
  sync_seq: number;
  deleted_at: number | null;
}

/** 分组的增量变更（含软删除墓碑） */
export interface SyncGroupDelta {
  id: string;
  notebook_id: string;
  name: string;
  sort: number;
  collapsed: boolean;
  sync_seq: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface SyncPullResponse {
  note_cursor: number;
  vault_cursor: number;
  group_cursor: number;
  latest_note_seq: number;
  latest_vault_seq: number;
  latest_group_seq: number;
  has_more: boolean;
  notes: SyncNoteDelta[];
  groups: SyncGroupDelta[];
  vault_items: VaultItemRecord[];
  server_time: number;
}

export type SyncNoteOp =
  | {
      op: 'create';
      client_op_id?: string;
      id?: string;
      notebook_id?: string;
      title: string;
      body_md: string;
      pinned?: boolean;
    }
  | {
      op: 'update';
      client_op_id?: string;
      id: string;
      base_version: number;
      notebook_id?: string;
      title?: string;
      body_md?: string;
      pinned?: boolean;
    }
  | {
      op: 'delete';
      client_op_id?: string;
      id: string;
      base_version?: number;
    }
  | {
      op: 'restore';
      client_op_id?: string;
      id: string;
    };

export type SyncVaultOp =
  | {
      op: 'create';
      client_op_id?: string;
      id?: string;
      ciphertext_hex: string;
      nonce_hex: string;
    }
  | {
      op: 'update';
      client_op_id?: string;
      id: string;
      base_version: number;
      ciphertext_hex: string;
      nonce_hex: string;
    }
  | {
      op: 'delete';
      client_op_id?: string;
      id: string;
      base_version?: number;
    }
  | {
      op: 'restore';
      client_op_id?: string;
      id: string;
    };

export interface SyncPushRequest {
  notes?: SyncNoteOp[];
  vault_items?: SyncVaultOp[];
}

export interface SyncAppliedItem {
  entity: string;
  id: string;
  op: string;
  client_op_id: string | null;
  version: number;
  sync_seq: number;
}

export interface SyncConflict {
  entity: string;
  id: string;
  client_op_id: string | null;
  reason: string;
  server_version: number | null;
  server_updated_at: number | null;
}

export interface SyncPushResponse {
  applied: SyncAppliedItem[];
  conflicts: SyncConflict[];
  latest_note_seq: number;
  latest_vault_seq: number;
  server_time: number;
}

export class UnauthorizedError extends Error {
  constructor(message = tGlobal('err.unauthorized')) {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export class StepUpRequiredError extends Error {
  constructor(message = tGlobal('err.stepUpRequired')) {
    super(message);
    this.name = 'StepUpRequiredError';
  }
}

export class TotpRequiredError extends Error {
  constructor(message = tGlobal('err.totpRequired')) {
    super(message);
    this.name = 'TotpRequiredError';
  }
}

export class ConflictError extends Error {
  currentVersion?: number;
  constructor(message: string, currentVersion?: number) {
    super(message);
    this.name = 'ConflictError';
    this.currentVersion = currentVersion;
  }
}

let onUnauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorizedHandler = fn;
}

let inFlightRequests = 0;
const inFlightListeners = new Set<(count: number) => void>();

function notifyInFlight() {
  for (const fn of inFlightListeners) fn(inFlightRequests);
}

export function subscribeInFlightRequests(fn: (count: number) => void): () => void {
  inFlightListeners.add(fn);
  fn(inFlightRequests);
  return () => {
    inFlightListeners.delete(fn);
  };
}

async function trackRequest<T>(fn: () => Promise<T>): Promise<T> {
  inFlightRequests += 1;
  notifyInFlight();
  try {
    return await fn();
  } finally {
    inFlightRequests = Math.max(0, inFlightRequests - 1);
    notifyInFlight();
  }
}

function throwHttpError(status: number, text: string, notifyAuth = true): never {
  let msg = text || `HTTP ${status}`;
  let code: string | undefined;
  let curVer: number | undefined;
  let totpReq = false;
  try {
    const json = JSON.parse(text) as {
      error?: string;
      code?: string;
      current_version?: number;
      totp_required?: boolean;
    };
    if (json.error) msg = json.error;
    code = json.code;
    curVer = json.current_version;
    totpReq = Boolean(json.totp_required);
  } catch {
    /* raw text */
  }
  msg = translateError(msg, code);
  if (status === 401) {
    if (totpReq) throw new TotpRequiredError(msg);
    if (notifyAuth && code === 'UNAUTHORIZED') {
      onUnauthorizedHandler?.();
    }
    throw new UnauthorizedError(msg);
  }
  if (status === 403 && code === 'STEP_UP_REQUIRED') {
    throw new StepUpRequiredError(msg);
  }
  if (status === 409) {
    throw new ConflictError(msg, curVer);
  }
  throw new HttpStatusError(status, msg);
}

/** 携带 HTTP 状态码的业务错误：用于区分「可重试的网关错误」与「业务错误」 */
export class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

/**
 * FRP 内网穿透部署下，家里的 frpc 隧道会周期性重建，
 * 此刻正在传输的请求会被网关回 502（连接被 reset）。
 * 这类错误是可恢复的：隧道一般 2~3 秒即可重连，客户端退避重试即可成功。
 */
export class TunnelError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'TunnelError';
    this.status = status;
  }
}

/** 网关层瞬断状态码：重试有意义 */
function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** 原生层抛出的网络异常（连接被 reset / 超时）同样属于隧道抖动 */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof TunnelError) return isRetryableStatus(e.status);
  if (e instanceof HttpStatusError) return isRetryableStatus(e.status);
  if (e instanceof UnauthorizedError) return false;
  if (e instanceof TotpRequiredError) return false;
  if (e instanceof StepUpRequiredError) return false;
  if (e instanceof ConflictError) return false;
  // 其余 Error 均按网络异常处理（原生层连接重置、fetch 失败等）
  return e instanceof Error;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * 幂等请求的退避重试：读取类请求与附件上传都走这里。
 * 附件按内容 sha256 去重，重复上传不会产生垃圾数据，重试是安全的。
 */
async function withTunnelRetry<T>(
  fn: () => Promise<T>,
  attempts = 4,
  baseDelayMs = 1500,
): Promise<T> {
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (i === attempts - 1 || !isNetworkError(e)) throw e;
      await sleep(baseDelayMs * Math.pow(2, i));
    }
  }
  throw lastError;
}

function normalizeHeaders(h?: HeadersInit): Record<string, string> | undefined {
  if (!h) return undefined;
  if (h instanceof Headers) {
    const out: Record<string, string> = {};
    h.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(h)) {
    const out: Record<string, string> = {};
    for (const [k, v] of h) out[k] = v;
    return out;
  }
  return { ...h };
}

async function req<T>(url: string, init?: RequestInit, notifyAuth = true): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  const attempt = async (): Promise<T> => {
    if (isNativeApp()) {
      const res = await nativeHttpRequest({
        method: init?.method || 'GET',
        path: url,
        headers: normalizeHeaders(init?.headers),
        body_text: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (res.status < 200 || res.status >= 300) {
        if (isRetryableStatus(res.status)) {
          throw new TunnelError(res.status, tGlobal('err.gatewayRetrying', { status: res.status }));
        }
        throwHttpError(res.status, res.body, notifyAuth);
      }
      if (res.status === 204) return undefined as T;
      return JSON.parse(res.body) as T;
    }

    const res = await fetch(url, init);
    if (!res.ok) {
      const text = await res.text();
      if (isRetryableStatus(res.status)) {
        throw new TunnelError(res.status, tGlobal('err.gatewayRetrying', { status: res.status }));
      }
      throwHttpError(res.status, text, notifyAuth);
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  };

  // 只对幂等的读取请求自动重试，避免重复创建/删除
  if (method === 'GET' || method === 'HEAD') {
    return trackRequest(() => withTunnelRetry(attempt));
  }
  return trackRequest(attempt);
}

async function downloadBlob(url: string, fallbackFilename: string): Promise<{ blob: Blob; filename: string }> {
  return trackRequest(async () => {
    if (isNativeApp()) {
      const res = await nativeHttpRequest({
        method: 'GET',
        path: url,
        response_type: 'base64',
      });
      if (res.status < 200 || res.status >= 300) {
        const decoded = res.is_base64 ? new TextDecoder().decode(base64ToBytes(res.body)) : res.body;
        throwHttpError(res.status, decoded, true);
      }
      const disp = res.headers['content-disposition'] || '';
      const match = disp.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : fallbackFilename;
      const bytes = base64ToBytes(res.body);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return {
        blob: new Blob([copy.buffer], { type: res.headers['content-type'] || 'application/octet-stream' }),
        filename,
      };
    }

    const res = await fetch(url);
    if (!res.ok) {
      const text = await res.text();
      throwHttpError(res.status, text, true);
    }
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : fallbackFilename;
    return { blob: await res.blob(), filename };
  });
}

export const api = {
  health: () =>
    isLocalOfflineMode() ? localApi.health() : req<HealthInfo>('/api/health', undefined, false),
  authStatus: () =>
    isLocalOfflineMode() ? localApi.authStatus() : req<AuthStatus>('/api/auth/status', undefined, false),
  verifySetupToken: (token: string) =>
    req<{ ok: boolean; suggested_passphrase: string }>(
      '/api/setup/verify-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      },
      false,
    ),
  finishSetup: (token: string, passphrase: string) =>
    req<{ ok: boolean; device_id: string; recovery_codes: string[] }>(
      '/api/setup/finish',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, passphrase }),
      },
      false,
    ),
  getCaptcha: () => req<CaptchaChallengeInfo>('/api/auth/captcha', undefined, false),
  verifyCaptcha: (
    challenge_id: string,
    x: number,
    duration_ms: number,
    trail: CaptchaTrailPoint[],
  ) =>
    req<{ ok: boolean; captcha_token: string; expires_in_secs: number }>(
      '/api/auth/captcha/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge_id, x, duration_ms, trail }),
      },
      false,
    ),
  loginPassphrase: (passphrase: string, totp_code?: string, username?: string, captcha_token?: string) =>
    req<{ ok: boolean; device_id: string; user?: PublicUserInfo }>(
      '/api/auth/passphrase',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase, totp_code, username, captcha_token }),
      },
      false,
    ),
  loginRecovery: (code: string, username?: string, captcha_token?: string) =>
    req<{ ok: boolean; device_id: string; user?: PublicUserInfo }>(
      '/api/auth/recovery',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, username, captcha_token }),
      },
      false,
    ),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, false),
  stepUp: (passphrase: string) =>
    req<{ ok: boolean }>('/api/auth/step-up', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase }),
    }),
  changePassphrase: (new_passphrase: string) =>
    req<{ ok: boolean }>('/api/auth/passphrase/change', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ new_passphrase }),
    }),
  totpSetup: () => req<{ secret: string; otpauth_uri: string }>('/api/auth/totp/setup', { method: 'POST' }),
  totpConfirm: (code: string) =>
    req<{ ok: boolean }>('/api/auth/totp/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }),
  totpDisable: () => req<{ ok: boolean }>('/api/auth/totp/disable', { method: 'POST' }),
  pairStart: () =>
    req<PairStartInfo>(
      '/api/pair/start',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      false,
    ),
  pairPoll: (pairId: string) =>
    req<{ status: 'pending' | 'approved' | 'expired'; expires_in_secs?: number }>(
      `/api/pair/${encodeURIComponent(pairId)}/poll`,
      undefined,
      false,
    ),
  pairLookup: (code: string) =>
    req<PairLookupInfo>('/api/pair/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }),
  pairApprove: (code: string) =>
    req<PairLookupInfo>('/api/pair/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }),
  devices: () => req<{ current_device_id: string; devices: DeviceInfo[] }>('/api/devices'),
  revokeDevice: (id: string) =>
    req<void>(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  recoveryStatus: () => req<{ remaining: number; total: number }>('/api/recovery/status'),
  regenerateRecovery: () =>
    req<{ recovery_codes: string[] }>('/api/recovery/regenerate', { method: 'POST' }),
  captureTokens: () => req<CaptureTokenInfo[]>('/api/capture-tokens'),
  createCaptureToken: (name: string) =>
    req<{ info: CaptureTokenInfo; token: string }>('/api/capture-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  deleteCaptureToken: (id: string) =>
    req<void>(`/api/capture-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  mcpTokens: () => req<McpTokenInfo[]>('/api/mcp-tokens'),
  createMcpToken: (name: string) =>
    req<{ info: McpTokenInfo; token: string }>('/api/mcp-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  deleteMcpToken: (id: string) =>
    req<void>(`/api/mcp-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  mcpGrants: () => req<McpNoteGrantInfo[]>('/api/mcp-grants'),
  revokeMcpGrant: (id: string) =>
    req<void>(`/api/mcp-grants/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  revokeAllMcpGrants: () =>
    req<{ ok: boolean; revoked: number }>('/api/mcp-grants', { method: 'DELETE' }),
  createNoteAiGrant: (noteId: string, ttlHours?: number) =>
    req<CreateNoteAiGrantResult>(`/api/notes/${encodeURIComponent(noteId)}/ai-grant`, {
      method: 'POST',
      ...(ttlHours
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ttl_hours: ttlHours }),
          }
        : {}),
    }),
  revokeNoteAiGrants: (noteId: string) =>
    req<{ ok: boolean; revoked: number }>(
      `/api/notes/${encodeURIComponent(noteId)}/ai-grant`,
      { method: 'DELETE' },
    ),
  getNoteShare: (noteId: string) =>
    req<NoteShareStatus>(`/api/notes/${encodeURIComponent(noteId)}/share`),
  upsertNoteShare: (
    noteId: string,
    opts?: { ttl_days?: number | null; rotate?: boolean },
  ) =>
    req<NoteShareStatus>(`/api/notes/${encodeURIComponent(noteId)}/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    }),
  revokeNoteShare: (noteId: string) =>
    req<{ ok: boolean; revoked: number }>(
      `/api/notes/${encodeURIComponent(noteId)}/share`,
      { method: 'DELETE' },
    ),
  listShares: () => req<NoteShareInfo[]>('/api/shares'),
  revokeShareById: (shareId: string) =>
    req<{ ok: boolean }>(`/api/shares/${encodeURIComponent(shareId)}`, {
      method: 'DELETE',
    }),
  getPublicShare: async (token: string): Promise<PublicShareNote> => {
    const res = await fetch(`/api/share/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      let msg = tGlobal('err.shareNotFound');
      try {
        const j = (await res.json()) as { error?: string };
        if (j?.error) msg = translateError(j.error);
      } catch {
        /* ignore */
      }
      throw new Error(msg);
    }
    return (await res.json()) as PublicShareNote;
  },
  audit: () => req<AuditEntry[]>('/api/audit'),

  notebooks: () =>
    isLocalOfflineMode() ? localApi.notebooks() : req<Notebook[]>('/api/notebooks'),
  /** 新建只属于自己的笔记本，追加到末尾 */
  createNotebook: (name: string) =>
    isLocalOfflineMode()
      ? localApi.createNotebook(name)
      : req<Notebook>('/api/notebooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
  /** 删除自建笔记本；其中笔记回收到收件箱 */
  deleteNotebook: (id: string) =>
    isLocalOfflineMode()
      ? localApi.deleteNotebook(id)
      : req<void>(`/api/notebooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** 给默认笔记本改名；`null` 或空串表示恢复默认名 */
  renameNotebook: (id: string, name: string | null) =>
    isLocalOfflineMode()
      ? localApi.renameNotebook(id, name)
      : req<Notebook>(`/api/notebooks/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
  groups: (notebook?: string) => {
    if (isLocalOfflineMode()) return localApi.groups(notebook);
    const qs = notebook ? `?notebook=${encodeURIComponent(notebook)}` : '';
    return req<NoteGroup[]>(`/api/groups${qs}`);
  },
  createGroup: (notebook_id: string, name: string, sort?: number) =>
    isLocalOfflineMode()
      ? localApi.createGroup(notebook_id, name, sort)
      : req<NoteGroup>('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ notebook_id, name, ...(sort === undefined ? {} : { sort }) }),
        }),
  updateGroup: (
    id: string,
    payload: { name?: string; sort?: number; collapsed?: boolean },
  ) =>
    isLocalOfflineMode()
      ? localApi.updateGroup(id, payload)
      : req<NoteGroup>(`/api/groups/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
  deleteGroup: (id: string) =>
    isLocalOfflineMode()
      ? localApi.deleteGroup(id)
      : req<void>(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  reorderGroups: (notebook_id: string, ids: string[]) =>
    isLocalOfflineMode()
      ? localApi.reorderGroups(notebook_id, ids).then(() => undefined)
      : req<void>('/api/groups/reorder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ notebook_id, ids }),
        }),
  tags: () => (isLocalOfflineMode() ? localApi.tags() : req<TagCount[]>('/api/tags')),
  trash: () => (isLocalOfflineMode() ? localApi.trash() : req<NoteSummary[]>('/api/trash')),
  /**
   * 首屏聚合接口：一次拿回笔记列表、笔记本与标签。
   * 客户端与服务端隔着跨洋链路，每个请求都要付一次 TLS 握手加隧道建连，
   * 把首屏的三个查询合成一次能明显缩短加载时间。
   * 服务端未升级到支持该接口时会返回 404，调用方需要能降级。
   */
  bootstrap: () =>
    isLocalOfflineMode()
      ? localApi.bootstrap()
      : req<{
          notes: NoteSummary[];
          notebooks: Notebook[];
          tags: TagCount[];
          groups?: NoteGroup[];
        }>('/api/bootstrap'),
  notes: (params?: {
    notebook?: string;
    tag?: string;
    pinned?: boolean;
    scope?: 'mine' | 'family';
    /** 分组过滤：分组 id；缺省表示不按分组过滤 */
    group?: string;
  }) => {
    if (isLocalOfflineMode()) return localApi.notes(params);
    const sp = new URLSearchParams();
    if (params?.notebook) sp.set('notebook', params.notebook);
    if (params?.group) sp.set('group', params.group);
    if (params?.tag) sp.set('tag', params.tag);
    if (params?.pinned) sp.set('pinned', 'true');
    if (params?.scope) sp.set('scope', params.scope);
    const qs = sp.toString();
    return req<NoteSummary[]>(qs ? `/api/notes?${qs}` : '/api/notes');
  },
  getNote: (id: string) =>
    isLocalOfflineMode() ? localApi.getNote(id) : req<Note>(`/api/notes/${encodeURIComponent(id)}`),
  createNote: (
    notebook_id: string,
    title: string,
    body_md: string,
    pinned = false,
    visibility?: string,
    group_id?: string | null,
  ) =>
    isLocalOfflineMode()
      ? localApi.createNote(notebook_id, title, body_md, group_id)
      : req<Note>('/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            notebook_id,
            title,
            body_md,
            pinned,
            visibility,
            ...(group_id ? { group_id } : {}),
          }),
        }),
  updateNote: (
    id: string,
    payload: {
      notebook_id?: string;
      /** null 表示移出分组，缺省表示不改动 */
      group_id?: string | null;
      title?: string;
      body_md?: string;
      enc_nonce?: string;
      /** null 表示清除线索，缺省表示不改动 */
      title_hint?: string | null;
      pinned?: boolean;
      visibility?: string;
      base_version: number;
    },
  ) =>
    isLocalOfflineMode()
      ? localApi.updateNote(id, payload)
      : req<Note>(`/api/notes/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
  lockNote: (
    id: string,
    payload: {
      title_placeholder?: string;
      /** 用户选择保留的标题线索（列表里用于区分多条私密笔记） */
      title_hint?: string;
      ciphertext: string;
      enc_nonce: string;
      base_version: number;
    },
  ) =>
    isLocalOfflineMode()
      ? localApi.lockNote(id, {
          title: payload.title_placeholder || tGlobal('app.lockedNoteTitle'),
          ciphertext_b64: payload.ciphertext,
          enc_nonce: payload.enc_nonce,
          base_version: payload.base_version,
          title_hint: payload.title_hint ?? null,
        })
      : req<Note>(`/api/notes/${encodeURIComponent(id)}/lock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
  unlockNote: (
    id: string,
    payload: { title: string; body_md: string; base_version: number },
  ) =>
    isLocalOfflineMode()
      ? localApi.unlockNote(id, payload)
      : req<Note>(`/api/notes/${encodeURIComponent(id)}/unlock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
  deleteNote: (id: string) =>
    isLocalOfflineMode()
      ? localApi.deleteNote(id)
      : req<void>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  restoreNote: (id: string) =>
    isLocalOfflineMode()
      ? localApi.restoreNote(id).then(() => localApi.getNote(id))
      : req<Note>(`/api/notes/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  purgeNote: (id: string) =>
    isLocalOfflineMode()
      ? localApi.purgeNote(id)
      : req<void>(`/api/notes/${encodeURIComponent(id)}/purge`, { method: 'DELETE' }),
  revisions: (id: string) =>
    isLocalOfflineMode()
      ? localApi.revisions(id)
      : req<NoteRevision[]>(`/api/notes/${encodeURIComponent(id)}/revisions`),
  restoreRevision: (id: string, revId: string, base_version: number) =>
    isLocalOfflineMode()
      ? localApi.restoreRevision(id, revId)
      : req<Note>(`/api/notes/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revId)}/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base_version }),
        }),
  search: (q: string) =>
    isLocalOfflineMode() ? localApi.search(q) : req<SearchHit[]>(`/api/search?q=${encodeURIComponent(q)}`),
  attachmentMeta: (sha256: string) =>
    isLocalOfflineMode()
      ? localApi.attachmentMeta(sha256)
      : req<AttachmentMeta>(`/api/attachments/${encodeURIComponent(sha256)}/meta`),
  uploadAttachment: async (
    file: File,
    onProgress?: (p: TransferProgress) => void,
    batch?: { index: number; total: number },
  ): Promise<AttachmentMeta> => {
    if (isLocalOfflineMode()) {
      return localApi.uploadAttachment(file);
    }
    return trackRequest(async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return await uploadFileReliably<AttachmentMeta>({
          target: 'attachment',
          bytes,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          batchIndex: batch?.index,
          batchTotal: batch?.total,
          onProgress,
        });
      } catch (e) {
        if (e instanceof TransferHttpError) {
          throwHttpError(e.status, e.bodyText, true);
        }
        throw e;
      }
    });
  },
  uploadE2eeAttachment: async (
    origName: string,
    origMime: string,
    isImage: boolean,
    encNonce: string,
    cipherBytes: Uint8Array,
    onProgress?: (p: TransferProgress) => void,
    batch?: { index: number; total: number },
  ): Promise<AttachmentMeta> => {
    if (isLocalOfflineMode()) {
      const copy = new Uint8Array(cipherBytes.byteLength);
      copy.set(cipherBytes);
      return localApi.uploadE2eeAttachment(
        new Blob([copy.buffer]),
        origName,
        origMime,
        encNonce,
      );
    }
    return trackRequest(async () => {
      try {
        return await uploadFileReliably<AttachmentMeta>({
          target: 'attachment',
          bytes: cipherBytes,
          fileName: origName,
          mimeType: origMime || 'application/octet-stream',
          e2ee: true,
          encNonce,
          origMime: origMime || 'application/octet-stream',
          origIsImage: isImage,
          batchIndex: batch?.index,
          batchTotal: batch?.total,
          onProgress,
        });
      } catch (e) {
        if (e instanceof TransferHttpError) {
          throwHttpError(e.status, e.bodyText, true);
        }
        throw e;
      }
    });
  },
  fetchAttachmentBytes: async (sha256: string): Promise<ArrayBuffer> => {
    if (isLocalOfflineMode()) {
      return localApi.fetchAttachmentBytes(sha256);
    }
    return trackRequest(async () => {
      const path = `/a/${encodeURIComponent(sha256)}`;
      const expectedSha = /^[0-9a-f]{64}$/i.test(sha256) ? sha256 : undefined;
      try {
        const bytes = await downloadVerifiedBytes(path, expectedSha, undefined, undefined, sha256);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return copy.buffer;
      } catch (e) {
        if (e instanceof TransferHttpError) {
          throwHttpError(e.status, e.bodyText, true);
        }
        const raw = e instanceof Error ? e.message : String(e);
        const m = raw.match(/^__MOTELY_HTTP__:(\d+):([\s\S]*)$/);
        if (m) {
          throwHttpError(Number(m[1]), m[2], true);
        }
        throw e;
      }
    });
  },

  vaultKeys: () =>
    isLocalOfflineMode() ? localApi.vaultKeys() : req<VaultKeysResponse>('/api/vault/keys'),
  vaultInit: (keys: VaultWrappedKey[]) =>
    isLocalOfflineMode()
      ? localApi.vaultInit(keys).then(() => ({ initialized: true, keys }))
      : req<{ initialized: boolean; keys: VaultWrappedKey[] }>('/api/vault/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys }),
        }),
  vaultUpdateKeys: (keys: VaultWrappedKey[]) =>
    isLocalOfflineMode()
      ? localApi.vaultUpdateKeys(keys).then(() => ({ keys }))
      : req<{ keys: VaultWrappedKey[] }>('/api/vault/keys', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys }),
        }),
  vaultItems: (trash = false) =>
    isLocalOfflineMode()
      ? localApi.vaultItems(trash)
      : req<VaultItemRecord[]>(trash ? '/api/vault/items?trash=1' : '/api/vault/items'),
  createVaultItem: (payload: { id?: string; ciphertext_hex: string; nonce_hex: string }) =>
    isLocalOfflineMode()
      ? localApi.createVaultItem(payload)
      : req<VaultItemRecord>('/api/vault/items', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
  updateVaultItem: (
    id: string,
    payload: { ciphertext_hex: string; nonce_hex: string; base_version: number },
  ) =>
    isLocalOfflineMode()
      ? localApi.updateVaultItem(id, payload)
      : req<VaultItemRecord>(`/api/vault/items/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
  deleteVaultItem: (id: string) =>
    isLocalOfflineMode()
      ? localApi.deleteVaultItem(id)
      : req<void>(`/api/vault/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  restoreVaultItem: (id: string) =>
    isLocalOfflineMode()
      ? localApi.restoreVaultItem(id).then(async () => {
          const items = await localApi.vaultItems(false);
          const found = items.find((i) => i.id === id);
          if (!found) throw new Error('保险库条目不存在');
          return found;
        })
      : req<VaultItemRecord>(`/api/vault/items/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  purgeVaultItem: (id: string) =>
    isLocalOfflineMode()
      ? localApi.purgeVaultItem(id)
      : req<void>(`/api/vault/items/${encodeURIComponent(id)}/purge`, { method: 'DELETE' }),
  vaultItemRevisions: (id: string) =>
    isLocalOfflineMode()
      ? localApi.vaultItemRevisions(id)
      : req<VaultRevisionRecord[]>(`/api/vault/items/${encodeURIComponent(id)}/revisions`),

  doctor: () => (isLocalOfflineMode() ? localApi.doctor() : req<DoctorReport>('/api/system/doctor')),
  listBackups: () => req<BackupFileInfo[]>('/api/backups'),
  createBackup: (payload: { passphrase: string; include_attachments?: boolean }) =>
    req<{ file: BackupFileInfo; manifest: BackupManifest }>('/api/backups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  downloadBackup: (name: string) =>
    downloadBlob(`/api/backups/${encodeURIComponent(name)}`, name),
  deleteBackup: (name: string) =>
    req<void>(`/api/backups/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  restoreServerBackup: (
    name: string,
    payload: { passphrase?: string; storage_key_hex?: string },
  ) =>
    req<RestoreSummary>(`/api/backups/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  restoreUploadBackup: async (file: File, passphrase?: string, storageKeyHex?: string) => {
    const fields: Record<string, string> = {};
    if (passphrase && passphrase.trim()) fields.passphrase = passphrase.trim();
    if (storageKeyHex && storageKeyHex.trim()) fields.storage_key_hex = storageKeyHex.trim();
    if (isNativeApp()) {
      return trackRequest(async () => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return withTunnelRetry(async () => {
          const res = await nativeUploadMultipart({
            path: '/api/backups/restore',
            fields,
            file_field: 'file',
            file_name: file.name,
            mime_type: file.type || 'application/octet-stream',
            bytes,
          });
          if (res.status < 200 || res.status >= 300) {
            if (isRetryableStatus(res.status)) {
              throw new TunnelError(res.status, tGlobal('err.gatewayRetrying', { status: res.status }));
            }
            throwHttpError(res.status, res.body, true);
          }
          return JSON.parse(res.body) as RestoreSummary;
        }, 3, 8000);
      });
    }
    return trackRequest(() =>
      withTunnelRetry(async () => {
        const fd = new FormData();
        if (fields.passphrase) fd.append('passphrase', fields.passphrase);
        if (fields.storage_key_hex) fd.append('storage_key_hex', fields.storage_key_hex);
        fd.append('file', file);
        const res = await fetch('/api/backups/restore', { method: 'POST', body: fd });
        if (!res.ok) {
          const text = await res.text();
          if (isRetryableStatus(res.status)) {
            throw new TunnelError(res.status, tGlobal('err.gatewayRetrying', { status: res.status }));
          }
          throwHttpError(res.status, text, true);
        }
        return (await res.json()) as RestoreSummary;
      }, 3, 8000),
    );
  },
  syncPull: (noteSince: number, vaultSince: number, limit = 200, groupSince = 0) =>
    req<SyncPullResponse>(
      `/api/sync/pull?note_since=${encodeURIComponent(String(noteSince))}&vault_since=${encodeURIComponent(String(vaultSince))}&group_since=${encodeURIComponent(String(groupSince))}&limit=${encodeURIComponent(String(limit))}`,
    ),
  syncPush: (payload: SyncPushRequest) =>
    req<SyncPushResponse>('/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  downloadExportZip: () => downloadBlob('/api/export', 'motely-export.zip'),

  listDrop: (params?: { q?: string; kind?: string; scope?: 'all' | 'mine' | 'family' }) => {
    const qs = new URLSearchParams();
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.kind && params.kind !== 'all') qs.set('kind', params.kind);
    if (params?.scope && params.scope !== 'all') qs.set('scope', params.scope);
    const q = qs.toString();
    return req<DropListResponse>(`/api/drop${q ? `?${q}` : ''}`);
  },
  uploadDrop: async (
    file: File,
    opts?: {
      note?: string;
      pinned?: boolean;
      ttl_secs?: number;
      visibility?: 'private' | 'family';
      batchIndex?: number;
      batchTotal?: number;
      onProgress?: (p: TransferProgress) => void;
    },
  ): Promise<DropFile> => {
    return trackRequest(async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return await uploadFileReliably<DropFile>({
          target: 'drop',
          bytes,
          fileName: file.name || 'file.bin',
          mimeType: file.type || 'application/octet-stream',
          note: opts?.note,
          pinned: opts?.pinned,
          ttlSecs: opts?.ttl_secs,
          visibility: opts?.visibility,
          batchIndex: opts?.batchIndex,
          batchTotal: opts?.batchTotal,
          onProgress: opts?.onProgress,
        });
      } catch (e) {
        if (e instanceof TransferHttpError) {
          throwHttpError(e.status, e.bodyText, true);
        }
        throw e;
      }
    });
  },
  updateDrop: (
    id: string,
    patch: { note?: string; pinned?: boolean; ttl_secs?: number; orig_name?: string; visibility?: 'private' | 'family' },
  ) =>
    req<DropFile>(`/api/drop/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  deleteDrop: (id: string) =>
    req<{ ok: boolean }>(`/api/drop/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  purgeExpiredDrop: () =>
    req<{ purged: number }>('/api/drop/purge-expired', { method: 'POST' }),
  saveAttachmentToDrop: (payload: {
    sha256: string;
    orig_name?: string;
    note?: string;
    pinned?: boolean;
    ttl_secs?: number;
    visibility?: 'private' | 'family';
  }) =>
    req<{ drop_file: DropFile; already_exists: boolean }>('/api/drop/from-attachment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  promoteDropToAttachment: (dropId: string) =>
    req<{ attachment: AttachmentMeta; reused: boolean }>(
      `/api/drop/${encodeURIComponent(dropId)}/to-attachment`,
      { method: 'POST' },
    ),
  getDropShare: (id: string) =>
    req<DropShareStatus>(`/api/drop/${encodeURIComponent(id)}/share`),
  createDropShare: (id: string, body?: { ttl_hours?: number | null; max_downloads?: number | null }) =>
    req<DropShareInfo>(`/api/drop/${encodeURIComponent(id)}/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  revokeDropShare: (id: string) =>
    req<{ ok: boolean }>(`/api/drop/${encodeURIComponent(id)}/share`, { method: 'DELETE' }),
  getPublicDropShare: async (token: string): Promise<PublicDropShare> => {
    const res = await fetch(`/api/drop-share/${encodeURIComponent(token)}`);
    if (!res.ok) {
      const text = await res.text();
      throwHttpError(res.status, text, false);
    }
    return (await res.json()) as PublicDropShare;
  },
  verifyBlobs: () =>
    req<BlobIntegrityReport>('/api/system/verify-blobs', { method: 'POST' }),

  // ============================================================================
  // 家庭协作空间与多成员管理接口
  // ============================================================================
  getPublicInvite: async (code: string): Promise<PublicInviteInfo> => {
    const res = await fetch(`/api/family/invites/${encodeURIComponent(code)}`, {
      cache: 'no-store',
    });
    const text = await res.text();
    let parsed: PublicInviteInfo = { valid: false };
    try {
      parsed = JSON.parse(text) as PublicInviteInfo;
    } catch {
      /* ignore */
    }
    if (!res.ok) {
      throw new Error(parsed.error ? translateError(parsed.error) : tGlobal('err.inviteInvalid'));
    }
    return parsed;
  },
  joinFamily: (payload: {
    code: string;
    username: string;
    display_name: string;
    avatar_color?: string;
    passphrase: string;
    device_name?: string;
  }) =>
    req<{ ok: boolean; user: PublicUserInfo; device_id: string }>(
      '/api/family/join',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      false,
    ),
  familyOverview: () => req<FamilyOverview>('/api/family/overview'),
  updateMyProfile: (patch: { display_name?: string; avatar_color?: string }) =>
    req<PublicUserInfo>('/api/me/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  updateFamilyConfig: (patch: { enabled?: boolean; family_name?: string }) =>
    req<FamilyConfig>('/api/family/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  createFamilyInvite: (payload: { display_hint?: string; ttl_hours?: number }) =>
    req<{ invite: FamilyInviteRecord; code: string; join_url: string }>(
      '/api/family/invites',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  revokeFamilyInvite: (id: string) =>
    req<void>(`/api/family/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateFamilyMemberStatus: (id: string, status: 'active' | 'disabled') =>
    req<PublicUserInfo>(`/api/family/members/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }),
  resetFamilyMemberPassphrase: (id: string, new_passphrase: string) =>
    req<{ ok: boolean }>(
      `/api/family/members/${encodeURIComponent(id)}/reset-passphrase`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ new_passphrase }),
      },
    ),
};
