import { useEffect, useState } from 'react';
import { ArrowRight, Check, Loader2, Users } from 'lucide-react';
import { api, PublicInviteInfo } from '../api/client';
import { LanguageToggle, useI18n } from '../i18n';
import { clearAllOfflineCache } from '../offline/offlineCache';
import { clearAllImageCaches } from '../utils/imageCache';
import { BrandLogo } from './BrandLogo';

const AVATAR_COLORS = [
  '#f43d3f',
  '#2f6bff',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#e11d48',
];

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
  const [submitErr, setSubmitErr] = useState<string | null>(null);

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
    const cleanUser = username.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(cleanUser)) {
      setSubmitErr(t('familyJoin.badUsername'));
      return;
    }
    if (passphrase.length < 8) {
      setSubmitErr(t('familyJoin.shortPassphrase'));
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setSubmitErr(t('familyJoin.passphraseMismatch'));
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
      window.location.href = '/';
    } catch (e) {
      setSubmitErr(e instanceof Error ? e.message : t('familyJoin.joinFailed'));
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
            <div className="k-label">// FAMILY INVITE</div>
            <h1 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Users size={22} style={{ color: 'var(--red)', flex: 'none' }} />
              <span>{t('familyJoin.joinTitle', { name: inviteInfo.family_name || t('auth.defaultFamilyName') })}</span>
            </h1>
            <p className="auth-sub">
              {t('familyJoin.joinDesc')}
              {inviteInfo.display_hint ? t('familyJoin.hintTag', { hint: inviteInfo.display_hint }) : ''}
            </p>
            {inviteInfo.expires_at && (
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 14 }}>
                {t('familyJoin.expiresAt', { time: formatDateTime(inviteInfo.expires_at) })}
              </div>
            )}

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.usernameLabel')}</span>
                <span>{t('familyJoin.usernameHint')}</span>
              </span>
              <input
                className="auth-input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t('familyJoin.usernamePlaceholder')}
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
                onChange={(e) => setDisplayName(e.target.value)}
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
                <span>{t('familyJoin.min8')}</span>
              </span>
              <input
                className="auth-input"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={t('familyJoin.passphrasePlaceholder')}
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>{t('familyJoin.confirmPassphrase')}</span>
              </span>
              <input
                className="auth-input"
                type="password"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                placeholder={t('familyJoin.confirmPlaceholder')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleJoin();
                }}
              />
            </label>

            {submitErr && <div className="auth-err">{submitErr}</div>}

            <button
              type="button"
              className={`btn-red auth-btn${submitting ? ' is-busy' : ''}`}
              disabled={submitting || !username.trim() || !passphrase}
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
        <span>{t('common.brandFooter')}</span>
        <a href="https://github.com/cuakerlab/Motely" target="_blank" rel="noreferrer">
          github.com/cuakerlab/Motely
        </a>
      </div>
    </div>
  );
}
