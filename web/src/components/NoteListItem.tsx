import {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  TouchEvent as ReactTouchEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Loader2, Lock, Pin, Trash2 } from 'lucide-react';
import { NoteSummary } from '../api/client';
import { useI18n } from '../i18n';
import { resolveLockedNoteTitle } from '../utils/noteSaveEngine';

/** 滑开状态下露出的删除按钮宽度 */
const ACTION_WIDTH = 78;
/** 位移超过该值即视为"滑开"意图 */
const OPEN_THRESHOLD = 42;

interface Props {
  note: NoteSummary;
  active: boolean;
  opening: boolean;
  familyEnabled?: boolean;
  currentUserId?: string;
  /** 是否允许左滑露出删除按钮（仅移动端启用） */
  enableSwipeDelete?: boolean;
  /** 是否处于滑开状态（由列表统一管理，保证同时只有一条滑开） */
  swiped: boolean;
  fmtTime: (ms: number) => string;
  onOpen: (id: string) => void;
  onSwipeChange: (id: string, open: boolean) => void;
  onRequestDelete: (note: NoteSummary) => void;
  onContextMenu: (e: ReactMouseEvent, note: NoteSummary) => void;
}

/**
 * 笔记列表项：移动端支持左滑露出「删除」按钮，桌面端直接点击打开或右键打开菜单。
 */
