import { useEffect, useState } from 'react';
import { ArrowRight, Key, QrCode } from 'lucide-react';
import { api, PairStartInfo, TotpRequiredError } from '../api/client';

interface Props {
  totpEnabled: boolean;
  publicDomain?: string | null;
  onSuccess: () => void;
}

export function LoginView({ totpEnabled, publicDomain, onSuccess }: Props) {
  const domain = publicDomain || window.location.host;
  const [mode, setMode] = useState<'passphrase' | 'pair' | 'recovery'>('passphrase');
  const [passphrase, setPassphrase] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [showTotp, setShowTotp] = useState(totpEnabled);
  const [recCode, setRecCode] = useState('');
  const [pairInfo, setPairInfo] = useState<PairStartInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setShowTotp(totpEnabled);
  }, [totpEnabled]);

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
              setErr('配对码已过期，请重新发起');
              if (timer) window.clearInterval(timer);
            }
          } catch {
            /* ignore poll glitch */
          }
        }, 2000);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : '发起配对失败'));

    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
    };
  }, [mode, onSuccess]);

  const handlePassphraseLogin = async () => {
    setErr(null);
    setBusy(true);
    try {
      await api.loginPassphrase(passphrase, showTotp ? totpCode : undefined);
      onSuccess();
    } catch (e) {
      if (e instanceof TotpRequiredError) {
        setShowTotp(true);
      }
      setErr(e instanceof Error ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryLogin = async () => {
    setErr(null);
    setBusy(true);
    try {
      await api.loginRecovery(recCode);
      onSuccess();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '恢复码无效');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-grid-bg" />
      <div className="auth-top">
        <div className="brand">
          <span className="brand-mark">M</span>
          <span className="brand-word">MOTELY</span>
          <span className="brand-cn">微记</span>
        </div>
        <span className="server-pill"><i className="d" />{domain}</span>
      </div>

      <div className="auth-card">
        <span className="cross tl" />
        <span className="cross br" />

        {mode === 'passphrase' && (
          <>
            <div className="k-label">// WELCOME BACK</div>
            <h1>登录微记</h1>
            <p className="auth-sub">单用户自托管实例，输入访问口令即可进入。</p>
            <label className="auth-field">
              <span className="auth-field-lbl"><span>实例访问口令</span></span>
              <input
                className="auth-input"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="输入访问口令"
                autoFocus
                onKeyDown={(e) => { if (e.key === 'Enter') void handlePassphraseLogin(); }}
              />
            </label>
            {showTotp && (
              <label className="auth-field">
                <span className="auth-field-lbl"><span>动态验证码（TOTP）</span><span>6 DIGITS</span></span>
                <input
                  className="auth-input"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6 位数字"
                  inputMode="numeric"
                  maxLength={7}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handlePassphraseLogin(); }}
                />
              </label>
            )}
            {err && <div className="auth-err">{err}</div>}
            <button className="btn-red auth-btn" disabled={busy || !passphrase} onClick={() => void handlePassphraseLogin()}>
              <Key size={16} /> 验证并进入
            </button>
            <div className="auth-links">
              <button type="button" onClick={() => { setErr(null); setMode('pair'); }}>
                <QrCode size={13} /> 用已登录设备配对
              </button>
              <button type="button" onClick={() => { setErr(null); setMode('recovery'); }}>
                使用一次性恢复码
              </button>
            </div>
          </>
        )}

        {mode === 'pair' && (
          <>
            <div className="k-label">// PAIR THIS DEVICE</div>
            <h1>配对此设备</h1>
            <p className="auth-sub">在已登录设备的 <b>设置与安全 → 配对新设备</b> 中输入以下 6 位配对码，并核对 4 个校验图案。</p>
            {pairInfo && (
              <>
                <div className="pair-code-big">{pairInfo.code.slice(0, 3)} {pairInfo.code.slice(3)}</div>
                <div className="emoji-row">
                  {pairInfo.emojis.map((em, i) => (
                    <span key={i}>{em}</span>
                  ))}
                </div>
                <div className="pair-wait">等待已信任设备批准中…</div>
              </>
            )}
            {err && <div className="auth-err">{err}</div>}
            <div className="auth-links">
              <button type="button" onClick={() => setMode('passphrase')}>← 返回口令登录</button>
              <button type="button" onClick={() => setMode('recovery')}>使用恢复码</button>
            </div>
          </>
        )}

        {mode === 'recovery' && (
          <>
            <div className="k-label">// RECOVERY</div>
            <h1>使用一次性恢复码</h1>
            <p className="auth-sub">每个恢复码只能使用一次。登录后建议修改访问口令并检查已信任设备。</p>
            <label className="auth-field">
              <span className="auth-field-lbl"><span>恢复码</span><span>XXXX-XXXX</span></span>
              <input
                className="auth-input"
                value={recCode}
                onChange={(e) => setRecCode(e.target.value)}
                placeholder="XXXX-XXXX"
                spellCheck={false}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleRecoveryLogin(); }}
              />
            </label>
            {err && <div className="auth-err">{err}</div>}
            <button className="btn-red auth-btn" disabled={busy || !recCode.trim()} onClick={() => void handleRecoveryLogin()}>
              验证恢复码 <ArrowRight size={16} />
            </button>
            <div className="auth-links">
              <button type="button" onClick={() => setMode('passphrase')}>← 返回口令登录</button>
            </div>
          </>
        )}
      </div>

      <div className="auth-foot">ZERO-HARDWARE AUTH · PASSPHRASE + TOTP + DEVICE PAIRING</div>
    </div>
  );
}
