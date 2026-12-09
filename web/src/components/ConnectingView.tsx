import { RefreshCw, Server, Wifi, WifiOff } from 'lucide-react';
import { LanguageToggle, useI18n } from '../i18n';
import { BrandLogo } from './BrandLogo';
import { CuakerLabIcon } from './CuakerLabIcon';

interface Props {
  phase: 'initializing' | 'connecting' | 'error';
  serverUrl?: string | null;
  errorMsg?: string | null;
  latencyMs?: number | null;
  hasOfflineCache?: boolean;
  onRetry?: () => void;
  onSwitchServer?: () => void;
  onOfflineEnter?: () => void;
}

const PARTICLES = [
  { x: -78, y: -56, size: 3, color: '#FBBF24', delay: '0s', dur: '3.4s' },
  { x: 82, y: -48, size: 3.5, color: '#7BB6FF', delay: '0.6s', dur: '3.9s' },
  { x: -94, y: 12, size: 2.5, color: '#FAF6EE', delay: '1.1s', dur: '4.1s' },
  { x: 96, y: 18, size: 3, color: '#F59E0B', delay: '0.3s', dur: '3.2s' },
  { x: -64, y: 74, size: 3, color: '#7BB6FF', delay: '1.4s', dur: '3.7s' },
  { x: 66, y: 76, size: 2.5, color: '#FBBF24', delay: '0.9s', dur: '3.5s' },
  { x: -24, y: -96, size: 2.5, color: '#93C5FD', delay: '1.7s', dur: '4.2s' },
  { x: 34, y: -92, size: 3, color: '#FCD34D', delay: '0.4s', dur: '3.6s' },
  { x: -108, y: -22, size: 2, color: '#FCD34D', delay: '2.0s', dur: '4.4s' },
  { x: 108, y: -14, size: 2, color: '#93C5FD', delay: '1.2s', dur: '3.8s' },
  { x: 0, y: 98, size: 2.5, color: '#F43D3F', delay: '0.7s', dur: '3.3s' },
  { x: -42, y: -82, size: 2, color: '#FAF6EE', delay: '1.9s', dur: '4.0s' },
  { x: 48, y: 88, size: 2, color: '#93C5FD', delay: '0.2s', dur: '3.9s' },
  { x: -84, y: 46, size: 2, color: '#FBBF24', delay: '1.5s', dur: '3.4s' },
];

function extractHost(url?: string | null): string {
  if (!url) return window.location.host || 'Motely';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function ConnectingView({
  phase,
  serverUrl,
  errorMsg,
  latencyMs,
  hasOfflineCache,
  onRetry,
  onSwitchServer,
  onOfflineEnter,
}: Props) {
  const { locale, t } = useI18n();
  const host = extractHost(serverUrl);
  const isError = phase === 'error';

  const statusText = isError
    ? t('connect.failed')
    : phase === 'initializing'
      ? t('connect.initializing')
      : t('connect.connecting');

  return (
    <div className={`auth-shell connect-shell${isError ? ' is-error' : ''}`}>
      <div className="auth-grid-bg" />

      <div className="auth-top" data-tauri-drag-region>
        <div className="brand">
          <BrandLogo />
          <span className="brand-word">MOTELY</span>
          {locale === 'zh-CN' && <span className="brand-cn">{t('common.brandCn')}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <LanguageToggle className="btn-ghost dark" />
          {onSwitchServer && (
            <button type="button" className="btn-ghost dark" onClick={onSwitchServer}>
              <Server size={13} /> {t('common.switchServer')}
            </button>
          )}
        </div>
      </div>

      <div className="connect-stage">
        <div className="connect-orb">
          <div className="connect-halo-outer" />
          <div className="connect-halo-inner" />
          <div className="connect-ring" />

          <div className="connect-particles" aria-hidden="true">
            {PARTICLES.map((p, idx) => (
              <span
                key={idx}
                className="connect-dot"
                style={{
                  left: `calc(50% + ${p.x}px)`,
                  top: `calc(50% + ${p.y}px)`,
                  width: p.size,
                  height: p.size,
                  background: isError ? '#F43D3F' : p.color,
                  animationDelay: p.delay,
                  animationDuration: p.dur,
                }}
              />
            ))}
          </div>

          <div className="connect-badge">
            <BrandLogo size={58} />
          </div>
        </div>

        <div className="connect-status">{statusText}</div>

        <div className="connect-pill">
          {isError ? <WifiOff size={14} className="connect-pill-ico err" /> : <Wifi size={14} className="connect-pill-ico" />}
          <span className="mono">{host}</span>
          {!isError && latencyMs !== null && latencyMs !== undefined && (
            <span className="connect-ms mono">{latencyMs} ms</span>
          )}
        </div>

        {isError && (
          <div className="connect-err-box">
            {errorMsg && <p className="connect-err-msg">{errorMsg}</p>}
            <div className="connect-err-acts">
              {onRetry && (
                <button type="button" className="btn-red" onClick={onRetry}>
                  <RefreshCw size={14} /> {t('connect.retry')}
                </button>
              )}
              {onSwitchServer && (
                <button type="button" className="btn-ghost dark" onClick={onSwitchServer}>
                  <Server size={14} /> {t('common.switchServer')}
                </button>
              )}
              {hasOfflineCache && onOfflineEnter && (
                <button type="button" className="btn-ghost dark" onClick={onOfflineEnter}>
                  <WifiOff size={14} /> {t('connect.offlineReadonly')}
                </button>
              )}
            </div>
          </div>
        )}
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
