import { useEffect, useState } from 'react';
import { Loader2, Lock, X } from 'lucide-react';
import { api } from '../api/client';
import { useI18n } from '../i18n';

interface Props {
  open: boolean;
  onClose: () => void;
  onVerified: () => Promise<void> | void;
}

export function StepUpModal({ open, onClose, onVerified }: Props) {
  const { t } = useI18n();
  const [pass, setPass] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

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
      setErr(e instanceof Error ? e.message : t('stepUp.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ width: 'min(420px, 100%)' }}>
        <button className="icon-btn modal-x" onClick={onClose} aria-label={t('common.close')}><X size={16} /></button>
        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>// STEP-UP</div>
        <h3>{t('stepUp.title')}</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('stepUp.desc')}</p>
        <input
          type="password"
          className="st-input"
          style={{ marginTop: 14, width: '100%' }}
          placeholder={t('stepUp.placeholder')}
          value={pass}
          autoFocus
          onChange={(e) => setPass(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        {err && <div style={{ color: 'var(--red)', fontSize: 12.5, marginTop: 8 }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button className="btn-ghost" onClick={onClose}>{t('common.cancel')}</button>
          <button
            className={`btn-red${busy ? ' is-busy' : ''}`}
            disabled={busy || !pass}
            onClick={() => void submit()}
          >
            {busy ? <Loader2 size={14} className="spin" /> : <Lock size={14} />}
            {busy ? t('stepUp.verifying') : t('stepUp.confirmContinue')}
          </button>
        </div>
      </div>
    </div>
  );
}
