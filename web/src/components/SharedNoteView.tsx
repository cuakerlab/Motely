import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Copy, Loader2, Moon, Sun, X } from 'lucide-react';
import { api, AttachmentMeta, PublicShareNote } from '../api/client';
import { copyTextSafely } from '../utils/mcpPrompt';
import { formatShareMarkdown } from '../utils/shareUtils';
import { BrandLogo } from './BrandLogo';
import { MarkdownPreview } from './MarkdownPreview';

interface Props {
  token: string;
}

export function SharedNoteView({ token }: Props) {
  const [dark, setDark] = useState(() => localStorage.getItem('motely-theme') === 'dark');
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<PublicShareNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('motely-theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getPublicShare(token)
      .then((res) => {
        if (!cancelled) {
          setNote(res);
          document.title = `${res.title || '无标题'} — Motely · 私笺分享`;
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : '分享链接不存在、已过期或已停止分享');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!toastMsg) return;
    const id = window.setTimeout(() => setToastMsg(null), 2400);
    return () => window.clearTimeout(id);
  }, [toastMsg]);

  const attachmentMap = useMemo(() => {
    const map: Record<string, AttachmentMeta> = {};
    if (note) {
      for (const a of note.attachments) map[a.sha256] = a;
    }
    return map;
  }, [note]);

  const resolveAttachmentUrl = (sha: string, query?: string) =>
    `/api/share/${encodeURIComponent(token)}/a/${encodeURIComponent(sha)}${query ? `?${query}` : ''}`;

  const copyFullMarkdown = async () => {
    if (!note) return;
    const md = formatShareMarkdown({
      title: note.title,
      bodyMd: note.body_md,
      baseUrl: window.location.origin,
      shareToken: token,
    });
    const ok = await copyTextSafely(md);
    setToastMsg(ok ? '已复制全文 Markdown' : '复制失败，请检查浏览器权限');
  };

  return (
    <div className="share-page">
      <header className="share-topbar">
        <a href="/" className="share-brand" title="Motely · 私笺">
          <BrandLogo size={24} />
          <span className="brand-word" style={{ fontSize: 18 }}>MOTELY</span>
          <span className="brand-cn">私笺 · 公开只读分享</span>
        </a>
        <div className="share-topbar-acts">
          {note && (
            <button type="button" className="btn-ghost" onClick={() => void copyFullMarkdown()}>
              <Copy size={13} /> 复制正文
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDark((d) => !d)}
            title={dark ? '浅色模式' : '深色模式'}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </header>

      <main className="share-main">
        {loading ? (
          <div className="share-state-card">
            <Loader2 size={22} className="spin" />
            <p className="mono" style={{ marginTop: 12, fontSize: 12, color: 'var(--muted)' }}>
              正在读取公开分享内容…
            </p>
          </div>
        ) : error || !note ? (
          <div className="share-state-card">
            <AlertTriangle size={24} style={{ color: 'var(--red)' }} />
            <h2 style={{ fontSize: 19, marginTop: 12 }}>无法打开此分享</h2>
            <p style={{ color: 'var(--muted)', fontSize: 13.5, marginTop: 8 }}>
              {error || '分享链接不存在、已过期或已被作者停止分享。'}
            </p>
          </div>
        ) : (
          <article className="share-article">
            <h1 className="share-title">{note.title || '无标题'}</h1>
            <div className="share-article-meta mono">
              <span>更新于 {new Date(note.updated_at).toLocaleString()}</span>
              {note.share_expires_at ? (
                <span>有效期至 {new Date(note.share_expires_at).toLocaleString()}</span>
              ) : (
                <span>长期有效</span>
              )}
              {note.tags.length > 0 && <span>{note.tags.map((t) => `#${t}`).join(' ')}</span>}
            </div>
            <div className="share-divider" />
            <MarkdownPreview
              bodyMd={note.body_md}
              attachments={attachmentMap}
              highlightLine={null}
              readOnly
              resolveAttachmentUrl={resolveAttachmentUrl}
              onToggleTask={() => {}}
              onTagClick={() => {}}
              onOpenLightbox={(url, alt) => setLightbox({ url, alt })}
              onDoubleClickEdit={() => {}}
              onCopy={(text) => {
                void copyTextSafely(text).then((ok) =>
                  setToastMsg(ok ? '已复制代码块' : '复制失败'),
                );
              }}
            />
          </article>
        )}
      </main>

      <footer className="share-footer mono">
        Motely · 私笺 — CuakerLab（歘客实验室）出品 · 本页面仅开放单篇只读内容
      </footer>

      {lightbox && (
        <div className="modal-bg lightbox" onClick={() => setLightbox(null)}>
          <button
            type="button"
            className="icon-btn modal-x"
            style={{ color: '#fff', top: 20, right: 20 }}
            onClick={() => setLightbox(null)}
          >
            <X size={20} />
          </button>
          <img
            src={lightbox.url}
            alt={lightbox.alt}
            onClick={(e) => e.stopPropagation()}
          />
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
