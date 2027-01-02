import { useEffect, useState } from 'react';
import { ArrowRight, Key, Loader2, QrCode } from 'lucide-react';
import { api, PairStartInfo, TotpRequiredError } from '../api/client';
import { LanguageToggle, useI18n } from '../i18n';
import { BehaviorCaptcha } from './BehaviorCaptcha';
import { BrandLogo } from './BrandLogo';
import { CuakerLabIcon } from './CuakerLabIcon';

interface Props {
  totpEnabled: boolean;
  initialPassphrase?: string;
  familyEnabled?: boolean;
  familyName?: string;
  hasMultipleUsers?: boolean;
  publicDomain?: string | null;
  serverUrl?: string | null;
  onSwitchServer?: () => void;
  onSuccess: () => void;
}

const LAST_USERNAME_KEY = 'motely_last_username';

function formatServerHost(serverUrl?: string | null, publicDomain?: string | null): string {
  if (serverUrl) {
    try {
      return new URL(serverUrl).host;
    } catch {
      return serverUrl;
    }
  }
  return publicDomain || window.location.host;
}

export function LoginView({
  totpEnabled,
  initialPassphrase = '',
  familyEnabled = false,
  familyName,
  hasMultipleUsers = false,
  publicDomain,
  serverUrl,
  onSwitchServer,
  onSuccess,
}: Props) {
  const { locale, t } = useI18n();
  const showUsernameField = Boolean(familyEnabled || hasMultipleUsers);
  const domain = formatServerHost(serverUrl, publicDomain);
  const [mode, setMode] = useState<'passphrase' | 'pair' | 'recovery'>('passphrase');
  const [username, setUsername] = useState(() => {
    try {
      return window.localStorage.getItem(LAST_USERNAME_KEY) || '';
    } catch {
      return '';
    }
  });
  const [passphrase, setPassphrase] = useState(initialPassphrase);
  const [totpCode, setTotpCode] = useState('');
  const [showTotp, setShowTotp] = useState(totpEnabled);
  const [recCode, setRecCode] = useState('');
  const [pairInfo, setPairInfo] = useState<PairStartInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaSupported, setCaptchaSupported] = useState(true);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);

  useEffect(() => {
    setShowTotp(totpEnabled);
  }, [totpEnabled]);

  useEffect(() => {
    if (!initialPassphrase) return;
    setPassphrase((cur) => cur || initialPassphrase);
  }, [initialPassphrase]);

  useEffect(() => {
    if (mode !== 'pair') return;
    let active = true;
    let timer: number | null = null;
    setErr(null);

    api
      .pairStart()
      .then((info) => {
        if (!active) return;
        setPairInfo(info);
        timer = window.setInterval(async () => {
          try {
            const res = await api.pairPoll(info.pair_id);
            if (!active) return;
            if (res.status === 'approved') {
              if (timer) window.clearInterval(timer);
              onSuccess();
            } else if (res.status === 'expired') {
              setErr(t('auth.pairExpired'));
              if (timer) window.clearInterval(timer);
            }
          } catch {
            /* ignore poll glitch */
          }
        }, 2000);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : t('auth.pairStartFailed')));

    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
    };
  }, [mode, onSuccess, t]);

  const handlePassphraseLogin = async () => {
    if (captchaSupported && !captchaToken) {
      setErr(t('auth.captchaRequired'));
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      const cleanUser = showUsernameField ? username.trim() || undefined : undefined;
      await api.loginPassphrase(
        passphrase,
        showTotp ? totpCode : undefined,
        cleanUser,
        captchaToken || undefined,
      );
      if (cleanUser) {
        try {
          window.localStorage.setItem(LAST_USERNAME_KEY, cleanUser);
        } catch {
          /* ignore */
        }
      }
      onSuccess();
    } catch (e) {
      if (e instanceof TotpRequiredError) {
        setShowTotp(true);
      }
      setCaptchaToken(null);
      setCaptchaResetKey((k) => k + 1);
      setErr(e instanceof Error ? e.message : t('auth.loginFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryLogin = async () => {
    if (captchaSupported && !captchaToken) {
      setErr(t('auth.captchaRequired'));
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      const cleanUser = showUsernameField ? username.trim() || undefined : undefined;
      await api.loginRecovery(recCode, cleanUser, captchaToken || undefined);
      if (cleanUser) {
        try {
          window.localStorage.setItem(LAST_USERNAME_KEY, cleanUser);
        } catch {
          /* ignore */
        }
      }
      onSuccess();
    } catch (e) {
      setCaptchaToken(null);
      setCaptchaResetKey((k) => k + 1);
      setErr(e instanceof Error ? e.message : t('auth.recoveryInvalid'));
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
          <span className="server-pill"><i className="d" />{domain}</span>
          <LanguageToggle className="btn-ghost dark" />
          {onSwitchServer && (
            <button type="button" className="btn-ghost dark" onClick={onSwitchServer}>
              {t('common.switchServer')}
            </button>
          )}
        </div>
      </div>

      <div className="auth-card">
        <span className="cross tl" />
        <span className="cross br" />

        {mode === 'passphrase' && (
          <>
            <div className="k-label">
              {showUsernameField ? '// FAMILY & PRIVATE BESPOKE VAULT' : '// PRIVATE BESPOKE VAULT · SINGLE OWNER'}
            </div>
            <h1>
              {showUsernameField
                ? t('auth.enterFamilyTitle', { name: familyName || t('auth.defaultFamilyName') })
                : t('auth.enterSoloTitle')}
            </h1>
            <p className="auth-sub">
              {showUsernameField ? t('auth.familySub') : t('auth.soloSub')}
            </p>
            {showUsernameField && (
              <label className="auth-field">
                <span className="auth-field-lbl"><span>{t('auth.memberUsername')}</span></span>
                <input
                  className="auth-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('auth.memberUsernamePlaceholder')}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoFocus={!username}
                />
              </label>
            )}
            <label className="auth-field">
              <span className="auth-field-lbl"><span>{t('auth.passphrase')}</span></span>
              <input
                className="auth-input"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={t('auth.passphrasePlaceholder')}
                autoFocus={!showUsernameField || Boolean(username)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handlePassphraseLogin(); }}
              />
            </label>
            {showTotp && (
              <label className="auth-field">
                <span className="auth-field-lbl"><span>{t('auth.totp')}</span><span>6 DIGITS</span></span>
                <input
                  className="auth-input"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder={t('auth.totpPlaceholder')}
                  inputMode="numeric"
                  maxLength={7}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handlePassphraseLogin(); }}
                />
              </label>
            )}
            {captchaSupported && (
              <BehaviorCaptcha
                resetKey={captchaResetKey}
                disabled={busy}
                onTokenChange={setCaptchaToken}
                onUnsupported={() => {
                  setCaptchaSupported(false);
                  setCaptchaToken(null);
                }}
              />
            )}
            {err && <div className="auth-err">{err}</div>}
            <button
              className={`btn-red auth-btn${busy ? ' is-busy' : ''}`}
              disabled={busy || !passphrase || (captchaSupported && !captchaToken)}
              onClick={() => void handlePassphraseLogin()}
            >
              {busy ? <Loader2 size={16} className="spin" /> : <Key size={16} />}
              {busy ? t('auth.verifying') : t('auth.verifyAndEnter')}
            </button>
            <div className="auth-links">
              <button type="button" onClick={() => { setErr(null); setMode('pair'); }}>
                <QrCode size={13} /> {t('auth.pairWithDevice')}
              </button>
              <button type="button" onClick={() => { setErr(null); setCaptchaToken(null); setCaptchaResetKey((k) => k + 1); setMode('recovery'); }}>
                {t('auth.useRecoveryCode')}
              </button>
            </div>
          </>
        )}

        {mode === 'pair' && (
          <>
            <div className="k-label">// PAIR THIS DEVICE</div>
            <h1>{t('auth.pairDeviceTitle')}</h1>
            <p className="auth-sub">
              {t('auth.pairDevicePrefix')}
              <b>{t('auth.pairDevicePath')}</b>
              {t('auth.pairDeviceSuffix')}
            </p>
            {pairInfo && (
              <>
                <div className="pair-code-big">{pairInfo.code.slice(0, 3)} {pairInfo.code.slice(3)}</div>
                <div className="emoji-row">
                  {pairInfo.emojis.map((em, i) => (
                    <span key={i}>{em}</span>
                  ))}
                </div>
                <div className="pair-wait">{t('auth.pairWaiting')}</div>
              </>
            )}
            {err && <div className="auth-err">{err}</div>}
            <div className="auth-links">
              <button type="button" onClick={() => setMode('passphrase')}>{t('auth.backToPassphrase')}</button>
              <button type="button" onClick={() => setMode('recovery')}>{t('auth.useRecoveryCode')}</button>
            </div>
          </>
        )}

        {mode === 'recovery' && (
          <>
            <div className="k-label">// RECOVERY</div>
            <h1>{t('auth.useRecoveryCode')}</h1>
            <p className="auth-sub">{t('auth.recoveryDesc')}</p>
            {showUsernameField && (
              <label className="auth-field">
                <span className="auth-field-lbl"><span>{t('auth.memberUsername')}</span></span>
                <input
                  className="auth-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('auth.memberUsernamePlaceholder')}
                  spellCheck={false}
                  autoCapitalize="none"
                />
              </label>
            )}
            <label className="auth-field">
              <span className="auth-field-lbl"><span>{t('auth.recoveryCode')}</span><span>XXXX-XXXX</span></span>
              <input
                className="auth-input"
                value={recCode}
                onChange={(e) => setRecCode(e.target.value)}
                placeholder="XXXX-XXXX"
                spellCheck={false}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleRecoveryLogin(); }}
              />
            </label>
            {captchaSupported && (
              <BehaviorCaptcha
                resetKey={captchaResetKey}
                disabled={busy}
                onTokenChange={setCaptchaToken}
                onUnsupported={() => {
                  setCaptchaSupported(false);
                  setCaptchaToken(null);
                }}
              />
            )}
            {err && <div className="auth-err">{err}</div>}
            <button
              className={`btn-red auth-btn${busy ? ' is-busy' : ''}`}
              disabled={busy || !recCode.trim() || (captchaSupported && !captchaToken)}
              onClick={() => void handleRecoveryLogin()}
            >
              {busy ? (
                <>
                  <Loader2 size={16} className="spin" /> {t('auth.verifying')}
                </>
              ) : (
                <>
                  {t('auth.verifyRecoveryCode')} <ArrowRight size={16} />
                </>
              )}
            </button>
            <div className="auth-links">
              <button type="button" onClick={() => { setErr(null); setCaptchaToken(null); setCaptchaResetKey((k) => k + 1); setMode('passphrase'); }}>{t('auth.backToPassphrase')}</button>
            </div>
          </>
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
