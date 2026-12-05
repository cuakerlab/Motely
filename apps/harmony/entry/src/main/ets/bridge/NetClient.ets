import { http } from '@kit.NetworkKit';
import { url as ohosUrl, util } from '@kit.ArkTS';
import { deviceInfo } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SecureStore } from './SecureStore';
import {
  AssetFetchResult,
  NativeHttpReqPayload,
  NativeHttpResPayload,
  NativeUploadReqPayload,
  ServerProbePayload,
} from './Types';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelyNetClient';
const SESSION_ACCOUNT_PREFIX = 'session-';

export class NetClient {
  private store: SecureStore;
  private cachedServerUrl: string | null = null;
  private cachedSessionToken: string | null = null;
  private deviceName: string;
  private base64: util.Base64Helper = new util.Base64Helper();
  private encoder: util.TextEncoder = new util.TextEncoder();
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');

  constructor(store: SecureStore) {
    this.store = store;
    const rawName = deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS';
    this.deviceName = sanitizeAsciiHeaderValue(`HarmonyOS (${rawName})`, 'HarmonyOS Device');
  }

  async init(): Promise<void> {
    const savedUrl = this.store.getServerUrl();
    if (savedUrl) {
      try {
        const normalized = normalizeServerUrl(savedUrl);
        this.cachedServerUrl = normalized;
        await this.preloadSession(normalized);
      } catch {
        this.cachedServerUrl = null;
        this.cachedSessionToken = null;
      }
    }
  }

  getServerUrl(): string | null {
    if (this.cachedServerUrl) {
      return this.cachedServerUrl;
    }
    const stored = this.store.getServerUrl();
    this.cachedServerUrl = stored;
    return stored;
  }

  hasSession(): boolean {
    return Boolean(this.cachedSessionToken && this.cachedSessionToken.length > 0);
  }

  async setServerUrl(rawUrl: string): Promise<string> {
    const normalized = normalizeServerUrl(rawUrl);
    this.store.setServerUrl(normalized);
    this.cachedServerUrl = normalized;
    await this.preloadSession(normalized);
    return normalized;
  }

  async clearSession(): Promise<void> {
    const srv = this.getServerUrl();
    this.cachedSessionToken = null;
    if (srv) {
      const account = await sessionAccountFor(srv);
      await this.store.deleteSecret(account);
    }
  }

  private async preloadSession(serverUrl: string): Promise<void> {
    const account = await sessionAccountFor(serverUrl);
    const token = await this.store.getSecret(account);
    this.cachedSessionToken = token && token.trim().length > 0 ? token.trim() : null;
  }

  private async saveSession(serverUrl: string, token: string): Promise<void> {
    const trimmed = token.trim();
    if (!trimmed) {
      return;
    }
    this.cachedSessionToken = trimmed;
    const account = await sessionAccountFor(serverUrl);
    await this.store.setSecret(account, trimmed);
  }

  private requireServerUrl(): string {
    const srv = this.getServerUrl();
    if (!srv) {
      throw new Error('尚未配置 Motely 服务器地址');
    }
    return srv;
  }

  async probeServer(rawUrl: string): Promise<ServerProbePayload> {
    const normalized = normalizeServerUrl(rawUrl);
    const target = `${normalized}/api/health`;
    const client = http.createHttp();
    try {
      const res = await client.request(target, {
        method: http.RequestMethod.GET,
        header: {
          'X-Motely-Client': 'native',
          'X-Motely-Platform': 'harmonyos',
        },
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 8000,
        readTimeout: 8000,
      });
      if (res.responseCode < 200 || res.responseCode >= 300) {
        throw new Error(`服务器健康检查失败: HTTP ${res.responseCode}`);
      }
      const bodyStr = typeof res.result === 'string' ? res.result : '';
      let version = 'unknown';
      let ok = false;
      try {
        const parsed = JSON.parse(bodyStr) as HealthCheckBody;
        ok = Boolean(parsed.ok);
        if (parsed.version && parsed.version.length > 0) {
          version = parsed.version;
        }
      } catch {
        throw new Error('目标地址不是有效的 Motely 服务');
      }
      return {
        ok,
        version,
        normalized_url: normalized,
      };
    } catch (err) {
      if (err instanceof Error) {
        throw err;
      }
      throw new Error(`无法连接服务器: ${JSON.stringify(err)}`);
    } finally {
      client.destroy();
    }
  }

