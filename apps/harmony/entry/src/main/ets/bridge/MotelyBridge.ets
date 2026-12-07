import { NetClient } from './NetClient';
import { SecureStore } from './SecureStore';
import { SystemActions } from './SystemActions';
import { NativeHttpReqPayload, NativeUploadReqPayload, PlatformInfoPayload } from './Types';

export class MotelyBridge {
  private netClient: NetClient;
  private secureStore: SecureStore;
  private systemActions: SystemActions;

  constructor(netClient: NetClient, secureStore: SecureStore, systemActions: SystemActions) {
    this.netClient = netClient;
    this.secureStore = secureStore;
    this.systemActions = systemActions;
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
    const res = await this.netClient.uploadMultipart(req);
    return JSON.stringify(res);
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
    const items = this.systemActions.takePendingShared();
    const results: SharedUploadResult[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let metaJson = '';
      let error = '';
      try {
        const bytes = this.systemActions.readFileBytes(item.path);
        const payload: NativeUploadReqPayload = {
          path: dest,
          fields: {},
          file_field: 'file',
          file_name: item.name,
          mime_type: item.mime,
          bytes_b64: '',
          file_bytes: bytes,
        };
        const res = await this.netClient.uploadMultipart(payload);
        if (res.status < 200 || res.status >= 300) {
          error = `上传失败 HTTP ${res.status}`;
        } else {
          metaJson = res.body;
        }
      } catch (err) {
        error = (err as Error).message;
      } finally {
        this.systemActions.removeCachedFile(item.path);
      }
      results.push({ ok: error.length === 0, metaJson: metaJson, error: error });
    }
    return JSON.stringify(results);
  }

  async copySecretWithTtl(text: string, ttlSecs: number): Promise<void> {
    await this.systemActions.copySecretWithTtl(text, ttlSecs);
  }

  async openExternalUrl(url: string): Promise<void> {
    await this.systemActions.openExternalUrl(url);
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
}

export const HARMONY_BRIDGE_METHODS: Array<string> = [
  'getPlatformInfo',
  'getServerUrl',
  'setServerUrl',
  'clearSession',
  'probeServer',
  'httpRequest',
  'uploadMultipart',
  'downloadBytesB64',
  'saveFileB64',
  'uploadSharedFiles',
  'copySecretWithTtl',
  'openExternalUrl',
  'secureSet',
  'secureGet',
  'secureDelete',
];

interface SharedUploadResult {
  ok: boolean;
  metaJson: string;
  error: string;
}
