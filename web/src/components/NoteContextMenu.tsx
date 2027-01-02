import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { resolveLockedNoteTitle } from '../utils/noteSaveEngine';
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
  FolderClosed,
  Layers,
  Link2,
  Lock,
  Pin,
  Share2,
  ShieldOff,
  Sparkles,
  Tag,
  Trash2,
  Unlock,
} from 'lucide-react';
import { NoteGroup, Notebook, NoteSummary } from '../api/client';
import { useI18n } from '../i18n';

interface Props {
  x: number;
  y: number;
  note: NoteSummary;
  isActive: boolean;
  mode: 'preview' | 'edit';
  online: boolean;
  serverAvailable?: boolean;
  currentUserId?: string;
  notebooks: Notebook[];
  /** 当前笔记所属笔记本下的分组，用于「移到分组」子菜单 */
  groups?: NoteGroup[];
  onClose: () => void;
  onOpenEdit: () => void;
  onTogglePreview: () => void;
  onNewNote: () => void;
  onTogglePin: () => void;
  onMoveNotebook: (notebookId: string) => void;
  onMoveGroup?: (groupId: string | null) => void;
  onDuplicate: () => void;
  onToggleLock: () => void;
  /** 为已上锁笔记设置标题线索 */
  onSetTitleHint?: () => void;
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
  serverAvailable = false,
  currentUserId,
  notebooks,
  groups = [],
  onClose,
  onOpenEdit,
  onTogglePreview,
  onNewNote,
  onTogglePin,
  onMoveNotebook,
  onMoveGroup,
  onDuplicate,
  onToggleLock,
  onSetTitleHint,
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
  const { t, notebookLabel } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, openLeft: false });
  const [subOpen, setSubOpen] = useState(false);
  const [groupSubOpen, setGroupSubOpen] = useState(false);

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
        {(
          (note.is_locked
            ? resolveLockedNoteTitle(note.title, note.title_hint) || t('note.privateNoHint')
            : note.title) || t('note.untitled')
        ).slice(0, 26)}
      </div>

      {isActive && mode === 'edit' ? (
        <button type="button" className="ctx-item" onClick={() => run(onTogglePreview)}>
          <Eye size={14} />
          <span>{t('ctx.switchToPreview')}</span>
          <span className="ctx-kbd">⌘/</span>
        </button>
      ) : (
        <button
          type="button"
          className="ctx-item"
          disabled={!online || !canEdit}
          onClick={() => run(onOpenEdit)}
          title={!canEdit ? t('ctx.readOnlyTip') : undefined}
        >
          <Edit3 size={14} />
          <span>{isActive ? t('ctx.enterEdit') : canEdit ? t('ctx.openAndEdit') : t('ctx.viewReadOnly')}</span>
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
        <span>{t('ctx.newNote')}</span>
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
        <span>{note.pinned ? t('ctx.unpin') : t('ctx.pin')}</span>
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
          <span>{t('ctx.moveToNotebook')}</span>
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
                  <span>{notebookLabel(nb)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {onMoveGroup && (
        <div
          className="ctx-sub"
          onMouseEnter={() => {
            if (isOwnerNote) setGroupSubOpen(true);
          }}
          onMouseLeave={() => setGroupSubOpen(false)}
        >
          <button
            type="button"
            className="ctx-item"
            disabled={!online || !isOwnerNote}
            onClick={() => setGroupSubOpen((v) => !v)}
          >
            <FolderClosed size={14} />
            <span>{t('app.groupMoveTo')}</span>
            <ChevronRight size={13} style={{ marginLeft: 'auto', opacity: 0.6 }} />
          </button>
          {groupSubOpen && online && isOwnerNote && (
            <div className={`ctx-sub-list${pos.openLeft ? ' left' : ''}`}>
              <button
                type="button"
                className={`ctx-item${!note.group_id ? ' on' : ''}`}
                onClick={() => run(() => onMoveGroup(null))}
              >
                <Layers size={13} style={{ opacity: !note.group_id ? 1 : 0, color: 'var(--red)' }} />
                <span>{t('app.groupMoveNone')}</span>
              </button>
              {groups.map((g) => {
                const current = note.group_id === g.id;
                return (
                  <button
                    key={g.id}
                    type="button"
                    className={`ctx-item${current ? ' on' : ''}`}
                    onClick={() => run(() => onMoveGroup(g.id))}
                  >
                    <Check size={13} style={{ opacity: current ? 1 : 0, color: 'var(--red)' }} />
                    <span>{g.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        className="ctx-item"
        disabled={!online}
        onClick={() => run(onDuplicate)}
      >
        <Files size={14} />
        <span>{t('ctx.duplicateNote')}</span>
      </button>

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item"
        disabled={!online || !isOwnerNote}
        onClick={() => run(onToggleLock)}
        title={!isOwnerNote ? t('ctx.ownerLockTip') : undefined}
      >
        {note.is_locked ? <Unlock size={14} /> : <Lock size={14} />}
        <span>{note.is_locked ? t('ctx.unlockE2ee') : t('ctx.lockE2ee')}</span>
      </button>

      {/* 已上锁笔记：允许补一条标题线索，方便列表里区分多篇私密笔记 */}
      {note.is_locked && (
        <button
          type="button"
          className="ctx-item"
          disabled={!online || !isOwnerNote}
          onClick={() => onSetTitleHint?.()}
          title={!isOwnerNote ? t('ctx.ownerLockTip') : t('note.privateHintTip')}
        >
          <Tag size={14} />
          <span>{t('ctx.setTitleHint')}</span>
        </button>
      )}

      <button
        type="button"
        className="ctx-item"
        disabled={!online || note.is_locked}
        onClick={() => run(onOpenHistory)}
        title={note.is_locked ? t('ctx.lockedHistoryTip') : undefined}
      >
        <Clock size={14} />
        <span>{t('ctx.viewHistory')}</span>
      </button>

      <div className="ctx-sep" />

      <button type="button" className="ctx-item" onClick={() => run(onCopyTitle)}>
        <Copy size={14} />
        <span>{t('ctx.copyTitle')}</span>
      </button>

      <button type="button" className="ctx-item" onClick={() => run(onCopyMarkdown)}>
        <Copy size={14} />
        <span>{t('ctx.copyMarkdown')}</span>
      </button>

      <button type="button" className="ctx-item" onClick={() => run(onExportMarkdown)}>
        <Download size={14} />
        <span>{t('ctx.exportMd')}</span>
      </button>

      {serverAvailable && (
        <button type="button" className="ctx-item" onClick={() => run(onShareNote)}>
          <Share2 size={14} />
          <span>{t('ctx.shareNote')}</span>
        </button>
      )}

      {serverAvailable && (
        <>
          <div className="ctx-sep" />

          <button
            type="button"
            className="ctx-item"
            disabled={!online || note.is_locked || (!isOwnerNote && !canEdit)}
            onClick={() => run(onCopyAiCollaboratePrompt)}
            title={note.is_locked ? t('ctx.lockedAiTip') : t('ctx.aiPromptTip')}
          >
            <Sparkles size={14} />
            <span>{t('ctx.copyAiPrompt')}</span>
          </button>

          <button
            type="button"
            className="ctx-item"
            disabled={!online || note.is_locked || (!isOwnerNote && !canEdit)}
            onClick={() => run(onCopyAiCollaborateLink)}
            title={note.is_locked ? t('ctx.lockedAiTip') : t('ctx.aiLinkTip')}
          >
            <Link2 size={14} />
            <span>{t('ctx.copyAiLink')}</span>
          </button>

          <button
            type="button"
            className="ctx-item"
            disabled={!online || note.is_locked || (!isOwnerNote && !canEdit)}
            onClick={() => run(onRevokeAiGrants)}
          >
            <ShieldOff size={14} />
            <span>{t('ctx.revokeAiGrants')}</span>
          </button>
        </>
      )}

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item danger"
        disabled={!online || !canDelete}
        onClick={() => run(onDelete)}
        title={!canDelete ? t('ctx.deletePermTip') : undefined}
      >
        <Trash2 size={14} />
        <span>{t('ctx.moveToTrash')}</span>
      </button>
    </div>
  );
}
