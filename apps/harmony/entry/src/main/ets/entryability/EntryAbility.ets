import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { KeyboardAvoidMode, window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SecureStore } from '../bridge/SecureStore';
import { NetClient } from '../bridge/NetClient';
import { SystemActions } from '../bridge/SystemActions';
import { MotelyBridge } from '../bridge/MotelyBridge';
import { UploadProgressPayload } from '../bridge/Types';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelyEntryAbility';

export const APP_KEY_BRIDGE = 'motely_bridge';
export const APP_KEY_NET_CLIENT = 'motely_net_client';
export const APP_KEY_SYSTEM_ACTIONS = 'motely_system_actions';
export const APP_KEY_TOP_AVOID_PX = 'motely_top_avoid_px';
export const APP_KEY_BOTTOM_AVOID_PX = 'motely_bottom_avoid_px';
export const APP_KEY_KEYBOARD_PX = 'motely_keyboard_px';
export const APP_KEY_HOST_CONTEXT = 'motely_host_context';
/** 系统分享文件到达计数：每次收到分享自增，页面据此通知 Web 层取件 */
export const APP_KEY_SHARED_TICK = 'motely_shared_tick';
/** 上传/分享实时进度 JSON（供 Index 页面通过 @Watch 同步至 WebView） */
export const APP_KEY_UPLOAD_PROGRESS = 'motely_upload_progress';

let shareProgressTickSeq: number = 1;

export function emitUploadProgress(payload: UploadProgressPayload): void {
  shareProgressTickSeq += 1;
  payload.tick = shareProgressTickSeq;
  AppStorage.setOrCreate(APP_KEY_UPLOAD_PROGRESS, JSON.stringify(payload));
}

export default class EntryAbility extends UIAbility {
  private secureStore: SecureStore = new SecureStore();
  private netClient: NetClient | null = null;
  private systemActions: SystemActions = new SystemActions();
  private mainWindow: window.Window | null = null;
  private lastSystemBarDark: boolean | null = null;

