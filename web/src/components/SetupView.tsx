import { useState } from 'react';
import { ArrowRight, Check, Copy, Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { BrandLogo } from './BrandLogo';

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
      setErr(e instanceof Error ? e.message : '令牌验证失败');
    } finally {
      setBusy(false);
    }
  };

  const handleFinishPassphrase = async () => {
    setErr(null);
    if (passphrase.trim().length < 8) {
      setErr('访问口令至少需要 8 位');
      return;
    }
    setBusy(true);
    try {
      const res = await api.finishSetup(token, passphrase.trim());
      setCodes(res.recovery_codes);
      setStep(3);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '初始化失败');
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
          <span className="brand-cn">私笺</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="server-pill"><i className="d" />{domain} · ZERO-HARDWARE AUTH</span>
          {onSwitchServer && (
            <button type="button" className="btn-ghost dark" onClick={onSwitchServer}>
              切换服务器
            </button>
          )}
        </div>
      </div>

      <div className="auth-card wide">
        <span className="cross tl" />
        <span className="cross br" />

        <div className="stepper">
          {['01 · 令牌', '02 · 访问口令', '03 · 恢复码'].map((lbl, idx) => (
            <div key={lbl} className={`step${idx + 1 < step ? ' done' : idx + 1 === step ? ' on' : ''}`}>
              {lbl}
            </div>
          ))}
        </div>

        {step === 1 && (
          <>
            <div className="k-label">// PRIVATE BESPOKE EDITION · FIRST RUN</div>
            <h1>启封你的专属私笺</h1>
            <p className="auth-sub">
              一库仅侍一主。首次启动时，服务器终端会打印一次性 <b>SETUP TOKEN</b>（15 分钟有效），唯有持钥主人可完成启封。
            </p>
            <label className="auth-field">
              <span className="auth-field-lbl"><span>初始化令牌</span><span>MTLY-XXXX-XXXX-XXXX</span></span>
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
                  <Loader2 size={16} className="spin" /> 验证令牌中…
                </>
              ) : (
                <>
                  验证令牌 <ArrowRight size={16} />
                </>
              )}
            </button>
          </>
        )}

        {step === 2 && (
          <>
            <div className="k-label">// ACCESS PASSPHRASE</div>
            <h1>设置实例访问口令</h1>
            <p className="auth-sub">
              单用户系统，无需账号。系统已生成高熵短语（Argon2id 存储），任何内网 IP、手机或电脑都可直接使用。进入系统后可在设置页叠加 TOTP 两步验证。
            </p>
            <label className="auth-field">
              <span className="auth-field-lbl">
                <span>实例访问口令（至少 8 位）</span>
                <button type="button" style={{ color: 'var(--red)' }} onClick={() => void handleVerifyToken()}>
                  重新生成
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
                  <Loader2 size={16} className="spin" /> 初始化中…
                </>
              ) : (
                <>
                  确认并生成恢复码 <ArrowRight size={16} />
                </>
              )}
            </button>
          </>
        )}

        {step === 3 && (
          <>
            <div className="k-label">// RECOVERY CODES</div>
            <h1>保存一次性恢复码</h1>
            <p className="auth-sub">
              忘记访问口令时，这是除服务器命令行 <code>motely auth reset</code> 外唯一的登录方式。每个只能用一次，<b>仅显示这一次</b>。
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
                {copied ? '已复制全部恢复码' : '复制恢复码'}
              </button>
            </div>
            <label className="auth-check">
              <input
                type="checkbox"
                checked={savedConfirmed}
                onChange={(e) => setSavedConfirmed(e.target.checked)}
              />
              我已将恢复码妥善保存在安全位置
            </label>
            <button className="btn-red auth-btn" disabled={!savedConfirmed} onClick={onDone}>
              进入我的私笺 <ArrowRight size={16} />
            </button>
          </>
        )}
      </div>

      <div className="auth-foot">
        <span>STEP 0{step} / 03 · CuakerLab（歘客实验室）出品</span>
        <a href="https://github.com/cuakerlab/Motely" target="_blank" rel="noreferrer">
          github.com/cuakerlab/Motely
        </a>
      </div>
    </div>
  );
}
