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

function sourceLabel(source?: string | null): string {
  switch (source) {
    case 'server':
      return '自托管服务器分发';
    case 'github':
      return 'GitHub Releases';
    case 'custom':
      return '自定义更新源';
    default:
      return '官方更新通道';
  }
}

function formatPubDate(raw?: string | null): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('zh-CN', { hour12: false });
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

  const stageText = (() => {
    if (!progress) return installing ? '正在准备下载升级包…' : '';
    if (progress.stage === 'installing') return '签名校验通过，正在替换并安装新版本…';
    if (progress.stage === 'restarting') return '安装完成，正在重启 Motely…';
    const loaded = formatBytes(progress.downloaded);
    const total = progress.total ? ` / ${formatBytes(progress.total)}` : '';
    return `正在下载升级包：${loaded}${total}${pct !== null ? ` (${pct}%)` : ''}`;
  })();

  const pubDate = formatPubDate(info.pub_date);

  return (
    <div
      className="modal-bg"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !installing) onClose();
      }}
    >
      <div className="modal update-modal" role="dialog" aria-modal="true" aria-labelledby="update-modal-title">
        {!installing && (
          <button type="button" className="icon-btn modal-x" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        )}

        <div className="mono" style={{ fontSize: 11, color: 'var(--red)', letterSpacing: '.12em' }}>
          // CLIENT UPDATE
        </div>
        <h3 id="update-modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Sparkles size={17} style={{ color: 'var(--red)' }} />
          <span>发现 Motely 新版本</span>
        </h3>

        <div className="update-ver-row">
          <span className="update-ver-pill mono">v{info.current_version}</span>
          <ArrowRight size={14} style={{ color: 'var(--faint)' }} />
          <span className="update-ver-pill is-new mono">v{latest}</span>
          <span className="st-badge">{sourceLabel(info.source_used)}</span>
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

        <div className="update-notes-label mono">更新说明</div>
        <div className="update-notes">
          {info.notes?.trim() ? info.notes.trim() : '包含常规稳定性改进与安全增强。'}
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
                  改为手动下载新版安装包 <ExternalLink size={12} />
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
              <span>{installing ? '正在升级…' : '立即升级并重启'}</span>
            </button>
          ) : (
            dlTarget && (
              <button
                type="button"
                className="btn-red"
                onClick={() => onOpenDownload(dlTarget)}
              >
                <Download size={14} />
                <span>前往下载新版本</span>
              </button>
            )
          )}

          {!installing && (
            <>
              <button type="button" className="btn-ghost" onClick={onClose}>
                稍后提醒
              </button>
              <button
                type="button"
                className="btn-ghost"
                style={{ marginLeft: 'auto', color: 'var(--faint)' }}
                onClick={() => onSkipVersion(latest)}
              >
                跳过此版本
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
