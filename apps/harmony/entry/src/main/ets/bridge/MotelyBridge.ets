import { NetClient } from './NetClient';
import { SecureStore } from './SecureStore';
import { SystemActions } from './SystemActions';
import {
  NativeHttpReqPayload,
  NativeUploadReqPayload,
  PlatformInfoPayload,
  UploadProgressPayload,
} from './Types';

export class MotelyBridge {
  private netClient: NetClient;
  private secureStore: SecureStore;
  private systemActions: SystemActions;
  private onSystemBarStyleChange?: (dark: boolean) => void;
  private progressSeq: number = 1;

  constructor(
    netClient: NetClient,
    secureStore: SecureStore,
    systemActions: SystemActions,
    onSystemBarStyleChange?: (dark: boolean) => void,
  ) {
    this.netClient = netClient;
    this.secureStore = secureStore;
    this.systemActions = systemActions;
    this.onSystemBarStyleChange = onSystemBarStyleChange;
  }

  private emitProgress(payload: UploadProgressPayload): void {
    this.progressSeq += 1;
    payload.tick = this.progressSeq;
    AppStorage.setOrCreate('motely_upload_progress', JSON.stringify(payload));
  }

  async getPlatformInfo(): Promise<string> {
    const info: PlatformInfoPayload = {
      runtime: 'harmony',
      os: 'harmonyos',
      arch: 'arm64',
      version: this.systemActions.getAppVersion(),
      is_mobile: true,
      shortcut: '',
      shortcut_registered: false,
      asset_origin: 'https://motely-asset.local',
      server_url: this.netClient.getServerUrl(),
      has_session: this.netClient.hasSession(),
    };
    return JSON.stringify(info);
  }

  async getServerUrl(): Promise<string | null> {
    return this.netClient.getServerUrl();
  }

  async setServerUrl(url: string): Promise<string> {
    return await this.netClient.setServerUrl(url);
  }

  async clearServerUrl(): Promise<void> {
    await this.netClient.clearServerUrl();
  }

  async clearSession(): Promise<void> {
    await this.netClient.clearSession();
  }

  async probeServer(url: string): Promise<string> {
    const res = await this.netClient.probeServer(url);
    return JSON.stringify(res);
  }

  async httpRequest(reqJson: string): Promise<string> {
    const req = JSON.parse(reqJson) as NativeHttpReqPayload;
    const res = await this.netClient.httpRequest(req);
    return JSON.stringify(res);
  }

  async uploadMultipart(reqJson: string): Promise<string> {
    const req = JSON.parse(reqJson) as NativeUploadReqPayload;
    const isDrop = req.path.startsWith('/api/drop');
    const target: 'drop' | 'note' = isDrop ? 'drop' : 'note';
    const transferId = `native-up-${Date.now()}`;
    const rawTotal = req.file_bytes ? req.file_bytes.byteLength : 0;
    this.emitProgress({
      id: transferId,
      active: true,
      stage: 'hashing',
      fileName: req.file_name || 'upload.bin',
      currentIndex: 1,
      totalFiles: 1,
      sentBytes: 0,
      totalBytes: rawTotal,
      percent: 0,
      target,
      message: '正在计算 SHA-256 校验指纹…',
      tick: 0,
    });
    try {
      const res = await this.netClient.uploadMultipart(req, (sent, total) => {
        const isDoneSend = total > 0 && sent >= total;
        const pct = total > 0 ? Math.min(99, Math.round((sent / total) * 100)) : 0;
        this.emitProgress({
          id: transferId,
          active: true,
          stage: isDoneSend ? 'saving' : 'uploading',
          fileName: req.file_name || 'upload.bin',
          currentIndex: 1,
          totalFiles: 1,
          sentBytes: sent,
          totalBytes: total,
          percent: isDoneSend ? 99 : pct,
          target,
          message: isDoneSend ? '服务端校验并加密保存中…' : '正在上传到服务器…',
          tick: 0,
        });
      });
      if (res.status >= 200 && res.status < 300) {
        this.emitProgress({
          id: transferId,
          active: true,
          stage: 'done',
          fileName: req.file_name || 'upload.bin',
          currentIndex: 1,
          totalFiles: 1,
          sentBytes: rawTotal,
          totalBytes: rawTotal,
          percent: 100,
          target,
          message: '校验通过，上传完成',
          tick: 0,
        });
      } else {
        this.emitProgress({
          id: transferId,
          active: false,
          stage: 'error',
          fileName: req.file_name || 'upload.bin',
          currentIndex: 1,
          totalFiles: 1,
          sentBytes: 0,
          totalBytes: rawTotal,
          percent: 0,
          target,
          message: `HTTP ${res.status}`,
          tick: 0,
        });
      }
      return JSON.stringify(res);
    } catch (err) {
      this.emitProgress({
        id: transferId,
        active: false,
        stage: 'error',
        fileName: req.file_name || 'upload.bin',
        currentIndex: 1,
        totalFiles: 1,
        sentBytes: 0,
        totalBytes: rawTotal,
        percent: 0,
        target,
        message: (err as Error).message,
        tick: 0,
      });
      throw new Error((err as Error).message);
    }
  }

