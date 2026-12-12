import { tGlobal } from '../i18n';
import {
  base64ToBytes,
  bytesToBase64,
  isNativeApp,
  nativeDownloadBytes,
  nativeHttpRequest,
  nativeUploadMultipart,
} from '../platform/bridge';

export const CHUNK_THRESHOLD = 4 * 1024 * 1024;
export const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024;
const DOWNLOAD_RANGE_CHUNK = 2 * 1024 * 1024;

export interface TransferProgress {
  transferId: string;
  direction: 'upload' | 'download';
  fileName: string;
  doneBytes: number;
  totalBytes: number;
  percent: number;
  stage: 'hashing' | 'transferring' | 'verifying' | 'done' | 'cancelled';
}

export type GlobalUploadStage =
  | 'preparing'
  | 'hashing'
  | 'uploading'
  | 'saving'
  | 'done'
  | 'error'
  | 'cancelled';

export interface GlobalUploadProgress {
  id: string;
  active: boolean;
  stage: GlobalUploadStage;
  fileName: string;
  currentIndex: number;
  totalFiles: number;
  sentBytes: number;
  totalBytes: number;
  percent: number;
  target: 'drop' | 'note' | 'share';
  message: string;
  /** 进度来源：web 传输引擎 或 桌面端原生通道 */
  source?: 'web' | 'native';
  tick?: number;
}

export function dispatchGlobalUploadProgress(progress: GlobalUploadProgress): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<GlobalUploadProgress>('motely:upload-progress', { detail: progress }));
}

/** 用户主动取消上传时抛出的错误（区别于网络失败） */
export class UploadCancelledError extends Error {
  constructor(message = '上传已取消') {
    super(message);
    this.name = 'UploadCancelledError';
  }
}

/** 桌面端原生通道返回的取消错误前缀 */
export const UPLOAD_CANCELLED_PREFIX = '__MOTELY_UPLOAD_CANCELLED__';

/** 判断错误是否为"用户主动取消"（取消不应弹错误提示） */
export function isUploadCancelledError(err: unknown): boolean {
  if (err instanceof UploadCancelledError) return true;
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return msg.includes(UPLOAD_CANCELLED_PREFIX);
}

/** 去掉取消错误前缀，得到可直接展示的文案 */
export function uploadCancelledMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return msg.replace(new RegExp(UPLOAD_CANCELLED_PREFIX, 'g'), '').trim();
}

/** 正在进行中的上传（按传输 ID 登记），用于支持随时取消 */
const activeUploads = new Map<string, AbortController>();

/** 取消指定传输 ID 的上传；返回是否命中进行中的上传 */
export function cancelUploadById(transferId: string): boolean {
  const ctrl = activeUploads.get(transferId);
  if (!ctrl) return false;
  ctrl.abort();
  return true;
}

/** 指定传输 ID 是否可取消 */
export function isUploadCancellable(transferId: string): boolean {
  return activeUploads.has(transferId);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new UploadCancelledError();
  }
}

/** 取消后让服务端清理分片上传会话（尽力而为，失败不阻塞取消流程） */
async function abortUploadSession(uploadId?: string): Promise<void> {
  if (!uploadId) return;
  try {
    await fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      keepalive: true,
    });
  } catch {
    /* ignore */
  }
}

function xhrSend(opts: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body: XMLHttpRequestBodyInit;
  onUploadProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<{ status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new UploadCancelledError());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(opts.method, opts.url, true);
    if (opts.headers) {
      for (const [k, v] of Object.entries(opts.headers)) {
        xhr.setRequestHeader(k, v);
      }
    }
    if (opts.onUploadProgress) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          opts.onUploadProgress?.(ev.loaded, ev.total);
        }
      };
    }
    xhr.onload = () => {
      resolve({ status: xhr.status, responseText: xhr.responseText || '' });
    };
    xhr.onerror = () => {
      reject(new Error(tGlobal('upload.netInterrupted')));
    };
    xhr.onabort = () => {
      reject(opts.signal?.aborted ? new UploadCancelledError() : new Error(tGlobal('upload.aborted')));
    };
    xhr.ontimeout = () => {
      reject(new Error(tGlobal('upload.timeout')));
    };
    if (opts.signal) {
      opts.signal.addEventListener(
        'abort',
        () => {
          try {
            xhr.abort();
          } catch {
            /* ignore */
          }
        },
        { once: true },
      );
    }
    xhr.send(opts.body);
  });
}

export class TransferHttpError extends Error {
  readonly status: number;
  readonly bodyText: string;

