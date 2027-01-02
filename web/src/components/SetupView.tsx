import { useState } from 'react';
import { ArrowRight, Check, Copy, Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { LanguageToggle, useI18n } from '../i18n';
import { BrandLogo } from './BrandLogo';
import { CuakerLabIcon } from './CuakerLabIcon';

interface Props {
  publicDomain?: string | null;
  serverUrl?: string | null;
  onSwitchServer?: () => void;
  onDone: () => void;
}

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

export function SetupView({ publicDomain, serverUrl, onSwitchServer, onDone }: Props) {
  const { locale, t } = useI18n();
  const domain = formatServerHost(serverUrl, publicDomain);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [token, setToken] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleVerifyToken = async () => {
    setErr(null);
    setBusy(true);
    try {
      const res = await api.verifySetupToken(token);
      setPassphrase(res.suggested_passphrase);
      setStep(2);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('setup.verifyFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleFinishPassphrase = async () => {
    setErr(null);
    if (passphrase.trim().length < 8) {
      setErr(t('setup.passphraseTooShort'));
      return;
    }
    setBusy(true);
    try {
      const res = await api.finishSetup(token, passphrase.trim());
      setCodes(res.recovery_codes);
      setStep(3);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('setup.initFailed'));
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
          <span className="server-pill"><i className="d" />{domain} · ZERO-HARDWARE AUTH</span>
          <LanguageToggle className="btn-ghost dark" />
          {onSwitchServer && (
            <button type="button" className="btn-ghost dark" onClick={onSwitchServer}>
              {t('common.switchServer')}
            </button>
          )}
        </div>
      </div>

      <div className="auth-card wide">
        <span className="cross tl" />
        <span className="cross br" />

        <div className="stepper">
          {[t('setup.stepToken'), t('setup.stepPassphrase'), t('setup.stepRecovery')].map((lbl, idx) => (
            <div key={lbl} className={`step${idx + 1 < step ? ' done' : idx + 1 === step ? ' on' : ''}`}>
              {lbl}
            </div>
          ))}
        </div>

        {step === 1 && (
          <>
            <div className="k-label">// PRIVATE BESPOKE EDITION · FIRST RUN</div>
            <h1>{t('setup.unsealTitle')}</h1>
            <p className="auth-sub">
              {t('setup.unsealDescPrefix')}
              <b>SETUP TOKEN</b>
              {t('setup.unsealDescSuffix')}
            </p>
            <label className="auth-field">
              <span className="auth-field-lbl"><span>{t('setup.initTokenLabel')}</span><span>MTLY-XXXX-XXXX-XXXX</span></span>
              <input
                className="auth-input"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="MTLY-XXXX-XXXX-XXXX"
                spellCheck={false}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleVerifyToken(); }}
              />
            </label>
            {err && <div className="auth-err">{err}</div>}
            <button
              className={`btn-red auth-btn${busy ? ' is-busy' : ''}`}
              disabled={busy || !token.trim()}
              onClick={() => void handleVerifyToken()}
            >
              {busy ? (
                <>
                  <Loader2 size={16} className="spin" /> {t('setup.verifyingToken')}
                </>
              ) : (
                <>
                  {t('setup.verifyToken')} <ArrowRight size={16} />
                </>
              )}
            </button>
          </>
        )}

        {step === 2 && (
          <>
            <div className="k-label">// ACCESS PASSPHRASE</div>
            <h1>{t('setup.setPassphraseTitle')}</h1>
            <p className="auth-sub">{t('setup.setPassphraseDesc')}</p>
            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('setup.passphraseMinLabel')}</span>
                <button type="button" style={{ color: 'var(--red)' }} onClick={() => void handleVerifyToken()}>
                  {t('setup.regenerate')}
                </button>
              </span>
              <input
                className="auth-input"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                onKeyDown={(e) => { if (e.key === 'Enter') void handleFinishPassphrase(); }}
              />
            </label>
            {err && <div className="auth-err">{err}</div>}
            <button
              className={`btn-red auth-btn${busy ? ' is-busy' : ''}`}
              disabled={busy}
              onClick={() => void handleFinishPassphrase()}
            >
              {busy ? (
                <>
                  <Loader2 size={16} className="spin" /> {t('setup.initializing')}
                </>
              ) : (
                <>
                  {t('setup.confirmAndGenCodes')} <ArrowRight size={16} />
                </>
              )}
            </button>
          </>
        )}

        {step === 3 && (
          <>
            <div className="k-label">// RECOVERY CODES</div>
            <h1>{t('setup.saveRecoveryTitle')}</h1>
            <p className="auth-sub">
              {t('setup.saveRecoveryPrefix')}
              <code>motely auth reset</code>
              {t('setup.saveRecoveryMid')}
              <b>{t('setup.saveRecoveryOnlyOnce')}</b>
              {t('setup.saveRecoverySuffix')}
            </p>
            <div className="codes-grid">
              {codes.map((c, i) => (
                <span key={c}>
                  <i>{String(i + 1).padStart(2, '0')}</i>
                  {c}
                </span>
              ))}
            </div>
            <div style={{ marginTop: 12 }}>
              <button
                className="btn-ghost dark"
                onClick={() => {
                  void navigator.clipboard?.writeText(codes.join('\n')).catch(() => {});
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? t('setup.copiedAllCodes') : t('setup.copyCodes')}
              </button>
            </div>
            <label className="auth-check">
              <input
                type="checkbox"
                checked={savedConfirmed}
                onChange={(e) => setSavedConfirmed(e.target.checked)}
              />
              {t('setup.savedCheck')}
            </label>
            <button className="btn-red auth-btn" disabled={!savedConfirmed} onClick={onDone}>
              {t('setup.enterSanctuary')} <ArrowRight size={16} />
            </button>
          </>
        )}
      </div>

      <div className="auth-foot">
        <span className="auth-foot-brand">
          <CuakerLabIcon size={14} />
          <span>{t('setup.footerStep', { step })}</span>
        </span>
        <a href="https://github.com/cuakerlab/Motely" target="_blank" rel="noreferrer">
          github.com/cuakerlab/Motely
        </a>
      </div>
    </div>
  );
}
