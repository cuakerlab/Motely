import { http } from '@kit.NetworkKit';
import { url as ohosUrl, util } from '@kit.ArkTS';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SecureStore } from './SecureStore';
import { compressImageIfNeeded } from './ImageCompressor';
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
const MAX_SINGLE_ASSET_CACHE_BYTES = 15 * 1024 * 1024;
const MAX_ASSET_CACHE_FILES = 300;

export class NetClient {
  private store: SecureStore;
  private cacheDir: string | null = null;
  private cachedServerUrl: string | null = null;
  private cachedSessionToken: string | null = null;
  private deviceName: string | null = null;
  private base64: util.Base64Helper = new util.Base64Helper();
  private encoder: util.TextEncoder = new util.TextEncoder();
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');

  constructor(store: SecureStore) {
    this.store = store;
  }

  private getDeviceName(): string {
    if (this.deviceName !== null) {
      return this.deviceName;
    }
    const rawName = deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS';
    this.deviceName = sanitizeAsciiHeaderValue(`HarmonyOS (${rawName})`, 'HarmonyOS Device');
    return this.deviceName;
  }

  setCacheDir(dir: string): void {
    this.cacheDir = dir && dir.length > 0 ? `${dir}/asset_cache` : null;
    if (this.cacheDir) {
      try {
        if (!fileIo.accessSync(this.cacheDir)) {
          fileIo.mkdirSync(this.cacheDir, true);
        }
      } catch {
        try {
          fileIo.mkdirSync(this.cacheDir, true);
        } catch {
          // ignore
        }
      }
    }
  }

  async init(): Promise<void> {
    const savedUrl = this.store.getServerUrl();
    if (!savedUrl) {
      return;
    }
    let normalized: string;
    try {
      normalized = normalizeServerUrl(savedUrl);
    } catch {
      this.cachedServerUrl = null;
      this.cachedSessionToken = null;
      return;
    }
    this.cachedServerUrl = normalized;
    await this.preloadSession(normalized);
  }

  getServerUrl(): string | null {
    if (this.cachedServerUrl) {
      return this.cachedServerUrl;
    }
    const stored = this.store.getServerUrl();
    if (!stored) {
      return null;
    }
    // 必须与 setServerUrl 写入时使用同一套规范化结果，
    // 否则会话账号键（SHA256(serverUrl)）不一致会导致登出删错键、令牌读不回来
    let normalized = stored;
    try {
      normalized = normalizeServerUrl(stored);
    } catch {
      normalized = stored;
    }
    this.cachedServerUrl = normalized;
    return normalized;
  }

  hasSession(): boolean {
    return Boolean(this.cachedSessionToken && this.cachedSessionToken.length > 0);
  }

  async setServerUrl(rawUrl: string): Promise<string> {
    const normalized = normalizeServerUrl(rawUrl);
    if (this.cachedServerUrl && this.cachedServerUrl !== normalized) {
      this.clearDiskAssetCache();
    }
    this.store.setServerUrl(normalized);
    this.cachedServerUrl = normalized;
    await this.preloadSession(normalized);
    return normalized;
  }

  async clearServerUrl(): Promise<void> {
    const srv = this.getServerUrl();
    this.cachedServerUrl = null;
    this.cachedSessionToken = null;
    this.clearDiskAssetCache();
    this.store.setServerUrl(null);
    if (srv) {
      const account = await sessionAccountFor(srv);
      await this.store.deleteSecret(account);
    }
  }

  async clearSession(): Promise<void> {
    const srv = this.getServerUrl();
    this.cachedSessionToken = null;
    this.clearDiskAssetCache();
    if (srv) {
      const account = await sessionAccountFor(srv);
      await this.store.deleteSecret(account);
    }
  }

