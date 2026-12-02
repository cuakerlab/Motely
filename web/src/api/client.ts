export interface Notebook {
  id: string;
  name: string;
  sort: number;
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
  size: number;
  width?: number;
  height?: number;
  created_at: number;
}

export interface NoteSummary {
  id: string;
  notebook_id: string;
  title: string;
  excerpt: string;
  is_locked: boolean;
  pinned: boolean;
  version: number;
  updated_at: number;
  tags: string[];
  has_image: boolean;
  has_file: boolean;
}

export interface Note {
  id: string;
  notebook_id: string;
  title: string;
  body_md: string;
  is_locked: boolean;
  pinned: boolean;
  version: number;
  created_at: number;
  updated_at: number;
  tags: string[];
  attachments: AttachmentMeta[];
}

export interface NoteRevision {
  id: string;
  note_id: string;
  body_md: string;
  created_at: number;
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

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  totp_enabled: boolean;
  device_id: string | null;
  public_domain: string | null;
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

export interface PairStartInfo {
  pair_id: string;
  code: string;
  emojis: string[];
  expires_in_secs: number;
}

export interface PairLookupInfo {
  pair_id: string;
  code: string;
  device_name: string;
  ip: string;
  emojis: string[];
}

export class UnauthorizedError extends Error {
  constructor(message = '未登录或会话已失效') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export class StepUpRequiredError extends Error {
  constructor(message = '敏感操作需要重新验证访问口令') {
    super(message);
    this.name = 'StepUpRequiredError';
  }
}

export class TotpRequiredError extends Error {
  constructor(message = '请输入 6 位动态验证码') {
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

async function req<T>(url: string, init?: RequestInit, notifyAuth = true): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text();
    let msg = text || `HTTP ${res.status}`;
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
    if (res.status === 401) {
      if (totpReq) throw new TotpRequiredError(msg);
      if (notifyAuth && code === 'UNAUTHORIZED') {
        onUnauthorizedHandler?.();
      }
      throw new UnauthorizedError(msg);
    }
    if (res.status === 403 && code === 'STEP_UP_REQUIRED') {
      throw new StepUpRequiredError(msg);
    }
    if (res.status === 409) {
      throw new ConflictError(msg, curVer);
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  health: () => req<{ ok: boolean; version: string }>('/api/health', undefined, false),
  authStatus: () => req<AuthStatus>('/api/auth/status', undefined, false),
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
  loginPassphrase: (passphrase: string, totp_code?: string) =>
    req<{ ok: boolean; device_id: string }>(
      '/api/auth/passphrase',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase, totp_code }),
      },
      false,
    ),
  loginRecovery: (code: string) =>
    req<{ ok: boolean; device_id: string }>(
      '/api/auth/recovery',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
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
  audit: () => req<AuditEntry[]>('/api/audit'),

  notebooks: () => req<Notebook[]>('/api/notebooks'),
  tags: () => req<TagCount[]>('/api/tags'),
  trash: () => req<NoteSummary[]>('/api/trash'),
  notes: (params?: { notebook?: string; tag?: string; pinned?: boolean }) => {
    const sp = new URLSearchParams();
    if (params?.notebook) sp.set('notebook', params.notebook);
    if (params?.tag) sp.set('tag', params.tag);
    if (params?.pinned) sp.set('pinned', 'true');
    const qs = sp.toString();
    return req<NoteSummary[]>(qs ? `/api/notes?${qs}` : '/api/notes');
  },
  getNote: (id: string) => req<Note>(`/api/notes/${encodeURIComponent(id)}`),
  createNote: (notebook_id: string, title: string, body_md: string, pinned = false) =>
    req<Note>('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notebook_id, title, body_md, pinned }),
    }),
  updateNote: (
    id: string,
    payload: {
      notebook_id?: string;
      title?: string;
      body_md?: string;
      pinned?: boolean;
      base_version: number;
    },
  ) =>
    req<Note>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  deleteNote: (id: string) => req<void>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  restoreNote: (id: string) =>
    req<Note>(`/api/notes/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  purgeNote: (id: string) =>
    req<void>(`/api/notes/${encodeURIComponent(id)}/purge`, { method: 'DELETE' }),
  revisions: (id: string) => req<NoteRevision[]>(`/api/notes/${encodeURIComponent(id)}/revisions`),
  restoreRevision: (id: string, revId: string, base_version: number) =>
    req<Note>(`/api/notes/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revId)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_version }),
    }),
  search: (q: string) => req<SearchHit[]>(`/api/search?q=${encodeURIComponent(q)}`),
  uploadAttachment: async (file: File): Promise<AttachmentMeta> => {
    const fd = new FormData();
    fd.append('file', file);
    return req<AttachmentMeta>('/api/attachments', { method: 'POST', body: fd });
  },
};
