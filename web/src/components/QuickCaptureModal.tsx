import { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Send, WifiOff, X } from 'lucide-react';
import { useI18n } from '../i18n';

interface Props {
  open: boolean;
  online: boolean;
  outboxCount: number;
  onClose: () => void;
  onSubmit: (title: string, bodyMd: string) => Promise<void>;
  onFlushOutbox: () => Promise<void>;
}

export function QuickCaptureModal({
  open,
  online,
  outboxCount,
  onClose,
  onSubmit,
  onFlushOutbox,
}: Props) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSave = async () => {
    if (!bodyMd.trim() && !title.trim()) return;
    setBusy(true);
    try {
      await onSubmit(title.trim(), bodyMd.trim());
      setTitle('');
      setBodyMd('');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">
            {online ? '// QUICK CAPTURE · ⌥SPACE' : '// OFFLINE CAPTURE · OUTBOX'}
          </div>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        <h3 style={{ marginTop: 6 }}>{t('qc.title')}</h3>
        <p className="modal-sub">
          {online ? t('qc.onlineDesc') : t('qc.offlineDesc')}
        </p>

        {!online && (
          <div className="qc-offline-pill">
            <WifiOff size={13} /> {t('qc.offlinePill')}
          </div>
        )}

        <label className="modal-field">
          <span>{t('qc.titleLabel')}</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('qc.titlePlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                bodyRef.current?.focus();
              }
            }}
          />
        </label>

        <label className="modal-field">
          <span>{t('qc.bodyLabel')}</span>
          <textarea
            ref={bodyRef}
            className="qc-textarea"
            rows={5}
            value={bodyMd}
            onChange={(e) => setBodyMd(e.target.value)}
            placeholder={t('qc.bodyPlaceholder')}
            autoFocus
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSave();
              }
            }}
          />
        </label>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 10 }}>
          <div>
            {outboxCount > 0 && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => void onFlushOutbox()}
                title={t('qc.flushTitle')}
              >
                <RefreshCw size={12} /> {t('qc.pendingSync', { count: outboxCount })}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-ghost" onClick={onClose}>{t('common.cancel')}</button>
            <button
              type="button"
              className={`btn-red${busy ? ' is-busy' : ''}`}
              disabled={busy || (!bodyMd.trim() && !title.trim())}
              onClick={() => void handleSave()}
            >
              {busy ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
              {busy ? t('qc.submitting') : online ? t('qc.writeToInbox') : t('qc.enqueueOffline')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