  private async preloadSession(serverUrl: string): Promise<void> {
    const account = await sessionAccountFor(serverUrl);
    const token = await this.store.getSecret(account);
    // 服务器地址在读取期间被并发改写时，丢弃这次过期的结果，
    // 否则旧服务器的令牌会覆盖新服务器刚载入的会话
    if (this.cachedServerUrl !== serverUrl) {
      return;
    }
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
      if (!ok) {
        // 与 Tauri 端 (net.rs probe_server) 语义对齐：
        // 能返回 JSON 但 ok != true 说明不是 Motely 服务端，必须明确报错而不是当作连接成功
        throw new Error('目标服务未返回 ok: true，请确认是否为 Motely 服务端');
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
      readTimeout: relPath.startsWith('/api/uploads/') || req.body_b64 ? 120000 : 60000,
    };
    if (req.body_b64 !== undefined) {
      const raw = this.base64.decodeSync(req.body_b64.trim());
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      options.extraData = copy.buffer;
      if (!hasHeaderCaseInsensitive(headers, 'content-type')) {
        headers['Content-Type'] = 'application/octet-stream';
      }
    } else if (req.body_text !== undefined) {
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
      hilog.info(LOG_DOMAIN, LOG_TAG, 'httpRequest %{public}s %{public}s -> %{public}d', req.method, relPath, status);

      let body = '';
      if (expectBase64) {
        const bytes = responseResultToBytes(res.result, this.encoder);
        body = this.base64.encodeToStringSync(bytes);
        if (status >= 200 && status < 300) {
          await this.maybeUpdateSession(serverUrl, relPath, status, '', cookieTok);
        } else {
          const decodedErr = this.decoder.decodeToString(bytes);
          hilog.error(LOG_DOMAIN, LOG_TAG, 'httpRequest %{public}s %{public}s 失败 %{public}d: %{public}s',
            req.method, relPath, status, decodedErr.slice(0, 300));
          await this.maybeUpdateSession(serverUrl, relPath, status, decodedErr, cookieTok);
        }
      } else {
        body = responseResultToText(res.result, this.decoder);
        if (status < 200 || status >= 300) {
          hilog.error(LOG_DOMAIN, LOG_TAG, 'httpRequest %{public}s %{public}s 失败 %{public}d: %{public}s',
            req.method, relPath, status, body.slice(0, 300));
        }
        await this.maybeUpdateSession(serverUrl, relPath, status, body, cookieTok);
      }

      return {
        status,
        headers: resHeaders,
        body,
        is_base64: expectBase64,
      };
    } catch (err) {
      hilog.error(LOG_DOMAIN, LOG_TAG, 'httpRequest %{public}s %{public}s 异常: %{public}s',
        req.method, relPath, formatErr(err));
      throw new Error(`网络请求失败: ${formatErr(err)}`);
    } finally {
      client.destroy();
    }
  }

