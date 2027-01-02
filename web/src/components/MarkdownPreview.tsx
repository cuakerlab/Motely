import { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Check, Copy, Download, File as FileIcon, Inbox, KeyRound, Loader2, Lock, RefreshCw, Shield } from 'lucide-react';
import { api, AttachmentMeta, DecryptedVaultItem } from '../api/client';
import { decryptBinary } from '../crypto/vaultCrypto';
import { tGlobal, useI18n } from '../i18n';
import {
  isNativeApp,
  nativeDownloadAndSave,
  resolveAssetUrl,
  saveFile,
} from '../platform/bridge';
import {
  getCachedE2eeImageUrl,
  getOrDecryptE2eeImage,
  isNormalImageLoaded,
  markNormalImageLoaded,
} from '../utils/imageCache';
import type { LightboxPayload } from './ImageLightbox';
import { TotpLiveRow } from './TotpLiveRow';

/**
 * 笔记内非图片附件下载。
 * 原生端（桌面/安卓/鸿蒙）走原生通道并弹出系统保存框；Web 端（含手机浏览器）
 * 用 fetch 取字节后本地另存，避免 `<a download>` 被部分 WebView/浏览器忽略
 * 而把附件当成页面直接打开、或直接跳走当前页面。
 */
async function saveNoteAttachment(path: string, fileName: string, mime?: string): Promise<boolean> {
  if (isNativeApp()) {
    return await nativeDownloadAndSave(path, fileName);
  }
  const res = await fetch(path);
  if (!res.ok) {
    throw new Error(tGlobal('md.downloadFailedHttp', { status: res.status }));
  }
  const buf = await res.arrayBuffer();
  return await saveFile(new Blob([buf], { type: mime || 'application/octet-stream' }), fileName);
}

interface Props {
  bodyMd: string;
  attachments: Record<string, AttachmentMeta>;
  highlightLine: number | null;
  noteTitle?: string;
  vaultKey?: CryptoKey | null;
  vaultItems?: DecryptedVaultItem[];
  readOnly?: boolean;
  resolveAttachmentUrl?: (sha256: string, query?: string) => string;
  onToggleTask: (lineIdx: number) => void;
  onTagClick: (tag: string) => void;
  onOpenLightbox: (item: LightboxPayload) => void;
  onSaveAttachmentToDrop?: (
    sha256: string,
    meta: AttachmentMeta,
  ) => Promise<'saved' | 'exists' | 'cancelled' | void>;
  onDoubleClickEdit: () => void;
  onCopy: (text: string) => void;
  onCopySecret?: (value: string, label: string) => void;
  onRequestVaultUnlock?: () => void;
  onOpenVaultItem?: (itemId: string) => void;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function formatBytes(n: number): string {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return n + ' B';
}

function sanitizeInline(raw: string): string {
  let t = escapeHtml(raw);
  const codes: string[] = [];
  t = t.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  t = t
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, '$1<span class="tag" data-tag="$2">#$2</span>');
  t = t.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);

  return DOMPurify.sanitize(t, {
    ALLOWED_TAGS: ['strong', 'em', 'code', 'a', 'span'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'data-tag'],
  });
}

function ImageBreathingLoader({ label }: { label: string }) {
  return (
    <div className="img-loader" aria-label={label}>
      <div className="img-aura">
        <span className="img-ring" />
        <span className="img-dot" />
      </div>
      <span className="img-loader-txt">{label}</span>
    </div>
  );
}