  constructor(status: number, bodyText: string) {
    super(bodyText || `HTTP ${status}`);
    this.name = 'TransferHttpError';
    this.status = status;
    this.bodyText = bodyText;
  }
}

/** 计算二进制数据的 SHA-256 小写 hex */
export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  let buf: ArrayBuffer;
  if (data instanceof Uint8Array) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    buf = copy.buffer;
  } else {
    buf = data;
  }
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || status === 408;
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof UploadCancelledError) return false;
  if (err instanceof TransferHttpError) {
    return isRetryableStatus(err.status);
  }
  return err instanceof Error;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 4, baseDelayMs = 1200): Promise<T> {
  let last: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (i === attempts - 1 || !isRetryableError(err)) {
        throw err;
      }
      await sleep(baseDelayMs * Math.pow(2, i));
    }
  }
  throw last;
}

async function callJsonApi<T>(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return await withRetry(async () => {
    throwIfAborted(signal);
    const bodyText = body !== undefined ? JSON.stringify(body) : undefined;
    if (isNativeApp()) {
      const res = await nativeHttpRequest({
        method,
        path,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body_text: bodyText,
      });
      throwIfAborted(signal);
      if (res.status < 200 || res.status >= 300) {
        throw new TransferHttpError(res.status, res.body);
      }
      return (res.body ? JSON.parse(res.body) : undefined) as T;
    }
    const res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: bodyText,
      signal,
    }).catch((err) => {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw new UploadCancelledError();
      }
      throw err;
    });
    const text = await res.text();
    if (!res.ok) {
      throw new TransferHttpError(res.status, text);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }, 4, 1000);
}

interface UploadInitResp {
  instant: boolean;
  resumed?: boolean;
  upload_id: string;
  chunk_size: number;
  total_chunks: number;
  uploaded_chunks: number[];
  attachment?: unknown;
}

interface UploadCompleteResp {
  target: 'drop' | 'attachment';
  drop_file?: unknown;
  attachment?: unknown;
}

export interface ReliableUploadOptions {
  target: 'drop' | 'attachment';
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  note?: string;
  pinned?: boolean;
  ttlSecs?: number;
  visibility?: 'private' | 'family';
  e2ee?: boolean;
  encNonce?: string;
  origMime?: string;
  origIsImage?: boolean;
  batchIndex?: number;
  batchTotal?: number;
  onProgress?: (p: TransferProgress) => void;
}

/**
 * 可靠文件上传引擎：
 * - <= 4 MiB：直传并附带 expected_sha256 + expected_size，后端严格校验；
 * - > 4 MiB：2 MiB 分片断点续传，每片校验 X-Chunk-SHA256，支持秒传与 409 缺块自动补传。
 * - 全流程广播全局 `motely:upload-progress` 事件用于全端居中等待与进度提示。
 */