  async uploadMultipart(
    req: NativeUploadReqPayload,
    onSendProgress?: (sentBytes: number, totalBytes: number) => void,
  ): Promise<NativeHttpResPayload> {
    const serverUrl = this.requireServerUrl();
    const relPath = validateApiPath(req.path);
    const target = `${serverUrl}${relPath}`;

    let fileBytes: Uint8Array = req.file_bytes
      ? req.file_bytes
      : this.base64.decodeSync(req.bytes_b64);
    let fileName = req.file_name || 'upload.bin';
    let mimeType = req.mime_type || 'application/octet-stream';

    // 跨洋链路上有效上传带宽只有几十 KB/s，大图先缩放重编码再传。
    // E2EE 附件在 Web 层已经加密，字节是密文，不能再压；
    // 文件中转站 (/api/drop) 为文件维度逐字节原样中转，同样禁止压缩重编码。
    const fieldsCopy: Record<string, string> = {};
    const fieldEntries = Object.entries(req.fields);
    for (let i = 0; i < fieldEntries.length; i++) {
      fieldsCopy[fieldEntries[i][0]] = fieldEntries[i][1];
    }
    const isEncrypted = fieldsCopy['e2ee'] === '1';
    const isDropUpload = relPath.startsWith('/api/drop');
    if (!isEncrypted && !isDropUpload) {
      const compressed = await compressImageIfNeeded(fileBytes, mimeType, fileName);
      if (compressed.changed) {
        fileBytes = compressed.bytes;
        fileName = compressed.fileName;
        mimeType = compressed.mime;
        if (fieldsCopy['expected_sha256']) {
          fieldsCopy['expected_sha256'] = await this.sha256Hex(fileBytes);
          fieldsCopy['expected_size'] = String(fileBytes.byteLength);
        }
      }
    }

    const fileSha = await this.sha256Hex(fileBytes);
    const boundary = `----MotelyHarmonyBoundary${Date.now().toString(16)}`;
    const bodyBuffer = buildMultipartBody(
      boundary,
      fieldsCopy,
      req.file_field,
      fileName,
      mimeType,
      fileBytes,
      this.encoder,
    );

    const headers: Record<string, string> = {};
    headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
    headers['X-Motely-SHA256'] = fileSha;
    headers['X-Motely-Size'] = String(fileBytes.byteLength);
    this.applyNativeHeaders(headers);

    const client = http.createHttp();
    let lastEmitAt = 0;
    let lastPct = -1;
    const onSend = (info: http.DataSendProgressInfo) => {
      if (!onSendProgress) {
        return;
      }
      const total = info.totalSize > 0 ? info.totalSize : bodyBuffer.byteLength;
      const sent = Math.min(total, Math.max(0, info.sendSize));
      const pct = total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 0;
      const now = Date.now();
      if (now - lastEmitAt >= 100 || pct - lastPct >= 2 || (total > 0 && sent >= total)) {
        lastEmitAt = now;
        lastPct = pct;
        onSendProgress(sent, total);
      }
    };
    try {
      if (onSendProgress) {
        try {
          client.on('dataSendProgress', onSend);
        } catch {
          // 部分环境不支持监听时静默降级为阶段提示
        }
      }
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

      hilog.info(LOG_DOMAIN, LOG_TAG, '上传完成 status=%{public}d 字节=%{public}d', status, fileBytes.byteLength);

      return {
        status,
        headers: resHeaders,
        body,
        is_base64: false,
      };
    } catch (err) {
      hilog.error(LOG_DOMAIN, LOG_TAG, '上传失败: %{public}s', formatErr(err));
      throw new Error(`上传请求失败: ${formatErr(err)}`);
    } finally {
      if (onSendProgress) {
        try {
          client.off('dataSendProgress', onSend);
        } catch {
          // ignore
        }
      }
      client.destroy();
    }
  }

