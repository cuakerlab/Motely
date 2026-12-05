import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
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
export const APP_KEY_HOST_CONTEXT = 'motely_host_context';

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

    client.init().catch((err: Error) => {
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'NetClient 初始化失败: %{public}s', err.message);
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
        statusBarColor: '#F8F6F2',
        statusBarContentColor: '#141417',
        navigationBarColor: '#F8F6F2',
        navigationBarContentColor: '#141417',
      }).catch(() => {});

      const updateAvoid = () => {
        try {
          const sysArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
          const navArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
          AppStorage.setOrCreate(APP_KEY_TOP_AVOID_PX, sysArea.topRect.height);
          AppStorage.setOrCreate(APP_KEY_BOTTOM_AVOID_PX, navArea.bottomRect.height);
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
    });
  }

  onWindowStageDestroy(): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'onWindowStageDestroy');
  }
}