  private applySystemBarStyle(isDark: boolean): void {
    this.lastSystemBarDark = isDark;
    if (!this.mainWindow) {
      return;
    }
    const contentColor = isDark ? '#FFFFFF' : '#141417';
    this.mainWindow.setWindowSystemBarProperties({
      statusBarColor: '#00000000',
      statusBarContentColor: contentColor,
      navigationBarColor: '#00000000',
      navigationBarContentColor: contentColor,
    }).catch(() => {});
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'EntryAbility onCreate');
    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    } catch {
      // ignore
    }

    this.secureStore.init(this.context);
    this.systemActions.init(this.context);

    const client = new NetClient(this.secureStore);
    client.setCacheDir(this.context.cacheDir);
    this.netClient = client;
    const bridge = new MotelyBridge(
      client,
      this.secureStore,
      this.systemActions,
      (isDark: boolean) => this.applySystemBarStyle(isDark),
    );

    AppStorage.setOrCreate(APP_KEY_HOST_CONTEXT, this.context);
    AppStorage.setOrCreate(APP_KEY_NET_CLIENT, client);
    AppStorage.setOrCreate(APP_KEY_SYSTEM_ACTIONS, this.systemActions);
    AppStorage.setOrCreate(APP_KEY_BRIDGE, bridge);
    AppStorage.setOrCreate(APP_KEY_TOP_AVOID_PX, 0);
    AppStorage.setOrCreate(APP_KEY_BOTTOM_AVOID_PX, 0);
    AppStorage.setOrCreate(APP_KEY_KEYBOARD_PX, 0);
    AppStorage.setOrCreate(APP_KEY_SHARED_TICK, 0);
    AppStorage.setOrCreate(APP_KEY_UPLOAD_PROGRESS, '');

    client.init().catch((err: Error) => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'NetClient 初始化失败: %{public}s', err.message);
    });

    // 冷启动即携带分享数据（从"分享到 Motely"直接唤起）
    this.handleShareWant(want);
  }

  /** 应用已在后台时再次分享：走 onNewWant */
  onNewWant(want: Want): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'EntryAbility onNewWant');
    this.handleShareWant(want);
  }

  /**
   * 接收系统分享的文件/图片：立刻复制到应用缓存（避免临时授权过期），
   * 再通知 Web 层取件并插入笔记。
   */
  private handleShareWant(want: Want): void {
    // 打印完整 want，便于定位不同来源应用传入的字段差异
    try {
      hilog.info(LOG_DOMAIN, LOG_TAG,
        '分享 want: action=%{public}s type=%{public}s uri=%{public}s entities=%{public}s',
        want.action ?? '', want.type ?? '', want.uri ?? '', JSON.stringify(want.entities ?? []));
      const params = want.parameters;
      if (params) {
        const dumped = JSON.stringify(params);
        hilog.info(LOG_DOMAIN, LOG_TAG, '分享 parameters: %{public}s', dumped.length > 800 ? dumped.substring(0, 800) : dumped);
      }
    } catch {
      // 日志失败不影响主流程
    }
    const uris = extractSharedUris(want);
    if (uris.length === 0) {
      hilog.info(LOG_DOMAIN, LOG_TAG, '收到分享但未找到文件 URI');
      return;
    }
    hilog.info(LOG_DOMAIN, LOG_TAG, '收到系统分享文件, 数量: %{public}d', uris.length);
    emitUploadProgress({
      id: `share-${Date.now()}`,
      active: true,
      stage: 'preparing',
      fileName: '',
      currentIndex: 1,
      totalFiles: uris.length,
      sentBytes: 0,
      totalBytes: 0,
      percent: 0,
      target: 'share',
      message: `正在读取 ${uris.length} 个分享文件…`,
      tick: 0,
    });
    // 逐个落地到缓存，再一次性通知 Web 层取件
    const tasks: Promise<void>[] = [];
    const fd = extractSharedFd(want);
    for (let i = 0; i < uris.length; i++) {
      tasks.push(this.systemActions.enqueueSharedFile(uris[i], fd));
    }
    Promise.all(tasks).then(() => {
      emitUploadProgress({
        id: `share-ready-${Date.now()}`,
        active: false,
        stage: 'done',
        fileName: '',
        currentIndex: 1,
        totalFiles: uris.length,
        sentBytes: 0,
        totalBytes: 0,
        percent: 100,
        target: 'share',
        message: '',
        tick: 0,
      });
      const cur = AppStorage.get<number>(APP_KEY_SHARED_TICK) ?? 0;
      AppStorage.setOrCreate(APP_KEY_SHARED_TICK, cur + 1);
    }).catch((err: Error) => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '接收分享文件失败: %{public}s', err.message);
      emitUploadProgress({
        id: `share-err-${Date.now()}`,
        active: false,
        stage: 'error',
        fileName: '',
        currentIndex: 1,
        totalFiles: uris.length,
        sentBytes: 0,
        totalBytes: 0,
        percent: 0,
        target: 'share',
        message: err.message,
        tick: 0,
      });
    });
  }

  onDestroy(): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'EntryAbility onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'onWindowStageCreate');
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(LOG_DOMAIN, LOG_TAG, '加载页面失败: %{public}s', JSON.stringify(err));
        return;
      }
      this.setupWindowAvoidArea(windowStage);
    });
  }

  private setupWindowAvoidArea(windowStage: window.WindowStage): void {
    windowStage.getMainWindow((err, win) => {
      if (err.code || !win) {
        return;
      }
      this.mainWindow = win;
      win.setWindowLayoutFullScreen(true).catch(() => {});
      const initialDark = this.lastSystemBarDark !== null
        ? this.lastSystemBarDark
        : (this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
      this.applySystemBarStyle(initialDark);

      try {
        win.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
      } catch (kbModeErr) {
        hilog.warn(LOG_DOMAIN, LOG_TAG, '设置键盘避让模式失败: %{public}s', JSON.stringify(kbModeErr));
      }

      const updateAvoid = () => {
        try {
          const sysArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
          const navArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
          const kbArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD);
          AppStorage.setOrCreate(APP_KEY_TOP_AVOID_PX, sysArea.topRect.height);
          AppStorage.setOrCreate(APP_KEY_BOTTOM_AVOID_PX, navArea.bottomRect.height);
          AppStorage.setOrCreate(APP_KEY_KEYBOARD_PX, kbArea.bottomRect.height);
        } catch (areaErr) {
          hilog.warn(LOG_DOMAIN, LOG_TAG, '获取避让区失败: %{public}s', JSON.stringify(areaErr));
        }
      };

      updateAvoid();
      try {
        win.on('avoidAreaChange', () => {
          updateAvoid();
        });
      } catch {
        // ignore
      }
      try {
        win.on('keyboardHeightChange', (kbPx: number) => {
          AppStorage.setOrCreate(APP_KEY_KEYBOARD_PX, kbPx);
        });
      } catch {
        // ignore
      }
    });
  }

  onWindowStageDestroy(): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'onWindowStageDestroy');
  }
}