  async httpRequest(req: NativeHttpReqPayload): Promise<NativeHttpResPayload> {
    const serverUrl = this.requireServerUrl();
    const relPath = validateApiPath(req.path);
    const target = `${serverUrl}${relPath}`;
    const expectBase64 = req.response_type === 'base64';

    const headers: Record<string, string> = {};
    if (req.headers) {
      const entries = Object.entries(req.headers);
      for (let i = 0; i < entries.length; i++) {
        const k = entries[i][0];
        const v = entries[i][1];
        if (k.toLowerCase() !== 'cookie' && k.toLowerCase() !== 'authorization') {
          headers[k] = v;
        }
      }
    }
    this.applyNativeHeaders(headers);

    const options: http.HttpRequestOptions = {
      method: mapHttpMethod(req.method),
      header: headers,
      expectDataType: expectBase64 ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING,
      connectTimeout: 15000,
      readTimeout: 60000,
    };
    if (req.body_text !== undefined) {
      options.extraData = req.body_text;
      if (!hasHeaderCaseInsensitive(headers, 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const client = http.createHttp();
    try {
      const res = await client.request(target, options);
      const status = res.responseCode;
      const resHeaders = normalizeResponseHeaders(res.header);
      const cookieTok = extractSessionFromSetCookies(res.header);

      let body = '';
      if (expectBase64) {
        const bytes = responseResultToBytes(res.result, this.encoder);
        body = this.base64.encodeToStringSync(bytes);
        if (status >= 200 && status < 300) {
          await this.maybeUpdateSession(serverUrl, relPath, status, '', cookieTok);
        } else {
          const decodedErr = this.decoder.decodeToString(bytes);
          await this.maybeUpdateSession(serverUrl, relPath, status, decodedErr, cookieTok);
        }
      } else {
        body = responseResultToText(res.result, this.decoder);
        await this.maybeUpdateSession(serverUrl, relPath, status, body, cookieTok);
      }

      return {
        status,
        headers: resHeaders,
        body,
        is_base64: expectBase64,
      };
    } catch (err) {
      throw new Error(`网络请求失败: ${formatErr(err)}`);
    } finally {
      client.destroy();
    }
  }

  async uploadMultipart(req: NativeUploadReqPayload): Promise<NativeHttpResPayload> {
    const serverUrl = this.requireServerUrl();
    const relPath = validateApiPath(req.path);
    const target = `${serverUrl}${relPath}`;

    const fileBytes = this.base64.decodeSync(req.bytes_b64);
    const boundary = `----MotelyHarmonyBoundary${Date.now().toString(16)}`;
    const bodyBuffer = buildMultipartBody(
      boundary,
      req.fields,
      req.file_field,
      req.file_name,
      req.mime_type || 'application/octet-stream',
      fileBytes,
      this.encoder,
    );

    const headers: Record<string, string> = {};
    headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
    this.applyNativeHeaders(headers);

    const client = http.createHttp();
    try {
      const res = await client.request(target, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: bodyBuffer,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 15000,
        readTimeout: 120000,
      });
      const status = res.responseCode;
      const resHeaders = normalizeResponseHeaders(res.header);
      const body = responseResultToText(res.result, this.decoder);
      const cookieTok = extractSessionFromSetCookies(res.header);
      await this.maybeUpdateSession(serverUrl, relPath, status, body, cookieTok);

      return {
        status,
        headers: resHeaders,
        body,
        is_base64: false,
      };
    } catch (err) {
      throw new Error(`上传请求失败: ${formatErr(err)}`);
    } finally {
      client.destroy();
    }
  }

  async fetchAssetBytes(path: string): Promise<AssetFetchResult> {
    const serverUrl = this.requireServerUrl();
    const relPath = validateApiPath(path);
    const target = `${serverUrl}${relPath}`;

    const headers: Record<string, string> = {};
    this.applyNativeHeaders(headers);

    const client = http.createHttp();
    try {
      const res = await client.request(target, {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        connectTimeout: 15000,
        readTimeout: 60000,
      });
      const resHeaders = normalizeResponseHeaders(res.header);
      const mimeType = resHeaders['content-type'] || 'application/octet-stream';
      const bytes = responseResultToBytes(res.result, this.encoder);
      if (res.responseCode === 401) {
        const errText = this.decoder.decodeToString(bytes);
        await this.maybeUpdateSession(serverUrl, relPath, res.responseCode, errText, undefined);
      }
      return {
        status: res.responseCode,
        mimeType,
        bytes,
      };
    } finally {
      client.destroy();
    }
  }

  async downloadBytesB64(path: string): Promise<string> {
    const fetched = await this.fetchAssetBytes(path);
    if (fetched.status < 200 || fetched.status >= 300) {
      throw new Error(`下载失败: HTTP ${fetched.status}`);
    }
    return this.base64.encodeToStringSync(fetched.bytes);
  }

  private applyNativeHeaders(headers: Record<string, string>): void {
    headers['X-Motely-Client'] = 'native';
    headers['X-Motely-Platform'] = 'harmonyos';
    headers['X-Motely-Device-Name'] = this.deviceName;
    if (this.cachedSessionToken && this.cachedSessionToken.length > 0) {
      headers['Authorization'] = `Bearer ${this.cachedSessionToken}`;
      headers['Cookie'] = `motely_session=${this.cachedSessionToken}`;
    }
  }

  private async maybeUpdateSession(
    serverUrl: string,
    relPath: string,
    status: number,
    bodyText: string,
    cookieToken: string | undefined,
  ): Promise<void> {
    const qIdx = relPath.indexOf('?');
    const cleanPath = qIdx >= 0 ? relPath.slice(0, qIdx) : relPath;
    const isSessionIssue =
      cleanPath === '/api/setup/finish' ||
      cleanPath === '/api/auth/passphrase' ||
      cleanPath === '/api/auth/recovery' ||
      (cleanPath.startsWith('/api/pair/') && cleanPath.endsWith('/poll'));

    if (status >= 200 && status < 300) {
      if (cleanPath === '/api/auth/logout') {
        await this.clearSession();
        return;
      }
      if (isSessionIssue) {
        let jsonTok: string | undefined = undefined;
        try {
          const parsed = JSON.parse(bodyText) as SessionIssueBody;
          if (parsed.session_token && parsed.session_token.trim().length > 0) {
            jsonTok = parsed.session_token.trim();
          }
        } catch {
          // ignore
        }
        const finalTok = jsonTok || cookieToken;
        if (finalTok) {
          await this.saveSession(serverUrl, finalTok);
        }
      }
    } else if (status === 401) {
      try {
        const parsed = JSON.parse(bodyText) as ApiErrBody;
        if (parsed.code === 'UNAUTHORIZED') {
          await this.clearSession();
        }
      } catch {
        // ignore
      }
    }
  }
}

interface HealthCheckBody {
  ok?: boolean;
  version?: string;
}

interface SessionIssueBody {
  session_token?: string;
}

interface ApiErrBody {
  code?: string;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('请输入服务器地址');
  }
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    throw new Error('服务器地址必须以 http:// 或 https:// 开头');
  }
  let parsed: ohosUrl.URL;
  try {
    parsed = ohosUrl.URL.parseURL(trimmed);
  } catch (err) {
    throw new Error(`服务器地址格式无效: ${formatErr(err)}`);
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 协议');
  }
  if (!parsed.hostname || parsed.hostname.length === 0) {
    throw new Error('服务器地址缺少主机名');
  }
  if ((parsed.search && parsed.search.length > 0) || (parsed.hash && parsed.hash.length > 0)) {
    throw new Error('服务器根地址不能包含查询参数或锚点');
  }
  let out = `${protocol}//${parsed.host}`;
  const path = parsed.pathname.replace(/\/+$/, '');
  if (path.length > 0 && path !== '/') {
    out += path;
  }
  return out;
}

