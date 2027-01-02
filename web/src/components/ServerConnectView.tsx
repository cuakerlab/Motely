import { useEffect, useState } from 'react';
import { ArrowRight, Globe, Loader2, Server, WifiOff } from 'lucide-react';
import { LanguageToggle, useI18n } from '../i18n';
import { probeServer, setServerUrl } from '../platform/bridge';
import { BrandLogo } from './BrandLogo';
import { CuakerLabIcon } from './CuakerLabIcon';

interface Props {
  initialUrl?: string | null;
  isMobile?: boolean;
  hasOfflineCache?: boolean;
  canCancel?: boolean;
  onConnected: (serverUrl: string) => void;
  onOfflineEnter?: () => void;
  onCancel?: () => void;
}

function draftServerUrl(initialUrl: string | null | undefined, isMobile: boolean): string {
  const trimmed = initialUrl?.trim();
  if (trimmed) return trimmed;
  return isMobile ? '' : 'http://127.0.0.1:8080';
}

function withScheme(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, '')}`;
}

export function ServerConnectView({
  initialUrl,
  isMobile = false,
  hasOfflineCache: _hasOfflineCache,
  canCancel,
  onConnected,
  onOfflineEnter,
  onCancel,
}: Props) {
  const { locale, t } = useI18n();
  const [urlInput, setUrlInput] = useState(() => draftServerUrl(initialUrl, isMobile));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));

  useEffect(() => {
    const onUp = () => setIsOnline(true);
    const onDown = () => setIsOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  const handleConnect = async () => {
    setErr(null);
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setErr(t('server.emptyUrl'));
      return;
    }
    setBusy(true);
    try {
      const probe = await probeServer(withScheme(trimmed));
      const saved = await setServerUrl(probe.normalized_url);
      onConnected(saved);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('server.connectFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-grid-bg" />
      <div className="auth-top" data-tauri-drag-region>
        <div className="brand">
          <BrandLogo />
          <span className="brand-word">MOTELY</span>
          {locale === 'zh-CN' && <span className="brand-cn">{t('common.brandCn')}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="server-pill">
            <i className="d" />
            NATIVE CLIENT · SERVER SETUP
          </span>
          <LanguageToggle className="btn-ghost dark" />
        </div>
      </div>

      <div className="auth-card">
        <span className="cross tl" />
        <span className="cross br" />

        <div className="k-label">// CONNECT PRIVATE SANCTUARY</div>
        <h1>{t('server.title')}</h1>
        <p className="auth-sub">{isMobile ? t('server.subMobile') : t('server.sub')}</p>

        {!isOnline && (
          <div className="auth-err" style={{ marginBottom: 12 }}>
            {locale === 'zh-CN'
              ? '当前设备处于离线状态，本地单机功能可正常使用；如需连接个人私有服务端进行同步，请先连接网络（或点击下方直接进入本地模式）。'
              : 'Device is offline. Local standalone features work normally; connect to a network to sync with a private server, or enter local mode below.'}
          </div>
        )}

        <label className="auth-field">
          <span className="auth-field-lbl">
            <span>{t('server.addressLabel')}</span>
            <span>HTTP / HTTPS</span>
          </span>
          <input
            className="auth-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={isMobile ? 'notes.example.com' : t('server.addressPlaceholder')}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="url"
            inputMode="url"
            enterKeyHint="go"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleConnect();
            }}
          />
        </label>

        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-ghost dark"
            onClick={() => setUrlInput('http://127.0.0.1:8080')}
          >
            <Server size={12} /> {isMobile ? t('server.localDebugMobile') : t('server.localDebug')}
          </button>
          <button
            type="button"
            className="btn-ghost dark"
            onClick={() => setUrlInput('https://')}
          >
            <Globe size={12} /> {t('server.customHttps')}
          </button>
        </div>

        {err && <div className="auth-err">{err}</div>}

        <button
          className={`btn-red auth-btn${busy ? ' is-busy' : ''}`}
          disabled={busy || !urlInput.trim()}
          onClick={() => void handleConnect()}
        >
          {busy ? <Loader2 size={16} className="spin" /> : null}
          {busy ? t('server.testing') : t('server.testAndConnect')}
          {!busy ? <ArrowRight size={16} /> : null}
        </button>

        <div className="auth-links">
          {onOfflineEnter && (
            <button type="button" onClick={onOfflineEnter}>
              <WifiOff size={13} /> {t('server.enterOffline')}
            </button>
          )}
          {canCancel && onCancel && (
            <button type="button" onClick={onCancel}>
              ← {t('common.back')}
            </button>
          )}
        </div>
      </div>

      <div className="auth-foot">
        <span className="auth-foot-brand">
          <CuakerLabIcon size={14} />
          <span>{t('common.brandFooter')}</span>
        </span>
        <a href="https://github.com/cuakerlab/Motely" target="_blank" rel="noreferrer">
          github.com/cuakerlab/Motely
        </a>
      </div>
    </div>
  );
}
