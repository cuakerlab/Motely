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

/** 滑开状态下露出的删除按钮宽度 */
const ACTION_WIDTH = 78;
/** 位移超过该值即视为"滑开"意图 */
const OPEN_THRESHOLD = 42;

interface Props {
  note: NoteSummary;
  active: boolean;
  opening: boolean;
  /** 是否处于滑开状态（由列表统一管理，保证同时只有一条滑开） */
  swiped: boolean;
  fmtTime: (ms: number) => string;
  onOpen: (id: string) => void;
  onSwipeChange: (id: string, open: boolean) => void;
  onRequestDelete: (note: NoteSummary) => void;
  onContextMenu: (e: ReactMouseEvent, note: NoteSummary) => void;
}

/**
 * 笔记列表项：支持左滑露出「删除」按钮（触屏），点击删除由上层弹出确认框。
 */
export function NoteListItem({
  note,
  active,
  opening,
  swiped,
  fmtTime,
  onOpen,
  onSwipeChange,
  onRequestDelete,
  onContextMenu,
}: Props) {
  const [offset, setOffset] = useState(swiped ? -ACTION_WIDTH : 0);
  const [dragging, setDragging] = useState(false);
  const offsetRef = useRef(offset);
  const dragRef = useRef<{ x: number; y: number; axis: 'x' | 'y' | null } | null>(null);
  const swipedRef = useRef(swiped);
  // 记录最近一次横向手势的时间，用于忽略紧随其后的 click
  const lastGestureRef = useRef(0);

  swipedRef.current = swiped;

  const applyOffset = (v: number) => {
    offsetRef.current = v;
    setOffset(v);
  };

  // 上层统一管理滑开状态（如打开其它笔记时收起），这里同步视觉位移
  useEffect(() => {
    applyOffset(swiped ? -ACTION_WIDTH : 0);
  }, [swiped]);

  const handleTouchStart = (e: ReactTouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    dragRef.current = { x: t.clientX, y: t.clientY, axis: null };
  };

  const handleTouchMove = (e: ReactTouchEvent) => {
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

  return (
    <div className="nl-swipe">
      <button
        type="button"
        className="nl-swipe-action"
        onClick={handleDelete}
        aria-label={`删除笔记「${note.title || '无标题'}」`}
      >
        <Trash2 size={16} />
        <span>删除</span>
      </button>
      <div
        className={`nl-item${active ? ' on' : ''}${opening ? ' loading' : ''}${dragging ? ' dragging' : ''}`}
        style={{ '--swipe-x': `${offset}px` } as CSSProperties}
        onClick={handleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onContextMenu={(e) => onContextMenu(e, note)}
      >
        <h4>
          {opening && <Loader2 size={12} className="spin nl-item-spinner" />}
          {note.is_locked && <Lock size={12} style={{ color: 'var(--red)', flex: 'none' }} />}
          {note.pinned && <Pin size={12} style={{ color: 'var(--red)', flex: 'none' }} />}
          <span>{note.title || '无标题'}</span>
        </h4>
        <p>{note.excerpt || '空白笔记'}</p>
        <div className="nl-meta">
          <span>{fmtTime(note.updated_at)}</span>
          {note.is_locked && <span>E2EE</span>}
          {note.tags[0] && <span>#{note.tags[0]}</span>}
          {note.has_image && <span>IMG</span>}
          {note.has_file && <span>FILE</span>}
        </div>
      </div>
    </div>
  );
}