export async function uploadFileReliably<T>(opts: ReliableUploadOptions): Promise<T> {
  const transferId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const totalBytes = opts.bytes.byteLength;
  const globalTarget: 'drop' | 'note' = opts.target === 'drop' ? 'drop' : 'note';
  const currentIndex = opts.batchIndex ?? 1;
  const totalFiles = opts.batchTotal ?? 1;

  const emitGlobal = (
    stage: GlobalUploadStage,
    sentBytes: number,
    percent: number,
    message: string,
    active = true,
  ) => {
    dispatchGlobalUploadProgress({
      id: transferId,
      active,
      stage,
      fileName: opts.fileName,
      currentIndex,
      totalFiles,
      sentBytes,
      totalBytes,
      percent,
      target: globalTarget,
      message,
      source: 'web',
    });
  };

  const emit = (
    doneBytes: number,
    stage: TransferProgress['stage'],
  ) => {
    const pct = totalBytes > 0 ? Math.min(100, Math.round((doneBytes / totalBytes) * 100)) : 100;
    opts.onProgress?.({
      transferId,
      direction: 'upload',
      fileName: opts.fileName,
      doneBytes,
      totalBytes,
      percent: pct,
      stage,
    });
    if (stage === 'hashing') {
      emitGlobal('hashing', 0, 0, tGlobal('upload.hashing'));
    } else if (stage === 'transferring') {
      const capped = Math.min(99, pct);
      emitGlobal('uploading', doneBytes, capped, tGlobal('upload.sendingData'));
    } else if (stage === 'verifying') {
      emitGlobal('saving', totalBytes, 99, tGlobal('upload.saving'));
    } else if (stage === 'done') {
      emitGlobal('done', totalBytes, 100, tGlobal('upload.doneMsg'));
    }
  };

  const controller = new AbortController();
  const signal = controller.signal;
  activeUploads.set(transferId, controller);
  let sessionUploadId: string | undefined;

  try {
    emit(0, 'hashing');
    const fullSha = await sha256Hex(opts.bytes);
    throwIfAborted(signal);

    if (totalBytes <= CHUNK_THRESHOLD) {
      emit(0, 'transferring');
      const path = opts.target === 'drop' ? '/api/drop' : '/api/attachments';
      const fields: Record<string, string> = {
        expected_sha256: fullSha,
        expected_size: String(totalBytes),
      };
      if (opts.target === 'drop') {
        fields.orig_name = opts.fileName;
        if (opts.note?.trim()) fields.note = opts.note.trim();
        if (opts.pinned !== undefined) fields.pinned = opts.pinned ? '1' : '0';
        if (opts.ttlSecs !== undefined) fields.ttl_secs = String(opts.ttlSecs);
        if (opts.visibility) fields.visibility = opts.visibility;
      } else if (opts.e2ee) {
        fields.e2ee = '1';
        if (opts.encNonce) fields.enc_nonce = opts.encNonce;
        fields.orig_name = opts.fileName;
        fields.orig_mime = opts.origMime || opts.mimeType || 'application/octet-stream';
        fields.orig_is_image = opts.origIsImage ? '1' : '0';
      }

      const result = await withRetry(async () => {
        throwIfAborted(signal);
        if (isNativeApp()) {
          const res = await nativeUploadMultipart({
            path,
            fields,
            file_field: 'file',
            file_name: opts.e2ee ? `${opts.fileName}.enc` : opts.fileName,
            mime_type: opts.e2ee ? 'application/octet-stream' : opts.mimeType || 'application/octet-stream',
            bytes: opts.bytes,
          });
          throwIfAborted(signal);
          if (res.status < 200 || res.status >= 300) {
            throw new TransferHttpError(res.status, res.body);
          }
          return JSON.parse(res.body) as T;
        }
        const fd = new FormData();
        for (const [k, v] of Object.entries(fields)) {
          fd.append(k, v);
        }
        const blobCopy = new Uint8Array(opts.bytes.byteLength);
        blobCopy.set(opts.bytes);
        const blob = new Blob([blobCopy.buffer], {
          type: opts.e2ee ? 'application/octet-stream' : opts.mimeType || 'application/octet-stream',
        });
        fd.append('file', blob, opts.e2ee ? `${opts.fileName}.enc` : opts.fileName);
        const res = await xhrSend({
          method: 'POST',
          url: path,
          headers: {
            'X-Motely-SHA256': fullSha,
            'X-Motely-Size': String(totalBytes),
          },
          body: fd,
          signal,
          onUploadProgress: (loaded, total) => {
            const mapped = total > 0 ? Math.min(totalBytes, Math.round((loaded / total) * totalBytes)) : loaded;
            if (loaded >= total && total > 0) {
              emit(totalBytes, 'verifying');
            } else {
              emit(mapped, 'transferring');
            }
          },
        });
        if (res.status < 200 || res.status >= 300) {
          throw new TransferHttpError(res.status, res.responseText);
        }
        return JSON.parse(res.responseText) as T;
      }, 3, 2000);

      emit(totalBytes, 'done');
      return result;
    }

    // 分片断点续传路径
    emit(0, 'transferring');
    const initResp = await callJsonApi<UploadInitResp>(
      '/api/uploads/init',
      'POST',
      {
        target: opts.target,
        orig_name: opts.fileName,
        total_size: totalBytes,
        sha256: fullSha,
        chunk_size: DEFAULT_CHUNK_SIZE,
        note: opts.note?.trim() || undefined,
        pinned: opts.pinned,
        ttl_secs: opts.ttlSecs,
        visibility: opts.visibility,
        e2ee: opts.e2ee,
        enc_nonce: opts.encNonce,
        orig_mime: opts.origMime || opts.mimeType || 'application/octet-stream',
        orig_is_image: opts.origIsImage,
      },
      signal,
    );
    sessionUploadId = initResp.upload_id;

    if (initResp.instant && opts.target === 'attachment' && initResp.attachment) {
      emit(totalBytes, 'done');
      return initResp.attachment as T;
    }

    const chunkSize = initResp.chunk_size || DEFAULT_CHUNK_SIZE;
    const totalChunks = initResp.total_chunks || Math.ceil(totalBytes / chunkSize);
    const doneSet = new Set<number>(initResp.uploaded_chunks || []);

    let uploadedBytes = 0;
    for (let i = 0; i < totalChunks; i++) {
      if (doneSet.has(i)) {
        const start = i * chunkSize;
        uploadedBytes += Math.min(start + chunkSize, totalBytes) - start;
      }
    }

    const uploadSingleChunk = async (idx: number) => {
      throwIfAborted(signal);
      const start = idx * chunkSize;
      const end = Math.min(start + chunkSize, totalBytes);
      const slice = opts.bytes.subarray(start, end);
      const chunkSha = await sha256Hex(slice);
      const chunkPath = `/api/uploads/${encodeURIComponent(initResp.upload_id)}/chunks/${idx}`;

      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          throwIfAborted(signal);
          if (isNativeApp()) {
            const res = await nativeHttpRequest({
              method: 'PUT',
              path: chunkPath,
              headers: {
                'Content-Type': 'application/octet-stream',
                'X-Chunk-SHA256': chunkSha,
              },
              body_b64: bytesToBase64(slice),
            });
            throwIfAborted(signal);
            if (res.status >= 200 && res.status < 300) {
              return;
            }
            if (res.status !== 422 && !isRetryableStatus(res.status)) {
              throw new TransferHttpError(res.status, res.body);
            }
            if (attempt === 3) {
              throw new TransferHttpError(res.status, res.body);
            }
          } else {
            const copy = new Uint8Array(slice.byteLength);
            copy.set(slice);
            const res = await xhrSend({
              method: 'PUT',
              url: chunkPath,
              headers: {
                'Content-Type': 'application/octet-stream',
                'X-Chunk-SHA256': chunkSha,
              },
              body: copy.buffer,
              signal,
              onUploadProgress: (loaded) => {
                const live = Math.min(totalBytes, uploadedBytes + Math.min(loaded, slice.byteLength));
                emit(live, 'transferring');
              },
            });
            if (res.status >= 200 && res.status < 300) {
              return;
            }
            if (res.status !== 422 && !isRetryableStatus(res.status)) {
              throw new TransferHttpError(res.status, res.responseText);
            }
            if (attempt === 3) {
              throw new TransferHttpError(res.status, res.responseText);
            }
          }
        } catch (err) {
          if (err instanceof UploadCancelledError) throw err;
          if (attempt === 3 || !isRetryableError(err)) {
            throw err;
          }
        }
        await sleep(1000 * Math.pow(2, attempt));
      }
    };

    emit(uploadedBytes, 'transferring');

    for (let idx = 0; idx < totalChunks; idx++) {
      if (doneSet.has(idx)) continue;
      throwIfAborted(signal);
      await uploadSingleChunk(idx);
      doneSet.add(idx);
      const start = idx * chunkSize;
      uploadedBytes += Math.min(start + chunkSize, totalBytes) - start;
      emit(uploadedBytes, 'transferring');
    }

    emit(totalBytes, 'verifying');
    const completePath = `/api/uploads/${encodeURIComponent(initResp.upload_id)}/complete`;
    let completeResp: UploadCompleteResp;
    try {
      completeResp = await callJsonApi<UploadCompleteResp>(completePath, 'POST', undefined, signal);
    } catch (err) {
      if (err instanceof TransferHttpError && err.status === 409) {
        let missing: number[] = [];
        try {
          const parsed = JSON.parse(err.bodyText) as { missing_chunks?: number[] };
          missing = Array.isArray(parsed.missing_chunks) ? parsed.missing_chunks : [];
        } catch {
          missing = [];
        }
        if (!missing.length) throw err;
        for (const idx of missing) {
          await uploadSingleChunk(idx);
        }
        completeResp = await callJsonApi<UploadCompleteResp>(completePath, 'POST', undefined, signal);
      } else {
        throw err;
      }
    }

    emit(totalBytes, 'done');
    if (opts.target === 'drop') {
      return completeResp.drop_file as T;
    }
    return completeResp.attachment as T;
  } catch (err) {
    if (err instanceof UploadCancelledError || signal.aborted) {
      // 取消：通知服务端清理分片会话，避免残留半成品占用空间
      await abortUploadSession(sessionUploadId);
      opts.onProgress?.({
        transferId,
        direction: 'upload',
        fileName: opts.fileName,
        doneBytes: 0,
        totalBytes,
        percent: 0,
        stage: 'cancelled',
      });
      emitGlobal('cancelled', 0, 0, tGlobal('upload.cancelled'), true);
      throw new UploadCancelledError();
    }
    emitGlobal('error', 0, 0, err instanceof Error ? err.message : tGlobal('upload.failed'), false);
    throw err;
  } finally {
    activeUploads.delete(transferId);
  }
}

