import { asset } from '@kit.AssetStoreKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelySecureStore';
const PREF_CONFIG = 'motely_client_config';
const PREF_FALLBACK = 'motely_secure_fallback';
const SECRET_PREFIX = 'motely.secret.';
const KEY_SERVER_URL = 'server_url';

export class SecureStore {
  private context: common.UIAbilityContext | null = null;
  private textEncoder: util.TextEncoder = new util.TextEncoder();
  private textDecoder: util.TextDecoder = util.TextDecoder.create('utf-8');

  init(ctx: common.UIAbilityContext): void {
    this.context = ctx;
  }

  private requireContext(): common.UIAbilityContext {
    if (!this.context) {
      throw new Error('SecureStore 尚未初始化');
    }
    return this.context;
  }

  getServerUrl(): string | null {
    if (!this.context) {
      return null;
    }
    try {
      const pref = preferences.getPreferencesSync(this.context, { name: PREF_CONFIG });
      const val = pref.getSync(KEY_SERVER_URL, '');
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
      return null;
    } catch (err) {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '读取 server_url 失败: %{public}s', JSON.stringify(err));
      return null;
    }
  }

  setServerUrl(url: string | null): void {
    const ctx = this.requireContext();
    try {
      const pref = preferences.getPreferencesSync(ctx, { name: PREF_CONFIG });
      if (url && url.trim().length > 0) {
        pref.putSync(KEY_SERVER_URL, url.trim());
      } else {
        pref.deleteSync(KEY_SERVER_URL);
      }
      pref.flush().catch((err: Error) => {
        hilog.warn(LOG_DOMAIN, LOG_TAG, '刷新 server_url 持久化失败: %{public}s', err.message);
      });
    } catch (err) {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '写入 server_url 失败: %{public}s', JSON.stringify(err));
    }
  }

  async setSecret(account: string, secret: string): Promise<void> {
    const aliasKey = `${SECRET_PREFIX}${account}`;
    try {
      const attr: asset.AssetMap = new Map();
      attr.set(asset.Tag.ALIAS, this.textEncoder.encodeInto(aliasKey));
      attr.set(asset.Tag.SECRET, this.textEncoder.encodeInto(secret));
      attr.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
      attr.set(asset.Tag.IS_PERSISTENT, true);
      attr.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
      await asset.add(attr);
      // 确保旧降级残留已清理
      this.removeFallbackSecret(aliasKey);
      return;
    } catch (err) {
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'AssetStore 写入降级至沙箱存储: %{public}s', JSON.stringify(err));
      // AssetStore 里可能还留着同 alias 的旧条目，
      // 而 getSecret 优先读 AssetStore —— 不清掉的话会读回旧令牌，导致重新登录后仍 401
      try {
        const staleQuery: asset.AssetMap = new Map();
        staleQuery.set(asset.Tag.ALIAS, this.textEncoder.encodeInto(aliasKey));
        await asset.remove(staleQuery);
      } catch {
        // 无旧条目或移除失败，忽略
      }
    }
    this.setFallbackSecret(aliasKey, secret);
  }

  async getSecret(account: string): Promise<string | null> {
    const aliasKey = `${SECRET_PREFIX}${account}`;
    try {
      const query: asset.AssetMap = new Map();
      query.set(asset.Tag.ALIAS, this.textEncoder.encodeInto(aliasKey));
      query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
      const res: Array<asset.AssetMap> = await asset.query(query);
      if (res.length > 0) {
        const raw = res[0].get(asset.Tag.SECRET);
        if (raw instanceof Uint8Array) {
          return this.textDecoder.decodeToString(raw);
        }
      }
    } catch (err) {
      // 24000002 = NOT_FOUND，可回退检查沙箱兜底
      hilog.debug(LOG_DOMAIN, LOG_TAG, 'AssetStore 查询未命中或回退: %{public}s', JSON.stringify(err));
    }
    return this.getFallbackSecret(aliasKey);
  }

  async deleteSecret(account: string): Promise<void> {
    const aliasKey = `${SECRET_PREFIX}${account}`;
    try {
      const query: asset.AssetMap = new Map();
      query.set(asset.Tag.ALIAS, this.textEncoder.encodeInto(aliasKey));
      await asset.remove(query);
    } catch (err) {
      // 24000002 = NOT_FOUND 属正常情况；其余情况需可见，
      // 否则 AssetStore 残留令牌会在下次启动时被读回来，导致「注销后会话复活」
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'AssetStore 删除跳过: %{public}s', JSON.stringify(err));
    }
    this.removeFallbackSecret(aliasKey);
  }

  private setFallbackSecret(key: string, val: string): void {
    const ctx = this.requireContext();
    try {
      const pref = preferences.getPreferencesSync(ctx, { name: PREF_FALLBACK });
      pref.putSync(key, val);
      pref.flush().catch(() => {});
    } catch (err) {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '写入沙箱兜底密钥失败: %{public}s', JSON.stringify(err));
    }
  }

  private getFallbackSecret(key: string): string | null {
    if (!this.context) {
      return null;
    }
    try {
      const pref = preferences.getPreferencesSync(this.context, { name: PREF_FALLBACK });
      const val = pref.getSync(key, '');
      return typeof val === 'string' && val.length > 0 ? val : null;
    } catch {
      return null;
    }
  }

  private removeFallbackSecret(key: string): void {
    if (!this.context) {
      return;
    }
    try {
      const pref = preferences.getPreferencesSync(this.context, { name: PREF_FALLBACK });
      pref.deleteSync(key);
      pref.flush().catch(() => {});
    } catch {
      // ignore
    }
  }
}