function SaveToDropButton({
  sha,
  meta,
  onSave,
}: {
  sha: string;
  meta: AttachmentMeta;
  onSave: (sha256: string, meta: AttachmentMeta) => Promise<'saved' | 'exists' | 'cancelled' | void>;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'saving' | 'done'>('idle');
  return (
    <button
      type="button"
      className="f-dl f-drop-btn"
      disabled={state === 'saving'}
      title={t('md.saveToDropTitle')}
      onClick={async (e) => {
        e.stopPropagation();
        if (state === 'saving') return;
        setState('saving');
        try {
          const res = await onSave(sha, meta);
          if (res === 'cancelled') {
            setState('idle');
          } else {
            setState('done');
            window.setTimeout(() => setState('idle'), 2600);
          }
        } catch {
          setState('idle');
        }
      }}
    >
      {state === 'saving' ? (
        <Loader2 size={13} className="spin" />
      ) : state === 'done' ? (
        <Check size={13} />
      ) : (
        <Inbox size={13} />
      )}
      {state === 'saving' ? t('md.savingToDrop') : state === 'done' ? t('md.savedToDrop') : t('md.saveToDropShort')}
    </button>
  );
}

function AttachmentDownloadButton({
  url,
  fileName,
  mime,
  nativePath,
}: {
  /** 浏览器可直接访问的下载地址（公开分享页会带分享令牌） */
  url: string;
  fileName: string;
  mime?: string;
  /** 原生端可用的相对路径；为空表示只能走 url（如公开分享页） */
  nativePath?: string;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'busy'>('idle');
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    if (state === 'busy') return;
    setState('busy');
    setErr(null);
    try {
      const saved = await saveNoteAttachment(nativePath ?? url, fileName, mime);
      // saved === false 表示用户主动取消了系统保存框，保持静默
      if (!saved && !isNativeApp()) {
        setErr(tGlobal('md.downloadFailed'));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : tGlobal('md.downloadFailed'));
    } finally {
      setState('idle');
    }
  };

  return (
    <button
      type="button"
      className="f-dl"
      disabled={state === 'busy'}
      title={err ?? t('md.downloadTitle')}
      onClick={(e) => {
        e.stopPropagation();
        void run();
      }}
    >
      {state === 'busy' ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
      {state === 'busy' ? t('md.downloading') : t('md.download')}
    </button>
  );
}

function SmartImage({
  src,
  alt,
  width,
  height,
  onClick,
}: {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  onClick: () => void;
}) {
  const { t } = useI18n();
  const alreadyLoaded = isNormalImageLoaded(src);
  const [loaded, setLoaded] = useState(alreadyLoaded);
  const [failed, setFailed] = useState(false);
  const [retrySeq, setRetrySeq] = useState(0);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const cached = isNormalImageLoaded(src);
    setLoaded(cached);
    setFailed(false);
  }, [src]);

  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      markNormalImageLoaded(src);
      setLoaded(true);
    }
  }, [src, retrySeq]);

  const effectiveSrc = retrySeq > 0 ? `${src}${src.includes('?') ? '&' : '?'}r=${retrySeq}` : src;
  const aspectStyle =
    !loaded && width && height && width > 0 && height > 0
      ? { aspectRatio: `${width} / ${height}` }
      : undefined;

  return (
    <div
      className={`img-stage${loaded ? ' is-loaded' : ''}${failed ? ' is-error' : ''}`}
      style={aspectStyle}
    >
      {!loaded && !failed && <ImageBreathingLoader label={t('ed.developingImg')} />}
      {failed && (
        <div className="img-error">
          <span>{t('ed.imgLoadFailed')}</span>
          <button
            type="button"
            className="btn-ghost"
            onClick={(e) => {
              e.stopPropagation();
              setFailed(false);
              setLoaded(false);
              setRetrySeq((v) => v + 1);
            }}
          >
            <RefreshCw size={12} /> {t('ed.reload')}
          </button>
        </div>
      )}
      {!failed && (
        <img
          ref={imgRef}
          src={effectiveSrc}
          alt={alt}
          loading="lazy"
          decoding="async"
          className={`img-el${loaded ? ' is-loaded' : ''}`}
          onLoad={() => {
            markNormalImageLoaded(src);
            setLoaded(true);
            setFailed(false);
          }}
          onError={() => {
            setFailed(true);
            setLoaded(false);
          }}
          onClick={onClick}
        />
      )}
    </div>
  );
}