/**
 * 可靠下载与完整性校验：
 * - Web 端大文件 (> 4 MiB 且已知总大小) 按 2 MiB 分片 Range 拉取并单片重传；
 * - 原生端支持 Range 或整包下载；
 * - 落盘/返回前强制核对精确字节数与 SHA-256。
 */
export async function downloadVerifiedBytes(
  path: string,
  expectedSha256?: string,
  expectedSize?: number,
  onProgress?: (p: TransferProgress) => void,
  fileName = 'download.bin',
): Promise<Uint8Array> {
  const transferId = `dl-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const totalBytes = expectedSize ?? 0;
  const emit = (doneBytes: number, stage: TransferProgress['stage']) => {
    onProgress?.({
      transferId,
      direction: 'download',
      fileName,
      doneBytes,
      totalBytes,
      percent: totalBytes > 0 ? Math.min(100, Math.round((doneBytes / totalBytes) * 100)) : 0,
      stage,
    });
  };

  emit(0, 'transferring');
  let bytes: Uint8Array;

  if (isNativeApp()) {
    const buf = await withRetry(async () => await nativeDownloadBytes(path), 3, 1200);
    bytes = new Uint8Array(buf);
  } else if (expectedSize && expectedSize > CHUNK_THRESHOLD) {
    const merged = new Uint8Array(expectedSize);
    let offset = 0;
    while (offset < expectedSize) {
      const end = Math.min(offset + DOWNLOAD_RANGE_CHUNK - 1, expectedSize - 1);
      const chunkBytes = await withRetry(async () => {
        const res = await fetch(path, {
          headers: { Range: `bytes=${offset}-${end}` },
        });
        if (!res.ok) {
          throw new TransferHttpError(res.status, await res.text());
        }
        const ab = await res.arrayBuffer();
        const part = new Uint8Array(ab);
        const expectedPartLen = end - offset + 1;
        if (res.status === 206 && part.byteLength !== expectedPartLen) {
          throw new Error(tGlobal('upload.partLengthMismatch', { expected: expectedPartLen, actual: part.byteLength }));
        }
        return { status: res.status, part };
      }, 4, 1000);

      if (chunkBytes.status === 200 && offset === 0 && chunkBytes.part.byteLength === expectedSize) {
        merged.set(chunkBytes.part, 0);
        offset = expectedSize;
      } else {
        merged.set(chunkBytes.part, offset);
        offset += chunkBytes.part.byteLength;
      }
      emit(offset, 'transferring');
    }
    bytes = merged;
  } else {
    bytes = await withRetry(async () => {
      const res = await fetch(path);
      if (!res.ok) {
        throw new TransferHttpError(res.status, await res.text());
      }
      const hdrSize = res.headers.get('x-motely-size');
      const hdrSha = res.headers.get('x-motely-sha256')?.trim().toLowerCase();
      const buf = new Uint8Array(await res.arrayBuffer());
      if (hdrSize) {
        const n = Number(hdrSize.trim());
        if (Number.isFinite(n) && buf.byteLength !== n) {
          throw new Error(tGlobal('upload.downloadSizeMismatch', { expected: n, actual: buf.byteLength }));
        }
      }
      if (hdrSha && /^[0-9a-f]{64}$/.test(hdrSha)) {
        const actual = await sha256Hex(buf);
        if (actual !== hdrSha) {
          throw new Error(tGlobal('upload.downloadShaMismatch'));
        }
      }
      return buf;
    }, 3, 1000);
  }

  emit(bytes.byteLength, 'verifying');
  if (expectedSize !== undefined && expectedSize > 0 && bytes.byteLength !== expectedSize) {
    throw new Error(tGlobal('upload.fileSizeMismatch', { expected: expectedSize, actual: bytes.byteLength }));
  }
  if (expectedSha256 && /^[0-9a-f]{64}$/i.test(expectedSha256)) {
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== expectedSha256.toLowerCase()) {
      throw new Error(
        tGlobal('upload.fileShaMismatch', {
          expected: expectedSha256.slice(0, 12),
          actual: actualSha.slice(0, 12),
        }),
      );
    }
  }
  emit(bytes.byteLength, 'done');
  return bytes;
}

export function extractNativeBytesFromBase64(b64: string): Uint8Array {
  return base64ToBytes(b64);
}
