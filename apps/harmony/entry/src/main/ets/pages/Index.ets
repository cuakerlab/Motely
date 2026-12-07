import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { url as ohosUrl } from '@kit.ArkTS';
import { HARMONY_BRIDGE_METHODS, MotelyBridge } from '../bridge/MotelyBridge';
import { NetClient } from '../bridge/NetClient';
import { SystemActions } from '../bridge/SystemActions';
import { AssetFetchResult } from '../bridge/Types';
import {
  APP_KEY_BOTTOM_AVOID_PX,
  APP_KEY_BRIDGE,
  APP_KEY_HOST_CONTEXT,
  APP_KEY_KEYBOARD_PX,
  APP_KEY_NET_CLIENT,
  APP_KEY_SHARED_TICK,
  APP_KEY_SYSTEM_ACTIONS,
  APP_KEY_TOP_AVOID_PX,
  APP_KEY_UPLOAD_PROGRESS,
} from '../entryability/EntryAbility';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelyIndexPage';
const VIRTUAL_APP_ORIGIN = 'https://motely-app.local';
const VIRTUAL_ASSET_ORIGIN = 'https://motely-asset.local';

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private hostContext: common.UIAbilityContext | undefined =
    AppStorage.get<common.UIAbilityContext>(APP_KEY_HOST_CONTEXT);
  private bridge: MotelyBridge | undefined = AppStorage.get<MotelyBridge>(APP_KEY_BRIDGE);
  private netClient: NetClient | undefined = AppStorage.get<NetClient>(APP_KEY_NET_CLIENT);
  private systemActions: SystemActions | undefined = AppStorage.get<SystemActions>(APP_KEY_SYSTEM_ACTIONS);

  @StorageProp(APP_KEY_TOP_AVOID_PX) @Watch('syncViewportInsets') topAvoidPx: number = 0;
  @StorageProp(APP_KEY_BOTTOM_AVOID_PX) @Watch('syncViewportInsets') bottomAvoidPx: number = 0;
  @StorageProp(APP_KEY_KEYBOARD_PX) @Watch('syncViewportInsets') keyboardPx: number = 0;
  @StorageProp(APP_KEY_SHARED_TICK) @Watch('notifySharedFile') sharedTick: number = 0;
  @StorageProp(APP_KEY_UPLOAD_PROGRESS) @Watch('notifyUploadProgress') uploadProgressJson: string = '';
  @State webMissingError: boolean = false;
  private pageLoaded: boolean = false;

  /** 系统分享到达：通知 Web 层取件并插入笔记 */
  private notifySharedFile(): void {
    if (!this.pageLoaded) {
      return;
    }
    try {
      this.controller.runJavaScript(
        "window.dispatchEvent(new CustomEvent('motely:shared-file'));",
        () => {},
      );
    } catch {
      // 控制器尚未绑定 Web 组件时忽略，Web 层有轮询兜底
    }
  }

  /** 将原生上传/分享进度实时同步给 Web 层居中等待弹层 */
  private notifyUploadProgress(): void {
    if (!this.pageLoaded || !this.uploadProgressJson || this.uploadProgressJson.length === 0) {
      return;
    }
    try {
      this.controller.runJavaScript(
        `window.dispatchEvent(new CustomEvent('motely:upload-progress', { detail: ${this.uploadProgressJson} }));`,
        () => {},
      );
    } catch {
      // ignore
    }
  }

  onBackPress(): boolean | void {
    // 兜底：网页未处理返回时后退；无历史则退到后台
    const fallback = (): void => {
      try {
        if (this.controller.accessBackward()) {
          this.controller.backward();
          return;
        }
      } catch {
        // 控制器尚未绑定 Web 组件，忽略
      }
      this.hostContext?.moveAbilityToBackground().catch(() => {
        this.hostContext?.terminateSelf().catch(() => {});
      });
    };
    try {
      this.controller.runJavaScript(
        '(function(){return (typeof window.__MOTELY_HANDLE_BACK__ === "function" && window.__MOTELY_HANDLE_BACK__()) ? "1" : "0";})()',
        (err, result) => {
          if (!err && result === '"1"') {
            return;
          }
          fallback();
        },
      );
    } catch {
      // runJavaScript 在控制器未绑定时抛 17100001，此时直接走兜底
      fallback();
    }
    return true;
  }

  private pxToVp(px: number): number {
    if (px <= 0) {
      return 0;
    }
    try {
      return Math.round(this.getUIContext().px2vp(px) * 100) / 100;
    } catch {
      return 0;
    }
  }

  private syncViewportInsets(): void {
    if (!this.pageLoaded) {
      return;
    }
    const topVp = this.pxToVp(this.topAvoidPx);
    const bottomVp = this.pxToVp(this.bottomAvoidPx);
    const kbVp = this.pxToVp(this.keyboardPx);
    const script =
      `(function(){var r=document.documentElement;if(r){r.style.setProperty('--safe-top','${topVp}px');` +
      `r.style.setProperty('--safe-bottom','${bottomVp}px');}` +
      `window.dispatchEvent(new CustomEvent('motely:keyboard-change',{detail:{height:${kbVp}}}));})();`;
    try {
      this.controller.runJavaScript(script, () => {});
    } catch {
      // 控制器尚未绑定 Web 组件时忽略
    }
  }

  private handleInterceptRequest(req: WebResourceRequest): WebResourceResponse | null {
    const reqUrl = req.getRequestUrl();
    if (reqUrl.startsWith(VIRTUAL_APP_ORIGIN)) {
      return this.serveBundledWebAsset(reqUrl);
    }
    if (reqUrl.startsWith(VIRTUAL_ASSET_ORIGIN)) {
      return this.serveRemoteEncryptedAsset(reqUrl);
    }
    return null;
  }

  private serveBundledWebAsset(reqUrl: string): WebResourceResponse {
    const res = new WebResourceResponse();
    if (!this.hostContext) {
      res.setResponseCode(500);
      res.setReasonMessage('Missing Host Context');
      res.setResponseData('Host context unavailable');
      res.setResponseMimeType('text/plain');
      res.setResponseEncoding('utf-8');
      res.setResponseIsReady(true);
      return res;
    }

    let path = '/index.html';
    try {
      const parsed = ohosUrl.URL.parseURL(reqUrl);
      path = parsed.pathname || '/index.html';
    } catch {
      path = '/index.html';
    }
    if (path === '/' || path.length === 0) {
      path = '/index.html';
    }
    const cleanRel = path.replace(/^\/+/, '');
    let rawFilePath = `web/${cleanRel}`;
    let bytes: Uint8Array | null = null;
    try {
      bytes = this.hostContext.resourceManager.getRawFileContentSync(rawFilePath);
    } catch {
      // 仅对 SPA 路由（无扩展名）回退 index.html；
      // 静态资源缺失必须显式 404，否则会以 text/html 返回，MIME 被浏览器拦截导致整页白屏
      if (/\.[a-z0-9]+$/i.test(cleanRel)) {
        hilog.error(LOG_DOMAIN, LOG_TAG, '缺少内置静态资源: %{public}s', rawFilePath);
        res.setResponseCode(404);
        res.setReasonMessage('Not Found');
        res.setResponseData('Web bundle asset missing. Run apps/harmony/scripts/sync-web.sh');
        res.setResponseMimeType('text/plain');
        res.setResponseEncoding('utf-8');
        res.setResponseIsReady(true);
        return res;
      }
      rawFilePath = 'web/index.html';
      try {
        bytes = this.hostContext.resourceManager.getRawFileContentSync(rawFilePath);
      } catch (err) {
        hilog.error(LOG_DOMAIN, LOG_TAG, '缺少 rawfile/web 静态资源: %{public}s', JSON.stringify(err));
        this.webMissingError = true;
      }
    }

    if (!bytes) {
      res.setResponseCode(404);
      res.setReasonMessage('Not Found');
      res.setResponseData('Web bundle not synced. Run apps/harmony/scripts/sync-web.sh');
      res.setResponseMimeType('text/plain');
      res.setResponseEncoding('utf-8');
      res.setResponseIsReady(true);
      return res;
    }

    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    res.setResponseData(copy.buffer);
    res.setResponseEncoding('utf-8');
    res.setResponseMimeType(guessMimeType(rawFilePath));
    res.setResponseCode(200);
    res.setReasonMessage('OK');
    res.setResponseHeader([
      { headerKey: 'Access-Control-Allow-Origin', headerValue: '*' },
      { headerKey: 'Cache-Control', headerValue: 'no-cache' },
    ]);
    res.setResponseIsReady(true);
    return res;
  }

  private serveRemoteEncryptedAsset(reqUrl: string): WebResourceResponse {
    const res = new WebResourceResponse();
    if (!this.netClient) {
      res.setResponseCode(503);
      res.setReasonMessage('NetClient Unavailable');
      res.setResponseData('');
      res.setResponseMimeType('text/plain');
      res.setResponseEncoding('utf-8');
      res.setResponseIsReady(true);
      return res;
    }

    let apiPath = '';
    try {
      const parsed = ohosUrl.URL.parseURL(reqUrl);
      apiPath = `${parsed.pathname}${parsed.search || ''}`;
    } catch {
      res.setResponseCode(400);
      res.setReasonMessage('Bad Request');
      res.setResponseData('');
      res.setResponseMimeType('text/plain');
      res.setResponseEncoding('utf-8');
      res.setResponseIsReady(true);
      return res;
    }

    res.setResponseIsReady(false);
    this.fetchAssetWithRetry(apiPath).then((fetched) => {
      const copy = new Uint8Array(fetched.bytes.byteLength);
      copy.set(fetched.bytes);
      res.setResponseData(copy.buffer);
      res.setResponseMimeType(fetched.mimeType);
      res.setResponseEncoding('utf-8');
      res.setResponseCode(fetched.status);
      res.setReasonMessage(fetched.status >= 200 && fetched.status < 300 ? 'OK' : 'Error');
      res.setResponseHeader([
        { headerKey: 'Access-Control-Allow-Origin', headerValue: '*' },
        { headerKey: 'Cache-Control', headerValue: 'private, max-age=31536000, immutable' },
      ]);
      res.setResponseIsReady(true);
    }).catch((err: Error) => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '附件拦截加载失败: %{public}s', err.message);
      res.setResponseData('');
      res.setResponseMimeType('text/plain');
      res.setResponseEncoding('utf-8');
      res.setResponseCode(502);
      res.setReasonMessage('Bad Gateway');
      res.setResponseIsReady(true);
    });
    return res;
  }

  /**
   * 拉取附件字节：内网穿透隧道抖动时网关会直接断开连接，
   * 这里退避重试几次，隧道重连后即可正常取到附件。
   */
  private async fetchAssetWithRetry(apiPath: string, attempts: number = 3): Promise<AssetFetchResult> {
    let lastErr: Error = new Error('附件加载失败');
    for (let i = 0; i < attempts; i++) {
      try {
        if (!this.netClient) {
          throw new Error('NetClient 不可用');
        }
        return await this.netClient.fetchAssetBytes(apiPath);
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(JSON.stringify(err));
        if (i === attempts - 1) {
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 800 * (i + 1)));
      }
    }
    throw lastErr;
  }

  private handleShowFileSelector(event: OnShowFileSelectorEvent): boolean {
    if (!this.systemActions) {
      event.result.handleFileList([]);
      return true;
    }
    const acceptTypes = event.fileSelector.getAcceptType();
    const allowMultiple = event.fileSelector.getMode() === FileSelectorMode.FileOpenMultipleMode;
    this.systemActions.selectFilesToCache(acceptTypes, allowMultiple).then((paths) => {
      event.result.handleFileList(paths);
    }).catch((err: Error) => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '选择文件失败: %{public}s', err.message);
      event.result.handleFileList([]);
    });
    return true;
  }

  build() {
    Column() {
      if (this.webMissingError) {
        Column({ space: 12 }) {
          Text('Motely 私笺 · 未检测到内置前端资源')
            .fontSize(18)
            .fontWeight(FontWeight.Bold)
            .fontColor('#141417')
          Text('请先在项目根目录执行 ./apps/harmony/scripts/sync-web.sh 同步 web/dist 资源后再构建。')
            .fontSize(13)
            .fontColor('#6E6D76')
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .padding(24)
      } else {
        Web({ src: `${VIRTUAL_APP_ORIGIN}/index.html`, controller: this.controller })
          .width('100%')
          .height('100%')
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .databaseAccess(true)
          .fileAccess(true)
          .mixedMode(MixedMode.Compatible)
          .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_CONTENT)
          .javaScriptProxy(this.bridge ? {
            object: this.bridge,
            name: '__MOTELY_HARMONY__',
            // 关键：ArkWeb 的 asyncMethodList 方法无法把返回值送达 JS（JS 侧只会拿到调用句柄 0），
            // 需要返回值的桥方法必须注册在同步 methodList 中；原生方法返回 Promise，
            // 由 JS 侧 await / .then() 承接。
            methodList: HARMONY_BRIDGE_METHODS,
            controller: this.controller,
          } : undefined)
          .onInterceptRequest((event) => {
            if (!event) {
              return null;
            }
            return this.handleInterceptRequest(event.request);
          })
          .onPageEnd(() => {
            this.pageLoaded = true;
            this.syncViewportInsets();
            if (this.uploadProgressJson.length > 0) {
              this.notifyUploadProgress();
            }
            if (this.sharedTick > 0) {
              this.notifySharedFile();
            }
          })
          .onShowFileSelector((event) => {
            if (!event) {
              return false;
            }
            return this.handleShowFileSelector(event);
          })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F3EDE2')
  }
}

function guessMimeType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.html')) return 'text/html';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript';
  if (lower.endsWith('.css')) return 'text/css';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.json') || lower.endsWith('.webmanifest')) return 'application/json';
  if (lower.endsWith('.woff2')) return 'font/woff2';
  if (lower.endsWith('.woff')) return 'font/woff';
  if (lower.endsWith('.ttf')) return 'font/ttf';
  return 'application/octet-stream';
}
