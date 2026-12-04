import { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Send, WifiOff, X } from 'lucide-react';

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

        <h3 style={{ marginTop: 6 }}>快速速记（收件箱）</h3>
        <p className="modal-sub">
          {online
            ? '立即写入收件箱；按 ⌘Enter / Ctrl+Enter 快速发送。'
            : '当前处于断网状态：速记会暂存本地离线队列，恢复连接后自动同步。'}
        </p>

        {!online && (
          <div className="qc-offline-pill">
            <WifiOff size={13} /> 离线模式：提交将进入待发队列
          </div>
        )}

        <label className="modal-field">
          <span>标题（可选，留空自动按时间命名）</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：临时灵感 / 会议纪要"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                bodyRef.current?.focus();
              }
            }}
          />
        </label>

        <label className="modal-field">
          <span>速记正文（Markdown）</span>
          <textarea
            ref={bodyRef}
            className="qc-textarea"
            rows={5}
            value={bodyMd}
            onChange={(e) => setBodyMd(e.target.value)}
            placeholder="输入任何想法、链接或 #标签…"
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
                title="尝试立即同步待发队列"
              >
                <RefreshCw size={12} /> 待同步 {outboxCount} 条 · 立即同步
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-ghost" onClick={onClose}>取消</button>
            <button
              type="button"
              className={`btn-red${busy ? ' is-busy' : ''}`}
              disabled={busy || (!bodyMd.trim() && !title.trim())}
              onClick={() => void handleSave()}
            >
              {busy ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
              {busy ? '提交中…' : online ? '写入收件箱' : '加入待发队列'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
