import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { api, type PublicDropShare } from '../api/client';
import { LanguageToggle, useI18n } from '../i18n';
import { copyTextSafely } from '../utils/mcpPrompt';
import { downloadVerifiedBytes } from '../utils/transferEngine';
import { BrandLogo } from './BrandLogo';

interface Props {
  token: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v >= 10 || u === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[u]}`;
}

export function SharedDropView({ token }: Props) {
  const { t, formatDateTime } = useI18n();
  const [dark, setDark] = useState(() => localStorage.getItem('motely-theme') === 'dark');
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<PublicDropShare | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [verifiedOk, setVerifiedOk] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('motely-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const loadInfo = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getPublicDropShare(token);
      setInfo(res);
      document.title = t('shareDrop.docTitle', { name: res.file.orig_name });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('shareDrop.notFound'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInfo();
  }, [token]);

  useEffect(() => {
    if (info) {
      document.title = t('shareDrop.docTitle', { name: info.file.orig_name });
    }
  }, [info, t]);

  useEffect(() => {
    if (!toastMsg) return;
    const id = window.setTimeout(() => setToastMsg(null), 2600);
    return () => window.clearTimeout(id);
  }, [toastMsg]);

  const handleVerifiedDownload = async () => {
    if (!info) return;
    setDownloading(true);
    setPercent(0);
    setVerifiedOk(false);
    try {
      const dlPath = `/api/drop-share/${encodeURIComponent(token)}/download`;
      const bytes = await downloadVerifiedBytes(
        dlPath,
        info.file.sha256,
        info.file.size,
        (p) => setPercent(p.percent),
        info.file.orig_name,
      );
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: info.file.mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = info.file.orig_name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setVerifiedOk(true);
      setToastMsg(t('shareDrop.shaPassed'));
      void api.getPublicDropShare(token).then(setInfo).catch(() => {});
    } catch (e) {
      setToastMsg(e instanceof Error ? e.message : t('shareDrop.downloadFailed'));
    } finally {
      setDownloading(false);
    }
  };

  const remaining =
    info && info.max_downloads !== null
      ? Math.max(0, info.max_downloads - info.download_count)
      : null;

  return (
    <div className="share-page drop-share-page">
      <header className="share-topbar">
        <a href="/" className="share-brand" title={t('common.brandTitle')}>
          <BrandLogo size={24} />
          <span className="brand-word" style={{ fontSize: 18 }}>MOTELY</span>
          <span className="brand-cn">{t('shareDrop.topbarBadge')}</span>
        </a>
        <div className="share-topbar-acts">
          <LanguageToggle />
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDark((d) => !d)}
            title={dark ? t('common.lightMode') : t('common.darkMode')}
            aria-label={dark ? t('common.switchToLight') : t('common.switchToDark')}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </header>

      <main className="drop-share-main">
        {loading ? (
          <div className="drop-share-card">
            <Loader2 size={20} className="spin" />
            <span>{t('shareDrop.loading')}</span>
          </div>
        ) : error || !info ? (
          <div className="drop-share-card is-error">
            <AlertTriangle size={28} style={{ color: 'var(--red)' }} />
            <h2>{t('shareDrop.errorTitle')}</h2>
            <p>{error || t('shareDrop.errorFallback')}</p>
          </div>
        ) : (
          <div className="drop-share-card">
            <div className="k-label">// VERIFIED FILE TRANSFER</div>
            <h1 className="drop-share-title">{info.file.orig_name}</h1>
            <div className="drop-share-meta mono">
              <span>{formatBytes(info.file.size)}</span>
              <span>·</span>
              <span>{t('shareDrop.fromDevice', { device: info.file.source_device || t('shareDrop.defaultDevice') })}</span>
              {remaining !== null && (
                <>
                  <span>·</span>
                  <span style={{ color: remaining <= 1 ? 'var(--red)' : undefined }}>
                    {t('shareDrop.remainingDownloads', { count: remaining })}
                  </span>
                </>
              )}
              {info.expires_at && (
                <>
                  <span>·</span>
                  <span>{t('shareDrop.expiresAt', { time: formatDateTime(info.expires_at) })}</span>
                </>
              )}
            </div>

            {info.file.note && <p className="drop-share-note">{info.file.note}</p>}

            <div className="drop-share-sha">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--muted)' }}>
                <ShieldCheck size={14} style={{ color: 'var(--red)' }} />
                <span>{t('shareDrop.shaLabel')}</span>
              </div>
              <div className="drop-share-sha-row">
                <code className="mono">{info.file.sha256}</code>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    void copyTextSafely(info.file.sha256);
                    setToastMsg(t('shareDrop.copiedSha'));
                  }}
                >
                  <Copy size={13} />
                </button>
              </div>
            </div>

            {downloading && (
              <div className="drop-progress-track" style={{ width: '100%' }}>
                <div className="drop-progress-bar" style={{ width: `${percent}%` }} />
              </div>
            )}

            {verifiedOk && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#1b8a4b', fontSize: 12.5 }}>
                <CheckCircle2 size={15} />
                <span>{t('shareDrop.verifiedOk')}</span>
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
              <button
                type="button"
                className="btn-red"
                disabled={downloading}
                onClick={() => void handleVerifiedDownload()}
              >
                {downloading ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                {downloading ? t('shareDrop.verifyingPct', { pct: percent }) : t('shareDrop.verifyAndDownload')}
              </button>
              <a
                className="btn-ghost"
                href={`/api/drop-share/${encodeURIComponent(token)}/download`}
                download={info.file.orig_name}
              >
                <ExternalLink size={14} /> {t('shareDrop.directDownload')}
              </a>
            </div>
          </div>
        )}
      </main>

      {toastMsg && (
        <div className="toast-root">
          <div className="toast">{toastMsg}</div>
        </div>
      )}
    </div>
  );
}
