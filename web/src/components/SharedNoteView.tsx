import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Copy, Loader2, Moon, Sun } from 'lucide-react';
import { api, AttachmentMeta, PublicShareNote } from '../api/client';
import { LanguageToggle, useI18n } from '../i18n';
import { copyTextSafely } from '../utils/mcpPrompt';
import { formatShareMarkdown } from '../utils/shareUtils';
import { BrandLogo } from './BrandLogo';
import { CuakerLabIcon } from './CuakerLabIcon';
import { ImageLightbox, type LightboxPayload } from './ImageLightbox';
import { MarkdownPreview } from './MarkdownPreview';

interface Props {
  token: string;
}

export function SharedNoteView({ token }: Props) {
  const { t, formatDateTime } = useI18n();
  const [dark, setDark] = useState(() => localStorage.getItem('motely-theme') === 'dark');
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<PublicShareNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxPayload | null>(null);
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
          document.title = t('shareNote.docTitle', { title: res.title || t('shareNote.untitled') });
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : t('err.shareNotFound'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, t]);

  useEffect(() => {
    if (note) {
      document.title = t('shareNote.docTitle', { title: note.title || t('shareNote.untitled') });
    }
  }, [note, t]);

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
    setToastMsg(ok ? t('shareNote.copiedFullMd') : t('shareNote.copyPermFailed'));
  };

  return (
    <div className="share-page">
      <header className="share-topbar">
        <a href="/" className="share-brand" title={t('common.brandTitle')}>
          <BrandLogo size={24} />
          <span className="brand-word" style={{ fontSize: 18 }}>MOTELY</span>
          <span className="brand-cn">{t('shareNote.topbarBadge')}</span>
        </a>
        <div className="share-topbar-acts">
          {note && (
            <button type="button" className="btn-ghost" onClick={() => void copyFullMarkdown()}>
              <Copy size={13} /> {t('shareNote.copyBody')}
            </button>
          )}
          <LanguageToggle />
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDark((d) => !d)}
            title={dark ? t('common.lightMode') : t('common.darkMode')}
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
              {t('shareNote.loading')}
            </p>
          </div>
        ) : error || !note ? (
          <div className="share-state-card">
            <AlertTriangle size={24} style={{ color: 'var(--red)' }} />
            <h2 style={{ fontSize: 19, marginTop: 12 }}>{t('shareNote.openErrorTitle')}</h2>
            <p style={{ color: 'var(--muted)', fontSize: 13.5, marginTop: 8 }}>
              {error || t('shareNote.openErrorFallback')}
            </p>
          </div>
        ) : (
          <article className="share-article">
            <h1 className="share-title">{note.title || t('shareNote.untitled')}</h1>
            <div className="share-article-meta mono">
              <span>{t('shareNote.updatedAt', { time: formatDateTime(note.updated_at) })}</span>
              {note.share_expires_at ? (
                <span>{t('shareNote.expiresAt', { time: formatDateTime(note.share_expires_at) })}</span>
              ) : (
                <span>{t('shareNote.permanent')}</span>
              )}
              {note.tags.length > 0 && <span>{note.tags.map((tg) => `#${tg}`).join(' ')}</span>}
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
              onOpenLightbox={(item) => setLightbox(item)}
              onDoubleClickEdit={() => {}}
              onCopy={(text) => {
                void copyTextSafely(text).then((ok) =>
                  setToastMsg(ok ? t('shareNote.copiedCode') : t('common.copyFailed')),
                );
              }}
            />
          </article>
        )}
      </main>

      <footer className="share-footer mono">
        <CuakerLabIcon size={14} />
        <span>{t('shareNote.footer')}</span>
      </footer>

      <ImageLightbox
        item={lightbox}
        onClose={() => setLightbox(null)}
        onToast={(msg) => setToastMsg(msg)}
      />

      {toastMsg && (
        <div className="toast-root">
          <div className="toast">{toastMsg}</div>
        </div>
      )}
    </div>
  );
}