  async downloadBytesB64(path: string): Promise<string> {
    return await this.netClient.downloadBytesB64(path);
  }

  async saveFileB64(filename: string, b64: string): Promise<boolean> {
    return await this.systemActions.saveFileB64(filename, b64);
  }

  /**
   * 直接在原生侧上传已缓存的分享文件，返回每个文件的上传结果 JSON 数组。
   * 文件已经在应用缓存里，没必要再转成 base64 跨 JS 桥传回来再传回去。
   */
  async uploadSharedFiles(targetPath?: string): Promise<string> {
    const dest = targetPath === '/api/drop' ? '/api/drop' : '/api/attachments';
    const progressTarget: 'drop' | 'share' = dest === '/api/drop' ? 'drop' : 'share';
    const items = this.systemActions.takePendingShared();
    if (items.length === 0) {
      return '[]';
    }
    const batchId = `share-${Date.now()}`;
    const results: SharedUploadResult[] = [];
    let okCount = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let metaJson = '';
      let error = '';
      try {
        const bytes = this.systemActions.readFileBytes(item.path);
        const rawSize = bytes.byteLength;
        this.emitProgress({
          id: batchId,
          active: true,
          stage: 'hashing',
          fileName: item.name,
          currentIndex: i + 1,
          totalFiles: items.length,
          sentBytes: 0,
          totalBytes: rawSize,
          percent: 0,
          target: progressTarget,
          message: '正在计算 SHA-256 校验指纹…',
          tick: 0,
        });
        const payload: NativeUploadReqPayload = {
          path: dest,
          fields: {},
          file_field: 'file',
          file_name: item.name,
          mime_type: item.mime,
          bytes_b64: '',
          file_bytes: bytes,
        };
        const res = await this.netClient.uploadMultipart(payload, (sent, total) => {
          const isDoneSend = total > 0 && sent >= total;
          const pct = total > 0 ? Math.min(99, Math.round((sent / total) * 100)) : 0;
          this.emitProgress({
            id: batchId,
            active: true,
            stage: isDoneSend ? 'saving' : 'uploading',
            fileName: item.name,
            currentIndex: i + 1,
            totalFiles: items.length,
            sentBytes: sent,
            totalBytes: total,
            percent: isDoneSend ? 99 : pct,
            target: progressTarget,
            message: isDoneSend ? '服务端校验并加密保存中…' : '正在上传分享文件…',
            tick: 0,
          });
        });
        if (res.status < 200 || res.status >= 300) {
          error = `上传失败 HTTP ${res.status}`;
        } else {
          metaJson = res.body;
          okCount += 1;
        }
      } catch (err) {
        error = (err as Error).message;
      } finally {
        this.systemActions.removeCachedFile(item.path);
      }
      results.push({ ok: error.length === 0, metaJson: metaJson, error: error });
    }
    this.emitProgress({
      id: batchId,
      active: okCount > 0,
      stage: okCount > 0 ? 'done' : 'error',
      fileName: items[items.length - 1].name,
      currentIndex: items.length,
      totalFiles: items.length,
      sentBytes: 0,
      totalBytes: 0,
      percent: okCount > 0 ? 100 : 0,
      target: progressTarget,
      message: okCount > 0 ? '校验通过，已成功保存' : '分享上传失败',
      tick: 0,
    });
    return JSON.stringify(results);
  }

  async peekPendingShared(): Promise<string> {
    return JSON.stringify(this.systemActions.peekPendingShared());
  }

  async clearPendingShared(): Promise<void> {
    this.systemActions.clearPendingShared();
  }

  async copySecretWithTtl(text: string, ttlSecs: number): Promise<void> {
    await this.systemActions.copySecretWithTtl(text, ttlSecs);
  }

  async openExternalUrl(url: string): Promise<void> {
    await this.systemActions.openExternalUrl(url);
  }

  exitApp(): void {
    this.systemActions.exitApp();
  }

  async secureSet(account: string, secret: string): Promise<void> {
    await this.secureStore.setSecret(account, secret);
  }

  async secureGet(account: string): Promise<string | null> {
    return await this.secureStore.getSecret(account);
  }

  async secureDelete(account: string): Promise<void> {
    await this.secureStore.deleteSecret(account);
  }

  setSystemBarStyle(dark: boolean): void {
    this.onSystemBarStyleChange?.(Boolean(dark));
  }
}

export const HARMONY_BRIDGE_METHODS: Array<string> = [
  'getPlatformInfo',
  'getServerUrl',
  'setServerUrl',
  'clearServerUrl',
  'clearSession',
  'probeServer',
  'httpRequest',
  'uploadMultipart',
  'downloadBytesB64',
  'saveFileB64',
  'peekPendingShared',
  'clearPendingShared',
  'uploadSharedFiles',
  'copySecretWithTtl',
  'openExternalUrl',
  'exitApp',
  'secureSet',
  'secureGet',
  'secureDelete',
  'setSystemBarStyle',
];

interface SharedUploadResult {
  ok: boolean;
  metaJson: string;
  error: string;
}
