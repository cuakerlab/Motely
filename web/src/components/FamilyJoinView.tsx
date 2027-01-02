import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Check, Loader2, Users } from 'lucide-react';
import {
  api,
  HttpStatusError,
  PublicInviteInfo,
  TunnelError,
} from '../api/client';
import { LanguageToggle, useI18n } from '../i18n';
import { clearAllOfflineCache } from '../offline/offlineCache';
import { clearAllImageCaches } from '../utils/imageCache';
import { BrandLogo } from './BrandLogo';
import { CuakerLabIcon } from './CuakerLabIcon';

const AVATAR_COLORS = [
  '#f43d3f',
  '#2f6bff',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#e11d48',
];

interface JoinErrorState {
  message: string;
  detail?: string;
  showLoginLink?: boolean;
}

interface Props {
  code: string;
}

export function FamilyJoinView({ code }: Props) {
  const { locale, t, formatDateTime } = useI18n();
  const [loading, setLoading] = useState(true);
  const [inviteInfo, setInviteInfo] = useState<PublicInviteInfo | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [avatarColor, setAvatarColor] = useState(AVATAR_COLORS[1]);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<JoinErrorState | null>(null);

  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const passphraseInputRef = useRef<HTMLInputElement | null>(null);
  const confirmInputRef = useRef<HTMLInputElement | null>(null);
  const errBoxRef = useRef<HTMLDivElement | null>(null);

  const cleanUser = username.trim().toLowerCase();
  const userValid = /^[a-z0-9][a-z0-9_-]{1,31}$/.test(cleanUser);
  const passLen = Array.from(passphrase).length;
  const passReady = passLen >= 8;
  const confirmReady = confirmPassphrase.length > 0 && confirmPassphrase === passphrase;

  const clearSubmitErr = () => {
    if (submitErr) setSubmitErr(null);
  };

  useEffect(() => {
    if (submitErr) {
      errBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [submitErr]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadErr(null);
    api
      .getPublicInvite(code)
      .then((info) => {
        if (!active) return;
        setInviteInfo(info);
        if (info.display_hint?.trim()) {
          setDisplayName(info.display_hint.trim());
        }
      })
      .catch((e) => {
        if (!active) return;
        setLoadErr(e instanceof Error ? e.message : t('err.inviteInvalid'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [code, t]);

  const handleJoin = async () => {
    setSubmitErr(null);
    if (!cleanUser) {
      setSubmitErr({
        message: t('familyJoin.emptyUsername'),
        detail: 'VALIDATION_EMPTY_USERNAME',
      });
      usernameInputRef.current?.focus();
      return;
    }
    if (!userValid) {
      setSubmitErr({
        message: t('familyJoin.badUsername'),
        detail: 'VALIDATION_INVALID_USERNAME',
      });
      usernameInputRef.current?.focus();
      return;
    }
    if (passLen === 0) {
      setSubmitErr({
        message: t('familyJoin.emptyPassphrase'),
        detail: 'VALIDATION_EMPTY_PASSPHRASE',
      });
      passphraseInputRef.current?.focus();
      return;
    }
    if (passLen < 8) {
      setSubmitErr({
        message: t('familyJoin.shortPassphraseDetail', { len: passLen }),
        detail: `VALIDATION_PASSPHRASE_TOO_SHORT (len=${passLen}, min=8)`,
      });
      passphraseInputRef.current?.focus();
      return;
    }
    if (passLen > 256) {
      setSubmitErr({
        message: t('familyJoin.longPassphrase'),
        detail: `VALIDATION_PASSPHRASE_TOO_LONG (len=${passLen}, max=256)`,
      });
      passphraseInputRef.current?.focus();
      return;
    }
    if (confirmPassphrase.length === 0) {
      setSubmitErr({
        message: t('familyJoin.emptyConfirm'),
        detail: 'VALIDATION_EMPTY_CONFIRM',
      });
      confirmInputRef.current?.focus();
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setSubmitErr({
        message: t('familyJoin.passphraseMismatch'),
        detail: 'VALIDATION_PASSPHRASE_MISMATCH',
      });
      confirmInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.joinFamily({
        code,
        username: cleanUser,
        display_name: displayName.trim() || cleanUser,
        avatar_color: avatarColor,
        passphrase,
      });
      try {
        window.localStorage.setItem('motely_last_username', cleanUser);
        if (res.user?.id) {
          window.localStorage.setItem('motely_last_user_id', res.user.id);
        }
      } catch {
        /* ignore */
      }
      clearAllImageCaches();
      await clearAllOfflineCache().catch(() => {});

      // 注册后先验证浏览器是否成功保存登录会话 Cookie，避免盲目跳转回空白登录页
      try {
        const st = await api.authStatus();
        if (!st.authenticated) {
          setSubmitErr({
            message: t('familyJoin.errCookieNotSaved', { username: cleanUser }),
            detail:
              'SESSION_COOKIE_NOT_SAVED · POST /api/family/join -> 201, GET /api/auth/status -> authenticated=false',
            showLoginLink: true,
          });
          return;
        }
      } catch {
        // 状态检查若遇瞬时网络抖动，保守放行跳转首页处理
      }

      window.location.href = '/';
    } catch (e) {
      if (e instanceof TunnelError) {
        setSubmitErr({
          message: t('familyJoin.errGateway', { status: e.status }),
          detail: `HTTP ${e.status} · ${e.message}`,
        });
      } else if (e instanceof HttpStatusError) {
        setSubmitErr({
          message: e.message || t('familyJoin.joinFailed'),
          detail: `HTTP ${e.status} · POST /api/family/join`,
        });
      } else if (
        e instanceof TypeError ||
        (e instanceof Error && /Failed to fetch|Load failed|NetworkError/i.test(e.message))
      ) {
        setSubmitErr({
          message: t('familyJoin.errNetwork'),
          detail: `NETWORK_ERROR · ${e instanceof Error ? e.message : String(e)}`,
        });
      } else {
        setSubmitErr({
          message: e instanceof Error && e.message ? e.message : t('familyJoin.joinFailed'),
          detail: `ERROR · ${e instanceof Error ? e.name : typeof e}`,
        });
      }
    } finally {
      setSubmitting(false);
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
            {window.location.host}
          </span>
          <LanguageToggle className="btn-ghost dark" />
        </div>
      </div>

      <div className="auth-card">
        <span className="cross tl" />
        <span className="cross br" />

        {loading ? (
          <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--muted)' }}>
            <Loader2 size={24} className="spin" style={{ marginBottom: 10 }} />
            <div>{t('familyJoin.verifyingInvite')}</div>
          </div>
        ) : loadErr || !inviteInfo?.valid ? (
          <>
            <div className="k-label">// INVITE INVALID</div>
            <h1>{t('familyJoin.invalidTitle')}</h1>
            <p className="auth-sub">{loadErr || t('familyJoin.invalidFallback')}</p>
            <div className="auth-links" style={{ marginTop: 18 }}>
              <a href="/" className="btn-ghost">
                {t('familyJoin.backToLogin')}
              </a>
            </div>
          </>
        ) : (
          <>
            <div className="k-label">{t('familyJoin.kicker')}</div>
            <h1 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Users size={22} style={{ color: 'var(--red)', flex: 'none' }} />
              <span>{t('familyJoin.joinTitle', { name: inviteInfo.family_name || t('auth.defaultFamilyName') })}</span>
            </h1>
            <p className="auth-sub">
              {t('familyJoin.joinDesc')}
              {inviteInfo.display_hint ? t('familyJoin.hintTag', { hint: inviteInfo.display_hint }) : ''}
            </p>
            {inviteInfo.expires_at && (
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 6 }}>
                {t('familyJoin.expiresAt', { time: formatDateTime(inviteInfo.expires_at) })}
              </div>
            )}

            <div className="auth-guide">
              <div className="auth-guide-title">{t('familyJoin.guideTitle')}</div>
              <ol className="auth-guide-list">
                <li>{t('familyJoin.guideStep1')}</li>
                <li>{t('familyJoin.guideStep2')}</li>
                <li>{t('familyJoin.guideStep3')}</li>
              </ol>
            </div>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.usernameLabel')}</span>
                <span className={cleanUser ? (userValid ? 'auth-hint-ok' : 'auth-hint-warn') : ''}>
                  {cleanUser
                    ? userValid
                      ? t('familyJoin.usernameOk')
                      : t('familyJoin.usernameInvalid')
                    : t('familyJoin.usernameHint')}
                </span>
              </span>
              <input
                ref={usernameInputRef}
                className="auth-input"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  clearSubmitErr();
                }}
                placeholder={t('familyJoin.usernamePlaceholder')}
                autoComplete="username"
                autoFocus
                spellCheck={false}
                autoCapitalize="none"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.displayNameLabel')}</span>
                <span>{t('familyJoin.displayNameHint')}</span>
              </span>
              <input
                className="auth-input"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  clearSubmitErr();
                }}
                placeholder={t('familyJoin.displayNamePlaceholder')}
                maxLength={32}
              />
            </label>

            <div className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.avatarColor')}</span>
              </span>
              <div className="avatar-color-picker">
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`avatar-color-dot${avatarColor === c ? ' on' : ''}`}
                    style={{ background: c }}
                    onClick={() => setAvatarColor(c)}
                    aria-label={t('familyJoin.selectColor', { color: c })}
                  >
                    {avatarColor === c && <Check size={12} color="#fff" />}
                  </button>
                ))}
              </div>
            </div>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.setPassphrase')}</span>
                <span className={passLen > 0 ? (passReady ? 'auth-hint-ok' : 'auth-hint-warn') : ''}>
                  {passLen === 0
                    ? t('familyJoin.min8')
                    : passReady
                      ? t('familyJoin.passReady', { len: passLen })
                      : t('familyJoin.passNeedMore', { remain: 8 - passLen })}
                </span>
              </span>
              <input
                ref={passphraseInputRef}
                className="auth-input"
                type="password"
                value={passphrase}
                onChange={(e) => {
                  setPassphrase(e.target.value);
                  clearSubmitErr();
                }}
                placeholder={t('familyJoin.passphrasePlaceholder')}
                autoComplete="new-password"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.confirmPassphrase')}</span>
                {confirmPassphrase.length > 0 && (
                  <span className={confirmReady ? 'auth-hint-ok' : 'auth-hint-warn'}>
                    {confirmReady ? t('familyJoin.confirmMatch') : t('familyJoin.confirmMismatch')}
                  </span>
                )}
              </span>
              <input
                ref={confirmInputRef}
                className="auth-input"
                type="password"
                value={confirmPassphrase}
                onChange={(e) => {
                  setConfirmPassphrase(e.target.value);
                  clearSubmitErr();
                }}
                placeholder={t('familyJoin.confirmPlaceholder')}
                autoComplete="new-password"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleJoin();
                }}
              />
            </label>

            {submitErr && (
              <div ref={errBoxRef} className="auth-err-box" role="alert">
                <div className="auth-err-title">
                  <AlertCircle size={15} style={{ flex: 'none' }} />
                  <span>{t('familyJoin.errTitle')}</span>
                </div>
                <div className="auth-err-msg">{submitErr.message}</div>
                {submitErr.detail && (
                  <div className="auth-err-detail">
                    {t('familyJoin.errDebugLabel', { detail: submitErr.detail })}
                  </div>
                )}
                {submitErr.showLoginLink && (
                  <div className="auth-err-action">
                    <a href="/">{t('familyJoin.goLoginNow')}</a>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              className={`btn-red auth-btn${submitting ? ' is-busy' : ''}`}
              disabled={submitting}
              onClick={() => void handleJoin()}
            >
              {submitting ? (
                <>
                  <Loader2 size={16} className="spin" /> {t('familyJoin.creatingAccount')}
                </>
              ) : (
                <>
                  {t('familyJoin.submitJoin')} <ArrowRight size={16} />
                </>
              )}
            </button>

            <div className="auth-links">
              <a href="/">{t('familyJoin.hasAccount')}</a>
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
