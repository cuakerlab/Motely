export interface PlatformInfoPayload {
  runtime: 'harmony';
  os: string;
  arch: string;
  version: string;
  is_mobile: boolean;
  shortcut: string;
  shortcut_registered: boolean;
  asset_origin: string;
  server_url: string | null;
  has_session: boolean;
}

export interface ServerProbePayload {
  ok: boolean;
  version: string;
  normalized_url: string;
}

export interface NativeHttpReqPayload {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body_text?: string;
  body_b64?: string;
  response_type?: 'text' | 'base64';
}

export interface NativeHttpResPayload {
  status: number;
  headers: Record<string, string>;
  body: string;
  is_base64: boolean;
}

export interface NativeUploadReqPayload {
  path: string;
  fields: Record<string, string>;
  file_field: string;
  file_name: string;
  mime_type: string;
  bytes_b64: string;
  /** 原生侧直接持有的文件字节；与 bytes_b64 二选一，避免大文件再走一次 base64 */
  file_bytes?: Uint8Array;
}

export interface AssetFetchResult {
  status: number;
  mimeType: string;
  bytes: Uint8Array;
}

export type UploadProgressStage =
  | 'preparing'
  | 'hashing'
  | 'uploading'
  | 'saving'
  | 'done'
  | 'error';

export interface UploadProgressPayload {
  id: string;
  active: boolean;
  stage: UploadProgressStage;
  fileName: string;
  currentIndex: number;
  totalFiles: number;
  sentBytes: number;
  totalBytes: number;
  percent: number;
  target: 'drop' | 'note' | 'share';
  message: string;
  tick: number;
}
