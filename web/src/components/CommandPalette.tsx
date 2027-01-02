import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, KeyRound, Lock, Moon, PanelLeft, Plus, Search, Send, Shield, Sun, Trash2 } from 'lucide-react';
import { api, Notebook, SearchHit } from '../api/client';
import { useI18n } from '../i18n';

interface CommandItem {
  id: string;
  label: string;
  kbd?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface Props {
  open: boolean;
  notebooks: Notebook[];
  dark: boolean;
  vaultUnlocked?: boolean;
  onClose: () => void;
  onSelectNote: (noteId: string, lineNo: number) => void;
  onNewNote: () => void;
  onToggleMode: () => void;
  onToggleZen: () => void;
  onToggleTheme: () => void;
  onOpenTrash: () => void;
  onOpenVault?: () => void;
  onLockVault?: () => void;
  onOpenSettings?: () => void;
  onQuickCapture?: () => void;
}

function renderSnippet(snippet: string) {
  const parts = snippet.split(/(\[\[.*?\]\])/g);
  return parts.map((p, idx) =>
    p.startsWith('[[') && p.endsWith(']]') ? (
      <mark key={idx}>{p.slice(2, -2)}</mark>
    ) : (
      <span key={idx}>{p}</span>
    ),
  );
}

export function CommandPalette({
  open,
  notebooks,
  dark,
  vaultUnlocked,
  onClose,
  onSelectNote,
  onNewNote,
  onToggleMode,
  onToggleZen,
  onToggleTheme,
  onOpenTrash,
  onOpenVault,
  onLockVault,
  onOpenSettings,
  onQuickCapture,
}: Props) {
  const { t, notebookLabel } = useI18n();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [sel, setSel] = useState(0);
  const [latency, setLatency] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands: CommandItem[] = useMemo(() => {
    const base: CommandItem[] = [
      { id: 'cmd-new', label: t('cmd.newNote'), kbd: '⌘N', icon: <Plus size={15} />, run: onNewNote },
    ];
    if (onQuickCapture) {
      base.push({ id: 'cmd-capture', label: t('cmd.quickCapture'), kbd: '⌥Space', icon: <Send size={15} />, run: onQuickCapture });
    }
    base.push(
      { id: 'cmd-mode', label: t('cmd.toggleMode'), kbd: '⌘/', icon: <FileText size={15} />, run: onToggleMode },
      { id: 'cmd-zen', label: t('cmd.toggleZen'), kbd: '⌘\\', icon: <PanelLeft size={15} />, run: onToggleZen },
      { id: 'cmd-theme', label: dark ? t('cmd.switchToLight') : t('cmd.switchToDark'), icon: dark ? <Sun size={15} /> : <Moon size={15} />, run: onToggleTheme },
    );
    if (onOpenVault) {
      base.push({ id: 'cmd-vault', label: t('cmd.openVault'), icon: <KeyRound size={15} />, run: onOpenVault });
    }
    if (vaultUnlocked && onLockVault) {
      base.push({ id: 'cmd-lock-vault', label: t('cmd.lockVault'), kbd: '⌘⇧L', icon: <Lock size={15} />, run: onLockVault });
    }
    if (onOpenSettings) {
      base.push({ id: 'cmd-settings', label: t('cmd.openSettings'), icon: <Shield size={15} />, run: onOpenSettings });
    }
    base.push({ id: 'cmd-trash', label: t('cmd.openTrash'), icon: <Trash2 size={15} />, run: onOpenTrash });
    return base;
  }, [t, dark, vaultUnlocked, onNewNote, onQuickCapture, onToggleMode, onToggleZen, onToggleTheme, onOpenVault, onLockVault, onOpenSettings, onOpenTrash]);

  const isCommandMode = query.trim().startsWith('>');
  const filteredCommands = useMemo(() => {
    const t = isCommandMode ? query.trim().slice(1).trim().toLowerCase() : query.trim().toLowerCase();
    if (!query.trim()) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(t));
  }, [commands, isCommandMode, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setHits([]);
    setSel(0);
    setLatency(null);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed || isCommandMode) {
      setHits([]);
      setLatency(null);
      return;
    }
    const timer = setTimeout(async () => {
      const t0 = performance.now();
      try {
        const res = await api.search(trimmed);
        setHits(res);
        setLatency(Math.round((performance.now() - t0) * 10) / 10);
        setSel(0);
      } catch {
        setHits([]);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [open, query, isCommandMode]);

  if (!open) return null;

  const totalItems = (isCommandMode ? 0 : hits.length) + filteredCommands.length;
  const nbName = (id: string) => {
    const found = notebooks.find((b) => b.id === id);
    return found ? notebookLabel(found) : id;
  };

  const execSelected = (idx: number) => {
    const hitCount = isCommandMode ? 0 : hits.length;
    if (idx < hitCount) {
      const h = hits[idx];
      onClose();
      onSelectNote(h.note_id, h.line_no);
    } else {
      const cmd = filteredCommands[idx - hitCount];
      if (cmd) {
        onClose();
        cmd.run();
      }
    }
  };

  return (
    <div
      className="cmdk"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ck-panel">
        <div className="ck-input">
          <Search size={18} style={{ color: 'var(--red)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('cmd.placeholder')}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && totalItems > 0) {
                e.preventDefault();
                setSel((s) => (s + 1) % totalItems);
              } else if (e.key === 'ArrowUp' && totalItems > 0) {
                e.preventDefault();
                setSel((s) => (s - 1 + totalItems) % totalItems);
              } else if (e.key === 'Enter' && totalItems > 0) {
                e.preventDefault();
                execSelected(sel);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
          <span className="kbd">ESC</span>
        </div>
        <div className="ck-filters">
          <span className="lbl">FILTER</span>
          {['#', t('cmd.chipInWork'), 'has:image ', 'has:file ', 'is:pinned ', '> '].map((chip) => (
            <button
              key={chip}
              type="button"
              className="chip"
              onClick={() => {
                setQuery((prev) => (prev.trim() ? `${prev.trim()} ${chip}` : chip));
                inputRef.current?.focus();
              }}
            >
              {chip.trim() === '#' ? t('cmd.chipTag') : chip.trim()}
            </button>
          ))}
        </div>
        <div className="ck-list">
          {!isCommandMode && hits.length > 0 && (
            <>
              <div className="ck-group">{t('cmd.groupNotes', { count: hits.length })}</div>
              {hits.map((h, i) => (
                <div
                  key={h.note_id}
                  className={`ck-item${sel === i ? ' on' : ''}`}
                  onMouseMove={() => setSel(i)}
                  onClick={() => execSelected(i)}
                >
                  <span className="ic-wrap"><FileText size={15} /></span>
                  <div className="ck-main">
                    <div className="ck-title">
                      {h.title || t('note.untitled')}
                      <span className="ck-crumb">{nbName(h.notebook_id)}</span>
                    </div>
                    <div className="ck-snip">{renderSnippet(h.snippet)}</div>
                  </div>
                  <div className="ck-line">L{h.line_no}</div>
                </div>
              ))}
            </>
          )}
          {filteredCommands.length > 0 && (
            <>
              <div className="ck-group">{t('cmd.groupCommands')}</div>
              {filteredCommands.map((c, idx) => {
                const absIdx = (isCommandMode ? 0 : hits.length) + idx;
                return (
                  <div
                    key={c.id}
                    className={`ck-item${sel === absIdx ? ' on' : ''}`}
                    onMouseMove={() => setSel(absIdx)}
                    onClick={() => execSelected(absIdx)}
                  >
                    <span className="ic-wrap">{c.icon}</span>
                    <div className="ck-main">
                      <div className="ck-title" style={{ fontWeight: 500 }}>{c.label}</div>
                    </div>
                    {c.kbd && <span className="kbd">{c.kbd}</span>}
                  </div>
                );
              })}
            </>
          )}
          {totalItems === 0 && (
            <div className="nl-empty">{t('cmd.noMatch')}</div>
          )}
        </div>
        <div className="ck-foot">
          <span>{t('cmd.footerHint')}</span>
          <span>{latency != null ? `${hits.length} RESULTS · ${latency}MS · FTS5` : 'MOTELY ⌘K'}</span>
        </div>
      </div>
    </div>
  );
}
