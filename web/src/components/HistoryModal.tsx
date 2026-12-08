import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, NoteRevision } from '../api/client';

interface Props {
  open: boolean;
  noteId: string | null;
  canRestore?: boolean;
  onClose: () => void;
  onRestore: (revId: string) => Promise<void>;
}

export function HistoryModal({ open, noteId, canRestore = true, onClose, onRestore }: Props) {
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
        <button className="icon-btn modal-x" onClick={onClose} title="关闭">
          <X size={16} />
        </button>
        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>
          // HISTORY
        </div>
        <h3>版本历史</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>
          每次内容变化保存时自动记录快照，可预览并回滚到任意历史版本。
        </p>

        {loading ? (
          <div className="nl-empty">加载中…</div>
        ) : revs.length === 0 ? (
          <div className="nl-empty">当前笔记暂无历史快照（修改并保存后会生成）</div>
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
                    {new Date(r.created_at).toLocaleString()}
                    {r.editor_name ? ` · ${r.editor_name}` : ''}
                  </span>
                  <span style={{ flex: 1, fontSize: 12.5, color: 'var(--faint)' }}>
                    {r.body_md.length} 字符
                  </span>
                  {canRestore && (
                    <button
                      className="btn-ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onRestore(r.id);
                      }}
                    >
                      恢复此版本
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
