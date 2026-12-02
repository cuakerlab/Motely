import { useState } from 'react';
import { Lock, X } from 'lucide-react';
import { api } from '../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
  onVerified: () => Promise<void> | void;
}

export function StepUpModal({ open, onClose, onVerified }: Props) {
  const [pass, setPass] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const submit = async () => {
    setErr(null);
    setBusy(true);
    try {
      await api.stepUp(pass);
      setPass('');
      onClose();
      await onVerified();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '验证失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ width: 'min(420px, 100%)' }}>
        <button className="icon-btn modal-x" onClick={onClose}><X size={16} /></button>
        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>// STEP-UP</div>
        <h3>需要再次验证身份</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>敏感安全操作需要在 5 分钟内重新确认当前访问口令。</p>
        <input
          type="password"
          className="st-input"
          style={{ marginTop: 14, width: '100%' }}
          placeholder="输入访问口令"
          value={pass}
          autoFocus
          onChange={(e) => setPass(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        {err && <div style={{ color: 'var(--red)', fontSize: 12.5, marginTop: 8 }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button className="btn-ghost" onClick={onClose}>取消</button>
          <button className="btn-red" disabled={busy || !pass} onClick={() => void submit()}>
            <Lock size={14} /> 确认继续
          </button>
        </div>
      </div>
    </div>
  );
}
