import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  FilePlus2,
  Inbox,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { DropFile } from '../api/client';
import { useI18n } from '../i18n';
import {
  downloadDropFileAndSave,
  isDesktopApp,
  isNativeApp,
  nativeDownloadAndSave,
  saveFile,
} from '../platform/bridge';
import { isNormalImageLoaded, markNormalImageLoaded } from '../utils/imageCache';

export interface LightboxPayload {
  url: string;
  thumbUrl?: string;
  alt: string;
  fileName?: string;
  mime?: string;
  size?: number;
  width?: number;
  height?: number;
  source?:
    | {
        kind: 'note-attachment';
        sha256: string;
        e2ee: boolean;
        encNonce?: string | null;
        noteTitle?: string;
      }
    | {
        kind: 'drop-file';
        dropFile: DropFile;
      }
    | {
        kind: 'external';
      };
}

interface Props {
  item: LightboxPayload | null;
  onClose: () => void;
  onSaveToDrop?: (item: LightboxPayload) => Promise<'saved' | 'exists' | 'cancelled' | void>;
  onOpenDrop?: () => void;
  onSendDropToNote?: (dropFile: DropFile) => void;
  onToast?: (msg: string) => void;
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

export function ImageLightbox({
  item,
  onClose,
  onSaveToDrop,
  onOpenDrop,
  onSendDropToNote,
  onToast,
}: Props) {
  const { t } = useI18n();
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [showLoader, setShowLoader] = useState(false);
  const [slowLoading, setSlowLoading] = useState(false);
  const [retrySeq, setRetrySeq] = useState(0);
  const [dropState, setDropState] = useState<'idle' | 'saving' | 'saved' | 'exists'>('idle');
  const [downloading, setDownloading] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose]);

  useEffect(() => {
    if (!item) return;
    setRetrySeq(0);
    setDropState('idle');
    setDownloading(false);
  }, [item?.url, item?.source]);

  useEffect(() => {
    if (!item) return;
    const instant =
      retrySeq === 0 &&
      (item.url.startsWith('blob:') || isNormalImageLoaded(item.url));

    if (instant) {
      setStatus('loaded');
      setShowLoader(false);
      setSlowLoading(false);
      return;
    }

    setStatus('loading');
    setShowLoader(false);
    setSlowLoading(false);

    // 防闪烁宽限期：120ms 内解码完成的图片不显示等待卡
    const graceTimer = window.setTimeout(() => {
      setShowLoader(true);
    }, 120);
    const slowTimer = window.setTimeout(() => {
      setSlowLoading(true);
    }, 3000);

    return () => {
      window.clearTimeout(graceTimer);
      window.clearTimeout(slowTimer);
    };
  }, [item?.url, retrySeq]);

  // 兜底检查已同步完成缓存的 <img>
  useEffect(() => {
    if (!item) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      markNormalImageLoaded(item.url);
      setStatus('loaded');
      setShowLoader(false);
    }
  }, [item, retrySeq]);

  if (!item) return null;

  const effectiveUrl =
    retrySeq > 0
      ? `${item.url}${item.url.includes('?') ? '&' : '?'}r=${retrySeq}`
      : item.url;

  const displayName = item.fileName || item.alt || 'image';
  const dimText =
    item.width && item.height ? `${item.width}×${item.height}` : '';
  const sizeText = formatBytes(item.size);
  const isE2ee = item.source?.kind === 'note-attachment' && item.source.e2ee;
  const metaParts = [dimText, sizeText, isE2ee ? 'E2EE' : ''].filter(Boolean);
  const canSaveToDrop =
    item.source?.kind === 'note-attachment' && Boolean(onSaveToDrop);
  const canSendToNote =
    item.source?.kind === 'drop-file' && Boolean(onSendDropToNote);

  const handleSaveToDrop = async () => {
    if (!onSaveToDrop || dropState === 'saving') return;
    setDropState('saving');
    try {
      const res = await onSaveToDrop(item);
      if (res === 'cancelled') {
        setDropState('idle');
      } else if (res === 'exists') {
        setDropState('exists');
      } else {
        setDropState('saved');
      }
    } catch {
      setDropState('idle');
    }
  };

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      if (item.url.startsWith('blob:')) {
        const res = await fetch(item.url);
        const blob = await res.blob();
        await saveFile(blob, displayName);
        return;
      }
      if (item.source?.kind === 'drop-file' && isDesktopApp()) {
        const df = item.source.dropFile;
        await downloadDropFileAndSave(df.id, df.orig_name, df.sha256, df.size);
        onToast?.(t('lb.savedWithCheck', { name: df.orig_name }));
        return;
      }
      if (isNativeApp() && item.source?.kind === 'note-attachment') {
        await nativeDownloadAndSave(`/a/${item.source.sha256}`, displayName);
        onToast?.(t('lb.savedFile', { name: displayName }));
        return;
      }
      if (isNativeApp() && item.source?.kind === 'drop-file') {
        await nativeDownloadAndSave(
          `/api/drop/${encodeURIComponent(item.source.dropFile.id)}/download`,
          displayName,
        );
        onToast?.(t('lb.savedFile', { name: displayName }));
        return;
      }
      // Web 端：同源相对路径直接触发下载；外链打开下载
      if (item.url.startsWith('/')) {
        const res = await fetch(item.url);
        if (!res.ok) throw new Error(t('lb.downloadFailedHttp', { status: res.status }));
        const blob = await res.blob();
        await saveFile(blob, displayName);
      } else {
        const a = document.createElement('a');
        a.href = item.url;
        a.download = displayName;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t('lb.downloadFailed'));
    } finally {
      setDownloading(false);
    }
  };

  const showThumbBackdrop =
    status !== 'loaded' &&
    Boolean(item.thumbUrl) &&
    item.thumbUrl !== item.url;

  return (
    <div
      className="modal-bg lb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('lb.viewLargeAria', { name: displayName })}
      onClick={onClose}
    >
      <header className="lb-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="lb-title-group">
          <span className="lb-filename" title={displayName}>
            {displayName}
          </span>
          {metaParts.length > 0 && (
            <span className="lb-meta mono">{metaParts.join(' · ')}</span>
          )}
        </div>

        <div className="lb-actions">
          {canSaveToDrop && (
            <>
              <button
                type="button"
                className={`lb-btn${dropState === 'saved' || dropState === 'exists' ? ' is-done' : ''}`}
                disabled={dropState === 'saving'}
                onClick={() => void handleSaveToDrop()}
                title={t('lb.saveToDropTitle')}
              >
                {dropState === 'saving' ? (
                  <Loader2 size={14} className="spin" />
                ) : dropState === 'saved' || dropState === 'exists' ? (
                  <Check size={14} />
                ) : (
                  <Inbox size={14} />
                )}
                <span>
                  {dropState === 'saving'
                    ? t('lb.savingToDrop')
                    : dropState === 'saved'
                      ? t('lb.savedToDrop')
                      : dropState === 'exists'
                        ? t('lb.existsInDrop')
                        : t('lb.saveToDropBtn')}
                </span>
              </button>
              {(dropState === 'saved' || dropState === 'exists') && onOpenDrop && (
                <button
                  type="button"
                  className="lb-btn is-accent"
                  onClick={() => {
                    onClose();
                    onOpenDrop();
                  }}
                >
                  <ExternalLink size={13} />
                  <span>{t('lb.openDropBtn')}</span>
                </button>
              )}
            </>
          )}

          {canSendToNote && item.source?.kind === 'drop-file' && (
            <button
              type="button"
              className="lb-btn is-accent"
              onClick={() => {
                const df = item.source!.kind === 'drop-file' ? item.source!.dropFile : null;
                if (!df) return;
                onClose();
                onSendDropToNote?.(df);
              }}
              title={t('lb.sendToNoteTitle')}
            >
              <FilePlus2 size={14} />
              <span>{t('lb.sendToNoteBtn')}</span>
            </button>
          )}

          <button
            type="button"
            className="lb-btn"
            disabled={downloading}
            onClick={() => void handleDownload()}
            title={t('lb.downloadOriginalTitle')}
          >
            {downloading ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Download size={14} />
            )}
            <span className="lb-btn-text">{t('lb.downloadBtn')}</span>
          </button>

          <button
            type="button"
            className="lb-close-btn"
            onClick={onClose}
            aria-label={t('lb.closeAria')}
            title={t('lb.closeTitle')}
          >
            <X size={18} />
          </button>
        </div>
      </header>

      <div className="lb-stage" onClick={(e) => e.stopPropagation()}>
        {showThumbBackdrop && (
          <img
            src={item.thumbUrl}
            alt=""
            aria-hidden="true"
            className="lb-thumb-preview"
          />
        )}

        <img
          ref={imgRef}
          src={effectiveUrl}
          alt={item.alt || displayName}
          decoding="async"
          className={`lb-full-img${status === 'loaded' ? ' is-loaded' : ''}`}
          onLoad={async (e) => {
            const imgEl = e.currentTarget;
            try {
              if (typeof imgEl.decode === 'function') {
                await imgEl.decode();
              }
            } catch {
              // decode 在部分浏览器对动态图/已解码图可能抛错，安全忽略
            }
            markNormalImageLoaded(item.url);
            setStatus('loaded');
            setShowLoader(false);
            setSlowLoading(false);
          }}
          onError={() => {
            setStatus('error');
            setShowLoader(false);
            setSlowLoading(false);
          }}
        />

        {status === 'loading' && showLoader && (
          <div className="lb-loader-card" role="status" aria-live="polite">
            <div className="lb-orbit" aria-hidden="true">
              <span className="lb-ripple" />
              <span className="lb-ring-outer" />
              <span className="lb-ring-inner" />
              <span className="lb-core-dot" />
            </div>
            <div className="lb-loader-text">
              <span>
                {slowLoading
                  ? t('lb.slowLoading')
                  : t('lb.developing', { size: sizeText ? ` · ${sizeText}` : '' })}
              </span>
            </div>
            {slowLoading && (
              <div className="lb-shimmer-track" aria-hidden="true">
                <div className="lb-shimmer-bar" />
              </div>
            )}
          </div>
        )}

        {status === 'error' && (
          <div className="lb-error-card">
            <span>{t('lb.loadError')}</span>
            <button
              type="button"
              className="btn-red"
              onClick={() => {
                setStatus('loading');
                setShowLoader(true);
                setSlowLoading(false);
                setRetrySeq((v) => v + 1);
              }}
            >
              <RefreshCw size={13} /> {t('lb.reload')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
