import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  File as FileIcon,
  FilePlus2,
  Film,
  Image as ImageIcon,
  Loader2,
  Lock,
  Plus,
  Search,
  Send,
  X,
} from 'lucide-react';
import { api, type DropFile, type Notebook, type NoteSummary } from '../api/client';
import { resolveLockedNoteTitle } from '../utils/noteSaveEngine';
import { useI18n } from '../i18n';
import { resolveAssetUrl } from '../platform/bridge';

export type SendToNoteTarget =
  | { mode: 'active'; noteId: string; noteTitle: string; isLocked: boolean }
  | { mode: 'existing'; noteId: string; noteTitle: string; isLocked: boolean }
  | { mode: 'new'; notebookId: string; title: string };

interface Props {
  file: DropFile | null;
  activeNote: {
    id: string;
    title: string;
    notebook_id: string;
    is_locked: boolean;
  } | null;
  notebooks: Notebook[];
  initialNotes: NoteSummary[];
  onClose: () => void;
  onSubmit: (target: SendToNoteTarget, caption: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function stripExt(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(0, dot);
  }
  return name;
}

function kindIcon(mime: string, isImage: boolean) {
  if (isImage) return <ImageIcon size={18} />;
  if (mime.startsWith('video/') || mime.startsWith('audio/')) return <Film size={18} />;
  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    mime.includes('rar') ||
    mime.includes('7z')
  ) {
    return <Archive size={18} />;
  }
  return <FileIcon size={18} />;
}

