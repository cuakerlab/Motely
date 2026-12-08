import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Book,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  Files,
  Link2,
  Lock,
  Pin,
  Share2,
  ShieldOff,
  Sparkles,
  Trash2,
  Unlock,
} from 'lucide-react';
import { Notebook, NoteSummary } from '../api/client';

interface Props {
  x: number;
  y: number;
  note: NoteSummary;
  isActive: boolean;
  mode: 'preview' | 'edit';
  online: boolean;
  currentUserId?: string;
  notebooks: Notebook[];
  onClose: () => void;
  onOpenEdit: () => void;
  onTogglePreview: () => void;
  onNewNote: () => void;
  onTogglePin: () => void;
  onMoveNotebook: (notebookId: string) => void;
  onDuplicate: () => void;
  onToggleLock: () => void;
  onOpenHistory: () => void;
  onCopyTitle: () => void;
  onCopyMarkdown: () => void;
  onExportMarkdown: () => void;
  onShareNote: () => void;
  onCopyAiCollaboratePrompt: () => void;
  onCopyAiCollaborateLink: () => void;
  onRevokeAiGrants: () => void;
  onDelete: () => void;
}

export function NoteContextMenu({
  x,
  y,
  note,
  isActive,
  mode,
  online,
  currentUserId,
  notebooks,
  onClose,
  onOpenEdit,
  onTogglePreview,
  onNewNote,
  onTogglePin,
  onMoveNotebook,
  onDuplicate,
  onToggleLock,
  onOpenHistory,
  onCopyTitle,
  onCopyMarkdown,
  onExportMarkdown,
  onShareNote,
  onCopyAiCollaboratePrompt,
  onCopyAiCollaborateLink,
  onRevokeAiGrants,
  onDelete,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, openLeft: false });
  const [subOpen, setSubOpen] = useState(false);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(8, Math.min(x, vw - rect.width - 8));
    const top = Math.max(8, Math.min(y, vh - rect.height - 8));
    const openLeft = left + rect.width + 190 > vw;
    setPos({ left, top, openLeft });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDismiss = () => onClose();

    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [onClose]);

  const isOwnerNote = !currentUserId || !note.owner_id || note.owner_id === currentUserId;
  const canEdit = note.can_edit !== false;
  const canDelete = note.can_delete !== false;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="ctx-head mono">
        {note.is_locked ? '🔒 ' : ''}
        {(note.title || '无标题').slice(0, 26)}
      </div>

      {isActive && mode === 'edit' ? (
        <button type="button" className="ctx-item" onClick={() => run(onTogglePreview)}>
          <Eye size={14} />
          <span>切换到预览</span>
          <span className="ctx-kbd">⌘/</span>
        </button>
      ) : (
        <button
          type="button"
          className="ctx-item"
          disabled={!online || !canEdit}
          onClick={() => run(onOpenEdit)}
          title={!canEdit ? '只读共享笔记，仅作者可编辑' : undefined}
        >
          <Edit3 size={14} />
          <span>{isActive ? '进入编辑' : canEdit ? '打开并编辑' : '查看（只读）'}</span>
          {isActive && canEdit && <span className="ctx-kbd">⌘/</span>}
        </button>
      )}

      <button
        type="button"
        className="ctx-item"
        disabled={!online}
        onClick={() => run(onNewNote)}
      >
        <FilePlus2 size={14} />
        <span>新建笔记</span>
        <span className="ctx-kbd">⌘N</span>
      </button>

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item"
        disabled={!online || !isOwnerNote}
        onClick={() => run(onTogglePin)}
      >
        <Pin size={14} />
        <span>{note.pinned ? '取消置顶' : '置顶笔记'}</span>
      </button>

      <div
        className="ctx-sub"
        onMouseEnter={() => { if (isOwnerNote) setSubOpen(true); }}
        onMouseLeave={() => setSubOpen(false)}
      >
        <button
          type="button"
          className="ctx-item"
          disabled={!online || !isOwnerNote}
          onClick={() => setSubOpen((v) => !v)}
        >
          <Book size={14} />
          <span>移动到笔记本</span>
          <ChevronRight size={13} style={{ marginLeft: 'auto', opacity: 0.6 }} />
        </button>
        {subOpen && online && isOwnerNote && (
          <div className={`ctx-sub-list${pos.openLeft ? ' left' : ''}`}>
            {notebooks.map((nb) => {
              const current = nb.id === note.notebook_id;
              return (
                <button
                  key={nb.id}
                  type="button"
                  className={`ctx-item${current ? ' on' : ''}`}
                  onClick={() => run(() => onMoveNotebook(nb.id))}
                >
                  <Check size={13} style={{ opacity: current ? 1 : 0, color: 'var(--red)' }} />
                  <span>{nb.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <button
        type="button"
        className="ctx-item"
        disabled={!online}
        onClick={() => run(onDuplicate)}
      >
        <Files size={14} />
        <span>创建笔记副本</span>
      </button>

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item"
        disabled={!online || !isOwnerNote}
        onClick={() => run(onToggleLock)}
        title={!isOwnerNote ? '仅作者本人可上锁为私密笔记' : undefined}
      >
        {note.is_locked ? <Unlock size={14} /> : <Lock size={14} />}
        <span>{note.is_locked ? '解除 E2EE 上锁' : '上锁为私密笔记 (E2EE)'}</span>
      </button>

      <button
        type="button"
        className="ctx-item"
        disabled={!online || note.is_locked}
        onClick={() => run(onOpenHistory)}
        title={note.is_locked ? '私密笔记不保留明文历史' : undefined}
      >
        <Clock size={14} />
        <span>查看版本历史</span>
      </button>

      <div className="ctx-sep" />

      <button type="button" className="ctx-item" onClick={() => run(onCopyTitle)}>
        <Copy size={14} />
        <span>复制标题</span>
      </button>

      <button type="button" className="ctx-item" onClick={() => run(onCopyMarkdown)}>
        <Copy size={14} />
        <span>复制 Markdown</span>
      </button>

      <button type="button" className="ctx-item" onClick={() => run(onExportMarkdown)}>
        <Download size={14} />
        <span>导出为 .md 文件</span>
      </button>

      <button type="button" className="ctx-item" onClick={() => run(onShareNote)}>
        <Share2 size={14} />
        <span>分享笔记…</span>
      </button>

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item"
        disabled={!online || note.is_locked || (!isOwnerNote && !canEdit)}
        onClick={() => run(onCopyAiCollaboratePrompt)}
        title={note.is_locked ? '已上锁私密笔记禁止 AI 访问' : '生成专属链接与 AI 协作提示词'}
      >
        <Sparkles size={14} />
        <span>复制 AI 协作提示词（含链接）</span>
      </button>

      <button
        type="button"
        className="ctx-item"
        disabled={!online || note.is_locked || (!isOwnerNote && !canEdit)}
        onClick={() => run(onCopyAiCollaborateLink)}
        title={note.is_locked ? '已上锁私密笔记禁止 AI 访问' : '仅复制含单篇授权码的协作链接'}
      >
        <Link2 size={14} />
        <span>复制 AI 协作链接</span>
      </button>

      <button
        type="button"
        className="ctx-item"
        disabled={!online || note.is_locked || (!isOwnerNote && !canEdit)}
        onClick={() => run(onRevokeAiGrants)}
      >
        <ShieldOff size={14} />
        <span>撤销本文 AI 协作授权</span>
      </button>

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item danger"
        disabled={!online || !canDelete}
        onClick={() => run(onDelete)}
        title={!canDelete ? '仅笔记作者或家庭管理员可删除' : undefined}
      >
        <Trash2 size={14} />
        <span>移入回收站</span>
      </button>
    </div>
  );
}
