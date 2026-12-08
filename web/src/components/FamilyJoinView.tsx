import { useEffect, useState } from 'react';
import { ArrowRight, Check, Loader2, Users } from 'lucide-react';
import { api, PublicInviteInfo } from '../api/client';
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
        setLoadErr(e instanceof Error ? e.message : '邀请链接无效或已过期');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [code]);

  const handleJoin = async () => {
    setSubmitErr(null);
    const cleanUser = username.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(cleanUser)) {
      setSubmitErr('账号名需为 2~32 位小写字母、数字、下划线或连字符（且以字母或数字开头）');
      return;
    }
    if (passphrase.length < 8) {
      setSubmitErr('独立访问口令长度至少 8 个字符');
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setSubmitErr('两次输入的访问口令不一致');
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
      setSubmitErr(e instanceof Error ? e.message : '加入家庭空间失败');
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
          <span className="brand-cn">私笺</span>
        </div>
        <span className="server-pill">
          <i className="d" />
          {window.location.host}
        </span>
      </div>

      <div className="auth-card">
        <span className="cross tl" />
        <span className="cross br" />

        {loading ? (
          <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--muted)' }}>
            <Loader2 size={24} className="spin" style={{ marginBottom: 10 }} />
            <div>正在验证家庭邀请链接…</div>
          </div>
        ) : loadErr || !inviteInfo?.valid ? (
          <>
            <div className="k-label">// INVITE INVALID</div>
            <h1>邀请已失效</h1>
            <p className="auth-sub">{loadErr || '该家庭邀请链接不存在、已被使用或已过期，请联系家庭管理员重新生成。'}</p>
            <div className="auth-links" style={{ marginTop: 18 }}>
              <a href="/" className="btn-ghost">
                ← 返回登录页
              </a>
            </div>
          </>
        ) : (
          <>
            <div className="k-label">// FAMILY INVITE</div>
            <h1 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Users size={22} style={{ color: 'var(--red)', flex: 'none' }} />
              <span>加入 {inviteInfo.family_name || '家庭空间'}</span>
            </h1>
            <p className="auth-sub">
              注册后你将拥有完全独立的个人私密笔记与保险库，同时可在「家庭共享」中与家人协作记录。
              {inviteInfo.display_hint ? `（受邀备注：${inviteInfo.display_hint}）` : ''}
            </p>
            {inviteInfo.expires_at && (
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 14 }}>
                邀请有效期至：{new Date(inviteInfo.expires_at).toLocaleString()}
              </div>
            )}

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>登录账号名</span>
                <span>2-32 位小写字母/数字</span>
              </span>
              <input
                className="auth-input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如：alice 或 mama"
                autoFocus
                spellCheck={false}
                autoCapitalize="none"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>显示昵称</span>
                <span>将在协作笔记上展示</span>
              </span>
              <input
                className="auth-input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例如：小爱、爸爸"
                maxLength={32}
              />
            </label>

            <div className="auth-field">
              <span className="auth-field-lbl">
                <span>成员代表色</span>
              </span>
              <div className="avatar-color-picker">
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`avatar-color-dot${avatarColor === c ? ' on' : ''}`}
                    style={{ background: c }}
                    onClick={() => setAvatarColor(c)}
                    aria-label={`选择颜色 ${c}`}
                  >
                    {avatarColor === c && <Check size={12} color="#fff" />}
                  </button>
                ))}
              </div>
            </div>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>设置独立访问口令</span>
                <span>至少 8 位</span>
              </span>
              <input
                className="auth-input"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="输入独立访问口令"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>确认访问口令</span>
              </span>
              <input
                className="auth-input"
                type="password"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                placeholder="再次输入口令"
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
                  <Loader2 size={16} className="spin" /> 正在创建账号…
                </>
              ) : (
                <>
                  注册并进入空间 <ArrowRight size={16} />
                </>
              )}
            </button>

            <div className="auth-links">
              <a href="/">已有账号？返回登录</a>
            </div>
          </>
        )}
      </div>

      <div className="auth-foot">
        <span>MOTELY · 私笺 · CuakerLab（歘客实验室）出品</span>
        <a href="https://github.com/cuakerlab/Motely" target="_blank" rel="noreferrer">
          github.com/cuakerlab/Motely
        </a>
      </div>
    </div>
  );
}
