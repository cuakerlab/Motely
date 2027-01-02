import { ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';

interface Props {
  open: boolean;
  requireConsent?: boolean;
  onAccept?: () => void;
  onDecline?: () => void;
  onClose?: () => void;
}

export function PrivacyModal({
  open,
  requireConsent = false,
  onAccept,
  onDecline,
  onClose,
}: Props) {
  const { locale } = useI18n();
  if (!open) return null;

  const isZh = locale === 'zh-CN';

  return (
    <div
      className="modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.56)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        className="modal-card"
        style={{
          maxWidth: 460,
          width: '100%',
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-elev, #ffffff)',
          color: 'var(--fg, #141417)',
          borderRadius: 12,
          border: '1px solid var(--border, #e5e7eb)',
          boxShadow: '0 20px 50px rgba(0,0,0,0.28)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border, #e5e7eb)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <ShieldCheck size={20} style={{ color: 'var(--red, #c43b2a)', flexShrink: 0 }} />
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
            {isZh ? '隐私政策与本地数据说明' : 'Privacy Policy & Local Data Notice'}
          </h3>
        </div>

        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            fontSize: 13,
            lineHeight: 1.7,
            color: 'var(--fg-muted, #4b5563)',
          }}
        >
          {isZh ? (
            <>
              <p style={{ marginTop: 0 }}>
                感谢您使用 <strong>Motely</strong>。我们高度重视您的个人隐私与数据安全，请在使用前仔细阅读以下说明：
              </p>
              <p>
                <strong>1. 纯本地单机存储：</strong>
                本应用默认以单机离线模式运行。您创建的所有笔记、笔记本、分组、附件及密码保险库数据均仅保存在您设备本地的应用沙箱存储中，不会上传至开发者服务器或任何第三方平台。
              </p>
              <p>
                <strong>2. 最小必要权限与零隐私收集：</strong>
                本应用不收集您的位置、通讯录、设备唯一识别码、相机或后台剪贴板信息。导入、保存或导出文件时，均通过系统安全文件选择器在您主动操作下完成。
              </p>
              <p>
                <strong>3. 可选的自建服务端同步：</strong>
                仅当您在「设置 → 数据同步与服务端」中主动填写并连接您自己的 Motely 服务端地址时，应用才会使用网络权限与您指定的服务器进行数据同步。未配置服务端地址时，应用不会产生任何业务联网行为。
              </p>
              <p style={{ marginBottom: 0 }}>
                <strong>4. 您的控制权：</strong>
                您随时可以在设置中调整自动同步间隔、清除服务端配置切回纯单机模式，或导出/管理您的本地数据。
              </p>
            </>
          ) : (
            <>
              <p style={{ marginTop: 0 }}>
                Thank you for using <strong>Motely</strong>. We value your privacy and data security:
              </p>
              <p>
                <strong>1. Local-First Offline Storage:</strong> By default, Motely runs in standalone
                offline mode. All notes, notebooks, attachments, and encrypted vault items are stored
                strictly on your device and are never uploaded to developer servers.
              </p>
              <p>
                <strong>2. Minimal Permissions:</strong> We do not collect location, contacts, device
                identifiers, or background clipboard data. File import/export uses the system picker
                only upon your explicit action.
              </p>
              <p>
                <strong>3. Optional Self-Hosted Sync:</strong> Network access is only used when you
                explicitly configure and connect your own Motely server in Settings.
              </p>
              <p style={{ marginBottom: 0 }}>
                <strong>4. Full Control:</strong> You can adjust auto-sync intervals, disconnect your
                server to return to offline mode, or export your data at any time.
              </p>
            </>
          )}
        </div>

        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid var(--border, #e5e7eb)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 10,
          }}
        >
          {requireConsent ? (
            <>
              <button type="button" className="btn-ghost" onClick={onDecline}>
                {isZh ? '不同意并退出' : 'Decline & Exit'}
              </button>
              <button
                type="button"
                className="btn-red"
                onClick={onAccept}
                style={{ padding: '8px 16px', borderRadius: 8 }}
              >
                {isZh ? '同意并继续' : 'Agree & Continue'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-red"
              onClick={onClose}
              style={{ padding: '8px 16px', borderRadius: 8 }}
            >
              {isZh ? '我知道了' : 'Close'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
