import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, NoteRevision } from '../api/client';
import { useI18n } from '../i18n';

interface Props {
  open: boolean;
  noteId: string | null;
  canRestore?: boolean;
  onClose: () => void;
  onRestore: (revId: string) => Promise<void>;
}

export function HistoryModal({ open, noteId, canRestore = true, onClose, onRestore }: Props) {
  const { t, formatDateTime } = useI18n();
  const [revs, setRevs] = useState<NoteRevision[]>([]);
  const [selected, setSelected] = useState<NoteRevision | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !noteId) return;
    setLoading(true);
    api
      .revisions(noteId)
      .then((list) => {
        setRevs(list);
        setSelected(list[0] || null);
      })
      .finally(() => setLoading(false));
  }, [open, noteId]);

  if (!open || !noteId) return null;

  return (
    <div
      className="modal-bg"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal">
        <button className="icon-btn modal-x" onClick={onClose} title={t('common.close')}>
          <X size={16} />
        </button>
        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>
          // HISTORY
        </div>
        <h3>{t('history.title')}</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>
          {t('history.desc')}
        </p>

        {loading ? (
          <div className="nl-empty">{t('common.loading')}</div>
        ) : revs.length === 0 ? (
          <div className="nl-empty">{t('history.empty')}</div>
        ) : (
          <>
            <div style={{ marginTop: 14, maxHeight: 200, overflowY: 'auto' }}>
              {revs.map((r) => (
                <div
                  key={r.id}
                  className="rev-row"
                  style={{ cursor: 'pointer', background: selected?.id === r.id ? 'var(--sel)' : undefined, paddingInline: 8 }}
                  onClick={() => setSelected(r)}
                >
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {formatDateTime(r.created_at)}
                    {r.editor_name ? ` · ${r.editor_name}` : ''}
                  </span>
                  <span style={{ flex: 1, fontSize: 12.5, color: 'var(--faint)' }}>
                    {t('history.charsCount', { count: r.body_md.length })}
                  </span>
                  {canRestore && (
                    <button
                      className="btn-ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onRestore(r.id);
                      }}
                    >
                      {t('history.restoreVersion')}
                    </button>
                  )}
                </div>
              ))}
            </div>
            {selected && <pre className="rev-preview">{selected.body_md}</pre>}
          </>
        )}
      </div>
    </div>
  );
}