export function SendToNoteModal({
  file,
  activeNote,
  notebooks,
  initialNotes,
  onClose,
  onSubmit,
}: Props) {
  const { t, notebookLabel } = useI18n();
  const [caption, setCaption] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [notebookId, setNotebookId] = useState('inbox');
  const [query, setQuery] = useState('');
  const [allNotes, setAllNotes] = useState<NoteSummary[]>(initialNotes);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    setCaption('');
    setQuery('');
    setSubmittingKey(null);
    setNewTitle(stripExt(file.orig_name) || file.orig_name);
    const defaultNb =
      notebooks.find((n) => n.id === 'inbox')?.id || notebooks[0]?.id || 'inbox';
    setNotebookId(defaultNb);
    setAllNotes(initialNotes);

    let alive = true;
    setLoadingNotes(true);
    api
      .notes()
      .then((list) => {
        if (alive && Array.isArray(list)) {
          setAllNotes(list);
        }
      })
      .catch(() => {
        // 离线或拉取失败时保留 initialNotes
      })
      .finally(() => {
        if (alive) setLoadingNotes(false);
      });

    return () => {
      alive = false;
    };
  }, [file, initialNotes, notebooks]);

  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submittingKey) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file, onClose, submittingKey]);

  const nbNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const nb of notebooks) map[nb.id] = notebookLabel(nb);
    return map;
  }, [notebooks, notebookLabel]);

  const filteredNotes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = allNotes.filter((n) => !activeNote || n.id !== activeNote.id);
    const matched = needle
      ? list.filter(
          (n) =>
            (n.title || '').toLowerCase().includes(needle) ||
            (n.excerpt || '').toLowerCase().includes(needle),
        )
      : list;
    return matched.slice(0, 12);
  }, [activeNote, allNotes, query]);

  if (!file) return null;

  const busy = submittingKey !== null;
  const thumbUrl = file.is_image
    ? resolveAssetUrl(`/api/drop/${encodeURIComponent(file.id)}/download?thumb=1`)
    : null;

  const runSubmit = async (key: string, target: SendToNoteTarget) => {
    if (busy) return;
    setSubmittingKey(key);
    try {
      await onSubmit(target, caption);
    } finally {
      setSubmittingKey(null);
    }
  };

  return (
    <div
      className="modal-bg"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="modal send-note-modal"
        style={{ width: 'min(510px, 100%)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="k-label">// SEND TO NOTE · ZERO-REUPLOAD</div>
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <X size={16} />
          </button>
        </div>

        <h3 style={{ marginTop: 6 }}>{t('sn.title')}</h3>

        <div className="sn-preview">
          <div className="sn-thumb">
            {thumbUrl ? (
              <img src={thumbUrl} alt={file.orig_name} />
            ) : (
              kindIcon(file.mime, file.is_image)
            )}
          </div>
          <div className="sn-file-meta">
            <div className="sn-file-name" title={file.orig_name}>
              {file.orig_name}
            </div>
            <div className="sn-file-sub mono">
              {file.is_image ? t('sn.kindImage') : t('sn.kindFile')} · {formatBytes(file.size)} · {file.mime}
            </div>
          </div>
        </div>

        <label className="sn-caption-box">
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>
            {t('sn.captionLabel')}
          </span>
          <input
            className="st-input"
            placeholder={t('sn.captionPlaceholder')}
            value={caption}
            disabled={busy}
            onChange={(e) => setCaption(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && activeNote && !busy) {
                e.preventDefault();
                void runSubmit('active', {
                  mode: 'active',
                  noteId: activeNote.id,
                  noteTitle: activeNote.title || t('note.untitled'),
                  isLocked: activeNote.is_locked,
                });
              }
            }}
          />
        </label>

        {activeNote && (
          <div className="sn-section">
            <div className="k-label" style={{ marginBottom: 6 }}>
              {t('sn.currentNoteLabel')}
            </div>
            <button
              type="button"
              className="sn-quick-card"
              disabled={busy}
              autoFocus
              onClick={() =>
                void runSubmit('active', {
                  mode: 'active',
                  noteId: activeNote.id,
                  noteTitle: activeNote.title || t('note.untitled'),
                  isLocked: activeNote.is_locked,
                })
              }
            >
              <div className="sn-quick-main">
                <FilePlus2 size={15} style={{ color: 'var(--red)', flexShrink: 0 }} />
                <span className="sn-quick-title">
                  {t('sn.appendToNote', { title: activeNote.title || t('note.untitled') })}
                </span>
                {activeNote.is_locked && (
                  <span className="sn-lock-badge mono">
                    <Lock size={11} /> E2EE
                  </span>
                )}
              </div>
              <span className="sn-quick-act mono">
                {submittingKey === 'active' ? (
                  <>
                    <Loader2 size={13} className="spin" /> {t('sn.writing')}
                  </>
                ) : (
                  <>
                    <Send size={12} /> {t('sn.enterToSend')}
                  </>
                )}
              </span>
            </button>
          </div>
        )}

        <div className="sn-section">
          <div className="k-label" style={{ marginBottom: 6 }}>
            {t('sn.newNoteLabel')}
          </div>
          <div className="sn-new-row">
            <select
              className="st-input sn-nb-select"
              value={notebookId}
              disabled={busy}
              onChange={(e) => setNotebookId(e.target.value)}
            >
              {notebooks.length > 0 ? (
                notebooks.map((nb) => (
                  <option key={nb.id} value={nb.id}>
                    {notebookLabel(nb)}
                  </option>
                ))
              ) : (
                <option value="inbox">{t('nb.inbox')}</option>
              )}
            </select>
            <input
              className="st-input sn-new-title"
              placeholder={t('sn.newTitlePlaceholder')}
              value={newTitle}
              disabled={busy}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !busy) {
                  e.preventDefault();
                  void runSubmit('new', {
                    mode: 'new',
                    notebookId,
                    title: newTitle.trim() || file.orig_name,
                  });
                }
              }}
            />
            <button
              type="button"
              className="btn-red"
              disabled={busy}
              onClick={() =>
                void runSubmit('new', {
                  mode: 'new',
                  notebookId,
                  title: newTitle.trim() || file.orig_name,
                })
              }
            >
              {submittingKey === 'new' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Plus size={13} />
              )}
              {t('sn.createAndSend')}
            </button>
          </div>
        </div>

        <div className="sn-section">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 6,
            }}
          >
            <div className="k-label">{t('sn.appendExistingLabel')}</div>
            {loadingNotes && (
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>
                {t('sn.syncingList')}
              </span>
            )}
          </div>
          <div className="sn-search">
            <Search size={13} style={{ color: 'var(--faint)', flexShrink: 0 }} />
            <input
              placeholder={t('sn.searchPlaceholder')}
              value={query}
              disabled={busy}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="icon-btn"
                disabled={busy}
                onClick={() => setQuery('')}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="sn-list">
            {filteredNotes.length === 0 ? (
              <div className="sn-empty">
                {query ? t('sn.noMatch') : t('sn.noOtherNotes')}
              </div>
            ) : (
              filteredNotes.map((n) => {
                const key = `existing:${n.id}`;
                return (
                  <button
                    key={n.id}
                    type="button"
                    className="sn-item"
                    disabled={busy}
                    onClick={() =>
                      void runSubmit(key, {
                        mode: 'existing',
                        noteId: n.id,
                        noteTitle:
                          (n.is_locked
                            ? resolveLockedNoteTitle(n.title, n.title_hint) || t('note.privateNoHint')
                            : n.title) || t('note.untitled'),
                        isLocked: n.is_locked,
                      })
                    }
                  >
                    <div className="sn-item-main">
                      <span className="sn-item-title">
                        {n.is_locked && <Lock size={12} style={{ color: 'var(--red)' }} />}
                        <span>
                          {(n.is_locked
                            ? resolveLockedNoteTitle(n.title, n.title_hint) || t('note.privateNoHint')
                            : n.title) || t('note.untitled')}
                        </span>
                      </span>
                      <span className="sn-item-sub mono">
                        {nbNameMap[n.notebook_id] || n.notebook_id}
                        {n.excerpt && !n.is_locked ? ` · ${n.excerpt}` : ''}
                      </span>
                    </div>
                    <span className="sn-item-act mono">
                      {submittingKey === key ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        t('sn.writeAction')
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
