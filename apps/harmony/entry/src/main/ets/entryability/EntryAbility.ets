import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { KeyboardAvoidMode, window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SecureStore } from '../bridge/SecureStore';
import { NetClient } from '../bridge/NetClient';
import { SystemActions } from '../bridge/SystemActions';
import { MotelyBridge } from '../bridge/MotelyBridge';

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

export default class EntryAbility extends UIAbility {
  private secureStore: SecureStore = new SecureStore();
  private netClient: NetClient | null = null;
  private systemActions: SystemActions = new SystemActions();

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'EntryAbility onCreate');
    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT);
    } catch {
      // ignore
    }

    this.secureStore.init(this.context);
    this.systemActions.init(this.context);

    const client = new NetClient(this.secureStore);
    this.netClient = client;
    const bridge = new MotelyBridge(client, this.secureStore, this.systemActions);

    AppStorage.setOrCreate(APP_KEY_HOST_CONTEXT, this.context);
    AppStorage.setOrCreate(APP_KEY_NET_CLIENT, client);
    AppStorage.setOrCreate(APP_KEY_SYSTEM_ACTIONS, this.systemActions);
    AppStorage.setOrCreate(APP_KEY_BRIDGE, bridge);
    AppStorage.setOrCreate(APP_KEY_TOP_AVOID_PX, 0);
    AppStorage.setOrCreate(APP_KEY_BOTTOM_AVOID_PX, 0);
    AppStorage.setOrCreate(APP_KEY_KEYBOARD_PX, 0);
    AppStorage.setOrCreate(APP_KEY_SHARED_TICK, 0);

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
    const uri = extractSharedUri(want);
    if (!uri) {
      return;
    }
    hilog.info(LOG_DOMAIN, LOG_TAG, '收到系统分享文件');
    this.systemActions.enqueueSharedFile(uri).then(() => {
      const cur = AppStorage.get<number>(APP_KEY_SHARED_TICK) ?? 0;
      AppStorage.setOrCreate(APP_KEY_SHARED_TICK, cur + 1);
    }).catch((err: Error) => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '接收分享文件失败: %{public}s', err.message);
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
      win.setWindowLayoutFullScreen(true).catch(() => {});
      win.setWindowSystemBarProperties({
        statusBarColor: '#00000000',
        statusBarContentColor: '#141417',
        navigationBarColor: '#00000000',
        navigationBarContentColor: '#141417',
      }).catch(() => {});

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
 * 从分享 Want 中取出文件 URI。
 * 不同来源应用传入的字段不完全一致，这里做兼容：
 * want.uri、parameters.fileUri、parameters.uri、parameters.key_fileUri。
 */
function extractSharedUri(want: Want): string | null {
  try {
    const params = want.parameters;
    const candidates: Array<string | undefined> = [
      want.uri,
      params ? (params['fileUri'] as string) : undefined,
      params ? (params['uri'] as string) : undefined,
      params ? (params['key_fileUri'] as string) : undefined,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      if (typeof item === 'string' && item.length > 0) {
        return item;
      }
    }
  } catch {
    // ignore
  }
  return null;
}
