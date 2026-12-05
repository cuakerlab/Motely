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
      version: '0.1.1',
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

  /** 取走待处理的系统分享文件（JSON），没有则返回空串 */
  async consumeSharedFile(): Promise<string> {
    return await this.systemActions.consumeSharedFile();
  }

  async copySecretWithTtl(text: string, ttlSecs: number): Promise<void> {
    await this.systemActions.copySecretWithTtl(text, ttlSecs);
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
  'consumeSharedFile',
  'copySecretWithTtl',
  'secureSet',
  'secureGet',
  'secureDelete',
];