export function validateApiPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed.startsWith('/api/') && !trimmed.startsWith('/a/')) {
    throw new Error('仅允许请求 /api/ 或 /a/ 相对路径');
  }
  if (trimmed.startsWith('//')) {
    throw new Error('非法的相对路径');
  }
  return trimmed;
}

async function sessionAccountFor(serverUrl: string): Promise<string> {
  try {
    const md = cryptoFramework.createMd('SHA256');
    const encoder = new util.TextEncoder();
    await md.update({ data: encoder.encodeInto(serverUrl) });
    const digest = await md.digest();
    let hex = '';
    const bytes = digest.data;
    const count = Math.min(8, bytes.length);
    for (let i = 0; i < count; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return `${SESSION_ACCOUNT_PREFIX}${hex}`;
  } catch (err) {
    hilog.warn(LOG_DOMAIN, LOG_TAG, 'SHA256 摘要回退: %{public}s', JSON.stringify(err));
    let hash = 2166136261;
    for (let i = 0; i < serverUrl.length; i++) {
      hash ^= serverUrl.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `${SESSION_ACCOUNT_PREFIX}${(hash >>> 0).toString(16).padStart(8, '0')}`;
  }
}

function sanitizeAsciiHeaderValue(raw: string, fallback: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      out += raw.charAt(i);
    } else {
      out += ' ';
    }
  }
  const collapsed = out.trim().replace(/\s+/g, ' ');
  return collapsed.length > 0 ? collapsed : fallback;
}