  async fetchAssetBytes(path: string): Promise<AssetFetchResult> {
    const serverUrl = this.requireServerUrl();
    const relPath = validateApiPath(path);
    const cacheKey = this.hasSession() ? buildAssetCacheKey(relPath) : null;
    const rawSha = extractRawAssetSha(relPath);
    if (cacheKey) {
      const hit = this.readAssetFromDiskCache(cacheKey);
      if (hit) {
        if (!rawSha || (await this.sha256Hex(hit.bytes)) === rawSha) {
          return hit;
        }
        this.deleteAssetFromDiskCache(cacheKey);
      }
    }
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
        readTimeout: 120000,
      });
      const resHeaders = normalizeResponseHeaders(res.header);
      const mimeType = resHeaders['content-type'] || 'application/octet-stream';
      const bytes = responseResultToBytes(res.result, this.encoder);
      if (res.responseCode < 200 || res.responseCode >= 300) {
        // 与 Tauri 端 (net.rs) 语义对齐：非 2xx 时同步刷新会话状态，
        // 401 会清掉本地令牌，Web 侧据此跳回登录页
        const errText = this.decoder.decodeToString(bytes);
        await this.maybeUpdateSession(serverUrl, relPath, res.responseCode, errText, undefined);
      } else {
        const expSizeRaw = resHeaders['x-motely-size'];
        if (expSizeRaw) {
          const expSize = Number(expSizeRaw.trim());
          if (Number.isFinite(expSize) && bytes.byteLength !== expSize) {
            throw new Error(`下载文件大小校验失败：预期 ${expSize} 字节，实际 ${bytes.byteLength} 字节`);
          }
        }
        const headerSha = resHeaders['x-motely-sha256']?.trim().toLowerCase();
        const expectedSha = headerSha && /^[0-9a-f]{64}$/.test(headerSha) ? headerSha : rawSha;
        if (expectedSha) {
          const actualSha = await this.sha256Hex(bytes);
          if (actualSha !== expectedSha) {
            throw new Error(`下载内容 SHA-256 校验失败（预期 ${expectedSha.slice(0, 12)}，实际 ${actualSha.slice(0, 12)}）`);
          }
        }
        if (cacheKey && bytes.byteLength > 0 && bytes.byteLength <= MAX_SINGLE_ASSET_CACHE_BYTES) {
          this.writeAssetToDiskCache(cacheKey, mimeType, bytes);
        }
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

  private deleteAssetFromDiskCache(cacheKey: string): void {
    if (!this.cacheDir) {
      return;
    }
    try {
      fileIo.unlinkSync(`${this.cacheDir}/${cacheKey}.bin`);
    } catch {
      // ignore
    }
    try {
      fileIo.unlinkSync(`${this.cacheDir}/${cacheKey}.mime`);
    } catch {
      // ignore
    }
  }

  private async sha256Hex(bytes: Uint8Array): Promise<string> {
    const md = cryptoFramework.createMd('SHA256');
    const chunkSize = 1024 * 1024;
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, bytes.byteLength);
      const view = bytes.slice(offset, end);
      await md.update({ data: view });
    }
    const digest = await md.digest();
    let hex = '';
    const out = digest.data;
    for (let i = 0; i < out.length; i++) {
      hex += out[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  private readAssetFromDiskCache(cacheKey: string): AssetFetchResult | null {
    if (!this.cacheDir) {
      return null;
    }
    const binPath = `${this.cacheDir}/${cacheKey}.bin`;
    const mimePath = `${this.cacheDir}/${cacheKey}.mime`;
    try {
      if (!fileIo.accessSync(binPath) || !fileIo.accessSync(mimePath)) {
        return null;
      }
      const stat = fileIo.statSync(binPath);
      if (stat.size <= 0) {
        return null;
      }
      const buf = new ArrayBuffer(stat.size);
      const binFile = fileIo.openSync(binPath, fileIo.OpenMode.READ_ONLY);
      try {
        fileIo.readSync(binFile.fd, buf);
      } finally {
        fileIo.closeSync(binFile);
      }
      const mimeText = fileIo.readTextSync(mimePath).trim() || 'application/octet-stream';
      return {
        status: 200,
        mimeType: mimeText,
        bytes: new Uint8Array(buf),
      };
    } catch {
      return null;
    }
  }

  private writeAssetToDiskCache(cacheKey: string, mimeType: string, bytes: Uint8Array): void {
    if (!this.cacheDir) {
      return;
    }
    const dir = this.cacheDir;
    const binPath = `${dir}/${cacheKey}.bin`;
    const mimePath = `${dir}/${cacheKey}.mime`;
    const tmpBin = `${dir}/.${cacheKey}.tmp`;
    try {
      if (!fileIo.accessSync(dir)) {
        fileIo.mkdirSync(dir, true);
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const f = fileIo.openSync(tmpBin, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(f.fd, copy.buffer);
      } finally {
        fileIo.closeSync(f);
      }
      fileIo.renameSync(tmpBin, binPath);

      const mf = fileIo.openSync(mimePath, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(mf.fd, mimeType);
      } finally {
        fileIo.closeSync(mf);
      }
      this.pruneAssetCacheIfNeeded(dir);
    } catch {
      // 缓存写失败不影响正常图片返回
    }
  }

  private pruneAssetCacheIfNeeded(dir: string): void {
    try {
      const names = fileIo.listFileSync(dir);
      if (names.length <= MAX_ASSET_CACHE_FILES * 2) {
        return;
      }
      const bins: Array<string> = [];
      for (let i = 0; i < names.length; i++) {
        if (names[i].endsWith('.bin')) {
          bins.push(names[i]);
        }
      }
      const excess = bins.length - MAX_ASSET_CACHE_FILES;
      for (let i = 0; i < excess; i++) {
        const stem = bins[i].slice(0, -4);
        try {
          fileIo.unlinkSync(`${dir}/${stem}.bin`);
        } catch {
          // ignore
        }
        try {
          fileIo.unlinkSync(`${dir}/${stem}.mime`);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  private clearDiskAssetCache(): void {
    if (!this.cacheDir) {
      return;
    }
    try {
      if (fileIo.accessSync(this.cacheDir)) {
        fileIo.rmdirSync(this.cacheDir);
        fileIo.mkdirSync(this.cacheDir, true);
      }
    } catch {
      // ignore
    }
  }

  async downloadBytesB64(path: string): Promise<string> {
    const fetched = await this.fetchAssetBytes(path);
    if (fetched.status < 200 || fetched.status >= 300) {
      // 必须使用 __MOTELY_HTTP__:{status}:{text} 契约，
      // Web 侧 (api/client.ts) 依赖该前缀还原状态码并触发 401 登出处理
      const text = this.decoder.decodeToString(fetched.bytes);
      throw new Error(`__MOTELY_HTTP__:${fetched.status}:${text}`);
    }
    return this.base64.encodeToStringSync(fetched.bytes);
  }

  private applyNativeHeaders(headers: Record<string, string>): void {
    headers['X-Motely-Client'] = 'native';
    headers['X-Motely-Platform'] = 'harmonyos';
    headers['X-Motely-Device-Name'] = this.getDeviceName();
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

function extractRawAssetSha(relPath: string): string | null {
  const m = relPath.match(/^\/a\/([0-9a-f]{64})$/);
  return m ? m[1] : null;
}

function buildAssetCacheKey(relPath: string): string | null {
  const m = relPath.match(/^\/a\/([0-9a-f]{64})(?:\?w=(\d+))?$/);
  if (!m) {
    return null;
  }
  const sha = m[1];
  const wStr = m[2];
  if (!wStr) {
    return `${sha}_raw`;
  }
  const wNum = Number(wStr);
  const bucket = Number.isFinite(wNum) && wNum <= 256 ? 'w256' : 'w1200';
  return `${sha}_${bucket}`;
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

/**
 * 取 PATCH 方法值。
 * http.RequestMethod.PATCH 自 API 26 起才由系统 http 模块导出，
 * 在更早的运行时上取到的是 undefined；此处回落到同值字符串，
 * 保证 compatibleSdkVersion = 12 的设备也能正确发送 PATCH。
 */
function patchRequestMethod(): http.RequestMethod {
  const methods = http.RequestMethod as Record<string, string>;
  const value = methods['PATCH'];
  return (value ?? 'PATCH') as http.RequestMethod;
}

function mapHttpMethod(method: string): http.RequestMethod {
  const upper = method.trim().toUpperCase();
  switch (upper) {
    case 'POST':
      return http.RequestMethod.POST;
    case 'PUT':
      return http.RequestMethod.PUT;
    case 'PATCH':
      // 笔记保存走 PATCH /api/notes/:id，缺少此分支会被降级成 GET，
      // 请求虽然返回 200，但内容根本不会落库
      // http.RequestMethod.PATCH 自 API 26 起才出现在运行时枚举中，
      // 而本工程 compatibleSdkVersion 为 12，故对缺失场景回落到同值字符串
      return patchRequestMethod();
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

function hasHeaderCaseInsensitive(headers: Record<string, string>, targetKey: string): boolean {  const lower = targetKey.toLowerCase();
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
