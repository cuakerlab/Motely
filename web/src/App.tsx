import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Book,
  Clock,
  Download,
  Inbox,
  Moon,
  PanelLeft,
  Paperclip,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Search,
  Shield,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  AttachmentMeta,
  AuthStatus,
  ConflictError,
  Note,
  Notebook,
  NoteSummary,
  setUnauthorizedHandler,
  TagCount,
} from './api/client';
import { CodeMirrorEditor, CodeMirrorHandle } from './components/CodeMirrorEditor';
import { CommandPalette } from './components/CommandPalette';
import { HistoryModal } from './components/HistoryModal';
import { LoginView } from './components/LoginView';
import { MarkdownPreview } from './components/MarkdownPreview';
import { SettingsView } from './components/SettingsView';
import { SetupView } from './components/SetupView';
import { StepUpModal } from './components/StepUpModal';

type FilterState =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'nb'; value: string }
  | { type: 'tag'; value: string }
  | { type: 'trash' }
  | { type: 'settings' };

function fmtTime(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `今天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [dark, setDark] = useState(() => localStorage.getItem('motely-theme') === 'dark');
  const [zen, setZen] = useState(false);
  const [online, setOnline] = useState(true);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [filter, setFilter] = useState<FilterState>({ type: 'all' });
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [trashList, setTrashList] = useState<NoteSummary[]>([]);
  const [activeNote, setActiveNote] = useState<Note | null>(null);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [saveState, setSaveState] = useState('READY');
  const [conflictVer, setConflictVer] = useState<number | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);

  const [localAtts, setLocalAtts] = useState<Record<string, AttachmentMeta>>({});
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [stepUpRetry, setStepUpRetry] = useState<(() => Promise<void>) | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const cmRef = useRef<CodeMirrorHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((cur) => (cur === msg ? null : cur)), 2600);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('motely-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const checkAuth = useCallback(async () => {
    try {
      const st = await api.authStatus();
      setAuth(st);
      setOnline(true);
      return st;
    } catch {
      setOnline(false);
      return null;
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const loadSidebarAndList = useCallback(async (f: FilterState = filter) => {
    try {
      const [h, nbs, tagList] = await Promise.all([api.health(), api.notebooks(), api.tags()]);
      setOnline(h.ok);
      setNotebooks(nbs);
      setTags(tagList);

      if (f.type === 'trash') {
        setTrashList(await api.trash());
      } else if (f.type !== 'settings') {
        const list = await api.notes(
          f.type === 'nb'
            ? { notebook: f.value }
            : f.type === 'tag'
              ? { tag: f.value }
              : f.type === 'pinned'
                ? { pinned: true }
                : undefined,
        );
        setNotes(list);
        return list;
      }
    } catch {
      setOnline(false);
    }
    return [];
  }, [filter]);

  const openNote = useCallback(async (id: string, lineNo: number | null = null) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const n = await api.getNote(id);
    setActiveNote(n);
    setTitle(n.title);
    setBody(n.body_md);
    setDirty(false);
    setConflictVer(null);
    setHighlightLine(lineNo);
    setMode('preview');
    setSaveState(`SAVED · v${n.version}`);
  }, []);

  const bootstrapWorkspace = useCallback(async () => {
    const st = await checkAuth();
    if (st?.initialized && st.authenticated) {
      const list = await loadSidebarAndList({ type: 'all' });
      if (list[0]) void openNote(list[0].id);
    }
  }, [checkAuth, loadSidebarAndList, openNote]);

  useEffect(() => {
    void bootstrapWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistNote = useCallback(
    async (nextTitle: string, nextBody: string) => {
      if (!activeNote) return;
      setSaveState('SAVING…');
      try {
        const updated = await api.updateNote(activeNote.id, {
          title: nextTitle,
          body_md: nextBody,
          base_version: activeNote.version,
        });
        setActiveNote(updated);
        setDirty(false);
        setConflictVer(null);
        setSaveState(`SAVED · v${updated.version}`);
        await loadSidebarAndList(filter);
      } catch (err) {
        if (err instanceof ConflictError) {
          setConflictVer(err.currentVersion ?? activeNote.version + 1);
          setSaveState('CONFLICT');
          toast('检测到版本冲突，请选择另存副本或重载');
        } else {
          setSaveState('ERROR');
          toast(err instanceof Error ? err.message : '保存失败');
        }
      }
    },
    [activeNote, filter, loadSidebarAndList, toast],
  );

  // 800ms 防抖自动保存
  useEffect(() => {
    if (!dirty || !activeNote || conflictVer !== null) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setSaveState('UNSAVED');
    saveTimerRef.current = window.setTimeout(() => {
      void persistNote(title, body);
    }, 800);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [dirty, title, body, activeNote, conflictVer, persistNote]);

  const handleNewNote = useCallback(async () => {
    const nb = filter.type === 'nb' ? filter.value : 'inbox';
    const created = await api.createNote(nb, '', '');
    const nextFilter: FilterState =
      filter.type === 'trash' || filter.type === 'settings' ? { type: 'all' } : filter;
    setFilter(nextFilter);
    await loadSidebarAndList(nextFilter);
    setActiveNote(created);
    setTitle('');
    setBody('');
    setDirty(false);
    setConflictVer(null);
    setMode('edit');
    setSaveState('CREATED · v1');
  }, [filter, loadSidebarAndList]);

  const handleUploadFiles = useCallback(
    async (files: File[]): Promise<string[]> => {
      const snippets: string[] = [];
      for (const file of files) {
        try {
          const meta = await api.uploadAttachment(file);
          setLocalAtts((prev) => ({ ...prev, [meta.sha256]: meta }));
          const md = meta.is_image
            ? `![${meta.orig_name}](attachment://${meta.sha256})`
            : `[${meta.orig_name}](attachment://${meta.sha256})`;
          snippets.push(md);
          toast(meta.is_image ? `图片已上传：${meta.orig_name}` : `文件已上传（仅下载）：${meta.orig_name}`);
        } catch (err) {
          toast(err instanceof Error ? err.message : '上传失败');
        }
      }
      return snippets;
    },
    [toast],
  );

  const handleFileInputChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length || !activeNote) return;
    const snippets = await handleUploadFiles(files);
    if (!snippets.length) return;
    if (mode === 'edit' && cmRef.current) {
      cmRef.current.insertAtCursor(snippets.join('\n\n'));
    } else {
      const nextBody = `${body.trimEnd()}\n\n${snippets.join('\n\n')}\n`.replace(/^\n+/, '');
      setBody(nextBody);
      setDirty(true);
    }
  };

  const handleTogglePin = async () => {
    if (!activeNote) return;
    const updated = await api.updateNote(activeNote.id, {
      pinned: !activeNote.pinned,
      base_version: activeNote.version,
    });
    setActiveNote(updated);
    await loadSidebarAndList(filter);
    toast(updated.pinned ? '已置顶' : '已取消置顶');
  };

  const handleMoveNotebook = async (nbId: string) => {
    if (!activeNote) return;
    const updated = await api.updateNote(activeNote.id, {
      notebook_id: nbId,
      base_version: activeNote.version,
    });
    setActiveNote(updated);
    await loadSidebarAndList(filter);
    toast('已更换笔记本');
  };

  const handleToggleTask = (lineIdx: number) => {
    const lines = body.split('\n');
    const cur = lines[lineIdx];
    if (cur == null) return;
    lines[lineIdx] = /\[[xX]\]/.test(cur) ? cur.replace(/\[[xX]\]/, '[ ]') : cur.replace('[ ]', '[x]');
    setBody(lines.join('\n'));
    setDirty(true);
  };

  const handleDeleteNote = async () => {
    if (!activeNote) return;
    await api.deleteNote(activeNote.id);
    setActiveNote(null);
    setTitle('');
    setBody('');
    setDirty(false);
    const list = await loadSidebarAndList(filter);
    if (list[0]) void openNote(list[0].id);
    toast('已移入回收站');
  };

  const handleExportMd = () => {
    if (!activeNote) return;
    const blob = new Blob([`# ${title || '无标题'}\n\n${body}`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(title || 'note').replace(/[/\\:*?"<>|]/g, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreConflictAsCopy = async () => {
    if (!activeNote) return;
    const copy = await api.createNote(
      activeNote.notebook_id,
      `${title || '未命名'}（冲突副本）`,
      body,
    );
    setConflictVer(null);
    await loadSidebarAndList(filter);
    await openNote(copy.id);
    toast('已另存为冲突副本');
  };

  useEffect(() => {
    if (!auth?.authenticated) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      } else if (mod && k === 'n') {
        e.preventDefault();
        void handleNewNote();
      } else if (mod && e.key === '/') {
        e.preventDefault();
        setMode((m) => (m === 'preview' ? 'edit' : 'preview'));
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        setZen((z) => !z);
      } else if (mod && k === 's') {
        e.preventDefault();
        if (activeNote) void persistNote(title, body);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [auth?.authenticated, activeNote, body, handleNewNote, persistNote, title]);

  const attachmentMap = useMemo(() => {
    const map: Record<string, AttachmentMeta> = { ...localAtts };
    if (activeNote) {
      for (const a of activeNote.attachments) {
        map[a.sha256] = a;
      }
    }
    return map;
  }, [activeNote, localAtts]);

  if (!auth) {
    return (
      <div className="auth-shell">
        <div className="mono" style={{ color: '#918f9e', fontSize: 12 }}>CONNECTING…</div>
      </div>
    );
  }

  if (!auth.initialized) {
    return <SetupView publicDomain={auth.public_domain} onDone={() => void bootstrapWorkspace()} />;
  }

  if (!auth.authenticated) {
    return (
      <LoginView
        totpEnabled={auth.totp_enabled}
        publicDomain={auth.public_domain}
        onSuccess={() => void bootstrapWorkspace()}
      />
    );
  }

  const filterTitle =
    filter.type === 'all'
      ? '全部笔记'
      : filter.type === 'pinned'
        ? '置顶'
        : filter.type === 'trash'
          ? '回收站'
          : filter.type === 'settings'
            ? '设置与安全'
            : filter.type === 'tag'
              ? `#${filter.value}`
              : notebooks.find((b) => b.id === filter.value)?.name || filter.value;

  return (
    <div className={`app-shell${zen && filter.type !== 'settings' ? ' zen' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">M</span>
          <span className="brand-word">MOTELY</span>
          <span className="brand-cn">微记</span>
        </div>

        <button className="sb-search" onClick={() => setCmdkOpen(true)}>
          <Search size={15} />
          <span>搜索笔记、命令…</span>
          <span className="kbd">⌘K</span>
        </button>

        <button
          className={`nav-item${filter.type === 'all' ? ' on' : ''}`}
          onClick={() => {
            const f: FilterState = { type: 'all' };
            setFilter(f);
            void loadSidebarAndList(f);
          }}
        >
          <Book size={15} />
          全部笔记
          <span className="count">{notebooks.reduce((s, b) => s + b.note_count, 0)}</span>
        </button>

        <button
          className={`nav-item${filter.type === 'pinned' ? ' on' : ''}`}
          onClick={() => {
            const f: FilterState = { type: 'pinned' };
            setFilter(f);
            void loadSidebarAndList(f);
          }}
        >
          <Pin size={15} />
          置顶
        </button>

        <div className="sb-label">// 笔记本</div>
        {notebooks.map((nb) => (
          <button
            key={nb.id}
            className={`nav-item${filter.type === 'nb' && filter.value === nb.id ? ' on' : ''}`}
            onClick={() => {
              const f: FilterState = { type: 'nb', value: nb.id };
              setFilter(f);
              void loadSidebarAndList(f);
            }}
          >
            {nb.id === 'inbox' ? <Inbox size={15} /> : <Book size={15} />}
            {nb.name}
            <span className="count">{nb.note_count}</span>
          </button>
        ))}

        {tags.length > 0 && (
          <>
            <div className="sb-label">// 标签</div>
            <div className="sb-tags">
              {tags.map((t) => (
                <button
                  key={t.tag}
                  className={`sb-tag${filter.type === 'tag' && filter.value === t.tag ? ' on' : ''}`}
                  onClick={() => {
                    const f: FilterState = { type: 'tag', value: t.tag };
                    setFilter(f);
                    void loadSidebarAndList(f);
                  }}
                >
                  #{t.tag}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="sb-bottom">
          <button
            className={`nav-item${filter.type === 'trash' ? ' on' : ''}`}
            onClick={() => {
              const f: FilterState = { type: 'trash' };
              setFilter(f);
              void loadSidebarAndList(f);
            }}
          >
            <Trash2 size={15} />
            回收站
          </button>
          <button
            className={`nav-item${filter.type === 'settings' ? ' on' : ''}`}
            onClick={() => setFilter({ type: 'settings' })}
          >
            <Shield size={15} />
            设置与安全
          </button>
          <button className="nav-item" onClick={() => setDark((d) => !d)}>
            {dark ? <Sun size={15} /> : <Moon size={15} />}
            {dark ? '浅色模式' : '深色模式'}
          </button>
        </div>
      </aside>

      <main className="workspace">
        {filter.type === 'settings' ? (
          <SettingsView
            totpEnabled={auth.totp_enabled}
            publicDomain={auth.public_domain}
            onTotpChanged={(enabled) => setAuth((prev) => (prev ? { ...prev, totp_enabled: enabled } : prev))}
            onLoggedOut={() => setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev))}
            onNeedStepUp={(retry) => setStepUpRetry(() => retry)}
            onToast={toast}
          />
        ) : filter.type === 'trash' ? (
          <div className="trash-pane">
            <h2 style={{ fontSize: 24, fontWeight: 800 }}>回收站</h2>
            <p style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }}>
              已删除笔记不会出现在全文检索结果中，可在此恢复或彻底删除。
            </p>
            {trashList.length === 0 ? (
              <div className="nl-empty">回收站是空的</div>
            ) : (
              trashList.map((t) => (
                <div key={t.id} className="trash-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 650 }}>{t.title || '无标题'}</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{t.excerpt}</div>
                  </div>
                  <button
                    className="btn-ghost"
                    onClick={async () => {
                      const restored = await api.restoreNote(t.id);
                      await loadSidebarAndList({ type: 'trash' });
                      setFilter({ type: 'all' });
                      await loadSidebarAndList({ type: 'all' });
                      await openNote(restored.id);
                      toast('笔记已恢复');
                    }}
                  >
                    <RotateCcw size={13} />
                    恢复
                  </button>
                  <button
                    className="btn-ghost danger"
                    onClick={async () => {
                      await api.purgeNote(t.id);
                      await loadSidebarAndList({ type: 'trash' });
                      toast('已彻底删除');
                    }}
                  >
                    彻底删除
                  </button>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className={`notes-layout${zen ? ' zen' : ''}`}>
            <section className="notelist">
              <div className="nl-head">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="nl-title">{filterTitle}</div>
                  <div className="nl-sub">{notes.length} NOTES · 按更新时间</div>
                </div>
                <button className="icon-btn" onClick={() => setCmdkOpen(true)} title="搜索 ⌘K">
                  <Search size={16} />
                </button>
                <button className="icon-btn red" onClick={() => void handleNewNote()} title="新建笔记 ⌘N">
                  <Plus size={16} />
                </button>
              </div>
              <div className="nl-items">
                {notes.length === 0 ? (
                  <div className="nl-empty">
                    这里还没有笔记<br />点击右上角 + 或按 ⌘N 新建
                  </div>
                ) : (
                  notes.map((n) => (
                    <div
                      key={n.id}
                      className={`nl-item${activeNote?.id === n.id ? ' on' : ''}`}
                      onClick={() => void openNote(n.id)}
                    >
                      <h4>
                        {n.pinned && <Pin size={12} style={{ color: 'var(--red)', flex: 'none' }} />}
                        <span>{n.title || '无标题'}</span>
                      </h4>
                      <p>{n.excerpt || '空白笔记'}</p>
                      <div className="nl-meta">
                        <span>{fmtTime(n.updated_at)}</span>
                        {n.tags[0] && <span>#{n.tags[0]}</span>}
                        {n.has_image && <span>IMG</span>}
                        {n.has_file && <span>FILE</span>}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="editor">
              <div className="ed-bar">
                <button
                  className={`icon-btn${zen ? ' active' : ''}`}
                  onClick={() => setZen((z) => !z)}
                  title="专注模式 ⌘\"
                >
                  <PanelLeft size={16} />
                </button>
                {activeNote && (
                  <div className="crumb">
                    <span>//</span>
                    <select
                      value={activeNote.notebook_id}
                      onChange={(e) => void handleMoveNotebook(e.target.value)}
                    >
                      {notebooks.map((nb) => (
                        <option key={nb.id} value={nb.id}>{nb.name}</option>
                      ))}
                    </select>
                    <span>/</span>
                    <b>{title || '无标题'}</b>
                  </div>
                )}
                <div className="ed-tools">
                  <div className="seg">
                    <button className={mode === 'preview' ? 'on' : ''} onClick={() => setMode('preview')}>
                      预览
                    </button>
                    <button
                      className={mode === 'edit' ? 'on' : ''}
                      onClick={() => {
                        setMode('edit');
                        setTimeout(() => cmRef.current?.focus(), 0);
                      }}
                    >
                      编辑
                    </button>
                  </div>
                  <input ref={fileRef} type="file" multiple hidden onChange={(e) => void handleFileInputChange(e)} />
                  <button
                    className="icon-btn"
                    disabled={!activeNote}
                    onClick={() => fileRef.current?.click()}
                    title="上传图片或文件"
                  >
                    <Paperclip size={16} />
                  </button>
                  <button
                    className={`icon-btn${activeNote?.pinned ? ' active' : ''}`}
                    disabled={!activeNote}
                    onClick={() => void handleTogglePin()}
                    title="置顶"
                  >
                    <Pin size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={!activeNote}
                    onClick={() => setHistoryOpen(true)}
                    title="版本历史"
                  >
                    <Clock size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={!activeNote}
                    onClick={handleExportMd}
                    title="导出 Markdown"
                  >
                    <Download size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={!activeNote}
                    onClick={() => void handleDeleteNote()}
                    title="移入回收站"
                  >
                    <Trash2 size={16} />
                  </button>
                  <button
                    className="btn-red"
                    style={{ height: 30, marginLeft: 4 }}
                    disabled={!activeNote || !dirty}
                    onClick={() => void persistNote(title, body)}
                  >
                    <Save size={13} />
                    保存
                  </button>
                </div>
              </div>

              {conflictVer !== null && (
                <div className="conflict-bar">
                  <b>保存冲突（服务端已更新至 v{conflictVer}）</b>
                  <span style={{ flex: 1 }}>为防止覆盖其他设备改动，请另存为冲突副本或重载最新版本。</span>
                  <button className="btn-ghost" onClick={() => void handleRestoreConflictAsCopy()}>
                    另存冲突副本
                  </button>
                  <button
                    className="btn-ghost"
                    onClick={() => activeNote && void openNote(activeNote.id)}
                  >
                    重新加载
                  </button>
                </div>
              )}

              <div
                className={`ed-scroll${dragOver ? ' drag' : ''}`}
                onDragOver={(e) => {
                  if (activeNote && [...e.dataTransfer.items].some((i) => i.kind === 'file')) {
                    e.preventDefault();
                    setDragOver(true);
                  }
                }}
                onDragLeave={(e) => {
                  if (e.target === e.currentTarget) setDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (!activeNote) return;
                  const files = [...e.dataTransfer.files];
                  if (!files.length) return;
                  void handleUploadFiles(files).then((snippets) => {
                    if (!snippets.length) return;
                    if (mode === 'edit' && cmRef.current) {
                      cmRef.current.insertAtCursor(snippets.join('\n\n'));
                    } else {
                      setBody((prev) => `${prev.trimEnd()}\n\n${snippets.join('\n\n')}\n`.replace(/^\n+/, ''));
                      setDirty(true);
                    }
                  });
                }}
              >
                {activeNote ? (
                  <div className="ed-inner">
                    <input
                      className="ed-title"
                      value={title}
                      placeholder="无标题"
                      onChange={(e) => {
                        setTitle(e.target.value);
                        setDirty(true);
                      }}
                    />
                    <div className="ed-meta">
                      <span>创建 {fmtTime(activeNote.created_at)}</span>
                      <span>更新 {fmtTime(activeNote.updated_at)}</span>
                      <span>{body.replace(/\s/g, '').length} 字</span>
                      <span>v{activeNote.version}</span>
                    </div>
                    {mode === 'edit' ? (
                      <CodeMirrorEditor
                        ref={cmRef}
                        noteId={activeNote.id}
                        value={body}
                        onChange={(val) => {
                          setBody(val);
                          setDirty(true);
                        }}
                        onUploadFiles={handleUploadFiles}
                      />
                    ) : (
                      <MarkdownPreview
                        bodyMd={body}
                        attachments={attachmentMap}
                        highlightLine={highlightLine}
                        onToggleTask={handleToggleTask}
                        onTagClick={(tag) => {
                          const f: FilterState = { type: 'tag', value: tag };
                          setFilter(f);
                          void loadSidebarAndList(f);
                        }}
                        onOpenLightbox={(url, alt) => setLightbox({ url, alt })}
                        onDoubleClickEdit={() => {
                          setMode('edit');
                          setTimeout(() => cmRef.current?.focus(), 0);
                        }}
                        onCopy={(txt) => {
                          void navigator.clipboard?.writeText(txt).catch(() => {});
                          toast('已复制代码');
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <div className="nl-empty" style={{ marginTop: 120 }}>
                    选择一篇笔记，或点击左上角 + 新建
                  </div>
                )}
              </div>

              <div className="ed-status">
                <span>
                  <i className="dot" style={{ background: online ? 'var(--green)' : 'var(--red)' }} />
                  {saveState}
                </span>
                <span>SQLCIPHER · AES-GCM</span>
                <span className="r">⌘K 检索 · ⌘/ 切换预览 · ⌘\ 专注</span>
              </div>
            </section>
          </div>
        )}
      </main>

      <CommandPalette
        open={cmdkOpen}
        notebooks={notebooks}
        dark={dark}
        onClose={() => setCmdkOpen(false)}
        onSelectNote={(id, lineNo) => {
          if (filter.type === 'trash' || filter.type === 'settings') {
            setFilter({ type: 'all' });
            void loadSidebarAndList({ type: 'all' });
          }
          void openNote(id, lineNo);
        }}
        onNewNote={() => void handleNewNote()}
        onToggleMode={() => setMode((m) => (m === 'preview' ? 'edit' : 'preview'))}
        onToggleZen={() => setZen((z) => !z)}
        onToggleTheme={() => setDark((d) => !d)}
        onOpenTrash={() => {
          const f: FilterState = { type: 'trash' };
          setFilter(f);
          void loadSidebarAndList(f);
        }}
      />

      <HistoryModal
        open={historyOpen}
        noteId={activeNote?.id || null}
        onClose={() => setHistoryOpen(false)}
        onRestore={async (revId) => {
          if (!activeNote) return;
          const restored = await api.restoreRevision(activeNote.id, revId, activeNote.version);
          setActiveNote(restored);
          setTitle(restored.title);
          setBody(restored.body_md);
          setDirty(false);
          setHistoryOpen(false);
          await loadSidebarAndList(filter);
          toast(`已恢复至新版本 v${restored.version}`);
        }}
      />

      <StepUpModal
        open={stepUpRetry !== null}
        onClose={() => setStepUpRetry(null)}
        onVerified={async () => {
          const fn = stepUpRetry;
          setStepUpRetry(null);
          if (fn) await fn();
        }}
      />

      {lightbox && (
        <div className="modal-bg lightbox" onClick={() => setLightbox(null)}>
          <button className="icon-btn" style={{ position: 'fixed', top: 18, right: 18, color: '#fff' }}>
            <X size={20} />
          </button>
          <img src={lightbox.url} alt={lightbox.alt} onClick={(e) => e.stopPropagation()} />
        </div>
      )}

      {toastMsg && (
        <div className="toast-root">
          <div className="toast">{toastMsg}</div>
        </div>
      )}
    </div>
  );
}