function mapHttpMethod(method: string): http.RequestMethod {
  const upper = method.trim().toUpperCase();
  switch (upper) {
    case 'POST':
      return http.RequestMethod.POST;
    case 'PUT':
      return http.RequestMethod.PUT;
    case 'DELETE':
      return http.RequestMethod.DELETE;
    case 'HEAD':
      return http.RequestMethod.HEAD;
    case 'OPTIONS':
      return http.RequestMethod.OPTIONS;
    default:
      return http.RequestMethod.GET;
  }
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, targetKey: string): boolean {
  const lower = targetKey.toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) {
      return true;
    }
  }
  return false;
}

function normalizeResponseHeaders(rawHeader: Object | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeader) {
    return out;
  }
  const rec = rawHeader as Record<string, Object>;
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const val = rec[k];
    const lowerKey = k.toLowerCase();
    if (typeof val === 'string') {
      out[lowerKey] = val;
    } else if (Array.isArray(val)) {
      const strs: string[] = [];
      for (let j = 0; j < val.length; j++) {
        strs.push(String(val[j]));
      }
      out[lowerKey] = strs.join(', ');
    } else if (val !== undefined && val !== null) {
      out[lowerKey] = String(val);
    }
  }
  return out;
}

function extractSessionFromSetCookies(rawHeader: Object | undefined): string | undefined {
  if (!rawHeader) {
    return undefined;
  }
  const rec = rawHeader as Record<string, Object>;
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() !== 'set-cookie') {
      continue;
    }
    const rawVal = rec[keys[i]];
    const lines: string[] = [];
    if (typeof rawVal === 'string') {
      lines.push(rawVal);
    } else if (Array.isArray(rawVal)) {
      for (let j = 0; j < rawVal.length; j++) {
        lines.push(String(rawVal[j]));
      }
    }
    for (let k = 0; k < lines.length; k++) {
      const firstPair = lines[k].split(';')[0].trim();
      if (firstPair.startsWith('motely_session=')) {
        const tok = firstPair.slice('motely_session='.length).trim();
        if (tok.length > 0) {
          return tok;
        }
      }
    }
  }
  return undefined;
}

function responseResultToText(result: string | Object | ArrayBuffer, decoder: util.TextDecoder): string {
  if (typeof result === 'string') {
    return result;
  }
  if (result instanceof ArrayBuffer) {
    return decoder.decodeToString(new Uint8Array(result));
  }
  if (result !== undefined && result !== null) {
    return JSON.stringify(result);
  }
  return '';
}

function responseResultToBytes(result: string | Object | ArrayBuffer, encoder: util.TextEncoder): Uint8Array {
  if (result instanceof ArrayBuffer) {
    return new Uint8Array(result);
  }
  if (typeof result === 'string') {
    return encoder.encodeInto(result);
  }
  if (result !== undefined && result !== null) {
    return encoder.encodeInto(JSON.stringify(result));
  }
  return new Uint8Array(0);
}

function buildMultipartBody(
  boundary: string,
  fields: Record<string, string>,
  fileField: string,
  fileName: string,
  mimeType: string,
  fileBytes: Uint8Array,
  encoder: util.TextEncoder,
): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const entries = Object.entries(fields);
  for (let i = 0; i < entries.length; i++) {
    const k = escapeQuotes(entries[i][0]);
    const v = entries[i][1];
    const partHeader =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${k}"\r\n\r\n` +
      `${v}\r\n`;
    chunks.push(encoder.encodeInto(partHeader));
  }

  const safeField = escapeQuotes(fileField || 'file');
  const safeName = escapeQuotes(fileName || 'upload.bin');
  const fileHead =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${safeField}"; filename="${safeName}"\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`;
  chunks.push(encoder.encodeInto(fileHead));
  chunks.push(fileBytes);
  chunks.push(encoder.encodeInto(`\r\n--${boundary}--\r\n`));

  let totalLen = 0;
  for (let i = 0; i < chunks.length; i++) {
    totalLen += chunks[i].byteLength;
  }
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return merged.buffer;
}

function escapeQuotes(raw: string): string {
  return raw.replace(/"/g, '_').replace(/[\r\n]/g, '_');
}

function formatErr(err: Object | Error): string {
  if (err instanceof Error) {
    return err.message;
  }
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