function E2eeAttachmentView({
  sha,
  meta,
  alt,
  noteTitle,
  vaultKey,
  onOpenLightbox,
  onSaveAttachmentToDrop,
  onRequestVaultUnlock,
}: {
  sha: string;
  meta: AttachmentMeta;
  alt?: string;
  noteTitle?: string;
  vaultKey?: CryptoKey | null;
  onOpenLightbox: (item: LightboxPayload) => void;
  onSaveAttachmentToDrop?: (
    sha256: string,
    meta: AttachmentMeta,
  ) => Promise<'saved' | 'exists' | 'cancelled' | void>;
  onRequestVaultUnlock?: () => void;
}) {
  const { t } = useI18n();
  const [blobUrl, setBlobUrl] = useState<string | null>(() => getCachedE2eeImageUrl(sha));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrySeq, setRetrySeq] = useState(0);

  useEffect(() => {
    if (!vaultKey || !meta.e2ee || !meta.is_image || !meta.enc_nonce) {
      setBlobUrl(null);
      return;
    }
    const existing = getCachedE2eeImageUrl(sha);
    if (existing) {
      setBlobUrl(existing);
      setErr(null);
      setBusy(false);
      return;
    }
    let alive = true;
    setBusy(true);
    setErr(null);

    getOrDecryptE2eeImage(
      sha,
      async () => {
        const buf = await api.fetchAttachmentBytes(sha);
        return decryptBinary(vaultKey, buf, meta.enc_nonce!);
      },
      meta.mime,
    )
      .then((url) => {
        if (alive) setBlobUrl(url);
      })
      .catch((e) => {
        if (alive) setErr(e instanceof Error ? e.message : t('md.attDecryptFailed'));
      })
      .finally(() => {
        if (alive) setBusy(false);
      });

    return () => {
      alive = false;
    };
  }, [sha, meta.e2ee, meta.is_image, meta.enc_nonce, meta.mime, vaultKey, retrySeq, t]);

  const handleDownloadDecrypted = async () => {
    if (!vaultKey) {
      onRequestVaultUnlock?.();
      return;
    }
    if (!meta.enc_nonce) return;
    setBusy(true);
    setErr(null);
    try {
      const buf = await api.fetchAttachmentBytes(sha);
      const plain = await decryptBinary(vaultKey, buf, meta.enc_nonce);
      const copy = new Uint8Array(plain.byteLength);
      copy.set(plain);
      const saved = await saveFile(new Blob([copy.buffer], { type: meta.mime }), meta.orig_name);
      if (!saved && isNativeApp()) {
        // 用户在系统保存框点了取消：不当作失败，保持静默
        return;
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('md.attDecryptDownloadFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (!vaultKey) {
    return (
      <div className="file-card e2ee-locked">
        <span className="f-ico"><Lock size={16} /></span>
        <div className="f-meta">
          <div className="f-name">{meta.orig_name}</div>
          <div className="f-sub">{meta.is_image ? t('md.e2eeLockedPreview') : t('md.e2eeLockedDownload')}</div>
        </div>
        <button type="button" className="btn-ghost" onClick={onRequestVaultUnlock}>
          {t('md.unlockToView')}
        </button>
      </div>
    );
  }

  if (meta.is_image) {
    if (err) {
      return (
        <figure>
          <div className="img-stage is-error">
            <div className="img-error">
              <span>{err}</span>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setRetrySeq((v) => v + 1)}
              >
                <RefreshCw size={12} /> {t('ed.retryDecrypt')}
              </button>
            </div>
          </div>
          <figcaption>
            <span>{alt || meta.orig_name} · E2EE</span>
            <span>{formatBytes(meta.size)}</span>
          </figcaption>
        </figure>
      );
    }
    if (!blobUrl) {
      return (
        <figure>
          <div className="img-stage">
            <ImageBreathingLoader label={busy ? t('ed.decryptingImg') : t('ed.preparingDecrypt')} />
          </div>
          <figcaption>
            <span>{alt || meta.orig_name} · E2EE</span>
            <span>{formatBytes(meta.size)}</span>
          </figcaption>
        </figure>
      );
    }
    return (
      <figure>
        <div className="img-stage is-loaded">
          <img
            src={blobUrl}
            alt={alt || meta.orig_name}
            className="img-el is-loaded"
            onClick={() =>
              onOpenLightbox({
                url: blobUrl,
                alt: alt || meta.orig_name,
                fileName: meta.orig_name,
                mime: meta.mime,
                size: meta.size,
                source: {
                  kind: 'note-attachment',
                  sha256: sha,
                  e2ee: true,
                  encNonce: meta.enc_nonce,
                  noteTitle,
                },
              })
            }
          />
        </div>
        <figcaption>
          <span>{alt || meta.orig_name} · E2EE</span>
          <span>{formatBytes(meta.size)}</span>
        </figcaption>
      </figure>
    );
  }

  return (
    <div className="file-card">
      <span className="f-ico"><FileIcon size={17} /></span>
      <div className="f-meta">
        <div className="f-name">{meta.orig_name}</div>
        <div className="f-sub">{meta.mime} · {formatBytes(meta.size)} · E2EE</div>
      </div>
      <div className="f-acts">
        {onSaveAttachmentToDrop && (
          <SaveToDropButton sha={sha} meta={meta} onSave={onSaveAttachmentToDrop} />
        )}
        <button
          type="button"
          className="f-dl"
          disabled={busy}
          title={err ?? t('md.decryptDownload')}
          onClick={() => void handleDownloadDecrypted()}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
          {busy ? t('md.decryptingAction') : t('md.decryptDownload')}
        </button>
      </div>
    </div>
  );
}

function SecretRefCard({
  itemId,
  lineNo,
  vaultKey,
  vaultItems,
  onRequestVaultUnlock,
  onOpenVaultItem,
  onCopySecret,
}: {
  itemId: string;
  lineNo: number;
  vaultKey?: CryptoKey | null;
  vaultItems?: DecryptedVaultItem[];
  onRequestVaultUnlock?: () => void;
  onOpenVaultItem?: (id: string) => void;
  onCopySecret?: (value: string, label: string) => void;
}) {
  const { t } = useI18n();
  if (!vaultKey) {
    return (
      <div className="secret-card locked" data-line={lineNo}>
        <span className="sc-ico"><Lock size={16} /></span>
        <div className="sc-main">
          <div className="sc-title">{t('md.secretEncryptedTitle', { id: itemId.slice(0, 8) })}</div>
          <div className="sc-sub">{t('md.secretEncryptedSub')}</div>
        </div>
        <button type="button" className="btn-red" style={{ height: 30 }} onClick={onRequestVaultUnlock}>
          <Shield size={13} /> {t('md.unlockVault')}
        </button>
      </div>
    );
  }

  const item = vaultItems?.find((v) => v.id === itemId);
  if (!item) {
    return (
      <div className="secret-card locked" data-line={lineNo}>
        <span className="sc-ico"><KeyRound size={16} /></span>
        <div className="sc-main">
          <div className="sc-title">{t('md.secretNotFoundTitle', { id: itemId })}</div>
          <div className="sc-sub">{t('md.secretNotFoundSub')}</div>
        </div>
      </div>
    );
  }

  const secretField = item.payload.fields.find((f) => f.secret && f.v) || item.payload.fields[0];
  const accountField = item.payload.fields.find((f) => !f.secret && f.v);

  return (
    <div className="secret-card" data-line={lineNo}>
      <span className="sc-ico"><KeyRound size={16} /></span>
      <div className="sc-main">
        <div className="sc-title">
          {item.payload.title}
          <span className="sc-badge mono">{item.payload.type.toUpperCase()}</span>
        </div>
        <div className="sc-sub">
          {accountField ? `${accountField.k}: ${accountField.v}` : (item.payload.sub || 'SECRET REFERENCE')}
        </div>
      </div>
      <div className="sc-acts">
        {item.payload.totp_secret && (
          <TotpLiveRow
            secret={item.payload.totp_secret}
            compact
            onCopy={(code) => onCopySecret?.(code, `${item.payload.title} TOTP`)}
          />
        )}
        {secretField && (
          <button
            type="button"
            className="sc-btn"
            onClick={() => onCopySecret?.(secretField.v, `${item.payload.title} · ${secretField.k}`)}
          >
            <Copy size={12} /> {t('md.copyField', { field: secretField.k })}
          </button>
        )}
        <button
          type="button"
          className="btn-ghost"
          onClick={() => onOpenVaultItem?.(item.id)}
        >
          {t('md.openVault')}
        </button>
      </div>
    </div>
  );
}

function renderInlineParagraphWithFiles(
  line: string,
  attachments: Record<string, AttachmentMeta>,
  keyPrefix: string,
  vaultKey: CryptoKey | null | undefined,
  onOpenLightbox: (item: LightboxPayload) => void,
  onRequestVaultUnlock?: () => void,
  resolveAttachmentUrl?: (sha256: string, query?: string) => string,
  onSaveAttachmentToDrop?: (
    sha256: string,
    meta: AttachmentMeta,
  ) => Promise<'saved' | 'exists' | 'cancelled' | void>,
  noteTitle?: string,
) {
  const attLinkRe = /\[([^\]]+)\]\(attachment:\/\/([a-f0-9]{64})\)/g;
  const matches = [...line.matchAll(attLinkRe)];
  if (!matches.length) {
    return <span dangerouslySetInnerHTML={{ __html: sanitizeInline(line) }} />;
  }

  if (matches.length === 1 && line.trim() === matches[0][0]) {
    const [, label, sha] = matches[0];
    const meta = attachments[sha];
    if (meta?.e2ee) {
      return (
        <E2eeAttachmentView
          key={keyPrefix}
          sha={sha}
          meta={meta}
          noteTitle={noteTitle}
          vaultKey={vaultKey}
          onOpenLightbox={onOpenLightbox}
          onSaveAttachmentToDrop={!resolveAttachmentUrl ? onSaveAttachmentToDrop : undefined}
          onRequestVaultUnlock={onRequestVaultUnlock}
        />
      );
    }
    const name = meta?.orig_name || label;
    const dlUrl = resolveAttachmentUrl ? resolveAttachmentUrl(sha) : `/a/${sha}`;
    return (
      <div className="file-card" key={keyPrefix}>
        <span className="f-ico"><FileIcon size={17} /></span>
        <div className="f-meta">
          <div className="f-name">{name}</div>
          <div className="f-sub">
            {meta ? `${meta.mime} · ${formatBytes(meta.size)}` : 'ATTACHMENT · DOWNLOAD ONLY'}
          </div>
        </div>
        <div className="f-acts">
          {!resolveAttachmentUrl && onSaveAttachmentToDrop && meta && (
            <SaveToDropButton sha={sha} meta={meta} onSave={onSaveAttachmentToDrop} />
          )}
          <AttachmentDownloadButton
            url={dlUrl}
            fileName={name}
            mime={meta?.mime}
            nativePath={resolveAttachmentUrl ? undefined : `/a/${sha}`}
          />
        </div>
      </div>
    );
  }

  return <span dangerouslySetInnerHTML={{ __html: sanitizeInline(line) }} />;
}

