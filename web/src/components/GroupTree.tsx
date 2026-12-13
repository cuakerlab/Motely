import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FolderClosed, FolderPlus, Layers, MoreHorizontal } from 'lucide-react';
import type { NoteGroup, Notebook } from '../api/client';
import { useI18n } from '../i18n';

/** 未分组虚拟节点的固定 key：不落库，仅用于列表筛选 */
export const UNGROUPED_KEY = 'none';

interface GroupTreeProps {
  notebooks: Notebook[];
  groups: NoteGroup[];
  /** 当前选中的笔记本（用于决定哪些分组展开） */
  activeNotebookId: string | null;
  activeGroupKey: string | null;
  offline?: boolean;
  onSelectGroup: (notebookId: string, groupKey: string) => void;
  onCreateGroup: (notebookId: string) => void;
  onRenameGroup: (group: NoteGroup) => void;
  onDeleteGroup: (group: NoteGroup) => void;
  onToggleCollapse: (group: NoteGroup, collapsed: boolean) => void;
  onReorderGroups: (notebookId: string, orderedIds: string[]) => void;
  onMoveNoteToGroup?: (notebookId: string) => void;
}

/**
 * 侧边栏二级分组树。
 *
 * 只有当前笔记本的分组会展开显示，避免笔记本一多侧边栏就变成一长串。
 * 「未分组」是一个虚拟节点：数据库里没有对应记录，笔记的 group_id 为 NULL 时归入其中。
 */
export function GroupTree({
  notebooks,
  groups,
  activeNotebookId,
  activeGroupKey,
  offline,
  onSelectGroup,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onToggleCollapse,
  onReorderGroups,
}: GroupTreeProps) {
  const { t } = useI18n();
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuFor) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuFor(null);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuFor]);

  const activeNb = activeNotebookId
    ? notebooks.find((n) => n.id === activeNotebookId) ?? null
    : null;
  const nbGroups = activeNb ? groups.filter((g) => g.notebook_id === activeNb.id) : [];

  if (!activeNb) return null;

  const ungroupedCount = Math.max(
    0,
    activeNb.note_count - nbGroups.reduce((s, g) => s + g.note_count, 0),
  );

  const handleDrop = (targetId: string) => {
    if (!dragId || dragId === targetId) {
      setDragId(null);
      setDropTarget(null);
      return;
    }
    const ids = nbGroups.map((g) => g.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) {
      setDragId(null);
      setDropTarget(null);
      return;
    }
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onReorderGroups(activeNb.id, ids);
    setDragId(null);
    setDropTarget(null);
  };

  return (
    <div className="sb-groups">
      {nbGroups.map((g) => {
        const on = activeGroupKey === g.id;
        return (
          <div
            key={g.id}
            className={`sb-group${on ? ' on' : ''}${dropTarget === g.id ? ' drop' : ''}`}
            draggable={!offline}
            onDragStart={() => setDragId(g.id)}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              setDropTarget(g.id);
            }}
            onDragLeave={() => setDropTarget((cur) => (cur === g.id ? null : cur))}
            onDrop={(e) => {
              e.preventDefault();
              handleDrop(g.id);
            }}
          >
            <button
              className="sb-group-caret"
              onClick={() => onToggleCollapse(g, !g.collapsed)}
              title={g.collapsed ? t('app.groupExpand') : t('app.groupCollapse')}
              aria-label={g.collapsed ? t('app.groupExpand') : t('app.groupCollapse')}
            >
              {g.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </button>
            <button
              className="sb-group-name"
              onClick={() => onSelectGroup(activeNb.id, g.id)}
              title={g.name}
            >
              <FolderClosed size={14} />
              <span className="txt">{g.name}</span>
              <span className="count">{g.note_count}</span>
            </button>
            <div className="sb-group-more">
              <button
                className="sb-icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuFor((cur) => (cur === g.id ? null : g.id));
                }}
                title={t('app.groupMore')}
                aria-label={t('app.groupMore')}
              >
                <MoreHorizontal size={14} />
              </button>
              {menuFor === g.id && (
                <div className="sb-group-menu" ref={menuRef}>
                  <button
                    onClick={() => {
                      setMenuFor(null);
                      onRenameGroup(g);
                    }}
                  >
                    {t('app.groupRename')}
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      setMenuFor(null);
                      onDeleteGroup(g);
                    }}
                  >
                    {t('app.groupDelete')}
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}

      <button
        className={`sb-group sb-group-virtual${activeGroupKey === UNGROUPED_KEY ? ' on' : ''}`}
        onClick={() => onSelectGroup(activeNb.id, UNGROUPED_KEY)}
      >
        <span className="sb-group-caret" />
        <span className="sb-group-name">
          <Layers size={14} />
          <span className="txt">{t('app.groupUngrouped')}</span>
          <span className="count">{ungroupedCount}</span>
        </span>
      </button>

      {!offline && (
        <button className="sb-group-add" onClick={() => onCreateGroup(activeNb.id)}>
          <FolderPlus size={13} />
          {t('app.groupNew')}
        </button>
      )}
    </div>
  );
}
