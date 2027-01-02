import { useEffect } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { UpdateCheckResult, UpdateProgressEvent } from '../platform/bridge';

interface Props {
  open: boolean;
  info: UpdateCheckResult | null;
  progress: UpdateProgressEvent | null;
  installing: boolean;
  error: string | null;
  onInstall: () => void;
  onOpenDownload: (url: string) => void;
  onSkipVersion: (version: string) => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function UpdateModal({
  open,
  info,
  progress,
  installing,
  error,
  onInstall,
  onOpenDownload,
  onSkipVersion,
  onClose,
}: Props) {
  const { t, formatDateTime } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !installing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, installing, onClose]);

  if (!open || !info || !info.has_update || !info.latest_version) return null;

  const latest = info.latest_version;
  const dlTarget = info.download_url || info.release_url;
  const pct =
    progress?.percent !== null && progress?.percent !== undefined
      ? Math.max(0, Math.min(100, progress.percent))
      : null;

  const sourceText = (() => {
    switch (info.source_used) {
      case 'server':
        return t('update.sourceServer');
      case 'github':
        return t('update.sourceGithub');
      case 'custom':
        return t('update.sourceCustom');
      default:
        return t('update.sourceOfficial');
    }
  })();

  const stageText = (() => {
    if (!progress) return installing ? t('update.preparing') : '';
    if (progress.stage === 'installing') return t('update.installing');
    if (progress.stage === 'restarting') return t('update.restarting');
    const loaded = formatBytes(progress.downloaded);
    const total = progress.total ? ` / ${formatBytes(progress.total)}` : '';
    const pctStr = pct !== null ? ` (${pct}%)` : '';
    return t('update.downloading', { loaded, total, pct: pctStr });
  })();

  const pubDate = info.pub_date
    ? (() => {
        const d = new Date(info.pub_date);
        return Number.isNaN(d.getTime()) ? info.pub_date : formatDateTime(d);
      })()
    : null;

  return (
    <div
      className="modal-bg"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !installing) onClose();
      }}
    >
      <div className="modal update-modal" role="dialog" aria-modal="true" aria-labelledby="update-modal-title">
        {!installing && (
          <button type="button" className="icon-btn modal-x" onClick={onClose} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        )}

        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>
          // CLIENT UPDATE
        </div>
        <h3 id="update-modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Sparkles size={17} style={{ color: 'var(--red)' }} />
          <span>{t('update.foundNew')}</span>
        </h3>

        <div className="update-ver-row">
          <span className="update-ver-pill mono">v{info.current_version}</span>
          <ArrowRight size={14} style={{ color: 'var(--faint)' }} />
          <span className="update-ver-pill is-new mono">v{latest}</span>
          <span className="st-badge">{sourceText}</span>
          {pubDate && (
            <span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>
              {pubDate}
            </span>
          )}
        </div>

        {info.warning && (
          <div className="update-warn">
            <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{info.warning}</span>
          </div>
        )}

        <div className="update-notes-label mono">{t('update.notesLabel')}</div>
        <div className="update-notes">
          {info.notes?.trim() ? info.notes.trim() : t('update.defaultNotes')}
        </div>

        {(installing || progress) && (
          <div className="update-progress-box">
            <div className="update-progress-head mono">
              <Loader2 size={13} className="spin" />
              <span>{stageText}</span>
            </div>
            <div className="update-progress-track">
              <div
                className={`update-progress-bar ${pct === null ? 'is-indeterminate' : ''}`}
                style={pct !== null ? { width: `${pct}%` } : undefined}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="update-err">
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div>{error}</div>
              {dlTarget && (
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ marginTop: 8 }}
                  onClick={() => onOpenDownload(dlTarget)}
                >
                  {t('update.manualDownload')} <ExternalLink size={12} />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="update-actions">
          {info.mode === 'auto' ? (
            <button
              type="button"
              className="btn-red"
              disabled={installing}
              onClick={onInstall}
            >
              {installing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              <span>{installing ? t('update.upgrading') : t('update.upgradeNow')}</span>
            </button>
          ) : (
            dlTarget && (
              <button
                type="button"
                className="btn-red"
                onClick={() => onOpenDownload(dlTarget)}
              >
                <Download size={14} />
                <span>{t('update.goDownload')}</span>
              </button>
            )
          )}

          {!installing && (
            <>
              <button type="button" className="btn-ghost" onClick={onClose}>
                {t('update.remindLater')}
              </button>
              <button
                type="button"
                className="btn-ghost"
                style={{ marginLeft: 'auto', color: 'var(--faint)' }}
                onClick={() => onSkipVersion(latest)}
              >
                {t('update.skipVersion')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