/**
 * 部分发送方会直接传文件描述符（parameters.key_fd），
 * 这种情况下无需依赖 URI 授权，直接从 fd 读。
 */
function extractSharedFd(want: Want): number | undefined {
  try {
    const params = want.parameters;
    if (!params) {
      return undefined;
    }
    const raw = params['key_fd'];
    if (typeof raw === 'number' && raw >= 0) {
      return raw;
    }
  } catch {
    // ignore
  }
  return undefined;
}

const URI_PATTERN = /(file|content|datashare|media):\/\/[^"'\s,}\])]+/g;

/** 把一个参数值（字符串 / 数组 / JSON 字符串）里出现的所有 URI 收集出来 */
function collectUrisFromRaw(raw: Object, out: string[]): void {
  let text = '';
  try {
    text = JSON.stringify(raw);
  } catch {
    return;
  }
  if (!text || text.length < 4) {
    return;
  }
  // JSON.stringify 会转义字符串内部的引号与反斜杠，先还原再匹配
  text = text.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  if (text.startsWith('"') && text.endsWith('"')) {
    text = text.substring(1, text.length - 1);
  }
  URI_PATTERN.lastIndex = 0;
  let matched = URI_PATTERN.exec(text);
  while (matched !== null) {
    const uri = matched[0];
    if (uri.length > 0 && out.indexOf(uri) < 0) {
      out.push(uri);
    }
    matched = URI_PATTERN.exec(text);
  }
}

/**
 * 从分享 Want 中取出文件 URI 列表。
 *
 * 华为图库走的是 picker 分享协议：文件放在 parameters['ability.params.stream']
 * 这个数组里（数组元素是 file://media/Photo/... 形式的媒体库 URI），
 * 而 want.uri / want.type / entities 全为空。
 * 不同来源应用的字段名差异很大，这里不依赖具体 key 名，
 * 直接把全部参数值里的 URI 扫出来，同时覆盖常见的单文件/批量字段。
 */
function extractSharedUris(want: Want): string[] {
  const result: string[] = [];
  try {
    const params = want.parameters;
    if (params) {
      // 已知 key 优先命中
      const knownKeys: string[] = [
        'ability.params.stream',
        'ability.params.select-stream',
        'ability.params.uri',
        'ability.params.uris',
        'key_uri',
        'key_uriList',
        'key_fileUri',
        'fileUri',
        'uri',
      ];
      for (let i = 0; i < knownKeys.length; i++) {
        const raw = params[knownKeys[i]];
        if (raw !== undefined && raw !== null) {
          collectUrisFromRaw(raw, result);
        }
      }
      // 兜底：扫描全部参数值，防止遇到没见过的 key
      let allKeys: string[] = [];
      try {
        allKeys = Object.keys(params);
      } catch {
        allKeys = [];
      }
      for (let i = 0; i < allKeys.length; i++) {
        const raw = params[allKeys[i]];
        if (raw !== undefined && raw !== null) {
          collectUrisFromRaw(raw, result);
        }
      }
    }
    const single = want.uri;
    if (typeof single === 'string' && single.length > 0 && result.indexOf(single) < 0) {
      result.push(single);
    }
  } catch {
    // ignore
  }
  return result;
}