export function MarkdownPreview({
  bodyMd,
  attachments,
  highlightLine,
  noteTitle,
  vaultKey,
  vaultItems,
  readOnly = false,
  resolveAttachmentUrl,
  onToggleTask,
  onTagClick,
  onOpenLightbox,
  onSaveAttachmentToDrop,
  onDoubleClickEdit,
  onCopy,
  onCopySecret,
  onRequestVaultUnlock,
  onOpenVaultItem,
}: Props) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!highlightLine || !rootRef.current) return;
    let target: HTMLElement | null = null;
    const blocks = rootRef.current.querySelectorAll<HTMLElement>('[data-line]');
    for (const b of blocks) {
      const l = Number(b.dataset.line || 0);
      if (l <= highlightLine) target = b;
      else break;
    }
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('flash');
      void target.offsetWidth;
      target.classList.add('flash');
    }
  }, [highlightLine, bodyMd]);

  const lines = bodyMd.split('\n');
  const nodes: React.ReactNode[] = [];
  let i = 0;
  const isBlockStart = (l: string) => /^(```|#{1,6}\s|>|\||\s*[-*]\s|\d+\.\s|!\[)/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block or secret:<item-id> encrypted reference
    const fence = line.match(/^```\s*(\S*)/);
    if (fence) {
      const lang = fence[1];
      const startLine = i + 1;
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      if (lang.startsWith('secret:')) {
        const itemId = lang.slice('secret:'.length).trim();
        nodes.push(
          <SecretRefCard
            key={`sec-${startLine}`}
            itemId={itemId}
            lineNo={startLine}
            vaultKey={vaultKey}
            vaultItems={vaultItems}
            onRequestVaultUnlock={onRequestVaultUnlock}
            onOpenVaultItem={onOpenVaultItem}
            onCopySecret={onCopySecret}
          />,
        );
      } else {
        const code = buf.join('\n');
        nodes.push(
          <pre key={`pre-${startLine}`} data-line={startLine}>
            <span className="pre-head">
              {lang && <span>{lang}</span>}
              <button type="button" onClick={() => onCopy(code)} title={t('md.copyCode')}>
                <Copy size={12} />
              </button>
            </span>
            <code>{code}</code>
          </pre>,
        );
      }
      continue;
    }

    // Heading
    const hd = line.match(/^(#{1,6})\s+(.*)/);
    if (hd) {
      const level = Math.min(4, hd[1].length);
      const lineNo = i + 1;
      const html = { __html: sanitizeInline(hd[2]) };
      if (level === 1) nodes.push(<h1 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      else if (level === 2) nodes.push(<h2 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      else if (level === 3) nodes.push(<h3 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      else nodes.push(<h4 key={`h-${lineNo}`} data-line={lineNo} dangerouslySetInnerHTML={html} />);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      nodes.push(<hr key={`hr-${i}`} data-line={i + 1} />);
      i++;
      continue;
    }

    // Image or attachment syntax ![alt](attachment://<sha256>)
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (imgMatch) {
      const alt = imgMatch[1];
      const src = imgMatch[2];
      const lineNo = i + 1;
      if (src.startsWith('attachment://')) {
        const sha = src.slice('attachment://'.length);
        const meta = attachments[sha];
        if (meta?.e2ee) {
          nodes.push(
            <div key={`e2ee-${lineNo}`} data-line={lineNo}>
              <E2eeAttachmentView
                sha={sha}
                meta={meta}
                alt={alt}
                noteTitle={noteTitle}
                vaultKey={vaultKey}
                onOpenLightbox={onOpenLightbox}
                onSaveAttachmentToDrop={!readOnly && !resolveAttachmentUrl ? onSaveAttachmentToDrop : undefined}
                onRequestVaultUnlock={onRequestVaultUnlock}
              />
            </div>,
          );
        } else if (meta && !meta.is_image) {
          const dlUrl = resolveAttachmentUrl ? resolveAttachmentUrl(sha) : `/a/${sha}`;
          nodes.push(
            <div className="file-card" key={`fc-${lineNo}`} data-line={lineNo}>
              <span className="f-ico"><FileIcon size={17} /></span>
              <div className="f-meta">
                <div className="f-name">{meta.orig_name}</div>
                <div className="f-sub">{meta.mime} · {formatBytes(meta.size)}</div>
              </div>
              <div className="f-acts">
                {!readOnly && !resolveAttachmentUrl && onSaveAttachmentToDrop && (
                  <SaveToDropButton sha={sha} meta={meta} onSave={onSaveAttachmentToDrop} />
                )}
                <AttachmentDownloadButton
                  url={dlUrl}
                  fileName={meta.orig_name}
                  mime={meta.mime}
                  nativePath={resolveAttachmentUrl ? undefined : `/a/${sha}`}
                />
              </div>
            </div>,
          );
        } else {
          const thumbUrl = resolveAttachmentUrl
            ? resolveAttachmentUrl(sha, 'w=1200')
            : resolveAssetUrl(`/a/${sha}?w=1200`);
          const fullUrl = resolveAttachmentUrl
            ? resolveAttachmentUrl(sha)
            : resolveAssetUrl(`/a/${sha}`);
          nodes.push(
            <figure key={`fig-${lineNo}`} data-line={lineNo}>
              <SmartImage
                src={thumbUrl}
                alt={alt}
                width={meta?.width}
                height={meta?.height}
                onClick={() =>
                  onOpenLightbox({
                    url: fullUrl,
                    thumbUrl,
                    alt: alt || meta?.orig_name || 'image',
                    fileName: meta?.orig_name,
                    mime: meta?.mime,
                    size: meta?.size,
                    width: meta?.width,
                    height: meta?.height,
                    source: resolveAttachmentUrl
                      ? { kind: 'external' }
                      : {
                          kind: 'note-attachment',
                          sha256: sha,
                          e2ee: false,
                          noteTitle,
                        },
                  })
                }
              />
              <figcaption>
                <span>{alt || meta?.orig_name || sha.slice(0, 12)}</span>
                <span>
                  {meta?.width && meta?.height ? `${meta.width}×${meta.height} · ` : ''}
                  {meta ? formatBytes(meta.size) : 'IMAGE'}
                </span>
              </figcaption>
            </figure>,
          );
        }
      } else if (/^https?:\/\//.test(src)) {
        nodes.push(
          <figure key={`fig-${lineNo}`} data-line={lineNo}>
            <SmartImage
              src={src}
              alt={alt}
              onClick={() =>
                onOpenLightbox({
                  url: src,
                  alt: alt || t('ed.externalImageFallback'),
                  source: { kind: 'external' },
                })
              }
            />
            {alt && <figcaption><span>{alt}</span></figcaption>}
          </figure>,
        );
      }
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const start = i + 1;
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      nodes.push(
        <blockquote key={`bq-${start}`} data-line={start} dangerouslySetInnerHTML={{ __html: sanitizeInline(buf.join(' ')) }} />,
      );
      continue;
    }

    // GFM Table
    if (line.startsWith('|')) {
      const start = i + 1;
      const rows: string[] = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        rows.push(lines[i]);
        i++;
      }
      const splitCells = (r: string) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = splitCells(rows[0]);
      const body = rows.slice(1).filter((r) => !/^[\s|:-]+$/.test(r));
      nodes.push(
        <table key={`tbl-${start}`} data-line={start}>
          <thead>
            <tr>{head.map((h, idx) => <th key={idx} dangerouslySetInnerHTML={{ __html: sanitizeInline(h) }} />)}</tr>
          </thead>
          <tbody>
            {body.map((r, rIdx) => (
              <tr key={rIdx}>
                {splitCells(r).map((c, cIdx) => (
                  <td key={cIdx} dangerouslySetInnerHTML={{ __html: sanitizeInline(c) }} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }

    // Unordered or Task list
    if (/^\s*[-*]\s/.test(line)) {
      const start = i + 1;
      const items: Array<{ lineIdx: number; text: string }> = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) {
        items.push({ lineIdx: i, text: lines[i].replace(/^\s*[-*]\s/, '') });
        i++;
      }
      if (items.every((it) => /^\[[ xX]\]\s/.test(it.text))) {
        nodes.push(
          <ul className="tasks" key={`ul-${start}`} data-line={start}>
            {items.map((it) => {
              const done = /^\[[xX]\]/.test(it.text);
              return (
                <li
                  key={it.lineIdx}
                  className={`task${done ? ' done' : ''}`}
                  data-line={it.lineIdx + 1}
                  style={readOnly ? { cursor: 'default' } : undefined}
                  onClick={() => {
                    if (!readOnly) onToggleTask(it.lineIdx);
                  }}
                >
                  <span className="box">{done && <Check size={11} strokeWidth={3} />}</span>
                  <span className="t" dangerouslySetInnerHTML={{ __html: sanitizeInline(it.text.slice(4)) }} />
                </li>
              );
            })}
          </ul>,
        );
      } else {
        nodes.push(
          <ul key={`ul-${start}`} data-line={start}>
            {items.map((it) => (
              <li key={it.lineIdx} data-line={it.lineIdx + 1} dangerouslySetInnerHTML={{ __html: sanitizeInline(it.text) }} />
            ))}
          </ul>,
        );
      }
      continue;
    }

    // Ordered list
    if (/^\d+\.\s/.test(line)) {
      const start = i + 1;
      const items: Array<{ lineIdx: number; text: string }> = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i])) {
        items.push({ lineIdx: i, text: lines[i].replace(/^\d+\.\s/, '') });
        i++;
      }
      nodes.push(
        <ol key={`ol-${start}`} data-line={start}>
          {items.map((it) => (
            <li key={it.lineIdx} data-line={it.lineIdx + 1} dangerouslySetInnerHTML={{ __html: sanitizeInline(it.text) }} />
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (or standalone file attachment download card)
    const start = i + 1;
    const pLines: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      pLines.push(lines[i]);
      i++;
    }
    if (!pLines.length) {
      pLines.push(line);
      i++;
    }
    if (pLines.length === 1 && /^\[([^\]]+)\]\(attachment:\/\/([a-f0-9]{64})\)\s*$/.test(pLines[0].trim())) {
      nodes.push(
        <div key={`p-${start}`} data-line={start}>
          {renderInlineParagraphWithFiles(
            pLines[0],
            attachments,
            `fc-${start}`,
            vaultKey,
            onOpenLightbox,
            onRequestVaultUnlock,
            resolveAttachmentUrl,
            !readOnly && !resolveAttachmentUrl ? onSaveAttachmentToDrop : undefined,
            noteTitle,
          )}
        </div>,
      );
    } else {
      nodes.push(
        <p key={`p-${start}`} data-line={start}>
          {pLines.map((pl, idx) => (
            <span key={idx}>
              {renderInlineParagraphWithFiles(
                pl,
                attachments,
                `p-${start}-${idx}`,
                vaultKey,
                onOpenLightbox,
                onRequestVaultUnlock,
                resolveAttachmentUrl,
                !readOnly && !resolveAttachmentUrl ? onSaveAttachmentToDrop : undefined,
                noteTitle,
              )}
              {idx < pLines.length - 1 && <br />}
            </span>
          ))}
        </p>,
      );
    }
  }

  return (
    <div
      ref={rootRef}
      className="md"
      onClick={(e) => {
        if (readOnly) return;
        const tagEl = (e.target as HTMLElement).closest<HTMLElement>('[data-tag]');
        if (tagEl?.dataset.tag) {
          e.stopPropagation();
          onTagClick(tagEl.dataset.tag);
        }
      }}
      onDoubleClick={(e) => {
        if (readOnly) return;
        if (!(e.target as HTMLElement).closest('a, button, .task, .tag, .file-card, .secret-card, img')) {
          onDoubleClickEdit();
        }
      }}
    >
      {bodyMd.trim() ? nodes : <p style={{ color: 'var(--faint)' }}>{readOnly ? t('md.emptyReadOnly') : t('md.emptyEditable')}</p>}
    </div>
  );
}