export function NoteListItem({
  note,
  active,
  opening,
  familyEnabled = false,
  currentUserId,
  enableSwipeDelete = false,
  swiped,
  fmtTime,
  onOpen,
  onSwipeChange,
  onRequestDelete,
  onContextMenu,
}: Props) {
  const { t } = useI18n();
  const canSwipeDelete = enableSwipeDelete && note.can_delete !== false;
  const [offset, setOffset] = useState(canSwipeDelete && swiped ? -ACTION_WIDTH : 0);
  const [dragging, setDragging] = useState(false);
  const offsetRef = useRef(offset);
  const dragRef = useRef<{ x: number; y: number; axis: 'x' | 'y' | null } | null>(null);
  const swipedRef = useRef(canSwipeDelete && swiped);
  // 记录最近一次横向手势的时间，用于忽略紧随其后的 click
  const lastGestureRef = useRef(0);

  swipedRef.current = canSwipeDelete && swiped;

  const applyOffset = (v: number) => {
    offsetRef.current = v;
    setOffset(v);
  };

  // 上层统一管理滑开状态（或从移动端切换回桌面端时收起），这里同步视觉位移
  useEffect(() => {
    if (!canSwipeDelete) {
      dragRef.current = null;
      setDragging(false);
      applyOffset(0);
      return;
    }
    applyOffset(swiped ? -ACTION_WIDTH : 0);
  }, [canSwipeDelete, swiped]);

  const handleTouchStart = (e: ReactTouchEvent) => {
    if (!canSwipeDelete) return;
    const t = e.touches[0];
    if (!t) return;
    dragRef.current = { x: t.clientX, y: t.clientY, axis: null };
  };

  const handleTouchMove = (e: ReactTouchEvent) => {
    if (!canSwipeDelete) return;
    const drag = dragRef.current;
    const t = e.touches[0];
    if (!drag || !t) return;
    const dx = t.clientX - drag.x;
    const dy = t.clientY - drag.y;
    if (!drag.axis) {
      // 先判定手势方向：横向才接管，纵向交还给列表滚动
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      drag.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (drag.axis !== 'x') return;
    lastGestureRef.current = Date.now();
    if (!dragging) setDragging(true);
    const base = swipedRef.current ? -ACTION_WIDTH : 0;
    applyOffset(Math.min(0, Math.max(-ACTION_WIDTH - 20, base + dx)));
  };

  const handleTouchEnd = () => {
    if (!canSwipeDelete) return;
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag || drag.axis !== 'x') return;
    lastGestureRef.current = Date.now();
    const shouldOpen = offsetRef.current <= -OPEN_THRESHOLD;
    applyOffset(shouldOpen ? -ACTION_WIDTH : 0);
    onSwipeChange(note.id, shouldOpen);
  };

  const handleClick = () => {
    if (!canSwipeDelete) {
      onOpen(note.id);
      return;
    }
    if (Date.now() - lastGestureRef.current < 350) {
      // 刚完成一次滑动，忽略随后的点击，避免误打开笔记
      return;
    }
    if (swipedRef.current) {
      // 已滑开时点击行本身：收起删除按钮而不是打开笔记
      onSwipeChange(note.id, false);
      return;
    }
    onOpen(note.id);
  };

  const handleDelete = (e: ReactMouseEvent) => {
    e.stopPropagation();
    onRequestDelete(note);
  };

  const swipeRevealed = canSwipeDelete && (offset < -1 || swiped);
  const showFamilyBadge = familyEnabled && note.visibility && note.visibility !== 'private';
  const fromOtherMember = Boolean(
    showFamilyBadge && note.owner_id && currentUserId && note.owner_id !== currentUserId,
  );
  // 私密笔记保留原标题，前面以红色锁图标标记；历史占位符笔记回退使用标题线索或「私密笔记」
  const resolvedLockedTitle = note.is_locked
    ? resolveLockedNoteTitle(note.title, note.title_hint)
    : null;
  const displayTitle = note.is_locked
    ? resolvedLockedTitle || t('note.privateNoHint')
    : note.title || t('note.untitled');
  const titleTip = note.is_locked
    ? resolvedLockedTitle
      ? t('note.privateHintTip')
      : t('note.privateNoHintTip')
    : undefined;

  return (
    <div className={`nl-swipe${swipeRevealed ? ' swipe-revealed' : ''}`}>
      {canSwipeDelete && (
        <button
          type="button"
          className="nl-swipe-action"
          onClick={handleDelete}
          aria-label={t('note.deleteAria', { title: displayTitle })}
        >
          <Trash2 size={16} />
          <span>{t('common.delete')}</span>
        </button>
      )}
      <div
        className={`nl-item${active ? ' on' : ''}${opening ? ' loading' : ''}${dragging ? ' dragging' : ''}`}
        style={{ '--swipe-x': canSwipeDelete ? `${offset}px` : '0px' } as CSSProperties}
        onClick={handleClick}
        onTouchStart={canSwipeDelete ? handleTouchStart : undefined}
        onTouchMove={canSwipeDelete ? handleTouchMove : undefined}
        onTouchEnd={canSwipeDelete ? handleTouchEnd : undefined}
        onTouchCancel={canSwipeDelete ? handleTouchEnd : undefined}
        onContextMenu={(e) => onContextMenu(e, note)}
      >
        <h4>
          {opening && <Loader2 size={12} className="spin nl-item-spinner" />}
          {note.is_locked && <Lock size={12} style={{ color: 'var(--red)', flex: 'none' }} />}
          {note.pinned && <Pin size={12} style={{ color: 'var(--red)', flex: 'none' }} />}
          <span title={titleTip}>{displayTitle}</span>
        </h4>
        <p>{note.excerpt || t('note.emptyExcerpt')}</p>
        <div className="nl-meta">
          <span>{fmtTime(note.updated_at)}</span>
          {showFamilyBadge && (
            <span className={`fam-pill ${note.visibility === 'family_edit' ? 'edit' : 'read'}`}>
              {note.visibility === 'family_edit' ? t('note.familyEditBadge') : t('note.familyReadBadge')}
            </span>
          )}
          {fromOtherMember && note.owner_name && (
            <span className="fam-owner-tag">{t('note.fromOwner', { name: note.owner_name })}</span>
          )}
          {note.is_locked && <span>E2EE</span>}
          {note.tags[0] && <span>#{note.tags[0]}</span>}
          {note.has_image && <span>IMG</span>}
          {note.has_file && <span>FILE</span>}
        </div>
      </div>
    </div>
  );
}
